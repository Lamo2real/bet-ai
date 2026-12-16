"""Read-only pages: health, me, overview, bets, fixtures, accounts, performance, notifications."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Response
from sqlalchemy.orm import Session

from betai.api.auth import require_user
from betai.api.contracts import (
    AccountListResponse,
    BetListResponse,
    MeResponse,
    MonitoredFixturesResponse,
    NotificationListResponse,
    PerformanceResponse,
    PublicHealthResponse,
)
from betai.api.deps import AppContext, get_ctx, get_session
from betai.core.schemas import (
    ApiError,
    BetIntentState,
    BetIntentView,
    ExecutionMode,
    HealthReport,
    Notification,
    Overview,
)
from betai.db.waking import RETRY_AFTER_SECONDS
from betai.services.accounts import list_accounts
from betai.services.basics import AppUser, list_notifications, mark_notification_read
from betai.services.bets import get_bet, list_bets
from betai.services.fixtures import list_monitored_fixtures
from betai.services.health import public_health, system_health
from betai.services.overview import get_overview
from betai.services.performance import get_performance

IdPath = Annotated[str, Path(min_length=1, max_length=128)]

public = APIRouter()
router = APIRouter(dependencies=[Depends(require_user)])


@public.get(
    "/v1/health",
    response_model=PublicHealthResponse,
    summary="Liveness and database status (no sign-in needed)",
    responses={
        503: {
            "model": PublicHealthResponse,
            "description": (
                "The database is not reachable (database DOWN), or it is waking up after an idle "
                "pause (database WAKING, with a Retry-After header in seconds)."
            ),
        }
    },
)
def health(
    response: Response, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> PublicHealthResponse:
    result = public_health(session, ctx.now())
    if result.status != "OK":
        response.status_code = 503
    if result.database == "WAKING":
        response.headers["Retry-After"] = str(RETRY_AFTER_SECONDS)
    return result


@router.get("/v1/me", response_model=MeResponse, summary="The signed-in user")
def me(user: AppUser = Depends(require_user), ctx: AppContext = Depends(get_ctx)) -> MeResponse:
    # The web contract knows two modes: the gateway mode is a Cognito sign-in too.
    mode: Literal["dev", "cognito"] = "dev" if ctx.config.auth_mode == "dev" else "cognito"
    role: Literal["USER", "ADMIN"] = "ADMIN" if user.role == "ADMIN" else "USER"
    return MeResponse(id=user.id, display_name=user.display_name, email=user.email, auth_mode=mode, role=role)


@router.get("/v1/overview", response_model=Overview, summary="Bankroll, exposure, P&L, ROI, feed health")
def overview(
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Overview:
    return get_overview(session, user.id, ctx.now())


@router.get("/v1/bets", response_model=BetListResponse, summary="Bet intents, paper and live")
def bets(
    mode: Annotated[ExecutionMode | None, Query()] = None,
    state: Annotated[BetIntentState | None, Query()] = None,
    user: AppUser = Depends(require_user),
    session: Session = Depends(get_session),
) -> BetListResponse:
    return BetListResponse(bets=list_bets(session, user.id, mode=mode, state=state))


@router.get(
    "/v1/bets/{id}",
    response_model=BetIntentView,
    summary="One bet intent with its state history and closing line value",
)
def bet(
    id: IdPath, user: AppUser = Depends(require_user), session: Session = Depends(get_session)
) -> BetIntentView:
    return get_bet(session, user.id, id)


@router.get(
    "/v1/fixtures",
    response_model=MonitoredFixturesResponse,
    summary="Monitored matches with lineups and role changes",
)
def fixtures(
    ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> MonitoredFixturesResponse:
    return list_monitored_fixtures(session, ctx.now())


@router.get(
    "/v1/accounts", response_model=AccountListResponse, summary="Bookmaker accounts and what each can do"
)
def accounts(
    user: AppUser = Depends(require_user),
    session: Session = Depends(get_session),
    ctx: AppContext = Depends(get_ctx),
) -> AccountListResponse:
    cloudbet = ctx.adapters.for_read("Cloudbet", "BALANCE")  # optional, read-only source
    return AccountListResponse(accounts=list_accounts(session, user.id, cloudbet, ctx.now()))


@router.get(
    "/v1/performance",
    response_model=PerformanceResponse,
    summary="Per-strategy results and calibration buckets",
)
def performance(
    user: AppUser = Depends(require_user), session: Session = Depends(get_session)
) -> PerformanceResponse:
    return get_performance(session, user.id)


@router.get("/v1/notifications", response_model=NotificationListResponse, summary="In-app notifications")
def notifications(
    user: AppUser = Depends(require_user), session: Session = Depends(get_session)
) -> NotificationListResponse:
    return NotificationListResponse(notifications=list_notifications(session, user.id))


@router.post(
    "/v1/notifications/{id}/read", response_model=Notification, summary="Mark a notification as read"
)
def read_notification(
    id: IdPath,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Notification:
    return mark_notification_read(session, user.id, id, ctx.now())


@router.get("/v1/system/health", response_model=HealthReport, summary="The System Health page")
def system_health_route(
    user: AppUser = Depends(require_user), session: Session = Depends(get_session)
) -> HealthReport:
    return system_health(session, user.id)


ERROR_RESPONSES: dict[int | str, dict[str, object]] = {
    400: {"model": ApiError, "description": "The request is not valid. Nothing was changed."},
    401: {"model": ApiError, "description": "Not signed in."},
    404: {"model": ApiError, "description": "Not found."},
    409: {"model": ApiError, "description": "The action conflicts with the current state."},
    429: {"model": ApiError, "description": "Too many requests."},
    503: {
        "model": ApiError,
        "description": (
            "DATABASE_WAKING: the database is waking up after an idle pause. "
            "Retry-After says how many seconds to wait."
        ),
    },
    500: {"model": ApiError, "description": "Something went wrong on our side."},
}
