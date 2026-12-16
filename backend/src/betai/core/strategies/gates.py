"""Abstain gates shared by the role-based strategy skills.

Each gate returns its reasons as a list (empty = passed), so a skill can put them in the order it
has always shown them and add its own reasons in between. The reason sentences live here once.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal

from .rates import is_older_than
from .types import StrategyInput

NO_STATS_DATE_REASON = "We have no player statistics with a known date."
NO_LINEUP_REASON = "There is no lineup yet, not even an expected one."
UNSURE_ROLE_REASON = "We are unsure about his role and the lineup is not official yet."
UNSURE_MINUTES_REASON = "We are too unsure how long he will play."


@dataclass(frozen=True)
class GateThresholds:
    #: Lineup or role information older than this is stale.
    max_lineup_age_minutes: int
    #: Statistics older than this are stale.
    max_stats_age_days: int
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal


def lineup_time(inp: StrategyInput) -> str:
    """The time the lineup information counts from: the lineup time, else the role observation."""
    return inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc


def stale_lineup_reason(max_age_minutes: int) -> str:
    return f"The lineup information is too old (older than {max_age_minutes} minutes)."


def stale_stats_reason(max_age_days: int) -> str:
    return f"The player statistics are too old (older than {max_age_days} days)."


def few_minutes_reason(min_expected_minutes: int) -> str:
    return f"He is expected to play fewer than {min_expected_minutes} minutes."


def lineup_age_reasons(
    inp: StrategyInput, max_age_minutes: int, stamps: Sequence[str] | None = None
) -> list[str]:
    """Stale when any of ``stamps`` (default: :func:`lineup_time`) is older than the limit."""
    checked = [lineup_time(inp)] if stamps is None else stamps
    if any(is_older_than(stamp, inp.now, max_age_minutes) for stamp in checked):
        return [stale_lineup_reason(max_age_minutes)]
    return []


def stats_reasons(inp: StrategyInput, max_age_days: int) -> list[str]:
    """The player statistics must carry a date and be recent."""
    stats_at = inp.timestamps.stats_at_utc
    if not stats_at:
        return [NO_STATS_DATE_REASON]
    if is_older_than(stats_at, inp.now, max_age_days * 24 * 60):
        return [stale_stats_reason(max_age_days)]
    return []


def lineup_role_reasons(inp: StrategyInput) -> list[str]:
    """There must be a lineup (at least an expected one), and an unsure role needs the official one."""
    reasons: list[str] = []
    if inp.lineup_status == "UNKNOWN":
        reasons.append(NO_LINEUP_REASON)
    if inp.match_role.certainty == "UNCERTAIN" and inp.lineup_status != "CONFIRMED":
        reasons.append(UNSURE_ROLE_REASON)
    return reasons


def minutes_reasons(inp: StrategyInput, min_certainty: Decimal, min_expected_minutes: int) -> list[str]:
    """We must be sure enough that he plays, and for long enough."""
    reasons: list[str] = []
    if inp.expected_minutes.certainty < min_certainty:
        reasons.append(UNSURE_MINUTES_REASON)
    if inp.expected_minutes.minutes < min_expected_minutes:
        reasons.append(few_minutes_reason(min_expected_minutes))
    return reasons


def common_gate_reasons(
    inp: StrategyInput, t: GateThresholds, lineup_stamps: Sequence[str] | None = None
) -> list[str]:
    """Lineup age, statistics, lineup and role, then playing time, in that order."""
    return [
        *lineup_age_reasons(inp, t.max_lineup_age_minutes, lineup_stamps),
        *stats_reasons(inp, t.max_stats_age_days),
        *lineup_role_reasons(inp),
        *minutes_reasons(inp, t.min_minutes_certainty, t.min_expected_minutes),
    ]
