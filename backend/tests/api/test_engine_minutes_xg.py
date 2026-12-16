"""The engine fills npxG from the database (expected minutes: tests/core/test_playing_time.py).

All data is fictional DEMO data.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import select

from apihelpers import SEED_NOW, ApiEnv
from betai.core.strategies import role_group_of
from betai.db import models as m
from betai.services.engine import player_history

Make = Callable[..., ApiEnv]


def test_history_carries_npxg_totals_from_the_seed(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        row = s.scalars(select(m.PlayerMatchStatistic).where(m.PlayerMatchStatistic.shots > 2)).first()
        assert row is not None
        assert row.npxg is not None and row.xg is not None
        assert isinstance(row.npxg, Decimal) and row.xg >= row.npxg >= 0
        history, _stats_at, _matches = player_history(s, row.player_id, SEED_NOW)
        rows = s.scalars(
            select(m.PlayerMatchStatistic).where(
                m.PlayerMatchStatistic.player_id == row.player_id, m.PlayerMatchStatistic.minutes > 0
            )
        ).all()
        group = role_group_of(row.position_played)  # type: ignore[arg-type]
        in_group = [r for r in rows if role_group_of(r.position_played) == group]  # type: ignore[arg-type]
        finished = {
            f.id
            for f in s.scalars(
                select(m.Fixture).where(m.Fixture.status == "FINISHED", m.Fixture.kickoff_at < SEED_NOW)
            )
        }
        expected = sum((r.npxg or Decimal(0) for r in in_group if r.fixture_id in finished), Decimal(0))
        assert history[group].npxg == expected
        assert history[group].xg is not None and history[group].xg >= expected
