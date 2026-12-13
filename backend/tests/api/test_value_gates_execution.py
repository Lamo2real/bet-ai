"""Value gates in the engine and at ACCEPT BET (DEMO seed, paper mode only).

The engine checks the skill's EV floor, the odds bands, the odds cap and the lead over the fair
price when it makes a tip. ACCEPT BET re-checks the same gates with the current settings and the
accepted price, so a tip that no longer clears them is BLOCKED and nothing is submitted.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from decimal import ROUND_CEILING, Decimal
from typing import Any

import pytest
from sqlalchemy import select
from test_execution import MovedOdds, _with_odds, intents_for

from apihelpers import SEED_NOW, ApiEnv, accept, at, awaiting_tips
from betai.core import value_gates
from betai.core.strategies import DEFENDER_TO_ATTACKER, StrategySkill
from betai.core.strategies.registry import get_strategy_skill
from betai.db import models as m
from betai.services import engine
from betai.services.engine import EngineOptions, run_engine
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]

MODEL_DERIVED = {
    "defender-to-attacker",
    "position-mismatch",
    "advanced-full-back",
    "expected-minutes-mismatch",
    "formation-change",
    "penalty-responsibility",
    "set-piece-responsibility",
    "opponent-weakness",
    "substitution-tactical-change",
}


def _patch(env: ApiEnv, picks: dict[str, Any]) -> None:
    res = env.client.patch("/v1/settings", json={"picks": picks})
    assert res.status_code == 200, res.text


def _blocked(out: dict[str, Any], code: str) -> None:
    assert out["outcome"] == "BLOCKED", out
    assert out["code"] == code, out
    for bad in ("—", "–", " -- "):
        assert bad not in out["reason"]


def test_accept_blocks_odds_above_the_cap(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = next(r for r in awaiting_tips(env) if Decimal(r.quote.odds) > 2)
    _patch(env, {"maxOdds": "2.00"})
    _, out = accept(env, rec)
    _blocked(out, "ODDS_TOO_LONG")
    assert "longer than your limit of 2.00" in out["reason"]
    assert intents_for(env, rec.id) == []


def test_accept_blocks_a_small_lead_over_the_fair_price(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = next(r for r in awaiting_tips(env) if r.margin_adjusted_probability is not None)
    _patch(env, {"minEdgeOverFair": "0.5"})
    _, out = accept(env, rec)
    _blocked(out, "SMALL_EDGE_OVER_FAIR")
    assert intents_for(env, rec.id) == []


def test_accept_blocks_long_odds_that_now_need_more_value(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = next(
        r
        for r in awaiting_tips(env)
        if Decimal(r.quote.odds) > 6 and Decimal(r.expected_value) < Decimal("0.5")
    )
    _patch(env, {"oddsBands": {"longMultiplier": "10"}})
    _, out = accept(env, rec)
    _blocked(out, "LOW_VALUE_FOR_ODDS")
    assert "10 times" in out["reason"]
    assert intents_for(env, rec.id) == []


def test_accept_uses_the_floor_of_the_tips_skill(env_factory: Make) -> None:
    """A small price drop (inside the tolerance) leaves a model skill's tip under its 5% floor."""
    env = env_factory(seeded=True)
    _patch(env, {"minExpectedValue": "0.01", "maxOddsMovement": "0.10"})
    for rec in awaiting_tips(env):
        if rec.strategies[0].key not in MODEL_DERIVED or Decimal(rec.quote.odds) > 3:
            continue
        p = Decimal(rec.estimated_probability)
        # Odds that give about +3% expected value: above the 1% setting, under the 5% floor.
        lower = (Decimal("1.03") / p).quantize(Decimal("0.01"), rounding=ROUND_CEILING)
        old = Decimal(rec.quote.odds)
        if lower < old and (old - lower) / old <= Decimal("0.10") and p * lower - 1 < Decimal("0.05"):
            break
    else:
        pytest.fail("the DEMO seed should have a model skill tip for this test")
    _with_odds(env, MovedOdds(str(lower)))
    _, out = accept(env, rec, odds=str(lower))
    _blocked(out, "LOW_VALUE_FOR_STRATEGY")
    assert "own model of the player, not from the prices" in out["reason"]
    assert intents_for(env, rec.id) == []


def test_a_better_price_across_a_band_edge_is_still_accepted(env_factory: Make) -> None:
    """The tip's price sits at the top of the short band and the price rises into the mid band."""
    env = env_factory(seeded=True)
    rec = next(r for r in awaiting_tips(env) if Decimal(r.quote.odds) < 5)
    # The tip's odds become the short band's top; the mid band asks for 10 times the minimum.
    _patch(env, {"oddsBands": {"shortUpTo": rec.quote.odds, "midUpTo": "50.00", "midMultiplier": "10"}})
    better = str(Decimal(rec.quote.odds) + Decimal("0.05"))
    _with_odds(env, MovedOdds(better))
    _, out = accept(env, rec)
    assert out["outcome"] == "SUBMITTED", out
    assert out["betIntent"]["acceptedOdds"] == better


def test_accept_still_works_with_the_default_gates(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["outcome"] == "SUBMITTED"


def _run_engine(env: ApiEnv, monkeypatch: pytest.MonkeyPatch, skill: StrategySkill) -> list[m.StrategyRun]:
    monkeypatch.setattr(engine, "get_strategy_skill", lambda key: skill if key == skill.key else None)
    monkeypatch.setattr(
        value_gates, "get_strategy_skill", lambda key: skill if key == skill.key else get_strategy_skill(key)
    )
    with env.session() as s:
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        settings = get_settings(s, user_id)
        settings.picks.strategies[skill.key] = True
        save_settings(s, user_id, settings, SEED_NOW)
        s.commit()
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        before = set(s.scalars(select(m.StrategyRun.id)).all())
        run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.flush()
        runs = [r for r in s.scalars(select(m.StrategyRun)).all() if r.id not in before]
        s.expunge_all()
        s.rollback()
    return runs


def test_engine_applies_the_skill_floor(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    normal = _run_engine(env_factory(seeded=True), monkeypatch, DEFENDER_TO_ATTACKER)
    assert any(r.outcome == "RECOMMENDED" for r in normal), "the DEMO seed should give a recommendation"

    strict = replace(DEFENDER_TO_ATTACKER, min_expected_value_floor="0.99")
    runs = _run_engine(env_factory(seeded=True), monkeypatch, strict)
    assert not any(r.outcome == "RECOMMENDED" for r in runs)
    floored = [r for r in runs if r.outcome == "NO_BET" and any("own model" in x for x in r.reasons)]
    assert floored
