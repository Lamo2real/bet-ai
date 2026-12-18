"""SQLAlchemy 2.0 models. The Alembic migrations in backend/alembic are the schema of record.

Rules used everywhere (see docs/DATA_MODEL.md):

- Ids are text UUID strings created by the app. Provider ids never become our ids.
- Odds and probabilities: numeric(18,8). Money: numeric(28,8) with an explicit
  currency column on the same row. Values are ``decimal.Decimal``, never float.
- Every timestamp is timestamptz and stored in UTC.
- ``data_source`` ('DEMO' | 'LIVE') on data tables, ``mode`` ('PAPER' | 'LIVE') on bet tables.
- odds_snapshots, model_predictions, recommendation_evidence and audit_events are
  immutable: triggers created in the first Alembic migration reject UPDATE and DELETE.
"""

from __future__ import annotations

import datetime as dt
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    Numeric,
    PrimaryKeyConstraint,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

NAMING_CONVENTION = {
    "pk": "%(table_name)s_pkey",
    "fk": "%(table_name)s_%(column_0_name)s_fkey",
    "uq": "%(table_name)s_%(column_0_name)s_key",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


ODDS = Numeric(18, 8, asdecimal=True)
PROB = Numeric(18, 8, asdecimal=True)
MONEY = Numeric(28, 8, asdecimal=True)
TIMESTAMPTZ = DateTime(timezone=True)


def _id() -> Mapped[str]:
    return mapped_column(Text, primary_key=True)


def _ts(*, required: bool = True) -> Mapped[dt.datetime]:
    return mapped_column(TIMESTAMPTZ, nullable=not required)


def _created_at() -> Mapped[dt.datetime]:
    return mapped_column(TIMESTAMPTZ, nullable=False, server_default=func.now())


def _required_text() -> Mapped[str]:
    """A NOT NULL text column (data_source, mode and currency; their checks carry the meaning)."""
    return mapped_column(Text, nullable=False)


def _data_source_check(table: str) -> CheckConstraint:
    return CheckConstraint("data_source in ('DEMO','LIVE')", name=f"{table}_data_source_chk")


def _mode_check(table: str) -> CheckConstraint:
    return CheckConstraint("mode in ('PAPER','LIVE')", name=f"{table}_mode_chk")


def _fk(target: str) -> Mapped[str]:
    return mapped_column(Text, ForeignKey(target), nullable=False)


def _fk_optional(target: str) -> Mapped[str | None]:
    return mapped_column(Text, ForeignKey(target), nullable=True)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role in ('USER','ADMIN')", name="users_role_chk"),
        CheckConstraint("status in ('ACTIVE','DISABLED','REMOVED')", name="users_status_chk"),
    )

    id: Mapped[str] = _id()
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    # Cognito "sub" (or "local-user" in dev auth).
    auth_subject: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    email: Mapped[str | None] = mapped_column(Text)
    #: USER or ADMIN. A mirror of the Cognito group, refreshed on sign-in. It drives the admin screens and
    #: the rule that an administrator cannot be turned off here. Admin rights themselves come from the
    #: token on every request, never from this column.
    role: Mapped[str] = mapped_column(Text, nullable=False, server_default="USER")
    #: ACTIVE, DISABLED (cannot use the app) or REMOVED (sign-in deleted, personal data cleared).
    status: Mapped[str] = mapped_column(Text, nullable=False, server_default="ACTIVE")
    last_seen_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    created_at: Mapped[dt.datetime] = _created_at()


class UserSettings(Base):
    """One row per user. ``settings`` is validated with the core Settings schema before every write."""

    __tablename__ = "user_settings"

    user_id: Mapped[str] = mapped_column(Text, ForeignKey("users.id"), primary_key=True)
    settings: Mapped[Any] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False, server_default=func.now())


class RiskLimit(Base):
    """History of risk limit values (written when Money & Safety limits change)."""

    __tablename__ = "risk_limits"
    __table_args__ = (Index("risk_limits_user_key_idx", "user_id", "limit_key", "effective_from"),)

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    limit_key: Mapped[str] = mapped_column(Text, nullable=False)
    value: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str | None] = mapped_column(Text)
    effective_from: Mapped[dt.datetime] = mapped_column(
        TIMESTAMPTZ, nullable=False, server_default=func.now()
    )


class DataProvider(Base):
    """Data providers and bookmakers (DEMO ones are fictional)."""

    __tablename__ = "data_providers"
    __table_args__ = (_data_source_check("data_providers"),)

    id: Mapped[str] = _id()
    key: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    # FOOTBALL_DATA | ODDS_FEED | BOOKMAKER | PAPER
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class ProviderIdentifierMapping(Base):
    __tablename__ = "provider_identifier_mappings"
    __table_args__ = (
        Index("pim_provider_entity_external_uq", "provider_id", "entity_type", "external_id", unique=True),
        Index("pim_internal_idx", "entity_type", "internal_id"),
    )

    id: Mapped[str] = _id()
    provider_id: Mapped[str] = _fk("data_providers.id")
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)
    internal_id: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[dt.datetime] = _created_at()


