"""POST /v1/demo/refresh: the made-up world goes on, bets settle, and nothing a person did is lost."""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from apihelpers import ApiEnv, accept, at, awaiting_tips, intents_for
from betai.adapters import AdapterRegistry
from betai.db import models as m
from betai.seed.advance import advance_demo
from betai.seed.demo import SeedRefused, upcoming_demo_fixture_ids
from betai.services.execution import LATE_ACCEPT_CONFLICT
from fakes import counting_paper

Make = Callable[..., ApiEnv]


class Clock:
    def __init__(self) -> None:
        self.now = at(1)

    def __call__(self) -> dt.datetime:
        return self.now

    def forward(self, **delta: float) -> None:
        self.now += dt.timedelta(**delta)


def refresh(env: ApiEnv) -> str:
    res = env.client.post("/v1/demo/refresh")
    assert res.status_code == 200, res.text
    return str(res.json()["status"])


def refresh_all(env: ApiEnv) -> int:
    """Ask until there is nothing left to do, like the web app. Returns how many calls did something."""
    for done in range(4):
        if (status := refresh(env)) != "UPDATED":
            assert status == "FRESH"
            return done
    raise AssertionError("never fresh")


def test_a_whole_visit_later_the_bet_is_settled_and_new_tips_are_there(env_factory: Make) -> None:
    clock = Clock()
    env = env_factory(seeded=True, now=clock)
    assert refresh(env) == "FRESH"  # just built: nothing to do

    tip = min(awaiting_tips(env), key=lambda t: t.fixture.kickoff_utc)
    status, body = accept(env, tip)
    assert (status, body["outcome"]) == (200, "SUBMITTED")
    intent_id = body["betIntent"]["id"]
    before = env.json("GET", "/v1/overview")

    # The first match kicks off 2.25 hours after the build and lasts 2 hours.
    clock.forward(hours=5)
    assert awaiting_tips(env) == []
    assert refresh_all(env) == 2  # the results, then the new tips

    bet = env.json("GET", f"/v1/bets/{intent_id}")
    assert bet["state"] in ("SETTLED", "VOIDED")
    after = env.json("GET", "/v1/overview")
    assert after["openBets"] == before["openBets"] - 1
    assert Decimal(after["bankroll"]["amount"]) == Decimal("500.00") + Decimal(after["profitLoss"]["amount"])

    tips = awaiting_tips(env)
    assert tips
    assert {t.data_source for t in tips} == {"DEMO"}
    with env.session() as s:
        assert len(upcoming_demo_fixture_ids(s, clock.now)) == 5
        closing = s.scalars(select(m.BetClosingLine).order_by(m.BetClosingLine.created_at.desc())).first()
        assert closing is not None and closing.closing_odds is not None
    # A fresh tip can be accepted: its price and lineup are current.
    assert accept(env, tips[0])[1]["outcome"] == "SUBMITTED"
    assert refresh(env) == "FRESH"


def test_a_player_already_decided_on_is_not_suggested_again(env_factory: Make) -> None:
    clock = Clock()
    env = env_factory(seeded=True, now=clock)
    tips = awaiting_tips(env)
    late = max(t.fixture.kickoff_utc for t in tips)
    declined = next(t for t in tips if t.fixture.kickoff_utc == late)
    res = env.client.post(f"/v1/recommendations/{declined.id}/reject", json={"reason": "TOO_RISKY"})
    assert res.status_code == 200, res.text
    with env.session() as s:
        notifications = s.scalar(select(func.count()).select_from(m.Notification))

    clock.forward(minutes=45)
    assert refresh_all(env) == 1
    again = awaiting_tips(env)
    assert again
    assert (declined.fixture.id, declined.player.id) not in {(t.fixture.id, t.player.id) for t in again}
    key = "defender-to-attacker"
    # The same matches with fresh prices are no news, and count once in the results.
    with env.session() as s:
        assert s.scalar(select(func.count()).select_from(m.Notification)) == notifications
        recs = select(m.Recommendation)
        offered = {
            r.market_selection_id for r in s.scalars(recs) if "defender-to-attacker" in str(r.strategies)
        }
    strategies = env.json("GET", "/v1/performance")["strategies"]
    row = next(x for x in strategies if x["strategyKey"] == key)
    assert row["recommendations"] == len(offered)


class LostMessage:
    """A queue that takes the message and never delivers it: the intent stays SUBMISSION_PENDING."""

    def send(self, intent_id: str) -> None:
        pass


