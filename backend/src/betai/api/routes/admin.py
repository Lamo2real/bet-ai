"""Administrator routes: ``/v1/admin/...``. Every route needs the Cognito group ``admin``.

Who may sign in (create, turn off, delete a sign-in) is handled by the separate identity function
(``betai.admin_identity``) because the API has no route to Cognito. These routes cover the app's own
data about each person. See docs/MULTITENANCY.md for what the administrator can and cannot do.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, Response
from pydantic import Field
from sqlalchemy.orm import Session

from betai.api.auth import require_admin
from betai.api.contracts import (
    AccountListResponse,
    BetListResponse,
    NotificationListResponse,
    RecommendationListResponse,
)
from betai.api.deps import AppContext, IdPath, get_ctx, get_session
from betai.core.schemas import CamelModel, RecommendationFilter, Settings
from betai.services import admin as svc
from betai.services.accounts import list_accounts
from betai.services.basics import AppUser, list_notifications
from betai.services.bets import list_bets
from betai.services.recommendations import list_recommendations

router = APIRouter(dependencies=[Depends(require_admin)])


class AdminUserListResponse(CamelModel):
    users: list[svc.AdminUser]


class SyncRequest(CamelModel):
    sign_ins: list[svc.SignInInfo] = Field(max_length=500)


class StatusRequest(CamelModel):
    status: Literal["ACTIVE", "DISABLED"]


@router.get("/v1/admin/users", response_model=AdminUserListResponse, summary="Every person with an account")
def users(
    ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> AdminUserListResponse:
    return AdminUserListResponse(users=svc.list_users(session, ctx.now()))


@router.post(
    "/v1/admin/users/sync",
    response_model=AdminUserListResponse,
    summary="Bring the app's people in line with the sign-ins (safe to repeat)",
)
def sync(
    body: SyncRequest,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> AdminUserListResponse:
    return AdminUserListResponse(users=svc.sync_sign_ins(session, admin.id, body.sign_ins, ctx.now()))


@router.get("/v1/admin/users/{id}", response_model=svc.AdminUser, summary="One person")
def user(
    id: IdPath, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> svc.AdminUser:
    return svc.get_user(session, id, ctx.now())


@router.post(
    "/v1/admin/users/{id}/status", response_model=svc.AdminUser, summary="Turn a person's access off or on"
)
def status(
    id: IdPath,
    body: StatusRequest,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.AdminUser:
    return svc.set_status(session, admin.id, id, body.status, ctx.now())


@router.delete(
    "/v1/admin/users/{id}",
    response_model=svc.AdminUser,
    summary="Remove a person: clears their personal data, keeps the money records",
)
def remove(
    id: IdPath,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.AdminUser:
    return svc.remove_user(session, admin.id, id, ctx.now())


@router.get("/v1/admin/users/{id}/settings", response_model=Settings, summary="A person's settings")
def read_user_settings(id: IdPath, session: Session = Depends(get_session)) -> Settings:
    return svc.read_settings(session, id)


@router.patch(
    "/v1/admin/users/{id}/settings",
    response_model=Settings,
    summary="Change how the app looks for a person (nothing else)",
)
def change_user_settings(
    id: IdPath,
    patch: Annotated[object, Body(description="Partial settings object.")] = None,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Settings:
    return svc.change_settings(session, admin.id, id, patch, ctx.now())


@router.post(
    "/v1/admin/users/{id}/stop", response_model=Settings, summary="Switch STOP BETTING on for a person"
)
def stop_user_betting(
    id: IdPath,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Settings:
    return svc.stop_betting(session, admin.id, id, ctx.now())


@router.get(
    "/v1/admin/users/{id}/accounts", response_model=AccountListResponse, summary="A person's accounts"
)
def user_accounts(
    id: IdPath, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> AccountListResponse:
    svc.ensure_exists(session, id)
    return AccountListResponse(accounts=list_accounts(session, id, None, ctx.now()))


@router.get("/v1/admin/users/{id}/bets", response_model=BetListResponse, summary="A person's bets")
def user_bets(
    id: IdPath, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> BetListResponse:
    svc.ensure_exists(session, id)
    return BetListResponse(bets=list_bets(session, id))


@router.get(
    "/v1/admin/users/{id}/picks", response_model=RecommendationListResponse, summary="A person's picks"
)
def user_picks(
    id: IdPath, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> RecommendationListResponse:
    svc.ensure_exists(session, id)
    return RecommendationListResponse(
        recommendations=list_recommendations(session, id, RecommendationFilter(), ctx.now())
    )


@router.get(
    "/v1/admin/users/{id}/notifications",
    response_model=NotificationListResponse,
    summary="A person's notifications",
)
def user_notifications(
    id: IdPath, ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)
) -> NotificationListResponse:
    svc.ensure_exists(session, id)
    return NotificationListResponse(notifications=list_notifications(session, id))


@router.delete(
    "/v1/admin/users/{id}/notifications/{notification_id}", status_code=204, summary="Delete one notification"
)
def delete_user_notification(
    id: IdPath,
    notification_id: IdPath,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Response:
    svc.delete_notification(session, admin.id, id, notification_id, ctx.now())
    return Response(status_code=204)