class Competition(Base):
    __tablename__ = "competitions"
    __table_args__ = (_data_source_check("competitions"),)

    id: Mapped[str] = _id()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    country: Mapped[str | None] = mapped_column(Text)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class Season(Base):
    __tablename__ = "seasons"
    __table_args__ = (_data_source_check("seasons"), Index("seasons_competition_idx", "competition_id"))

    id: Mapped[str] = _id()
    competition_id: Mapped[str] = _fk("competitions.id")
    name: Mapped[str] = mapped_column(Text, nullable=False)
    start_date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    end_date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    data_source: Mapped[str] = _required_text()


class Team(Base):
    __tablename__ = "teams"
    __table_args__ = (_data_source_check("teams"),)

    id: Mapped[str] = _id()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    short_name: Mapped[str | None] = mapped_column(Text)
    # Attacking strength, 1.0 = league average.
    attack_index: Mapped[Decimal | None] = mapped_column(Numeric(10, 4, asdecimal=True))
    # Defensive leakiness, 1.0 = league average, above 1 concedes more.
    defence_weakness_index: Mapped[Decimal | None] = mapped_column(Numeric(10, 4, asdecimal=True))
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class Player(Base):
    __tablename__ = "players"
    __table_args__ = (_data_source_check("players"), Index("players_team_idx", "team_id"))

    id: Mapped[str] = _id()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    team_id: Mapped[str | None] = _fk_optional("teams.id")
    usual_position: Mapped[str] = mapped_column(Text, nullable=False)
    date_of_birth: Mapped[dt.date | None] = mapped_column(Date)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class PlayerPositionHistory(Base):
    __tablename__ = "player_position_history"
    __table_args__ = (_data_source_check("player_position_history"), Index("pph_player_idx", "player_id"))

    id: Mapped[str] = _id()
    player_id: Mapped[str] = _fk("players.id")
    position: Mapped[str] = mapped_column(Text, nullable=False)
    from_date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    to_date: Mapped[dt.date | None] = mapped_column(Date)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()


class Referee(Base):
    """A match official. DEMO referees are fictional people."""

    __tablename__ = "referees"
    __table_args__ = (_data_source_check("referees"),)

    id: Mapped[str] = _id()
    name: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class Fixture(Base):
    __tablename__ = "fixtures"
    __table_args__ = (
        _data_source_check("fixtures"),
        CheckConstraint(
            "status in ('SCHEDULED','LIVE','FINISHED','POSTPONED','CANCELLED')", name="fixtures_status_chk"
        ),
        CheckConstraint(
            "(referee_id is null) = (referee_assigned_at is null)", name="fixtures_referee_assigned_chk"
        ),
        Index("fixtures_kickoff_idx", "kickoff_at"),
        Index("fixtures_status_kickoff_idx", "status", "kickoff_at"),
        Index("fixtures_referee_idx", "referee_id"),
    )

    id: Mapped[str] = _id()
    competition_id: Mapped[str] = _fk("competitions.id")
    season_id: Mapped[str | None] = _fk_optional("seasons.id")
    home_team_id: Mapped[str] = _fk("teams.id")
    away_team_id: Mapped[str] = _fk("teams.id")
    kickoff_at: Mapped[dt.datetime] = _ts()
    status: Mapped[str] = mapped_column(Text, nullable=False)
    home_goals: Mapped[int | None] = mapped_column(Integer)
    away_goals: Mapped[int | None] = mapped_column(Integer)
    #: The assigned referee, and when the assignment was published (both or neither). The engine
    #: reads the referee only when ``referee_assigned_at`` is at or before the decision time.
    referee_id: Mapped[str | None] = _fk_optional("referees.id")
    referee_assigned_at: Mapped[dt.datetime | None] = _ts(required=False)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()
    updated_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False, server_default=func.now())


class Lineup(Base):
    __tablename__ = "lineups"
    __table_args__ = (
        _data_source_check("lineups"),
        CheckConstraint("status in ('CONFIRMED','EXPECTED')", name="lineups_status_chk"),
        Index("lineups_fixture_team_status_uq", "fixture_id", "team_id", "status", unique=True),
    )

    id: Mapped[str] = _id()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    team_id: Mapped[str] = _fk("teams.id")
    status: Mapped[str] = mapped_column(Text, nullable=False)
    formation: Mapped[str | None] = mapped_column(Text)
    published_at: Mapped[dt.datetime] = _ts()
    source: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()


