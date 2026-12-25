"""GET /v1/performance evidence fields: ranges, bets needed, the CLV verdict and the overall summary.
Runs on the DEMO world (fictional clubs, players and bookmakers)."""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import delete, select

from apihelpers import ApiEnv
from betai.api.contracts import PerformanceResponse
from betai.core.evidence import MIN_CLV_SAMPLE, MIN_SETTLED_SAMPLE, VERDICT_MIN_BETS
from betai.db import models as m

Make = Callable[..., ApiEnv]


def _perf(env: ApiEnv) -> PerformanceResponse:
    return PerformanceResponse.model_validate(env.client.get("/v1/performance").json())


def test_every_strategy_carries_the_evidence_fields(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    perf = _perf(env)
    dta = next(s for s in perf.strategies if s.strategy_key == "defender-to-attacker")
    assert dta.settled > 0
    assert dta.sample_size_warning is (dta.settled < MIN_SETTLED_SAMPLE)
    assert dta.clv_sample_warning is (dta.clv_count < MIN_CLV_SAMPLE)
    assert dta.fair_clv_sample_warning is (dta.fair_clv_count < MIN_CLV_SAMPLE)
    # Every DEMO bet has a stored closing line with fair CLV, so the counts line up.
    assert dta.clv_count == dta.settled and dta.fair_clv_count == dta.settled
    assert dta.fair_clv is not None and dta.avg_closing_line_value is not None
    assert Decimal(dta.fair_clv) < Decimal(dta.avg_closing_line_value)
    assert dta.avg_margin_at_close is not None and Decimal(dta.avg_margin_at_close) > 0
    if dta.fair_clv_sample_warning:
        assert dta.beats_margin is None
    else:
        assert dta.beats_margin is (Decimal(dta.fair_clv) > 0)
    assert dta.win_rate_interval is not None
    assert Decimal(dta.win_rate_interval.lower) <= Decimal(dta.win_rate_interval.upper)
    assert dta.avg_odds is not None and Decimal(dta.avg_odds) > 1
    assert dta.bets_needed is not None and dta.bets_needed > dta.settled
    assert dta.progress is not None and Decimal(0) < Decimal(dta.progress) < 1
    assert dta.log_loss is not None
    # The DEMO world is far below 500 bets: the verdict waits, in plain words.
    assert dta.verdict.code == "TOO_EARLY" and dta.verdict.min_bets == VERDICT_MIN_BETS
    assert dta.verdict.reason.startswith("Too early to tell")
    if dta.settled >= 2:
        assert dta.clv_interval is not None and dta.roi_interval is not None


def test_overall_counts_each_bet_once(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    perf = _perf(env)
    with env.session() as s:
        settled = s.scalars(
            select(m.Settlement.id)
            .join(m.Bet, m.Bet.id == m.Settlement.bet_id)
            .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
            .where(m.BetIntent.mode == "PAPER", m.Settlement.result != "VOID")
        ).all()
    assert perf.overall.settled == len(settled) > 0
    assert perf.overall.settled <= sum(s.settled for s in perf.strategies)
    assert perf.overall.verdict.code == "TOO_EARLY"
    assert perf.overall.bets_needed_basis in ("MEASURED_CLV", "PLANNING_EDGE")


def test_the_answer_is_the_same_every_time(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    assert env.client.get("/v1/performance").json() == env.client.get("/v1/performance").json()


def test_bets_without_a_stored_closing_line_fall_back_to_raw_clv(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    before = _perf(env).overall
    with env.session() as s:
        s.execute(delete(m.BetClosingLine))
        s.commit()
    after = _perf(env).overall
    assert after.clv_count == before.clv_count
    assert after.avg_closing_line_value == before.avg_closing_line_value
    assert after.fair_clv is None and after.fair_clv_count == 0 and after.beats_margin is None
    assert after.verdict.basis == "CLV"


def test_a_pick_not_taken_counts_once_however_often_it_was_offered(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        used = set(s.scalars(select(m.BetIntent.recommendation_id)))
        recs = s.scalars(select(m.Recommendation).order_by(m.Recommendation.id)).all()
        taken = {r.market_selection_id for r in recs if r.id in used}
        base = next(r for r in recs if r.market_selection_id not in taken)
        columns = {c.key: getattr(base, c.key) for c in m.Recommendation.__table__.columns}
        keys = [x["key"] for x in base.strategies]
        # Every other tip for this selection is set aside, so only the rows below describe it.
        same = [r for r in recs if r.market_selection_id == base.market_selection_id]
        for r in same:
            r.status = "INVALIDATED"
        s.commit()
    before = _perf(env)

    def count(perf: PerformanceResponse) -> dict[str, int]:
        return {x.strategy_key: x.not_taken for x in perf.strategies if x.strategy_key in keys}

    def offer(row_id: str, status: str, strategies: list[str]) -> None:
        with env.session() as s:
            entries = [{**base.strategies[0], "key": k} for k in strategies]
            s.add(m.Recommendation(**{**columns, "id": row_id, "status": status, "strategies": entries}))
            s.commit()

    # Offered again and again, under two strategies: one pick not taken in each, one in the total.
    for n in range(3):
        offer(f"again-{n}", "REJECTED" if n else "EXPIRED", [keys[0], "second-demo-strategy"])
    after = _perf(env)
    assert after.not_taken == before.not_taken + 1
    mine = {x.strategy_key: x for x in after.strategies}
    assert mine[keys[0]].not_taken == count(before)[keys[0]] + 1
    assert mine["second-demo-strategy"].not_taken == 1
    assert mine["second-demo-strategy"].not_taken <= mine["second-demo-strategy"].recommendations

    # Accepted in the end: no longer "not taken".
    offer("taken", "ACCEPTED", [keys[0]])
    assert _perf(env).not_taken == before.not_taken


def test_a_selection_with_an_open_tip_is_not_counted_as_not_taken(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        used = set(s.scalars(select(m.BetIntent.recommendation_id)))
        recs = s.scalars(select(m.Recommendation).order_by(m.Recommendation.id)).all()
        taken = {r.market_selection_id for r in recs if r.id in used}
        base = next(r for r in recs if r.market_selection_id not in taken)
        for r in recs:
            if r.market_selection_id == base.market_selection_id:
                r.status = "INVALIDATED"
        base.status = "REJECTED"
        columns = {c.key: getattr(base, c.key) for c in m.Recommendation.__table__.columns}
        s.commit()
    skipped = _perf(env).not_taken
    with env.session() as s:
        row = {**columns, "id": "open-again", "status": "AWAITING_USER"}
        row["expires_at"] = dt.datetime(2100, 1, 1, tzinfo=dt.UTC)
        s.add(m.Recommendation(**row))
        s.commit()
    assert _perf(env).not_taken == skipped - 1


def test_a_bet_still_being_sent_is_not_counted_as_not_taken(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        used = set(s.scalars(select(m.BetIntent.recommendation_id)))
        recs = s.scalars(select(m.Recommendation).order_by(m.Recommendation.id)).all()
        taken = {r.market_selection_id for r in recs if r.id in used}
        base = next(r for r in recs if r.market_selection_id not in taken)
        for r in recs:
            if r.market_selection_id == base.market_selection_id:
                r.status = "INVALIDATED"
        base.status = "EXPIRED"
        base_id = base.id
        other = s.scalars(select(m.BetIntent).order_by(m.BetIntent.id)).first()
        assert other is not None
        columns = {c.key: getattr(other, c.key) for c in m.BetIntent.__table__.columns}
        s.commit()
    left_alone = _perf(env).not_taken
    with env.session() as s:
        row = {**columns, "id": "in-flight", "idempotency_key": "in-flight-key"}
        s.add(m.BetIntent(**{**row, "recommendation_id": base_id, "state": "REVALIDATING"}))
        s.commit()
    assert _perf(env).not_taken == left_alone - 1
    # The bet failed after all: nothing was placed, so the pick ran out of time.
    with env.session() as s:
        intent = s.get(m.BetIntent, "in-flight")
        assert intent is not None
        intent.state = "FAILED"
        s.commit()
    assert _perf(env).not_taken == left_alone


def test_a_withdrawn_tip_does_not_count_for_its_strategy(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        used = set(s.scalars(select(m.BetIntent.recommendation_id)))
        recs = s.scalars(select(m.Recommendation).order_by(m.Recommendation.id)).all()
        taken = {r.market_selection_id for r in recs if r.id in used}
        base = next(r for r in recs if r.market_selection_id not in taken)
        for r in recs:
            if r.market_selection_id == base.market_selection_id:
                r.status = "INVALIDATED"
        base.status = "REJECTED"
        columns = {c.key: getattr(base, c.key) for c in m.Recommendation.__table__.columns}
        entries = [{**base.strategies[0], "key": "withdrawn-demo-strategy"}]
        columns |= {"id": "withdrawn", "status": "INVALIDATED", "strategies": entries}
        s.add(m.Recommendation(**columns))
        s.commit()
    mine = {x.strategy_key: x for x in _perf(env).strategies}
    assert mine["withdrawn-demo-strategy"].not_taken == 0
