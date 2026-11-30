"""Cloudbet through the API and the execution service: read-only account row, LIVE stays locked.

Payloads: DOCS_EXAMPLE balance and SYNTHETIC_FROM_SCHEMA (MockTransport, no network).
"""

from __future__ import annotations

import json
from collections.abc import Callable

import httpx
from sqlalchemy import select

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.adapters import AdapterRegistry, default_adapters
from betai.adapters.cloudbet import (
    CloudbetAdapter,
    CloudbetReadAdapter,
    CloudbetReadClient,
    CloudbetSelection,
    CloudbetTradingClient,
)
from betai.core.schemas import Settings
from betai.db import models as m
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]
KEY = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljLW5vdC1yZWFs"  # synthetic


def read_adapter(requests: list[httpx.Request], key: str | None) -> CloudbetReadAdapter:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, content=json.dumps({"amount": "0.12345678"}))

    client = CloudbetReadClient(lambda: key, transport=httpx.MockTransport(handler))
    return CloudbetReadAdapter(client)


def cloudbet_row(env: ApiEnv) -> dict[str, object]:
    accounts = env.client.get("/v1/accounts").json()["accounts"]
    (row,) = [a for a in accounts if a["provider"] == "Cloudbet"]
    return row  # type: ignore[no-any-return]


def test_the_accounts_row_is_pending_credentials_without_a_key(env_factory: Make) -> None:
    requests: list[httpx.Request] = []
    env = env_factory(seeded=True, adapters=AdapterRegistry(cloudbet_read=read_adapter(requests, None)))
    row = cloudbet_row(env)
    assert row["connection"] == "PENDING_CREDENTIALS" and row["balance"] is None
    caps = {c["capability"]: c["status"] for c in row["capabilities"]}  # type: ignore[attr-defined]
    assert (
        set(caps.values()) == {"PENDING_CREDENTIALS", "NOT_SUPPORTED"}
        and caps["BET_PLACEMENT"] == "NOT_SUPPORTED"
    )
    assert requests == []  # no key, no request


def test_the_default_app_shows_the_row_as_pending_credentials(env_factory: Make) -> None:
    env = env_factory(seeded=True)  # default registry, CLOUDBET_API_KEY removed by tests/api/conftest.py
    assert cloudbet_row(env)["connection"] == "PENDING_CREDENTIALS"
    assert default_adapters().for_read("Cloudbet", "BALANCE") is not None


def test_with_a_key_the_row_shows_the_balance_and_only_reads(env_factory: Make) -> None:
    requests: list[httpx.Request] = []
    env = env_factory(seeded=True, adapters=AdapterRegistry(cloudbet_read=read_adapter(requests, KEY)))
    row = cloudbet_row(env)
    assert row["connection"] == "CONNECTED"
    assert row["balance"] == {"amount": "0.12345678", "currency": "USDT"}
    assert [r.method for r in requests] == ["GET"]
    assert all("/place/" not in r.url.path for r in requests)
    assert KEY not in json.dumps(env.client.get("/v1/accounts").json())


def test_a_failing_provider_shows_error_not_a_crash(env_factory: Make) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, content="x")

    client = CloudbetReadClient(lambda: KEY, transport=httpx.MockTransport(handler))
    env = env_factory(seeded=True, adapters=AdapterRegistry(cloudbet_read=CloudbetReadAdapter(client)))
    assert cloudbet_row(env)["connection"] == "ERROR"


def test_switching_settings_to_live_is_still_rejected_and_cloudbet_is_never_called(env_factory: Make) -> None:
    requests: list[httpx.Request] = []
    env = env_factory(seeded=True, adapters=AdapterRegistry(cloudbet_read=read_adapter(requests, KEY)))
    rec = awaiting_tips(env)[0]
    with env.session() as s:
        wire = get_settings(s, "local-user").model_dump(by_alias=True, mode="json")
        wire["money"]["mode"] = "LIVE"
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()
    for _ in range(2):
        status, out = accept(env, rec)
        assert status == 200 and out["outcome"] == "BLOCKED" and out["code"] == "LIVE_DISABLED"
    assert requests == []
    with env.session() as s:
        assert s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec.id)).all() == []


def test_even_a_full_armed_cloudbet_adapter_in_the_paper_slot_is_blocked(env_factory: Make) -> None:
    """Defence in depth: the execution service requires adapter.mode == the configured mode == PAPER. A LIVE
    adapter (which Cloudbet is) can never be used, even if someone wired it into the registry by mistake."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(500)

    client = CloudbetTradingClient(lambda: KEY, transport=httpx.MockTransport(handler))
    adapter = CloudbetAdapter(
        client,
        lambda intent: CloudbetSelection("1", "soccer.anytime_goalscorer/x"),
        submit_armed=True,
        allowed_currencies=frozenset({"EUR"}),
    )
    assert adapter.mode == "LIVE"
    env = env_factory(seeded=True, adapters=AdapterRegistry(paper=adapter))  # type: ignore[arg-type]
    rec = awaiting_tips(env)[0]
    status, out = accept(env, rec)
    assert status == 200 and out["outcome"] == "BLOCKED" and out["code"] == "LIVE_DISABLED"
    assert seen == []
    with env.session() as s:
        assert s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec.id)).all() == []
