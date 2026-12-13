"""Closing line value per bet: the shared closing price rule, the per-bet record, the backfill and the
bet DTO. Runs on the DEMO world (fictional clubs, players and bookmakers)."""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, at
from betai.core.decimals import dec
from betai.core.metrics import closing_line_value
from betai.db import models as m
from betai.evaluation.paper import load_paper_dataset
from betai.services import closing as closing_service
from betai.services.closing import (
    backfill_closing_lines,
    closing_snapshot,
    record_closing_line,
    safe_record_closing_line,
)
from betai.services.settlement import settle_paper_bets
from betai.util import new_id, utc

Make = Callable[..., ApiEnv]
MIN = dt.timedelta(minutes=1)


def _settled_bets(env: ApiEnv) -> list[tuple[m.Bet, str, str, dt.datetime]]:
    with env.session() as s:
        rows = s.execute(
            select(m.Bet, m.BetIntent.id, m.Recommendation.market_selection_id, m.Fixture.kickoff_at)
            .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
            .join(m.Recommendation, m.Recommendation.id == m.BetIntent.recommendation_id)
            .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
            .join(m.Settlement, m.Settlement.bet_id == m.Bet.id)
            .order_by(m.Bet.placed_at, m.Bet.id)
        ).all()
    return [(r[0], r[1], r[2], r[3]) for r in rows]


