"""GET /v1/performance evidence fields: ranges, bets needed, the CLV verdict and the overall summary.
Runs on the DEMO world (fictional clubs, players and bookmakers)."""

from __future__ import annotations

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
