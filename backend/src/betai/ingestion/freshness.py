"""Freshness thresholds and checks. Pure: every function takes ``now``.

Defaults follow the alert thresholds in docs/OPERATIONS.md (section 1): odds older than 5 minutes
within 3 hours of kickoff, lineups older than 15 minutes within 1 hour of kickoff, and the stats
limit of 7 days from docs/STRATEGY_SKILLS.md. Thresholds outside those kickoff windows (odds 60 min,
lineups 6 h, fixtures and injuries 24 h) are this package's own choice, not from the brief.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from typing import Literal

FeedKind = Literal["fixtures", "lineups", "player_stats", "injuries", "odds"]
FreshnessStatus = Literal["FRESH", "STALE", "NEVER"]


@dataclass(frozen=True)
class FreshnessPolicy:
    odds_near_kickoff: dt.timedelta = dt.timedelta(minutes=5)
    odds_near_window: dt.timedelta = dt.timedelta(hours=3)
    odds_default: dt.timedelta = dt.timedelta(minutes=60)
    lineups_near_kickoff: dt.timedelta = dt.timedelta(minutes=15)
    lineups_near_window: dt.timedelta = dt.timedelta(hours=1)
    lineups_default: dt.timedelta = dt.timedelta(hours=6)
    fixtures: dt.timedelta = dt.timedelta(hours=24)
    injuries: dt.timedelta = dt.timedelta(hours=24)
    player_stats: dt.timedelta = dt.timedelta(days=7)

    def threshold(self, kind: FeedKind, kickoff: dt.datetime | None, now: dt.datetime) -> dt.timedelta:
        """Maximum acceptable age. ``kickoff`` is the next relevant kickoff, if any."""
        until = None if kickoff is None else kickoff - now
        if kind == "odds":
            near = until is not None and dt.timedelta(0) <= until <= self.odds_near_window
            return self.odds_near_kickoff if near else self.odds_default
        if kind == "lineups":
            near = until is not None and dt.timedelta(0) <= until <= self.lineups_near_window
            return self.lineups_near_kickoff if near else self.lineups_default
        if kind == "fixtures":
            return self.fixtures
        if kind == "injuries":
            return self.injuries
        return self.player_stats


def is_stale(
    kind: FeedKind,
    observed_at: dt.datetime,
    now: dt.datetime,
    kickoff: dt.datetime | None,
    policy: FreshnessPolicy,
) -> bool:
    """True when data observed at ``observed_at`` is older than the threshold (or from the future)."""
    age = now - observed_at
    return age > policy.threshold(kind, kickoff, now)


def evaluate(
    kind: FeedKind,
    last_success: dt.datetime | None,
    now: dt.datetime,
    next_kickoff: dt.datetime | None,
    policy: FreshnessPolicy,
) -> tuple[FreshnessStatus, int | None, int]:
    """Return (status, age in seconds, threshold in seconds) for a feed."""
    limit = int(policy.threshold(kind, next_kickoff, now).total_seconds())
    if last_success is None:
        return "NEVER", None, limit
    age = int((now - last_success).total_seconds())
    return ("STALE" if age > limit else "FRESH"), age, limit
