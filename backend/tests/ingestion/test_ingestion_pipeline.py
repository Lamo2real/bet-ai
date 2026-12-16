"""End to end ingestion through the real clients (httpx.MockTransport) into real PostgreSQL."""

from __future__ import annotations

import datetime as dt
import json
import logging
from collections.abc import Callable
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.db.models import DeadLetter, FeedHealth, Provenance
from betai.ingestion.archive import InMemoryRawArchive
from betai.ingestion.handler import handler, run_once
from betai.ingestion.secret_providers import EnvSecretProvider
from support.http import Recorder, json_response
from support.providers import NOW, load

SM_TOKEN = "sm_SECRET_TOKEN_123"
ODDS_KEY = "odds_SECRET_KEY_456"
ENV = {"ODDS_API_SPORT_KEYS": "soccer_epl", "ODDS_API_CREDIT_RESERVE": "0"}
SECRETS = EnvSecretProvider({"SPORTMONKS_API_TOKEN": SM_TOKEN, "ODDS_API_KEY": ODDS_KEY})
CREDITS = {"x-requests-remaining": "480", "x-requests-used": "20", "x-requests-last": "3"}


def router(fail_odds: bool = False) -> Recorder:
    def answer(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.startswith("/v3/football/fixtures/between"):
            page = "page2" if "cursor" in request.url.params else "page1"
            return json_response(load(f"sportmonks_fixtures_{page}.json"))
        if path == "/v3/football/fixtures/1001":
            return json_response(load("sportmonks_fixture_bundle.json"))
        if path.startswith("/v4/") and fail_odds:
            return json_response({"message": f"boom {ODDS_KEY}"}, 503)
        if path == "/v4/sports/soccer_epl/events":
            return json_response(load("odds_events.json"), headers=CREDITS)
        if path == "/v4/sports/soccer_epl/events/ev1/odds":
            return json_response(load("odds_event_props.json"), headers=CREDITS)
        return json_response({"message": f"unexpected {path}"}, 404)

    return Recorder(answer)


def at(hour: int, minute: int = 0) -> Callable[[], dt.datetime]:
    return lambda: NOW.replace(hour=hour, minute=minute)


NOON = at(12)


def run(
    session: Session, rec: Recorder, now: Callable[[], dt.datetime] = NOON, archive: Any = None
) -> dict[str, Any]:
    return run_once(
        session, ENV, SECRETS, archive=archive or InMemoryRawArchive(), transport=rec.transport, now=now
    )


def count(session: Session, model: Any) -> int:
    return int(session.scalar(select(func.count()).select_from(model)) or 0)


def test_full_cycle_persists_everything(session: Session) -> None:
    archive = InMemoryRawArchive()
    before_snap = count(session, m.OddsSnapshot)
    report = run(session, router(), archive=archive)
    assert report["errors"] == {}
    assert report["fixtures_new"] == 2
    assert report["lineups_written"] == 2
    assert report["events_seen"] == 2 and report["events_unmatched"] == 1
    assert report["snapshots_written"] == 4 and report["snapshots_stale"] == 0
    assert count(session, m.OddsSnapshot) - before_snap == 4

    fixture = session.scalar(
        select(m.Fixture).where(m.Fixture.kickoff_at == dt.datetime(2026, 11, 30, 15, tzinfo=dt.UTC))
    )
    assert fixture is not None and fixture.data_source == "LIVE" and fixture.status == "SCHEDULED"
    lineup = session.scalar(
        select(m.Lineup).where(m.Lineup.fixture_id == fixture.id, m.Lineup.formation == "4-4-2")
    )
    assert lineup is not None and lineup.status == "CONFIRMED"
    starters = session.scalars(
        select(m.LineupPlayer).where(m.LineupPlayer.lineup_id == lineup.id, m.LineupPlayer.is_starter)
    ).all()
    assert {p.position for p in starters} == {"GK", "CB", "CM", "ST"}
    # position without a detailed id was stored but flagged
    assert any(
        p.certainty == "INFERRED"
        for p in session.scalars(select(m.LineupPlayer).where(m.LineupPlayer.lineup_id == lineup.id))
    )

    # odds: market identity, settlement rules honestly undocumented, decimal odds
    over = session.execute(
        select(m.OddsSnapshot, m.Market, m.MarketSelection)
        .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .where(m.Market.market_type == "PLAYER_SHOTS_ON_TARGET", m.MarketSelection.selection == "OVER")
    ).one()
    snap, market, _ = over
    assert snap.odds == Decimal("1.85") and market.line == Decimal("0.50")
    assert market.settlement_rules == "UNDOCUMENTED by the-odds-api"
    prov = session.scalar(select(Provenance).where(Provenance.internal_id == snap.id))
    assert prov is not None
    assert prov.provider_timestamp == dt.datetime(2026, 11, 30, 11, 59, 30, tzinfo=dt.UTC)
    assert prov.captured_at == NOW and prov.latency_ms == 30_000 and prov.is_stale is False

    # dead letters: unknown fixture participants, bad event, two bad outcomes
    letters = session.scalars(select(DeadLetter)).all()
    assert report["dead_letters"] == 4
    assert {(d.provider_key, d.entity) for d in letters} >= {
        ("sportmonks", "fixture"),
        ("the-odds-api", "event"),
        ("the-odds-api", "outcome"),
    }
    one = next(d for d in letters if d.entity == "fixture")
    assert one.raw_ref is not None and one.raw_ref.startswith("memory://dead-letters/sportmonks/fixture/")
    stored = archive.objects[one.raw_ref.removeprefix("memory://")]
    assert json.loads(stored)["id"] == 1004


def test_reingestion_is_idempotent(session: Session) -> None:
    run(session, router())
    snapshots = count(session, m.OddsSnapshot)
    markets = count(session, m.Market)
    provenance = count(session, Provenance)
    mappings = count(session, m.ProviderIdentifierMapping)
    letters = count(session, DeadLetter)
    second = run(session, router())
    assert second["snapshots_written"] == 0 and second["snapshots_duplicate"] == 4
    assert second["fixtures_new"] == 0 and second["fixtures_unchanged"] == 2
    assert second["lineups_written"] == 0 and second["lineups_unchanged"] == 2
    assert second["dead_letters"] == 0
    assert count(session, m.OddsSnapshot) == snapshots
    assert count(session, m.Market) == markets
    assert count(session, Provenance) == provenance
    assert count(session, m.ProviderIdentifierMapping) == mappings
    assert count(session, DeadLetter) == letters


def test_changed_price_adds_a_new_immutable_snapshot(session: Session) -> None:
    run(session, router())
    props = load("odds_event_props.json")
    props["bookmakers"][0]["markets"][0]["outcomes"][0]["price"] = 1.8
    props["bookmakers"][0]["markets"][0]["last_update"] = "2026-11-30T12:01:00Z"
    rec = router()
    base = rec.answer

    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/events/ev1/odds"):
            return json_response(props, headers=CREDITS)
        return base(request)

    rec.answer = answer
    report = run(session, rec, at(12, 2))
    # the Over price changed, the Under price was re-stamped by the provider: both are new observations
    assert report["snapshots_written"] == 2 and report["snapshots_duplicate"] == 2
    prices = session.scalars(
        select(m.OddsSnapshot.odds)
        .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .where(m.Market.market_type == "PLAYER_SHOTS_ON_TARGET", m.MarketSelection.selection == "OVER")
        .order_by(m.OddsSnapshot.captured_at)
    ).all()
    assert prices == [Decimal("1.85"), Decimal("1.8")]  # history kept, nothing updated


def test_late_capture_marks_snapshots_stale(session: Session) -> None:
    report = run(session, router(), at(12, 10))  # prices are 10 minutes old, kickoff within 3 hours
    assert report["snapshots_written"] == 4 and report["snapshots_stale"] == 4
    stale = session.scalars(select(Provenance).where(Provenance.entity_type == "odds_snapshot")).all()
    assert all(p.is_stale for p in stale)
    assert {p.latency_ms for p in stale} >= {630_000}


def test_feed_health_success_then_staleness(session: Session) -> None:
    run(session, router())
    rows = {r.feed_key: r for r in session.scalars(select(FeedHealth))}
    assert set(rows) >= {"sportmonks.fixtures", "sportmonks.lineups", "the-odds-api.odds"}
    odds = rows["the-odds-api.odds"]
    assert odds.last_success_at == NOW and odds.last_error_at is None and odds.freshness_status == "FRESH"
    assert odds.records_last_success == 4
    from betai.ingestion.service import IngestionService

    later = NOW.replace(hour=14, minute=30)  # 30 minutes before kickoff, nothing fetched since noon
    service = IngestionService(session, InMemoryRawArchive(), now=lambda: later)
    statuses = service.evaluate_freshness()
    assert statuses["the-odds-api.odds"] == "STALE" and statuses["sportmonks.lineups"] == "STALE"
    assert statuses["sportmonks.fixtures"] == "FRESH"  # fixtures tolerate 24 hours
    assert session.get(FeedHealth, "the-odds-api.odds").stale_after_seconds == 300  # type: ignore[union-attr]
    assert session.get(FeedHealth, "sportmonks.lineups").stale_after_seconds == 900  # type: ignore[union-attr]


def test_one_failing_feed_does_not_stop_the_others_and_never_leaks_the_key(
    session: Session, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        report = run(session, router(fail_odds=True))
    assert "the-odds-api.odds" in report["errors"]
    assert report["fixtures_new"] == 2 and report["lineups_written"] == 2
    row = session.get(FeedHealth, "the-odds-api.odds")
    assert row is not None and row.last_error_at is not None and row.last_success_at is None
    assert row.freshness_status == "NEVER"
    assert ODDS_KEY not in (row.last_error or "") and ODDS_KEY not in json.dumps(report, default=str)
    assert ODDS_KEY not in caplog.text and SM_TOKEN not in caplog.text


def test_missing_tokens_skip_providers(session: Session) -> None:
    report = run_once(session, {}, EnvSecretProvider({}), now=at(12), transport=router().transport)
    assert report["providers_skipped"] == [
        "sportmonks (no SPORTMONKS_API_TOKEN)",
        "the-odds-api (no ODDS_API_KEY)",
    ]
    assert report["fixtures_new"] == 0


def test_lambda_handler_with_injected_secrets_and_session(session: Session) -> None:
    from contextlib import contextmanager

    @contextmanager
    def scope() -> Any:
        yield session

    out = handler({}, None, secrets=EnvSecretProvider({}), session_scope=scope, env={})
    assert out["statusCode"] == 200
    assert out["body"]["providers_skipped"]
    assert SM_TOKEN not in json.dumps(out)


def test_cli_requires_once() -> None:
    from betai.ingestion.__main__ import main

    with pytest.raises(SystemExit) as exc:
        main(["run"])
    assert exc.value.code == 2
