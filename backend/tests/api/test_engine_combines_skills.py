"""The engine keeps one estimate per bet across skills and one per-player cap.

Two stand-in skills reuse the defender-to-attacker logic on the DEMO seed, so both
estimate the same bets for the same starters. The kept estimate is the most specific
skill's (SPECIFICITY_ORDER); the other skill's evidence and features join it.
All data is fictional DEMO data.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from dataclasses import replace
from decimal import Decimal

import pytest
from sqlalchemy import select

from apihelpers import SEED_NOW, ApiEnv, at
from betai.core.decimals import fmt4
from betai.core.strategies import (
    DEFENDER_TO_ATTACKER,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    StrategySkill,
)
from betai.db import models as m
from betai.services import engine
from betai.services.engine import (
    MAX_RECS_PER_PLAYER,
    SAME_BET_REASON,
    SIGNAL_WITHOUT_ESTIMATE_REASON,
    EngineOptions,
    run_engine,
)
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]
TWIN_KEY = "position-mismatch"


def _twin(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    """Same bets as defender-to-attacker, with a slightly higher probability."""
    r = DEFENDER_TO_ATTACKER.evaluate(inp)
    if isinstance(r, StrategyAbstain):
        return r
    bumped = [
        e.model_copy(
            update={"probability": fmt4(min(Decimal(e.probability) + Decimal("0.02"), Decimal("0.99")))}
        )
        for e in r.estimates
    ]
    return r.model_copy(update={"estimates": bumped})


def _no_estimate(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    r = DEFENDER_TO_ATTACKER.evaluate(inp)
    if isinstance(r, StrategyAbstain):
        return r
    return r.model_copy(update={"estimates": []})


def _run(
    env: ApiEnv, monkeypatch: pytest.MonkeyPatch, skills: dict[str, StrategySkill]
) -> list[m.StrategyRun]:
    monkeypatch.setattr(engine, "get_strategy_skill", lambda key: skills.get(key))
    with env.session() as s:
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        settings = get_settings(s, user_id)
        for key in skills:
            settings.picks.strategies[key] = True
        save_settings(s, user_id, settings, SEED_NOW)
        s.commit()
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        before = set(s.scalars(select(m.StrategyRun.id)).all())
        run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.flush()
        runs = [r for r in s.scalars(select(m.StrategyRun)).all() if r.id not in before]
        run_ids = {r.id for r in runs}
        recs = [
            r
            for r in s.scalars(select(m.Recommendation)).all()
            if r.strategy_run_id in run_ids and r.status == "AWAITING_USER"
        ]
        bets = Counter((r.player_id, r.market_selection_id) for r in recs)
        per_player = Counter(r.player_id for r in recs)
        assert all(n == 1 for n in bets.values()), "the same bet was recommended twice"
        assert all(n <= MAX_RECS_PER_PLAYER for n in per_player.values())
        s.expunge_all()
        s.rollback()
    return runs


def test_two_skills_on_the_same_bet_give_one_recommendation(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    twin = replace(DEFENDER_TO_ATTACKER, key=TWIN_KEY, evaluate=_twin)
    runs = _run(
        env_factory(seeded=True),
        monkeypatch,
        {DEFENDER_TO_ATTACKER.key: DEFENDER_TO_ATTACKER, TWIN_KEY: twin},
    )
    recommended = [r for r in runs if r.outcome == "RECOMMENDED"]
    assert recommended, "the DEMO seed should give at least one recommendation"

    def bet(r: m.StrategyRun) -> tuple[str, str | None, str | None, str | None]:
        return (r.player_id, r.market_type, None if r.line is None else str(r.line.normalize()), r.selection)

    same_bet = [r for r in runs if r.reasons == [SAME_BET_REASON]]
    assert same_bet
    # The most specific skill's estimate is the one kept (defender-to-attacker comes before
    # position-mismatch): every dropped twin estimate has a defender-to-attacker estimate on the
    # same bet that was checked against the price.
    kept = {
        bet(r): r
        for r in runs
        if r.strategy_key == DEFENDER_TO_ATTACKER.key and r.reasons != [SAME_BET_REASON]
    }
    assert {r.strategy_key for r in same_bet} == {TWIN_KEY}
    for r in same_bet:
        assert bet(r) in kept and kept[bet(r)].outcome in ("RECOMMENDED", "NO_BET", "NO_PRICE")
    recommended_bets = [bet(r) for r in recommended]
    assert len(recommended_bets) == len(set(recommended_bets))
    assert all(r.outcome == "NO_BET" for r in same_bet)


def test_a_signal_without_an_estimate_is_recorded(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    lonely = replace(DEFENDER_TO_ATTACKER, key=TWIN_KEY, evaluate=_no_estimate)
    runs = _run(env_factory(seeded=True), monkeypatch, {TWIN_KEY: lonely})
    traced = [r for r in runs if r.strategy_key == TWIN_KEY and r.outcome == "INSUFFICIENT_DATA"]
    assert traced
    for r in traced:
        assert r.market_type is None and r.selection is None
        assert r.reasons[-1] == SIGNAL_WITHOUT_ESTIMATE_REASON
        assert len(r.reasons) >= 2 and r.features
    assert not any(r.outcome == "RECOMMENDED" for r in runs)


def test_a_combined_tip_names_every_skill_and_merges_features_once(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    twin = replace(DEFENDER_TO_ATTACKER, key=TWIN_KEY, evaluate=_twin)
    skills = {DEFENDER_TO_ATTACKER.key: DEFENDER_TO_ATTACKER, TWIN_KEY: twin}
    monkeypatch.setattr(engine, "get_strategy_skill", lambda key: skills.get(key))
    env = env_factory(seeded=True)
    with env.session() as s:
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        settings = get_settings(s, user_id)
        for key in skills:
            settings.picks.strategies[key] = True
        save_settings(s, user_id, settings, SEED_NOW)
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        before = set(s.scalars(select(m.Recommendation.id)).all())
        run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.flush()
        recs = [r for r in s.scalars(select(m.Recommendation)).all() if r.id not in before]
        assert recs
        label = f"{DEFENDER_TO_ATTACKER.name} v{DEFENDER_TO_ATTACKER.version}: "
        for rec in recs:
            assert [x["key"] for x in rec.strategies] == [DEFENDER_TO_ATTACKER.key, TWIN_KEY]
            run = s.get(m.StrategyRun, rec.strategy_run_id)
            assert run is not None and run.strategy_key == DEFENDER_TO_ATTACKER.key
            keys = [f["key"] for f in run.features]
            assert len(keys) == len(set(keys)), "a feature key was counted twice"
            evidence = s.scalars(
                select(m.RecommendationEvidence).where(m.RecommendationEvidence.recommendation_id == rec.id)
            ).all()
            texts = [e.text for e in evidence if e.text.startswith(label)]
            assert texts, "skill evidence is labelled with the skill and its version"
            # The twin repeats defender-to-attacker's evidence word for word: it is shown once.
            assert len(texts) == len(set(texts))
        s.rollback()