class LineupPlayer(Base):
    __tablename__ = "lineup_players"
    __table_args__ = (Index("lineup_players_lineup_player_uq", "lineup_id", "player_id", unique=True),)

    id: Mapped[str] = _id()
    lineup_id: Mapped[str] = _fk("lineups.id")
    player_id: Mapped[str] = _fk("players.id")
    position: Mapped[str] = mapped_column(Text, nullable=False)
    role_description: Mapped[str] = mapped_column(Text, nullable=False)
    # CONFIRMED | INFERRED | UNCERTAIN
    certainty: Mapped[str] = mapped_column(Text, nullable=False)
    is_starter: Mapped[bool] = mapped_column(Boolean, nullable=False)
    expected_minutes: Mapped[int | None] = mapped_column(Integer)
    # 0 to 1, how sure we are about the expected minutes.
    minutes_certainty: Mapped[Decimal | None] = mapped_column(Numeric(5, 4, asdecimal=True))


class TacticalObservation(Base):
    __tablename__ = "tactical_observations"
    __table_args__ = (
        _data_source_check("tactical_observations"),
        Index("tactical_obs_fixture_idx", "fixture_id"),
    )

    id: Mapped[str] = _id()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str | None] = _fk_optional("players.id")
    team_id: Mapped[str | None] = _fk_optional("teams.id")
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    certainty: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    observed_at: Mapped[dt.datetime] = _ts()
    data_source: Mapped[str] = _required_text()


class MatchEvent(Base):
    __tablename__ = "match_events"
    __table_args__ = (
        _data_source_check("match_events"),
        CheckConstraint(
            "zone is null or zone in "
            "('LEFT_WING','LEFT_HALF_SPACE','CENTRE','RIGHT_HALF_SPACE','RIGHT_WING')",
            name="match_events_zone_chk",
        ),
        Index("match_events_fixture_idx", "fixture_id"),
        Index("match_events_team_type_idx", "team_id", "event_type"),
    )

    id: Mapped[str] = _id()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str | None] = _fk_optional("players.id")
    team_id: Mapped[str | None] = _fk_optional("teams.id")
    minute: Mapped[int] = mapped_column(Integer, nullable=False)
    #: GOAL, SHOT, PENALTY, CORNER or FREE_KICK. For set pieces ``player_id`` is the taker.
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    #: Free text. For PENALTY and FREE_KICK: SCORED or NOT_SCORED.
    detail: Mapped[str | None] = mapped_column(Text)
    #: Pitch channel from the attacking team's point of view (shots). NULL = not supplied.
    zone: Mapped[str | None] = mapped_column(Text)
    #: When the event became known to us. NULL = unknown, and the engine never reads it.
    recorded_at: Mapped[dt.datetime | None] = _ts(required=False)
    data_source: Mapped[str] = _required_text()


class PlayerMatchStatistic(Base):
    __tablename__ = "player_match_statistics"
    __table_args__ = (
        _data_source_check("player_match_statistics"),
        CheckConstraint("(xg is null or xg >= 0) and (npxg is null or npxg >= 0)", name="pms_xg_chk"),
        Index("pms_fixture_player_uq", "fixture_id", "player_id", unique=True),
        Index("pms_player_idx", "player_id"),
    )

    id: Mapped[str] = _id()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str] = _fk("players.id")
    team_id: Mapped[str] = _fk("teams.id")
    position_played: Mapped[str] = mapped_column(Text, nullable=False)
    minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    shots: Mapped[int] = mapped_column(Integer, nullable=False)
    shots_on_target: Mapped[int] = mapped_column(Integer, nullable=False)
    goals: Mapped[int] = mapped_column(Integer, nullable=False)
    assists: Mapped[int] = mapped_column(Integer, nullable=False)
    passes: Mapped[int | None] = mapped_column(Integer)
    tackles: Mapped[int | None] = mapped_column(Integer)
    #: Crosses attempted and key passes (passes leading straight to a shot). NULL = not supplied.
    crosses: Mapped[int | None] = mapped_column(Integer)
    key_passes: Mapped[int | None] = mapped_column(Integer)
    #: Expected goals and non-penalty expected goals for the match (numeric). NULL = not supplied.
    xg: Mapped[Decimal | None] = mapped_column(Numeric(10, 4, asdecimal=True))
    npxg: Mapped[Decimal | None] = mapped_column(Numeric(10, 4, asdecimal=True))
    recorded_at: Mapped[dt.datetime] = _ts()
    data_source: Mapped[str] = _required_text()


