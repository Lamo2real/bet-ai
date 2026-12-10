"""Per-provider kill switch and trial caps inside the execution service.

The guard is an extra layer for real bookmakers. These tests put a test double with the key
``cloudbet`` in the paper slot so the guard is reached; it wraps the in-memory paper adapter, so
nothing touches the network or real money. LIVE stays LIVE_DISABLED whatever the guard says.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.adapters import AdapterRegistry
from betai.adapters.cloudbet import CloudbetAdapter, CloudbetSelection, CloudbetTradingClient
from betai.adapters.paper import PaperAdapter
from betai.adapters.types import StatusResult, SubmitResult
from betai.core.provider_guard import env_names
from betai.core.schemas import BetIntent, ExecutionMode, Recommendation, Settings
from betai.db import models as m
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]
KILL, STAKE, LOSS, CUR = env_names("cloudbet")
KEY = "synthetic-not-a-real-key"


class GuardedDouble:
    """Claims to be the Cloudbet provider but places on the in-memory paper adapter. Tests only."""

    key = "cloudbet"
    mode: ExecutionMode = "PAPER"

    def __init__(self) -> None:
        self.capabilities: dict[Any, Any] = {"STATUS_RECONCILIATION": "SUPPORTED"}
        self.paper = PaperAdapter()
        self.submits = 0

    def submit(self, intent: BetIntent) -> SubmitResult:
        self.submits += 1
        return self.paper.submit(intent)

    def get_status(self, client_reference: str) -> StatusResult:
        return self.paper.get_status(client_reference)


@pytest.fixture(autouse=True)
def _clean_guard_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (KILL, STAKE, LOSS, CUR):
        monkeypatch.delenv(name, raising=False)


def release(monkeypatch: pytest.MonkeyPatch, rec: Recommendation, max_stake: str, daily_loss: str) -> None:
    monkeypatch.setenv(KILL, "off")
    monkeypatch.setenv(STAKE, max_stake)
    monkeypatch.setenv(LOSS, daily_loss)
    monkeypatch.setenv(CUR, rec.proposed_stake.currency)


def intents(env: ApiEnv, rec_id: str) -> list[m.BetIntent]:
    with env.session() as s:
        return list(s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec_id)))


def test_killed_provider_is_refused_by_default(env_factory: Make) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    status, out = accept(env, rec)
    assert status == 200 and out["outcome"] == "BLOCKED" and out["code"] == "PROVIDER_KILLED"
    assert adapter.submits == 0 and intents(env, rec.id) == []
    with env.session() as s:
        blocked = s.scalars(
            select(m.AuditEvent).where(
                m.AuditEvent.action == "ACCEPT_BLOCKED", m.AuditEvent.entity_id == rec.id
            )
        ).all()
        assert any((b.data or {}).get("code") == "PROVIDER_KILLED" for b in blocked)
    notes = env.client.get("/v1/notifications").json()["notifications"]
    assert any(n["kind"] == "RISK_LIMIT" for n in notes)


def test_kill_switch_on_refuses_even_with_generous_caps(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    release(monkeypatch, rec, "100000", "100000")
    monkeypatch.setenv(KILL, "on")
    _, out = accept(env, rec)
    assert out["code"] == "PROVIDER_KILLED"
    assert adapter.submits == 0 and intents(env, rec.id) == []


def test_stake_above_the_cap_is_refused(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    stake = Decimal(rec.proposed_stake.amount)
    assert stake > Decimal("0.01")
    release(monkeypatch, rec, str(stake - Decimal("0.01")), "100000")
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "PROVIDER_STAKE_CAP"
    assert adapter.submits == 0 and intents(env, rec.id) == []


def test_unset_caps_refuse(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    monkeypatch.setenv(KILL, "off")
    monkeypatch.setenv(CUR, rec.proposed_stake.currency)
    _, out = accept(env, rec)
    assert out["code"] == "PROVIDER_STAKE_CAP"
    assert adapter.submits == 0


def test_cap_in_another_currency_is_refused(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    release(monkeypatch, rec, "100000", "100000")
    monkeypatch.setenv(CUR, "PLAY_XYZ" if rec.proposed_stake.currency != "PLAY_XYZ" else "XYZ")
    _, out = accept(env, rec)
    assert out["code"] == "PROVIDER_CAP_CURRENCY"
    assert adapter.submits == 0


def test_daily_loss_cap_counts_open_bets_as_possible_losses(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    tips = awaiting_tips(env)
    first, second = tips[0], tips[1]
    # Room for the first stake only: the second would push the worst case over the cap.
    release(monkeypatch, first, "100000", first.proposed_stake.amount)
    _, out = accept(env, first)
    assert out["outcome"] == "SUBMITTED" and out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    assert adapter.submits == 1
    _, out2 = accept(env, second)
    assert out2["outcome"] == "BLOCKED" and out2["code"] == "PROVIDER_DAILY_LOSS_CAP"
    assert adapter.submits == 1 and intents(env, second.id) == []


def test_daily_loss_cap_counts_open_bets_from_earlier_days(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    # An open bet placed before local midnight can still lose today, so it must count too.
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    tips = awaiting_tips(env)
    first, second = tips[0], tips[1]
    release(monkeypatch, first, "100000", first.proposed_stake.amount)
    _, out = accept(env, first)
    assert out["outcome"] == "SUBMITTED" and out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    with env.session() as s:
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.id == out["betIntent"]["id"])
            .values(created_at=dt.datetime.now(dt.UTC) - dt.timedelta(days=2))
        )
        s.commit()
    _, out2 = accept(env, second)
    assert out2["outcome"] == "BLOCKED" and out2["code"] == "PROVIDER_DAILY_LOSS_CAP"
    assert adapter.submits == 1 and intents(env, second.id) == []


def test_released_guard_within_caps_lets_the_double_place(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    adapter = GuardedDouble()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    release(monkeypatch, rec, "100000", "100000")
    _, out = accept(env, rec)
    assert out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED" and adapter.submits == 1


def test_paper_is_unaffected_by_a_killed_provider(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    # Every provider guard is at its most restrictive (killed, zero caps): paper still places.
    monkeypatch.setenv(KILL, "on")
    monkeypatch.setenv(STAKE, "0")
    monkeypatch.setenv(LOSS, "0")
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["outcome"] == "SUBMITTED" and out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    assert out["betIntent"]["mode"] == "PAPER"


def test_live_stays_disabled_even_with_the_guard_released(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(500)

    client = CloudbetTradingClient(lambda: KEY, transport=httpx.MockTransport(handler))
    armed = CloudbetAdapter(
        client,
        lambda intent: CloudbetSelection("1", "soccer.anytime_goalscorer/x"),
        submit_armed=True,
        allowed_currencies=frozenset({"EUR", "PLAY_EUR"}),
    )
    env = env_factory(seeded=True, adapters=AdapterRegistry(paper=armed))  # type: ignore[arg-type]
    rec = awaiting_tips(env)[0]
    release(monkeypatch, rec, "100000", "100000")
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "LIVE_DISABLED"

    with env.session() as s:
        wire = get_settings(s, "local-user").model_dump(by_alias=True, mode="json")
        wire["money"]["mode"] = "LIVE"
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()
    _, live = accept(env, rec)
    assert live["code"] == "LIVE_DISABLED"
    assert seen == [] and intents(env, rec.id) == []


def test_paper_settings_refuse_a_play_money_currency(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    res = env.client.patch("/v1/settings", json={"money": {"currency": "PLAY_EUR"}})
    assert res.status_code in (400, 422), res.text
    assert env.client.get("/v1/settings").json()["money"]["currency"] != "PLAY_EUR"
