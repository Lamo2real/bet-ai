"""Benter-style blend of model and market in the engine and at ACCEPT BET (DEMO seed, paper only).

For skills built on our own model the engine checks the blend of the model probability with the
fair market probability against the price, stakes with it and stores it as the decision
probability. ACCEPT BET re-checks value and stake with that same stored number, so the two can
never disagree. Skills that read the prices are not blended again.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from test_execution import intents_for

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.core.blend import DEFAULT_BLEND, blend_two_way
from betai.core.decimals import fmt4
from betai.core.odds import expected_value
from betai.core.strategies import is_market_derived_skill
from betai.db import models as m
from betai.services.engine import EngineOptions, run_engine
from betai.util import new_id

Make = Callable[..., ApiEnv]


def test_model_skill_tips_use_the_blended_probability(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    blended = [r for r in awaiting_tips(env) if not is_market_derived_skill(r.strategies[0].key)]
    assert blended, "the DEMO seed should have model skill tips"
    with env.session() as s:
        for rec in blended:
            assert rec.margin_adjusted_probability is not None
            assert rec.blended_probability is not None
            assert rec.estimated_probability == rec.blended_probability
            assert rec.market_probability == rec.margin_adjusted_probability
            assert rec.blend_version == DEFAULT_BLEND.version
            row = s.get(m.Recommendation, rec.id)
            assert row is not None
            prediction = s.get(m.ModelPrediction, row.model_prediction_id)
            assert prediction is not None
            # The model prediction stays the skill's own estimate; the blend is worked out from it.
            assert Decimal(rec.model_probability) == prediction.probability
            expected = fmt4(blend_two_way(rec.model_probability, rec.market_probability))
            assert rec.blended_probability == expected
            # Expected value is worked out from the blended probability.
            assert Decimal(rec.expected_value) == Decimal(
                expected_value(rec.estimated_probability, rec.quote.odds)
            )
            assert any("We lean on the market because it is usually right" in x for x in rec.reasons)
            run = s.get(m.StrategyRun, row.strategy_run_id)
            assert run is not None
            features = {f["key"]: f["value"] for f in run.features}
            assert features["blend.kind"] == "BLENDED"
            assert features["blend.probability"] == rec.blended_probability


def test_market_derived_tips_are_not_blended_again(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    market = [r for r in awaiting_tips(env) if is_market_derived_skill(r.strategies[0].key)]
    assert market, "the DEMO seed should have odds-comparison or market-lag tips"
    for rec in market:
        assert rec.blended_probability is None and rec.blend_version is None
        # No blend, so no market probability is stored as used by the blend.
        assert rec.market_probability is None
        assert rec.estimated_probability == rec.model_probability


def _suspend_the_other_side(s: Session, now: dt.datetime) -> None:
    """Suspend every UNDER and NO price, so no OVER or YES bet has a complete market to de-vig."""
    rows = s.execute(
        select(m.MarketSelection.id, m.OddsSnapshot.odds)
        .join(m.OddsSnapshot, m.OddsSnapshot.market_selection_id == m.MarketSelection.id)
        .where(m.MarketSelection.selection.in_(("UNDER", "NO")), m.OddsSnapshot.captured_at <= now)
        .order_by(m.MarketSelection.id, m.OddsSnapshot.captured_at)
    ).all()
    latest = {selection_id: odds for selection_id, odds in rows}
    for selection_id, odds in latest.items():
        s.add(
            m.OddsSnapshot(
                id=new_id(),
                market_selection_id=selection_id,
                odds=odds,
                market_status="SUSPENDED",
                captured_at=now,
                data_source="DEMO",
            )
        )
    s.flush()


def test_without_a_fair_market_the_model_probability_is_used(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        _suspend_the_other_side(s, at(4))
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        before = set(s.scalars(select(m.Recommendation.id)).all())
        run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.flush()
        new = [r for r in s.scalars(select(m.Recommendation)).all() if r.id not in before]
        assert new, "without a fair market the old (model only) tips should come back"
        for row in new:
            assert row.blended_probability is None and row.market_probability is None
            assert row.estimated_probability == row.model_probability
            assert any("our model's estimate alone" in x for x in row.reasons) or any(
                "already comes from market prices" in x for x in row.reasons
            )
        s.rollback()


def test_the_database_refuses_a_decision_probability_that_differs_from_the_blend(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = next(r for r in awaiting_tips(env) if r.blended_probability is not None)
    with env.session() as s, pytest.raises(IntegrityError):
        s.execute(
            update(m.Recommendation)
            .where(m.Recommendation.id == rec.id)
            .values(estimated_probability=Decimal(rec.model_probability))
        )
        s.flush()


def test_accept_bet_stakes_with_the_same_stored_probability(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = next(r for r in awaiting_tips(env) if r.blended_probability is not None)
    _, out = accept(env, rec)
    assert out["outcome"] == "SUBMITTED", out
    # Same price, same settings, same stored probability: the stake the user saw is the stake placed.
    assert out["betIntent"]["stake"] == rec.proposed_stake.model_dump(by_alias=True)
    assert len(intents_for(env, rec.id)) == 1


def test_accept_bet_value_check_uses_the_blended_probability(env_factory: Make) -> None:
    """The blend shrinks the lead over the fair price. A minimum lead the model probability would
    clear but the blended probability does not is BLOCKED at ACCEPT BET."""
    env = env_factory(seeded=True)
    rec = next(
        r
        for r in awaiting_tips(env)
        if r.blended_probability is not None
        and Decimal(r.model_probability) - Decimal(r.market_probability or "0")
        > Decimal(r.blended_probability) - Decimal(r.market_probability or "0") + Decimal("0.02")
    )
    fair = Decimal(rec.market_probability or "0")
    blended_lead = Decimal(rec.blended_probability or "0") - fair
    minimum = (blended_lead + Decimal("0.01")).quantize(Decimal("0.01"))
    assert Decimal(rec.model_probability) - fair >= minimum
    res = env.client.patch("/v1/settings", json={"picks": {"minEdgeOverFair": str(minimum)}})
    assert res.status_code == 200, res.text
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED", out
    assert out["code"] == "SMALL_EDGE_OVER_FAIR", out
    assert intents_for(env, rec.id) == []