class BookmakerAccount(Base):
    __tablename__ = "bookmaker_accounts"
    __table_args__ = (
        _data_source_check("bookmaker_accounts"),
        _mode_check("bookmaker_accounts"),
        Index("bookmaker_accounts_user_provider_mode_uq", "user_id", "provider_id", "mode", unique=True),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    provider_id: Mapped[str] = _fk("data_providers.id")
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    # CONNECTED | DISCONNECTED | ERROR | PENDING_CREDENTIALS | DEMO
    connection: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = _required_text()
    currency: Mapped[str] = _required_text()
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class BookmakerCapability(Base):
    """What each provider can do (verified from official docs only)."""

    __tablename__ = "bookmaker_capabilities"
    __table_args__ = (
        Index("bookmaker_capabilities_provider_cap_uq", "provider_id", "capability", unique=True),
    )

    id: Mapped[str] = _id()
    provider_id: Mapped[str] = _fk("data_providers.id")
    capability: Mapped[str] = mapped_column(Text, nullable=False)
    # SUPPORTED | NOT_SUPPORTED | PARTNER_ONLY | UNVERIFIED | PENDING_CREDENTIALS
    status: Mapped[str] = mapped_column(Text, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    verified_at: Mapped[dt.datetime | None] = _ts(required=False)


class AccountBalanceSnapshot(Base):
    __tablename__ = "account_balance_snapshots"
    __table_args__ = (
        _data_source_check("account_balance_snapshots"),
        Index("abs_account_time_idx", "account_id", "captured_at"),
    )

    id: Mapped[str] = _id()
    account_id: Mapped[str] = _fk("bookmaker_accounts.id")
    balance: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    available: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    open_exposure: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = _required_text()
    captured_at: Mapped[dt.datetime] = _ts()
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()


class Market(Base):
    """One market at one bookmaker, e.g. a player shots-on-target line at a DEMO bookmaker."""

    __tablename__ = "markets"
    __table_args__ = (
        _data_source_check("markets"),
        Index("markets_fixture_player_idx", "fixture_id", "player_id"),
        UniqueConstraint(
            "fixture_id",
            "player_id",
            "bookmaker_provider_id",
            "market_type",
            "line",
            name="markets_identity_uq",
            postgresql_nulls_not_distinct=True,
        ),
    )

    id: Mapped[str] = _id()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str | None] = _fk_optional("players.id")
    bookmaker_provider_id: Mapped[str] = _fk("data_providers.id")
    market_type: Mapped[str] = mapped_column(Text, nullable=False)
    line: Mapped[Decimal | None] = mapped_column(Numeric(10, 2, asdecimal=True))
    settlement_rules: Mapped[str] = mapped_column(Text, nullable=False)
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class MarketSelection(Base):
    __tablename__ = "market_selections"
    __table_args__ = (Index("market_selections_market_selection_uq", "market_id", "selection", unique=True),)

    id: Mapped[str] = _id()
    market_id: Mapped[str] = _fk("markets.id")
    # YES | NO | OVER | UNDER
    selection: Mapped[str] = mapped_column(Text, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False)


class OddsSnapshot(Base):
    """IMMUTABLE: every price we ever saw. Never updated or deleted (trigger)."""

    __tablename__ = "odds_snapshots"
    __table_args__ = (
        _data_source_check("odds_snapshots"),
        CheckConstraint("odds > 1", name="odds_snapshots_odds_chk"),
        Index("odds_snapshots_selection_time_idx", "market_selection_id", "captured_at"),
    )

    id: Mapped[str] = _id()
    market_selection_id: Mapped[str] = _fk("market_selections.id")
    odds: Mapped[Decimal] = mapped_column(ODDS, nullable=False)
    # OPEN | SUSPENDED | CLOSED
    market_status: Mapped[str] = mapped_column(Text, nullable=False)
    captured_at: Mapped[dt.datetime] = _ts()
    data_source: Mapped[str] = _required_text()
    created_at: Mapped[dt.datetime] = _created_at()


class StrategyDefinition(Base):
    __tablename__ = "strategy_definitions"
    __table_args__ = (PrimaryKeyConstraint("key", "version", name="strategy_definitions_pkey"),)

    key: Mapped[str] = mapped_column(Text, nullable=False)
    version: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    plain_description: Mapped[str] = mapped_column(Text, nullable=False)
    # IMPLEMENTED | DESIGNED
    status: Mapped[str] = mapped_column(Text, nullable=False)
    relevant_markets: Mapped[Any] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[dt.datetime] = _created_at()


class StrategyRun(Base):
    """One row per evaluation: a skill that abstained, or one market estimate and its outcome."""

    __tablename__ = "strategy_runs"
    __table_args__ = (
        _data_source_check("strategy_runs"),
        CheckConstraint(
            "outcome in ('ABSTAIN','RECOMMENDED','NO_BET','INSUFFICIENT_DATA','NO_PRICE')",
            name="strategy_runs_outcome_chk",
        ),
        Index("strategy_runs_strategy_idx", "strategy_key", "ran_at"),
        Index("strategy_runs_fixture_idx", "fixture_id"),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    strategy_key: Mapped[str] = mapped_column(Text, nullable=False)
    strategy_version: Mapped[str] = mapped_column(Text, nullable=False)
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str] = _fk("players.id")
    outcome: Mapped[str] = mapped_column(Text, nullable=False)
    market_type: Mapped[str | None] = mapped_column(Text)
    line: Mapped[Decimal | None] = mapped_column(Numeric(10, 2, asdecimal=True))
    selection: Mapped[str | None] = mapped_column(Text)
    reasons: Mapped[Any] = mapped_column(JSONB, nullable=False)
    features: Mapped[Any] = mapped_column(JSONB, nullable=False)
    ran_at: Mapped[dt.datetime] = _ts()
    data_source: Mapped[str] = _required_text()


class ModelVersion(Base):
    __tablename__ = "model_versions"

    id: Mapped[str] = _id()
    version: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    # EXPERIMENTAL | VALIDATED | RETIRED
    status: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[dt.datetime] = _created_at()


class ModelPrediction(Base):
    """IMMUTABLE: every probability the model produced, at the time it produced it."""

    __tablename__ = "model_predictions"
    __table_args__ = (
        _data_source_check("model_predictions"),
        CheckConstraint("probability >= 0 and probability <= 1", name="model_predictions_probability_chk"),
        Index("model_predictions_fixture_player_idx", "fixture_id", "player_id"),
    )

    id: Mapped[str] = _id()
    model_version_id: Mapped[str] = _fk("model_versions.id")
    strategy_run_id: Mapped[str | None] = _fk_optional("strategy_runs.id")
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str] = _fk("players.id")
    market_type: Mapped[str] = mapped_column(Text, nullable=False)
    line: Mapped[Decimal | None] = mapped_column(Numeric(10, 2, asdecimal=True))
    selection: Mapped[str] = mapped_column(Text, nullable=False)
    probability: Mapped[Decimal] = mapped_column(PROB, nullable=False)
    predicted_at: Mapped[dt.datetime] = _ts()
    data_source: Mapped[str] = _required_text()


