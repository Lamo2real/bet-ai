"""The engine fills npxG from the database and derives expected minutes from history.

All data is fictional DEMO data.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import select

from apihelpers import SEED_NOW, ApiEnv
from betai.core.strategies import MatchMinutes, role_group_of
from betai.db import models as m
from betai.services.engine import _expected_minutes, _history_for

Make = Callable[..., ApiEnv]
NOW = dt.datetime(2026, 11, 29, 18, 0, tzinfo=dt.UTC)


def _record(day: int, minutes: int, started: bool = True) -> MatchMinutes:
    return MatchMinutes(
        fixture_id=f"fx-demo-past-{day}",
        kickoff_utc=f"2026-11-{day:02d}T15:00:00Z",
        started=started,
        minutes=minutes,
        source="DEMO stats feed",
        observed_at_utc=f"2026-11-{day + 1:02d}T06:00:00Z",
    )


def test_provider_minutes_win() -> None:
    em = _expected_minutes(70, Decimal("0.9"), [_record(1, 90)], NOW)
    assert em.minutes == 70 and em.certainty == Decimal("0.9")


def test_missing_provider_minutes_come_from_recent_starts() -> None:
    history = [_record(1, 90), _record(5, 60), _record(9, 75), _record(13, 20, started=False)]
    em = _expected_minutes(None, None, history, NOW)
    assert em.minutes == Decimal("75.0")
    assert em.certainty == Decimal("0.6")


def test_no_provider_minutes_and_no_starts_means_no_guess() -> None:
    em = _expected_minutes(None, None, [_record(13, 20, started=False)], NOW)
    assert em.minutes == 0 and em.certainty == 0


def test_history_carries_npxg_totals_from_the_seed(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        row = s.scalars(select(m.PlayerMatchStatistic).where(m.PlayerMatchStatistic.shots > 2)).first()
        assert row is not None
        assert row.npxg is not None and row.xg is not None
        assert isinstance(row.npxg, Decimal) and row.xg >= row.npxg >= 0
        history, _stats_at, _matches = _history_for(s, row.player_id, SEED_NOW)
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