@pytest.mark.parametrize("unclear", ["SUBMISSION_UNKNOWN", "SUBMISSION_PENDING", "LATE_ACCEPT_CONFLICT"])
def test_a_pick_with_an_unclear_bet_is_not_offered_again(env_factory: Make, unclear: str) -> None:
    clock = Clock()
    if unclear == "SUBMISSION_PENDING":
        env = env_factory(seeded=True, now=clock, handoff=LostMessage())
    else:
        env = env_factory(seeded=True, now=clock, adapters=AdapterRegistry(counting_paper("raise")))
    tip = max(awaiting_tips(env), key=lambda t: t.fixture.kickoff_utc)
    status, body = accept(env, tip)
    assert (status, body["outcome"]) == (200, "SUBMITTED"), body
    [intent] = intents_for(env, tip.id)
    if unclear == "LATE_ACCEPT_CONFLICT":
        # Closed as "no bet", then the bookmaker said it took it: only the audit event blocks.
        with env.session() as s:
            s.get_one(m.BetIntent, intent.id).state = "FAILED"
            s.add(
                m.AuditEvent(
                    id=str(uuid.uuid4()), user_id=intent.user_id, actor="paper", action=LATE_ACCEPT_CONFLICT,
                    entity_type="bet_intent", entity_id=intent.id, detail="test", data={}, at=clock.now,
                )
            )  # fmt: skip
            s.commit()
    else:
        assert intent.state == unclear
    with env.session() as s:
        assert s.get_one(m.Recommendation, tip.id).status == "AWAITING_USER"

    clock.forward(minutes=45)
    assert refresh_all(env) == 1
    again = awaiting_tips(env)
    assert again
    assert (tip.fixture.id, tip.player.id) not in {(t.fixture.id, t.player.id) for t in again}


def test_a_new_person_gets_a_wallet_and_tips_and_nobody_else_changes(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    before = {t.id for t in awaiting_tips(env)}
    with env.session() as s:
        new = m.User(id=str(uuid.uuid4()), auth_subject="sub-new", display_name="New", status="ACTIVE")
        s.add(new)
        s.commit()
        assert [advance_demo(s, at(2), new.id, stage="local") for _ in range(3)] == [
            "UPDATED",
            "UPDATED",
            "FRESH",
        ]
        tips = s.scalars(select(m.Recommendation).where(m.Recommendation.user_id == new.id)).all()
        assert tips and all(t.status == "AWAITING_USER" for t in tips)
        assert s.scalars(select(m.BetIntent.id).where(m.BetIntent.user_id == new.id)).all() == []
    assert {t.id for t in awaiting_tips(env)} == before


def test_off_without_demo_data_and_in_prod(env_factory: Make) -> None:
    assert refresh(env_factory()) == "OFF"
    env = env_factory(seeded=True)
    with env.session() as s, pytest.raises(SeedRefused):
        advance_demo(s, at(600), "anyone", stage="prod")


def test_busy_while_another_request_is_at_it(env_factory: Make) -> None:
    from betai.seed.demo import demo_seed_lock

    clock = Clock()
    env = env_factory(seeded=True, now=clock)
    clock.forward(hours=5)
    with demo_seed_lock(env.engine):
        assert refresh(env) == "BUSY"
    assert refresh(env) == "UPDATED"


def _cut(*_args: object) -> str:
    raise RuntimeError("cut")


def test_a_call_cut_short_is_finished_by_the_next_one(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    from betai.seed.demo import _DemoBuilder

    clock = Clock()
    env = env_factory(seeded=True, now=clock)
    clock.forward(days=4)  # every match has ended
    with monkeypatch.context() as broken, env.session() as s:
        broken.setattr(
            _DemoBuilder, "upcoming_fixture", lambda *_a: (_ for _ in ()).throw(RuntimeError("cut"))
        )
        user_id = s.scalars(select(m.Recommendation.user_id).limit(1)).one()
        with pytest.raises(RuntimeError, match="cut"):
            advance_demo(s, clock.now, user_id, stage="local")
    with env.session() as s:
        assert upcoming_demo_fixture_ids(s, clock.now) == []
    assert refresh_all(env) == 2
    with env.session() as s:
        assert len(upcoming_demo_fixture_ids(s, clock.now)) == 5
    assert awaiting_tips(env)


def test_every_strategy_switched_off_is_fresh_not_an_endless_update(env_factory: Make) -> None:
    clock = Clock()
    env = env_factory(seeded=True, now=clock)
    strategies = env.json("GET", "/v1/settings")["picks"]["strategies"]
    res = env.client.patch("/v1/settings", json={"picks": {"strategies": dict.fromkeys(strategies, False)}})
    assert res.status_code == 200, res.text
    clock.forward(minutes=45)
    assert refresh(env) == "FRESH"
    assert awaiting_tips(env) == []