class Recommendation(Base):
    __tablename__ = "recommendations"
    __table_args__ = (
        _data_source_check("recommendations"),
        _mode_check("recommendations"),
        CheckConstraint(
            "status in ('AWAITING_USER','ACCEPTED','REJECTED','EXPIRED','INVALIDATED')",
            name="recommendations_status_chk",
        ),
        CheckConstraint("confidence between 1 and 100", name="recommendations_confidence_chk"),
        CheckConstraint(
            "stake_capped_by is null or stake_capped_by in "
            "('MAX_STAKE_PER_BET','BANKROLL_PERCENT','AVAILABLE_BALANCE')",
            name="recommendations_stake_capped_by_chk",
        ),
        CheckConstraint(
            "devig_method is null or devig_method in ('PROPORTIONAL','SHIN','POWER','ODDS_RATIO')",
            name="recommendations_devig_method_chk",
        ),
        # The decision probability is the blend when there is one, otherwise the model's own.
        CheckConstraint(
            "(blended_probability is null and estimated_probability = model_probability) or "
            "(blended_probability is not null and market_probability is not null "
            "and blend_version is not null and estimated_probability = blended_probability)",
            name="recommendations_blend_chk",
        ),
        Index("recommendations_user_status_idx", "user_id", "status", "created_at"),
        Index("recommendations_fixture_idx", "fixture_id"),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    # Stored status. EXPIRED is derived at read time from expires_at.
    status: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = _required_text()
    data_source: Mapped[str] = _required_text()
    fixture_id: Mapped[str] = _fk("fixtures.id")
    player_id: Mapped[str] = _fk("players.id")
    market_selection_id: Mapped[str] = _fk("market_selections.id")
    # The exact price the recommendation was built on.
    odds_snapshot_id: Mapped[str] = _fk("odds_snapshots.id")
    model_prediction_id: Mapped[str] = _fk("model_predictions.id")
    strategy_run_id: Mapped[str] = _fk("strategy_runs.id")
    model_version: Mapped[str] = mapped_column(Text, nullable=False)
    # Snapshot of the match role used (MatchRole).
    match_role: Mapped[Any] = mapped_column(JSONB, nullable=False)
    tactical_headline: Mapped[str] = mapped_column(Text, nullable=False)
    # Snapshot of other bookmakers' prices at creation (OddsQuote[]).
    comparable_prices: Mapped[Any] = mapped_column(JSONB, nullable=False)
    # The probability EV, value gates and stake use (and the one ACCEPT BET re-checks with): the
    # blended probability when there is one, otherwise the model probability (see recommendations_blend_chk).
    estimated_probability: Mapped[Decimal] = mapped_column(PROB, nullable=False)
    # The skill's own estimate, before any blend with the market.
    model_probability: Mapped[Decimal] = mapped_column(PROB, nullable=False)
    # Fair market probability the blend used. NULL when no blend was made.
    market_probability: Mapped[Decimal | None] = mapped_column(PROB)
    # Benter-style blend of model and market (betai.core.blend). NULL when no blend was made.
    blended_probability: Mapped[Decimal | None] = mapped_column(PROB)
    blend_version: Mapped[str | None] = mapped_column(Text)
    implied_probability: Mapped[Decimal] = mapped_column(PROB, nullable=False)
    margin_adjusted_probability: Mapped[Decimal | None] = mapped_column(PROB)
    # How the margin was removed for margin_adjusted_probability (PROPORTIONAL, SHIN, POWER,
    # ODDS_RATIO). NULL when there is no margin-adjusted probability, or for rows from before 0003.
    devig_method: Mapped[str | None] = mapped_column(Text)
    expected_value: Mapped[Decimal] = mapped_column(Numeric(18, 8, asdecimal=True), nullable=False)
    confidence: Mapped[int] = mapped_column(Integer, nullable=False)
    confidence_factors: Mapped[Any] = mapped_column(JSONB, nullable=False)
    proposed_stake: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    # Short plain line on how the stake was sized ("Sized to 3.5% of your money, capped at your
    # 1% limit") and which cap cut it. NULL on tips made before migration 0008.
    stake_explanation: Mapped[str | None] = mapped_column(Text)
    stake_capped_by: Mapped[str | None] = mapped_column(Text)
    potential_return: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = _required_text()
    reasons: Mapped[Any] = mapped_column(JSONB, nullable=False)
    risks: Mapped[Any] = mapped_column(JSONB, nullable=False)
    strategies: Mapped[Any] = mapped_column(JSONB, nullable=False)
    lineup_at: Mapped[dt.datetime | None] = _ts(required=False)
    stats_at: Mapped[dt.datetime | None] = _ts(required=False)
    odds_checked_at: Mapped[dt.datetime] = _ts()
    created_at: Mapped[dt.datetime] = _ts()
    expires_at: Mapped[dt.datetime] = _ts()
    updated_at: Mapped[dt.datetime] = _ts()


class RecommendationEvidence(Base):
    """IMMUTABLE: the evidence shown with a recommendation."""

    __tablename__ = "recommendation_evidence"
    __table_args__ = (
        Index("recommendation_evidence_rec_pos_uq", "recommendation_id", "position", unique=True),
    )

    id: Mapped[str] = _id()
    recommendation_id: Mapped[str] = _fk("recommendations.id")
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    # FACT | INFERENCE | STATISTIC | MARKET
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False)
    observed_at: Mapped[dt.datetime] = _ts()


