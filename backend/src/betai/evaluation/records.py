"""Immutable historical records the evaluation engine works on.

All timestamps are timezone-aware UTC datetimes. Money, odds and probabilities are
``Decimal`` (never float). Every record carries the time it became known
(``published_at``, ``recorded_at``, ``captured_at``), which is what the point-in-time
layer filters on.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from betai.core.schemas import Position

DataSource = Literal["DEMO", "LIVE"]


def iso(value: dt.datetime) -> str:
    """ISO 8601 UTC string with a Z suffix, as the core schemas expect."""
    if value.tzinfo is None:
        raise ValueError("Naive datetimes are not allowed: use UTC aware datetimes.")
    return value.astimezone(dt.UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def parse_iso(value: str) -> dt.datetime:
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=dt.UTC)


@dataclass(frozen=True, slots=True)
class FixtureRecord:
    """Schedule information. The result is NOT part of this record (see ``StatRecord``)."""

    id: str
    competition: str
    home_team: str
    away_team: str
    kickoff_at: dt.datetime
    #: Final status (FINISHED, POSTPONED, CANCELLED). Used for settlement only.
    status: str
    data_source: DataSource = "DEMO"
    #: The assigned referee and when the assignment was published (all three or none). A decision
    #: reads the referee only when ``referee_assigned_at`` is at or before the decision time.
    referee_id: str | None = None
    referee_name: str | None = None
    referee_assigned_at: dt.datetime | None = None


@dataclass(frozen=True, slots=True)
class PlayerRecord:
    id: str
    name: str
    team: str
    usual_position: Position


@dataclass(frozen=True, slots=True)
class TeamRecord:
    name: str
    attack_index: Decimal | None
    defence_weakness_index: Decimal | None
    #: When these indices became known. ``None`` means undated (not point-in-time safe).
    valid_from: dt.datetime | None


@dataclass(frozen=True, slots=True)
class LineupEntry:
    player_id: str
    position: Position
    role_description: str
    certainty: Literal["CONFIRMED", "INFERRED", "UNCERTAIN"]
    is_starter: bool
    expected_minutes: int | None
    minutes_certainty: Decimal | None


@dataclass(frozen=True, slots=True)
class LineupRecord:
    fixture_id: str
    team: str
    status: Literal["CONFIRMED", "EXPECTED"]
    published_at: dt.datetime
    source: str
    entries: tuple[LineupEntry, ...]
    #: Team shape for this match, outfield lines such as "4-3-3". None if the provider gave none.
    formation: str | None = None


@dataclass(frozen=True, slots=True)
class StatRecord:
    """One player's numbers from one match. Known only from ``recorded_at`` (after the match)."""

    fixture_id: str
    player_id: str
    team: str
    position_played: Position
    minutes: int
    shots: int
    shots_on_target: int
    goals: int
    assists: int
    recorded_at: dt.datetime
    kickoff_at: dt.datetime
    passes: int | None = None
    tackles: int | None = None
    crosses: int | None = None
    key_passes: int | None = None
    #: Expected goals and non-penalty expected goals (Decimal). None = not supplied.
    xg: Decimal | None = None
    npxg: Decimal | None = None


@dataclass(frozen=True, slots=True)
class OddsRecord:
    """One price we saw at one moment. Never updated."""

    fixture_id: str
    player_id: str
    market: str
    line: Decimal | None
    selection: str
    bookmaker: str
    odds: Decimal
    market_status: str
    captured_at: dt.datetime
    data_source: DataSource = "DEMO"
    #: The bookmaker's settlement rules text. Prices are only comparable when these match.
    settlement_rules: str | None = None

    def key(self) -> tuple[str, Decimal | None, str]:
        return (self.market, self.line, self.selection)


@dataclass(frozen=True, slots=True)
class MatchEventRecord:
    """One event of a finished match (SHOT, PENALTY, CORNER, FREE_KICK). Known from ``recorded_at``.

    ``zone`` is the pitch channel from the attacking player's point of view (shots only).
    ``detail`` is for example SCORED or ON_TARGET.
    """

    fixture_id: str
    team: str
    player_id: str | None
    minute: int
    event_type: str
    detail: str | None
    zone: str | None
    recorded_at: dt.datetime


@dataclass(frozen=True, slots=True)
class ObservationRecord:
    """A pre-match tactical observation for one fixture, known from ``observed_at``.

    ``kind`` is AVAILABILITY_<STATUS> (injury and suspension news) or INSTRUCTION_<FLAG>
    (role instructions), as in the ``tactical_observations`` table.
    """

    fixture_id: str
    team: str | None
    player_id: str | None
    kind: str
    description: str
    certainty: str
    source: str
    observed_at: dt.datetime
