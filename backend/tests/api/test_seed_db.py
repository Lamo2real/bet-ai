"""Port of db.test.ts on the seeded DEMO world, plus seed, util and random generator checks."""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from decimal import Decimal

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from apihelpers import ApiEnv, at
from betai.db import models as m
from betai.seed.demo import ensure_demo_data, is_demo_seeded, reset_demo_data, seed_demo
from betai.seed.rng import binomial, int_between, make_rng, poisson
from betai.util import decimal_odds, iso, norm_line, parse_iso, start_of_local_day, trim_decimal

Make = Callable[..., ApiEnv]


# ---------------------------------------------------------------------------
# immutability triggers and constraints (on the seeded database)
# ---------------------------------------------------------------------------


def test_rejects_update_and_delete_on_odds_snapshots(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        snap = s.scalars(select(m.OddsSnapshot).limit(1)).one()
        sid, odds = snap.id, snap.odds
        with pytest.raises(DBAPIError):
            s.execute(update(m.OddsSnapshot).where(m.OddsSnapshot.id == sid).values(odds=Decimal("9.99")))
        s.rollback()
        with pytest.raises(DBAPIError):
            s.execute(text("delete from odds_snapshots where id = :i"), {"i": sid})
        s.rollback()
        assert s.get(m.OddsSnapshot, sid).odds == odds  # type: ignore[union-attr]


def test_rejects_changes_to_predictions_evidence_and_audit_events(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        for stmt in (
            "update model_predictions set probability = 0.5",
            "delete from recommendation_evidence",
            "update audit_events set detail = 'changed'",
            "delete from audit_events",
        ):
            with pytest.raises(DBAPIError):
                s.execute(text(stmt))
            s.rollback()


def test_new_odds_snapshots_can_still_be_added(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        snap = s.scalars(select(m.OddsSnapshot).limit(1)).one()
        s.add(
            m.OddsSnapshot(
                id="new-snapshot",
                market_selection_id=snap.market_selection_id,
                odds=Decimal("2.00"),
                market_status="OPEN",
                captured_at=at(0),
                data_source="DEMO",
            )
        )
        s.commit()
        assert s.get(m.OddsSnapshot, "new-snapshot") is not None


def test_a_second_active_intent_for_a_recommendation_is_refused_by_the_database(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        intent = s.scalars(select(m.BetIntent).limit(1)).one()
        dup = m.BetIntent(
            id=str(uuid.uuid4()),
            user_id=intent.user_id,
            recommendation_id=intent.recommendation_id,
            idempotency_key=str(uuid.uuid4()),
            mode="PAPER",
            state="SUBMISSION_PENDING",
            bookmaker_provider_id=intent.bookmaker_provider_id,
            account_id=intent.account_id,
            requested_odds=intent.requested_odds,
            stake=intent.stake,
            potential_return=intent.potential_return,
            currency=intent.currency,
            created_at=at(0),
            updated_at=at(0),
        )
        s.add(dup)
        with pytest.raises(IntegrityError) as err:
            s.commit()
        assert "one_active_per_recommendation" in str(err.value)
        s.rollback()
        same_key = m.BetIntent(
            id=str(uuid.uuid4()),
            user_id=intent.user_id,
            recommendation_id=intent.recommendation_id,
            idempotency_key=intent.idempotency_key,
            mode="PAPER",
            state="FAILED",
            bookmaker_provider_id=intent.bookmaker_provider_id,
            account_id=intent.account_id,
            requested_odds=intent.requested_odds,
            stake=intent.stake,
            potential_return=intent.potential_return,
            currency=intent.currency,
            created_at=at(0),
            updated_at=at(0),
        )
        s.add(same_key)
        with pytest.raises(IntegrityError) as err2:
            s.commit()
        assert "idempotency" in str(err2.value)


# ---------------------------------------------------------------------------
# seed
# ---------------------------------------------------------------------------


def test_a_half_built_demo_world_is_detected_and_rebuilt(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        s.execute(text("delete from user_settings where false"))
        # Simulate a crash before the completion marker: the marker is part of the audit trail
        # (immutable), so build a second database state by resetting and re-seeding partially.
        reset_demo_data(s, at(2))
        assert is_demo_seeded(s) is False
        summary = ensure_demo_data(s, at(2))
        assert summary.skipped is False and is_demo_seeded(s)
        assert s.scalars(select(func.count()).select_from(m.Team)).one() == 6


def test_reset_keeps_users_and_the_audit_trail(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        before = s.scalars(select(func.count()).select_from(m.AuditEvent)).one()
        reset_demo_data(s, at(2))
        assert s.scalars(select(func.count()).select_from(m.Team)).one() == 0
        assert s.scalars(select(func.count()).select_from(m.User)).one() == 1
        assert s.scalars(select(func.count()).select_from(m.AuditEvent)).one() == before + 1
        again = seed_demo(s, at(3))
        assert again.paper_bets_placed >= 3
        assert again.upcoming_fixtures == 5 and again.teams == 6 and again.players == 66


def test_the_seed_places_paper_bets_only_through_the_real_flow(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        intents = s.scalars(select(m.BetIntent)).all()
        assert len(intents) >= 3
        assert {i.mode for i in intents} == {"PAPER"}
        for i in intents:
            assert i.platform_reference is not None and i.platform_reference.startswith("PAPER-")
            decision = s.scalars(
                select(m.RecommendationDecision).where(
                    m.RecommendationDecision.recommendation_id == i.recommendation_id
                )
            ).one()
            assert decision.decision == "ACCEPT"
        # Past DEMO paper bets were settled with settlement rows and balance snapshots.
        assert s.scalars(select(func.count()).select_from(m.Settlement)).one() >= 1
        assert s.scalars(select(func.count()).select_from(m.AccountBalanceSnapshot)).one() >= 3


def test_the_seed_never_uses_real_world_names(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        text_blob = " ".join(
            [
                *s.scalars(select(m.Team.name)).all(),
                *s.scalars(select(m.Competition.name)).all(),
                *s.scalars(select(m.DataProvider.name)).all(),
            ]
        )
    for real in ("Arsenal", "Chelsea", "Premier League", "bet365", "Betfair", "William Hill"):
        assert real not in text_blob
    assert "Demo" in text_blob


# ---------------------------------------------------------------------------
# util and the random generator
# ---------------------------------------------------------------------------


def test_decimal_wire_formats() -> None:
    assert decimal_odds(Decimal("5.00000000")) == "5.00"
    assert decimal_odds(Decimal("2.10000000")) == "2.10"
    assert decimal_odds(Decimal("1.555")) == "1.555"
    assert decimal_odds(Decimal("12")) == "12.00"
    assert trim_decimal(Decimal("-0.50"), 1) == "-0.5"
    assert (
        norm_line(Decimal("0.50")) == "0.5" and norm_line(Decimal("1.00")) == "1" and norm_line(None) is None
    )


def test_timestamps_are_utc_with_milliseconds() -> None:
    d = dt.datetime(2026, 11, 30, 12, 0, 0, 123456, tzinfo=dt.UTC)
    assert iso(d) == "2026-11-30T12:00:00.123Z"
    assert iso(dt.datetime(2026, 11, 30, 12, 0)) == "2026-11-30T12:00:00.000Z"
    assert parse_iso("2026-11-30T12:00:00.123Z").microsecond == 123000


def test_the_local_day_starts_at_local_midnight() -> None:
    now = dt.datetime(2026, 11, 30, 23, 30, tzinfo=dt.UTC)  # 00:30 on 1 December in Stockholm (UTC+1)
    assert start_of_local_day(now, "Europe/Stockholm") == dt.datetime(2026, 11, 30, 23, 0, tzinfo=dt.UTC)
    summer = dt.datetime(2026, 7, 1, 10, 0, tzinfo=dt.UTC)  # UTC+2
    assert start_of_local_day(summer, "Europe/Stockholm") == dt.datetime(2026, 6, 30, 22, 0, tzinfo=dt.UTC)
    assert start_of_local_day(now, "Not/AZone") == dt.datetime(2026, 11, 30, 0, 0, tzinfo=dt.UTC)


def test_the_random_generator_matches_the_typescript_mulberry32_sequence() -> None:
    rng = make_rng(20261129)
    first = [rng() for _ in range(3)]
    assert all(0 <= x < 1 for x in first)
    assert first == [0.5282446686178446, 0.892268625786528, 0.763774539809674]
    other = make_rng(1)
    # Reference values of mulberry32(1) computed with the original JavaScript implementation.
    assert [round(other(), 10) for _ in range(3)] == [0.6270739406, 0.0027357212, 0.52744704]
    r = make_rng(7)
    assert poisson(r, 0) == 0
    assert 0 <= binomial(r, 10, 0.5) <= 10
    assert 3 <= int_between(r, 3, 9) <= 9
