"""Response envelopes for the v1 API. Item shapes come from :mod:`betai.core.schemas`.

Shapes that core does not define (fixtures, performance, health, me, stop) live here. The web app
reads all of them through the types generated into apps/web/src/api/generated.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from betai.core.schemas import (
    BetIntentView,
    BookmakerAccount,
    CamelModel,
    DataSource,
    EdgeSummary,
    FixtureSummary,
    IsoUtc,
    MatchRole,
    Notification,
    PlayerSummary,
    Recommendation,
    Settings,
    StrategyPerformance,
)


class RecommendationListResponse(CamelModel):
    recommendations: list[Recommendation]


class BetListResponse(CamelModel):
    bets: list[BetIntentView]


class AccountListResponse(CamelModel):
    accounts: list[BookmakerAccount]


class NotificationListResponse(CamelModel):
    notifications: list[Notification]


LineupStatus = Literal["CONFIRMED", "EXPECTED", "UNKNOWN"]


class RoleChange(CamelModel):
    player: PlayerSummary
    match_role: MatchRole


class MonitoredFixture(CamelModel):
    fixture: FixtureSummary
    data_source: DataSource
    lineup_status: LineupStatus
    formation_home: str | None
    formation_away: str | None
    role_changes: list[RoleChange]
    lineup_updated_at_utc: IsoUtc | None


class MonitoredFixturesResponse(CamelModel):
    fixtures: list[MonitoredFixture]


class CalibrationBucketResponse(CamelModel):
    #: Label such as "20 to 30%".
    bucket: str
    #: Average predicted probability in the bucket, decimal string 0 to 1.
    predicted: str
    #: Share that actually happened, null when the bucket is empty.
    observed: str | None
    count: Annotated[int, Field(ge=0)]


class PerformanceResponse(CamelModel):
    strategies: list[StrategyPerformance]
    #: "Is there an edge?" over every finished paper bet.
    overall: EdgeSummary
    #: Picks not taken over all strategies, each selection counted once.
    not_taken: Annotated[int, Field(ge=0)]
    calibration: list[CalibrationBucketResponse]


class PublicHealthResponse(CamelModel):
    status: Literal["OK", "DEGRADED", "DOWN"]
    #: WAKING: the database is resuming after an idle pause (AWS dev). Try again after Retry-After.
    database: Literal["OK", "DOWN", "WAKING"]
    version: str
    model_version: str
    time_utc: IsoUtc


class MeResponse(CamelModel):
    id: str
    display_name: str
    email: str | None
    auth_mode: Literal["dev", "cognito"]
    role: Literal["USER", "ADMIN"]


class StopRequest(CamelModel):
    stopped: bool


class StopResponse(CamelModel):
    stopped: bool
    settings: Settings


class DemoRefreshResponse(CamelModel):
    #: UPDATED: read the pages again and ask once more. FRESH: nothing left to do.
    #: BUSY: another request is already doing it. OFF: no DEMO data here.
    status: Literal["UPDATED", "FRESH", "BUSY", "OFF"]


class ResetRequest(CamelModel):
    section: Literal["money", "picks", "alerts", "appearance"]
