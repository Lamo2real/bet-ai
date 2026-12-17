"""Expected minutes for a starter: the provider's number, else his recent starts, never a guess.

All data is fictional DEMO data.
"""

from __future__ import annotations

from decimal import Decimal

from betai.core.playing_time import DEFAULT_MINUTES_CERTAINTY, expected_minutes
from betai.core.strategies import MatchMinutes

NOW = "2026-11-29T18:00:00.000Z"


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
    em = expected_minutes(70, Decimal("0.9"), [_record(1, 90)], NOW)
    assert em.minutes == 70 and em.certainty == Decimal("0.9")


def test_missing_provider_minutes_come_from_recent_starts() -> None:
    history = [_record(1, 90), _record(5, 60), _record(9, 75), _record(13, 20, started=False)]
    em = expected_minutes(None, None, history, NOW)
    assert em.minutes == Decimal("75.0")
    assert em.certainty == DEFAULT_MINUTES_CERTAINTY == Decimal("0.6")


def test_provider_minutes_without_a_certainty_use_the_default() -> None:
    em = expected_minutes(80, None, [], NOW)
    assert em.minutes == 80 and em.certainty == DEFAULT_MINUTES_CERTAINTY


def test_no_provider_minutes_and_no_starts_means_no_guess() -> None:
    em = expected_minutes(None, None, [_record(13, 20, started=False)], NOW)
    assert em.minutes == 0 and em.certainty == 0