def test_every_settled_demo_bet_has_a_closing_line(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    settled = _settled_bets(env)
    assert settled, "the DEMO seed settles some paper bets"
    with env.session() as s:
        rows = {r.bet_id: r for r in s.scalars(select(m.BetClosingLine)).all()}
    assert set(rows) == {b.id for b, *_ in settled}
    for bet, _intent_id, _sel, kickoff in settled:
        row = rows[bet.id]
        assert row.closing_odds is not None and row.opening_odds is not None
        assert row.closing_captured_at is not None
        assert utc(bet.placed_at) < utc(row.closing_captured_at) <= utc(kickoff)
        assert row.clv == dec(closing_line_value(bet.accepted_odds, row.closing_odds))
        # Both sides of each DEMO market close, so the margin and fair CLV are known; the margin
        # is positive, so fair CLV is always below raw CLV.
        assert row.margin_at_close is not None and row.margin_at_close > 0
        assert row.fair_clv is not None and row.fair_clv < row.clv


def test_the_bet_list_and_detail_carry_the_closing_line(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    bets = env.json("GET", "/v1/bets")["bets"]
    settled = [b for b in bets if b["state"] in ("SETTLED", "VOIDED")]
    assert settled
    for b in bets:
        for key in ("openingOdds", "closingOdds", "clv", "fairClv", "marginAtClose"):
            assert key in b
            assert b[key] is None or isinstance(b[key], str)
        if b["state"] not in ("SETTLED", "VOIDED"):
            assert b["closingOdds"] is None and b["clv"] is None
            assert b["closingLineStatus"] == "PENDING"
        else:
            assert b["closingLineStatus"] == "RECORDED"
    one = settled[0]
    assert one["closingOdds"] is not None
    assert one["clv"] == closing_line_value(one["acceptedOdds"], one["closingOdds"])
    detail = env.json("GET", f"/v1/bets/{one['id']}")
    keys = ("openingOdds", "closingOdds", "clv", "fairClv", "marginAtClose", "closingLineStatus")
    assert {k: detail[k] for k in keys} == {k: one[k] for k in keys}


def _snap(selection_id: str, odds: str, captured_at: dt.datetime, status: str = "OPEN") -> m.OddsSnapshot:
    return m.OddsSnapshot(
        id=new_id(),
        market_selection_id=selection_id,
        odds=Decimal(odds),
        market_status=status,
        captured_at=captured_at,
        data_source="DEMO",
    )


def test_closing_snapshot_takes_the_last_open_price_after_placement_up_to_kickoff(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    bet, _intent_id, selection_id, kickoff = _settled_bets(env)[0]
    with env.session() as s:
        s.add_all(
            [
                _snap(selection_id, "1.30", kickoff - 2 * MIN, "SUSPENDED"),
                _snap(selection_id, "1.20", kickoff + 5 * MIN),
                _snap(selection_id, "1.41", kickoff),
            ]
        )
        s.commit()
        close = closing_snapshot(s, selection_id, bet.placed_at, kickoff)
        assert close is not None
        assert close.odds == Decimal("1.41") and utc(close.captured_at) == utc(kickoff)
        # Nothing after placement: no closing price (bounded by kick-off).
        assert closing_snapshot(s, selection_id, kickoff, kickoff) is None

        s.execute(delete(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet.id))
        row = record_closing_line(s, bet.id)
        s.commit()
        assert row is not None
        assert row.closing_odds == Decimal("1.41")
        assert row.clv == dec(closing_line_value(bet.accepted_odds, "1.41"))
        # A second call returns the same row, it never writes a second one.
        again = record_closing_line(s, bet.id)
        assert again is not None and again.id == row.id


def test_unknown_values_stay_null(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    bet, _intent_id, selection_id, kickoff = _settled_bets(env)[0]
    with env.session() as s:
        # Pretend the bet was placed right at kick-off: no price after it, so nothing is known.
        s.execute(delete(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet.id))
        s.execute(m.Bet.__table__.update().where(m.Bet.id == bet.id).values(placed_at=kickoff))
        row = record_closing_line(s, bet.id)
        assert row is not None
        assert row.opening_odds is not None
        assert (row.closing_odds, row.clv, row.fair_clv, row.margin_at_close) == (None, None, None, None)
        assert record_closing_line(s, "no-such-bet") is None


def test_settlement_backfills_bets_settled_before_the_feature(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    n = len(_settled_bets(env))
    with env.session() as s:
        s.execute(delete(m.BetClosingLine))
        s.commit()
        summary = settle_paper_bets(s, _user_id(s), at(5))
        s.commit()
        assert summary.closing_lines_backfilled == n
        assert s.scalar(select(func.count()).select_from(m.BetClosingLine)) == n
        # Nothing left to do the next time.
        assert backfill_closing_lines(s) == 0


def test_a_failing_closing_line_never_breaks_settlement(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    bet, *_ = _settled_bets(env)[0]

    def boom(_session: object, _bet_id: str) -> None:
        raise RuntimeError("price history unavailable")

    monkeypatch.setattr(closing_service, "record_closing_line", boom)
    with env.session() as s:
        s.execute(delete(m.BetClosingLine))
        s.commit()
        assert safe_record_closing_line(s, bet.id) is False  # logged, not raised
        summary = settle_paper_bets(s, _user_id(s), at(5))
        assert summary.closing_lines_backfilled == 0
        # The session is still usable after the failed savepoints.
        assert s.scalar(select(func.count()).select_from(m.Settlement)) >= 1
        # Each failure leaves a marker row with no numbers, so it is not retried on every run.
        rows = s.scalars(select(m.BetClosingLine)).all()
        assert rows and all(r.failed and r.closing_odds is None and r.clv is None for r in rows)
        assert {r.bet_id for r in rows} == {b.id for b, *_ in _settled_bets(env)}
        assert backfill_closing_lines(s) == 0
        s.commit()
    failed = [b for b in env.json("GET", "/v1/bets")["bets"] if b["state"] in ("SETTLED", "VOIDED")]
    assert failed and all(b["closingLineStatus"] == "FAILED" for b in failed)


def test_fair_clv_needs_sibling_prices_from_the_same_time(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    bet, _intent_id, selection_id, kickoff = _settled_bets(env)[0]
    monkeypatch.setattr(closing_service, "SIBLING_CLOSE_TOLERANCE", dt.timedelta(seconds=1))
    with env.session() as s:
        market_id = s.scalars(
            select(m.MarketSelection.market_id).where(m.MarketSelection.id == selection_id)
        ).one()
        others = s.scalars(
            select(m.MarketSelection.id).where(
                m.MarketSelection.market_id == market_id, m.MarketSelection.id != selection_id
            )
        ).all()
        assert others
        # Only the bet side gets a new last price at kick-off: the other side's close is older.
        s.execute(delete(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet.id))
        s.add(_snap(selection_id, "1.90", kickoff))
        s.flush()
        row = record_closing_line(s, bet.id)
        assert row is not None and row.closing_odds == Decimal("1.90") and row.clv is not None
        assert (row.fair_clv, row.margin_at_close) == (None, None)
        # Once every side has a price from the same moment, the margin and fair CLV are known.
        s.execute(delete(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet.id))
        s.add_all([_snap(sid, "2.00", kickoff) for sid in others])
        s.flush()
        row = record_closing_line(s, bet.id)
        assert row is not None and row.fair_clv is not None and row.margin_at_close is not None


def test_live_and_offline_closing_prices_agree(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        per_bet = {
            intent_id: s.scalars(select(m.BetClosingLine).where(m.BetClosingLine.bet_id == bet.id)).one()
            for bet, intent_id, *_ in _settled_bets(env)
        }
        ds = load_paper_dataset(s, user_id=_user_id(s))
        rec_to_intent: dict[str, str] = {
            rec_id: intent_id
            for rec_id, intent_id in s.execute(
                select(m.BetIntent.recommendation_id, m.BetIntent.id).where(m.BetIntent.id.in_(per_bet))
            ).all()
        }
    bets = [d for d in ds.decisions if d.record.record_id in rec_to_intent]
    assert len(bets) == len(per_bet)
    for d in bets:
        row = per_bet[rec_to_intent[d.record.record_id]]
        assert d.closing_odds == row.closing_odds
        assert row.closing_captured_at is not None
        assert d.closing_captured_at == utc(row.closing_captured_at)

    # The performance page averages the same per-bet closing line value for each strategy.
    with env.session() as s:
        strategies_of = {
            intent_id: [x["key"] for x in strategies]
            for intent_id, strategies in s.execute(
                select(m.BetIntent.id, m.Recommendation.strategies)
                .join(m.Recommendation, m.Recommendation.id == m.BetIntent.recommendation_id)
                .where(m.BetIntent.id.in_(per_bet))
            ).all()
        }
    perf = env.json("GET", "/v1/performance")["strategies"]
    with_clv = [p for p in perf if p["avgClosingLineValue"] is not None]
    assert with_clv
    for p in with_clv:
        clvs = [
            row.clv
            for intent_id, row in per_bet.items()
            if p["strategyKey"] in strategies_of[intent_id] and row.clv is not None
        ]
        assert clvs
        expected = (sum(clvs, Decimal(0)) / len(clvs)).quantize(Decimal("0.0001"))
        assert dec(p["avgClosingLineValue"]) == expected


def _user_id(s: Session) -> str:
    return s.scalars(select(m.BetIntent.user_id).limit(1)).one()