class RecommendationDecision(Base):
    """The user's decision. At most one per recommendation (UNIQUE)."""

    __tablename__ = "recommendation_decisions"
    __table_args__ = (
        UniqueConstraint("recommendation_id", name="recommendation_decisions_recommendation_uq"),
        CheckConstraint("decision in ('ACCEPT','REJECT')", name="recommendation_decisions_decision_chk"),
    )

    id: Mapped[str] = _id()
    recommendation_id: Mapped[str] = _fk("recommendations.id")
    user_id: Mapped[str] = _fk("users.id")
    decision: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    note: Mapped[str | None] = mapped_column(Text)
    seen_odds: Mapped[Decimal | None] = mapped_column(ODDS)
    decided_at: Mapped[dt.datetime] = _ts()


BET_INTENT_STATES = (
    "CREATED",
    "AWAITING_USER",
    "ACCEPTED_BY_USER",
    "REVALIDATING",
    "SUBMISSION_PENDING",
    "BOOKMAKER_ACCEPTED",
    "BOOKMAKER_REJECTED",
    "SUBMISSION_UNKNOWN",
    "FAILED",
    "SETTLED",
    "VOIDED",
)


class BetIntent(Base):
    __tablename__ = "bet_intents"
    __table_args__ = (
        _mode_check("bet_intents"),
        CheckConstraint(
            "state in (" + ",".join(f"'{s}'" for s in BET_INTENT_STATES) + ")", name="bet_intents_state_chk"
        ),
        UniqueConstraint("idempotency_key", name="bet_intents_idempotency_key_uq"),
        # At most one live (not failed or rejected) intent per recommendation: no duplicate bets.
        Index(
            "bet_intents_one_active_per_recommendation_uq",
            "recommendation_id",
            unique=True,
            postgresql_where=text("state NOT IN ('FAILED','BOOKMAKER_REJECTED')"),
        ),
        Index("bet_intents_user_state_idx", "user_id", "state", "created_at"),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    recommendation_id: Mapped[str] = _fk("recommendations.id")
    # Client-generated UUID. UNIQUE: the same key can never create a second intent.
    idempotency_key: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = _required_text()
    state: Mapped[str] = mapped_column(Text, nullable=False)
    bookmaker_provider_id: Mapped[str] = _fk("data_providers.id")
    account_id: Mapped[str] = _fk("bookmaker_accounts.id")
    requested_odds: Mapped[Decimal] = mapped_column(ODDS, nullable=False)
    accepted_odds: Mapped[Decimal | None] = mapped_column(ODDS)
    stake: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    potential_return: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = _required_text()
    platform_reference: Mapped[str | None] = mapped_column(Text)
    state_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = _ts()
    updated_at: Mapped[dt.datetime] = _ts()
    # Set once, under the per-user lock and committed BEFORE any adapter call (migration 0009). NULL
    # means no adapter was ever asked to place this bet. A set claim forbids every further submit.
    submit_claimed_at: Mapped[dt.datetime | None] = _ts(required=False)


class Bet(Base):
    """A bet the bookmaker (or the paper adapter) confirmed. One per intent."""

    __tablename__ = "bets"
    __table_args__ = (
        _mode_check("bets"),
        UniqueConstraint("bet_intent_id", name="bets_bet_intent_uq"),
        Index("bets_account_reference_uq", "account_id", "platform_reference", unique=True),
    )

    id: Mapped[str] = _id()
    bet_intent_id: Mapped[str] = _fk("bet_intents.id")
    account_id: Mapped[str] = _fk("bookmaker_accounts.id")
    mode: Mapped[str] = _required_text()
    platform_reference: Mapped[str] = mapped_column(Text, nullable=False)
    accepted_odds: Mapped[Decimal] = mapped_column(ODDS, nullable=False)
    stake: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    potential_return: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = _required_text()
    # OPEN | SETTLED | VOIDED
    status: Mapped[str] = mapped_column(Text, nullable=False)
    placed_at: Mapped[dt.datetime] = _ts()
    raw_response: Mapped[Any | None] = mapped_column(JSONB)


class BetStatusEvent(Base):
    """Every state change of a bet intent (append-only by convention)."""

    __tablename__ = "bet_status_events"
    __table_args__ = (Index("bet_status_events_intent_seq_uq", "bet_intent_id", "seq", unique=True),)

    id: Mapped[str] = _id()
    bet_intent_id: Mapped[str] = _fk("bet_intents.id")
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    from_state: Mapped[str | None] = mapped_column(Text)
    to_state: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str | None] = mapped_column(Text)
    actor: Mapped[str] = mapped_column(Text, nullable=False)
    at: Mapped[dt.datetime] = _ts()


