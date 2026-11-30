"""Settings and the STOP BETTING switch."""

from __future__ import annotations

import json
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Body, Depends, Response
from sqlalchemy.orm import Session

from betai.api.auth import require_user
from betai.api.contracts import ResetRequest, StopRequest, StopResponse
from betai.api.deps import AppContext, get_ctx, get_session
from betai.core.schemas import Settings
from betai.services.basics import AppUser
from betai.services.settings import get_settings, patch_settings, reset_settings_section, set_global_stop

router = APIRouter(dependencies=[Depends(require_user)])


@router.get("/v1/settings", response_model=Settings, summary="Current settings")
def read_settings(user: AppUser = Depends(require_user), session: Session = Depends(get_session)) -> Settings:
    return get_settings(session, user.id)


@router.patch(
    "/v1/settings",
    response_model=Settings,
    summary="Deep-merge patch, validated as a whole",
    description=(
        'Send only what changes, for example `{"picks": {"minConfidence": 70}}`. The merged result is '
        "validated as a whole and nothing is saved if it is not valid. LIVE mode cannot be switched on. "
        "Risky values are listed (URL-encoded JSON) in the `x-settings-warnings` response header."
    ),
)
def update_settings(
    response: Response,
    patch: Annotated[Any, Body(description="Partial settings object.")] = None,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Settings:
    settings, warnings = patch_settings(session, user.id, patch, ctx.now())
    # Warnings are informational; the UI asks "are you sure?" before sending risky values.
    if warnings:
        response.headers["x-settings-warnings"] = quote(json.dumps(warnings, separators=(",", ":")), safe="")
    return settings


@router.post("/v1/settings/reset", response_model=Settings, summary="Restore safe defaults for one section")
def reset_settings(
    body: ResetRequest,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Settings:
    return reset_settings_section(session, user.id, body.section, ctx.now())


@router.post("/v1/stop", response_model=StopResponse, summary="Global STOP BETTING switch")
def stop(
    body: StopRequest,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> StopResponse:
    settings = set_global_stop(session, user.id, body.stopped, ctx.now())
    return StopResponse(stopped=settings.money.global_stop, settings=settings)
