"""The engine and the backtest never run in-play skills (they decide before kickoff).

All data is fictional DEMO data from the seed.
"""

from __future__ import annotations

from collections.abc import Callable

from sqlalchemy import func, select

from apihelpers import SEED_NOW, ApiEnv, at
from betai.core.strategies import SUBSTITUTION_TACTICAL_CHANGE, default_strategy_toggles, is_in_play_skill
from betai.db import models as m
from betai.services.engine import EngineOptions, run_engine
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]
KEY = SUBSTITUTION_TACTICAL_CHANGE.key


def test_in_play_skill_is_off_by_default_and_flagged() -> None:
    assert is_in_play_skill(KEY)
    assert not is_in_play_skill("defender-to-attacker")
    assert default_strategy_toggles()[KEY] is False


def test_engine_skips_in_play_skills_even_when_switched_on(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        settings = get_settings(s, user_id)
        settings.picks.strategies[KEY] = True
        save_settings(s, user_id, settings, SEED_NOW)
        s.commit()
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        assert fixture_ids
        summary = run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.flush()
        in_play_runs = s.scalars(
            select(func.count()).select_from(m.StrategyRun).where(m.StrategyRun.strategy_key == KEY)
        ).one()
        assert in_play_runs == 0
        assert summary.fixtures > 0
        s.rollback()