class Settlement(Base):
    __tablename__ = "settlements"
    __table_args__ = (
        UniqueConstraint("bet_id", name="settlements_bet_uq"),
        Index("settlements_settled_at_idx", "settled_at"),
    )

    id: Mapped[str] = _id()
    bet_id: Mapped[str] = _fk("bets.id")
    # WON | LOST | VOID | HALF_WON | HALF_LOST
    result: Mapped[str] = mapped_column(Text, nullable=False)
    payout: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    profit: Mapped[Decimal] = mapped_column(MONEY, nullable=False)
    currency: Mapped[str] = _required_text()
    source: Mapped[str] = mapped_column(Text, nullable=False)
    settled_at: Mapped[dt.datetime] = _ts()


class BetClosingLine(Base):
    """Closing line value of one bet, written when the bet settles (one row per bet).

    Every number is NULL when it is unknown (for example no price was seen after the bet, or the
    other side of the market had no closing price, so the margin and fair CLV cannot be worked out).
    ``clv`` = taken / closing - 1. ``fair_clv`` = taken * fair closing probability - 1 (margin taken out).
    ``failed`` is True when working it out raised (logged): every number is NULL and it is not retried.
    """

    __tablename__ = "bet_closing_lines"
    __table_args__ = (UniqueConstraint("bet_id", name="bet_closing_lines_bet_uq"),)

    id: Mapped[str] = _id()
    bet_id: Mapped[str] = _fk("bets.id")
    opening_odds: Mapped[Decimal | None] = mapped_column(ODDS)
    closing_odds: Mapped[Decimal | None] = mapped_column(ODDS)
    closing_captured_at: Mapped[dt.datetime | None] = _ts(required=False)
    clv: Mapped[Decimal | None] = mapped_column(PROB)
    fair_clv: Mapped[Decimal | None] = mapped_column(PROB)
    margin_at_close: Mapped[Decimal | None] = mapped_column(PROB)
    failed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at: Mapped[dt.datetime] = _created_at()


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (Index("notifications_user_created_idx", "user_id", "created_at"),)

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    link: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = _ts()
    read_at: Mapped[dt.datetime | None] = _ts(required=False)


class AuditEvent(Base):
    """APPEND-ONLY: who did what, when. UPDATE and DELETE are rejected by a trigger."""

    __tablename__ = "audit_events"
    __table_args__ = (
        Index("audit_events_at_idx", "at"),
        Index("audit_events_entity_idx", "entity_type", "entity_id"),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str | None] = _fk_optional("users.id")
    actor: Mapped[str] = mapped_column(Text, nullable=False)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    entity_type: Mapped[str | None] = mapped_column(Text)
    entity_id: Mapped[str | None] = mapped_column(Text)
    detail: Mapped[str] = mapped_column(Text, nullable=False)
    data: Mapped[Any | None] = mapped_column(JSONB)
    at: Mapped[dt.datetime] = _ts()


