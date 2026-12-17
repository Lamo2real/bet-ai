"""Provider independent, normalised models.

These are internal transfer models (snake_case), not the public API contract. They reuse the
literal types from :mod:`betai.core.schemas` so a provider can only emit values the domain
understands. Odds, lines and statistics are ``Decimal`` or ``int``, never ``float``. A missing
statistic is ``None``, never zero.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, field_validator

from betai.core.schemas import Certainty, FixtureStatus, MarketStatus, MarketType, Position, Selection


class _Model(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


def _require_utc(value: dt.datetime) -> dt.datetime:
    if value.tzinfo is None or value.utcoffset() != dt.timedelta(0):
        raise ValueError("timestamps must be timezone aware and in UTC")
    return value


class Capability(StrEnum):
    FIXTURES = "FIXTURES"
    LINEUPS = "LINEUPS"
    FORMATIONS = "FORMATIONS"
    POSITIONS = "POSITIONS"
    PLAYER_STATS = "PLAYER_STATS"
    INJURIES = "INJURIES"
    HISTORICAL_STATS = "HISTORICAL_STATS"
    EVENTS = "EVENTS"
    PLAYER_PROPS = "PLAYER_PROPS"
    ODDS_HISTORY = "ODDS_HISTORY"


class ProviderCapabilities(_Model):
    """What a provider client supports, as verified against the official documentation."""

    provider_key: str
    kind: Literal["FOOTBALL_DATA", "ODDS_FEED"]
    supports: frozenset[Capability]
    #: Free text per capability: what granularity is actually available.
    granularity: dict[str, str]
    rate_limits: str
    credit_notes: str
    verified_on: dt.date
    doc_urls: tuple[str, ...]
    #: Things the docs do not state, that must be confirmed with a live call.
    unverified: tuple[str, ...] = ()


class InvalidPayload(_Model):
    """An item that failed validation. It is dead-lettered, never silently dropped."""

    provider_key: str
    entity: str
    reason: str
    raw: Any
    external_id: str | None = None

    @classmethod
    def from_raw(cls, provider_key: str, entity: str, raw: Any, reason: str) -> InvalidPayload:
        """Dead letter for ``raw``, keeping the provider's id when the item has one."""
        ext = raw.get("id") if isinstance(raw, dict) else None
        return cls(
            provider_key=provider_key,
            entity=entity,
            reason=reason[:500],
            raw=raw,
            external_id=None if ext is None else str(ext),
        )


class FetchResult[T](_Model):
    """Valid items plus the items that failed validation, from one logical fetch."""

    items: tuple[T, ...] = ()
    invalid: tuple[InvalidPayload, ...] = ()
    requests_made: int = 0
    #: Credits left after the last call (The Odds API) or ``None`` when the provider has no such notion.
    credits_remaining: int | None = None
    fetched_at: dt.datetime

    _utc = field_validator("fetched_at")(_require_utc)


class ProviderFixture(_Model):
    provider_key: str
    external_id: str
    competition_external_id: str | None
    competition_name: str | None = None
    home_team_external_id: str
    home_team_name: str
    away_team_external_id: str
    away_team_name: str
    kickoff_utc: dt.datetime
    status: FixtureStatus
    home_goals: int | None = None
    away_goals: int | None = None

    _utc = field_validator("kickoff_utc")(_require_utc)


class ProviderLineupPlayer(_Model):
    player_external_id: str
    name: str
    is_starter: bool
    #: Internal position. ``None`` when the provider gave no usable position.
    position: Position | None
    #: Provider wording, for example "Central Midfield".
    position_label: str | None = None
    position_certainty: Certainty = "CONFIRMED"
    formation_field: str | None = None
    formation_position: int | None = None
    jersey_number: int | None = None


class ProviderLineup(_Model):
    provider_key: str
    fixture_external_id: str
    team_external_id: str
    #: Formation such as "4-4-2", ``None`` when the provider gave none.
    formation: str | None
    players: tuple[ProviderLineupPlayer, ...]
    captured_at: dt.datetime
    #: CONFIRMED for official lineups. This client never produces EXPECTED lineups.
    status: Literal["CONFIRMED", "EXPECTED"] = "CONFIRMED"

    _utc = field_validator("captured_at")(_require_utc)


class ProviderPlayerStat(_Model):
    provider_key: str
    fixture_external_id: str
    team_external_id: str
    player_external_id: str
    player_name: str | None = None
    position: Position | None = None
    minutes: int | None = None
    shots: int | None = None
    shots_on_target: int | None = None
    goals: int | None = None
    assists: int | None = None
    passes: int | None = None
    accurate_passes: int | None = None
    tackles: int | None = None
    rating: Decimal | None = None
    captured_at: dt.datetime

    _utc = field_validator("captured_at")(_require_utc)

    def is_complete(self) -> bool:
        """True when every statistic the database requires is present."""
        required = (self.minutes, self.shots, self.shots_on_target, self.goals, self.assists)
        return all(v is not None for v in required)


class ProviderInjury(_Model):
    provider_key: str
    player_external_id: str
    team_external_id: str | None
    category: Literal["injury", "suspension"] | str
    type_external_id: str | None = None
    start_date: dt.date | None = None
    end_date: dt.date | None = None
    completed: bool | None = None
    captured_at: dt.datetime

    _utc = field_validator("captured_at")(_require_utc)


class ProviderOddsEvent(_Model):
    provider_key: str
    external_id: str
    sport_key: str
    commence_time_utc: dt.datetime
    home_team: str
    away_team: str

    _utc = field_validator("commence_time_utc")(_require_utc)


class ProviderOddsQuote(_Model):
    """One price for one selection of one market at one bookmaker."""

    provider_key: str
    event_external_id: str
    bookmaker_key: str
    #: Provider market key, for example ``player_shots_on_target``.
    provider_market_key: str
    #: Internal market type, ``None`` when this client does not map the market.
    market_type: MarketType | None
    player_name: str | None
    line: Decimal | None
    selection: Selection
    odds: Decimal
    market_status: MarketStatus = "OPEN"
    #: Timestamp reported by the provider for this price, ``None`` when it reported none.
    provider_timestamp: dt.datetime | None
    captured_at: dt.datetime
    #: Settlement rules as documented by the provider. ``None`` means not documented.
    settlement_rules: str | None = None

    _utc = field_validator("captured_at")(_require_utc)

    @field_validator("provider_timestamp")
    @classmethod
    def _ts(cls, value: dt.datetime | None) -> dt.datetime | None:
        return None if value is None else _require_utc(value)

    @field_validator("odds")
    @classmethod
    def _odds(cls, value: Decimal) -> Decimal:
        if not value.is_finite() or value <= 1:
            raise ValueError("decimal odds must be greater than 1")
        return value

    @property
    def latency_ms(self) -> int | None:
        if self.provider_timestamp is None:
            return None
        return int((self.captured_at - self.provider_timestamp).total_seconds() * 1000)


FeedKind = Literal["fixtures", "lineups", "player_stats", "injuries", "odds"]