class Provenance(Base):
    """One row per ingested observation. ``content_key`` is unique, which makes re-ingestion
    idempotent. For odds it holds the provider timestamp, capture timestamp, latency and the stale
    flag of the matching immutable ``odds_snapshots`` row. No foreign keys: rows outlive what they
    point at."""

    __tablename__ = "ingestion_provenance"
    __table_args__ = (
        Index("ingestion_provenance_content_key_uq", "content_key", unique=True),
        Index("ingestion_provenance_entity_idx", "entity_type", "internal_id"),
    )

    id: Mapped[str] = _id()
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    #: fixture | lineup | player_stat | odds_snapshot
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)
    internal_id: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str] = mapped_column(Text, nullable=False)
    content_key: Mapped[str] = mapped_column(Text, nullable=False)
    provider_timestamp: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    captured_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)
    latency_ms: Mapped[int | None] = mapped_column(Integer)
    is_stale: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    raw_ref: Mapped[str | None] = mapped_column(Text)


class FeedHealth(Base):
    """Last success, last error and freshness status per ingestion feed."""

    __tablename__ = "ingestion_feed_health"

    feed_key: Mapped[str] = mapped_column(Text, primary_key=True)
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    last_attempt_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_success_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_error_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_error: Mapped[str | None] = mapped_column(Text)
    records_last_success: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: FRESH | STALE | NEVER
    freshness_status: Mapped[str] = mapped_column(Text, nullable=False, default="NEVER")
    stale_after_seconds: Mapped[int | None] = mapped_column(Integer)
    age_seconds: Mapped[int | None] = mapped_column(Integer)
    updated_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)


class DeadLetter(Base):
    """A provider payload that failed validation, with a reference to the raw archive."""

    __tablename__ = "ingestion_dead_letters"
    __table_args__ = (Index("ingestion_dead_letters_created_idx", "created_at"),)

    id: Mapped[str] = _id()
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    entity: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str | None] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    raw_ref: Mapped[str | None] = mapped_column(Text)
    payload_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)


# ---------------------------------------------------------------------------
# AI analyst (ADR 0020): words about a pick, never a probability, a stake or a bet
# ---------------------------------------------------------------------------


class AiLimits(Base):
    """One row (id 1): the caps that bound what the AI analyst can cost. Changed by the administrator."""

    __tablename__ = "ai_limits"
    __table_args__ = (
        CheckConstraint("id = 1", name="ai_limits_single_row_chk"),
        CheckConstraint("daily_per_person >= 0", name="ai_limits_daily_chk"),
        CheckConstraint("monthly_total >= 0", name="ai_limits_monthly_chk"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    daily_per_person: Mapped[int] = mapped_column(Integer, nullable=False)
    monthly_total: Mapped[int] = mapped_column(Integer, nullable=False)
    updated_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False, server_default=func.now())
    updated_by: Mapped[str | None] = mapped_column(Text)


class AiUsageDaily(Base):
    """Counts only (requests and tokens per person, UTC day and model). Never a prompt or an answer."""

    __tablename__ = "ai_usage_daily"

    user_id: Mapped[str] = mapped_column(Text, ForeignKey("users.id"), primary_key=True)
    day_utc: Mapped[dt.date] = mapped_column(Date, primary_key=True)
    model_id: Mapped[str] = mapped_column(Text, primary_key=True)
    requests: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    input_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default="0")
    output_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, server_default="0")


class AiAnalysis(Base):
    """One AI read or follow-up answer about a pick. The question itself is never stored.

    ``result`` holds the checked answer (facts, inferences, answer text). Rows older than 30 days may be
    purged (docs/DATA_MODEL.md); removing a person deletes theirs.
    """

    __tablename__ = "ai_analyses"
    __table_args__ = (
        CheckConstraint("kind in ('READ','QUESTION')", name="ai_analyses_kind_chk"),
        CheckConstraint(
            "status in ('PENDING','DONE','NO_KEY','REFUSED','FAILED')", name="ai_analyses_status_chk"
        ),
        CheckConstraint("provider in ('ANTHROPIC','OPENAI')", name="ai_analyses_provider_chk"),
        Index("ai_analyses_user_rec_idx", "user_id", "recommendation_id", "created_at"),
    )

    id: Mapped[str] = _id()
    user_id: Mapped[str] = _fk("users.id")
    recommendation_id: Mapped[str] = _fk("recommendations.id")
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    provider: Mapped[str] = mapped_column(Text, nullable=False)
    model_id: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    error_code: Mapped[str | None] = mapped_column(Text)
    result: Mapped[Any | None] = mapped_column(JSONB)
    served_by: Mapped[str | None] = mapped_column(Text)
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    #: False once the request was given back to the caps (no key, or the provider never answered).
    counted: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="true")
    created_at: Mapped[dt.datetime] = _ts()
    finished_at: Mapped[dt.datetime | None] = _ts(required=False)


IMMUTABLE_TABLES = ("odds_snapshots", "model_predictions", "recommendation_evidence", "audit_events")
