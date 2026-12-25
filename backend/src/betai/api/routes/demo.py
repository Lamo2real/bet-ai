"""Keeps the made-up DEMO matches going (never in prod)."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from betai.api.auth import require_user
from betai.api.contracts import DemoRefreshResponse
from betai.api.deps import AppContext, get_ctx, get_session
from betai.services.basics import AppUser

router = APIRouter(dependencies=[Depends(require_user)])


@router.post(
    "/v1/demo/refresh",
    response_model=DemoRefreshResponse,
    summary="Bring the DEMO matches up to date",
    description=(
        "Finishes made-up matches that ended, settles your PAPER bets on them and adds the next matches, "
        "then, on the next call, new tips. UPDATED means: call again. Does nothing when everything is "
        "current, and is safe to call again. It never places a bet and never erases anything. Answers "
        "OFF when there is no DEMO data (always in prod)."
    ),
)
def refresh_demo(
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> DemoRefreshResponse:
    from betai.seed.advance import advance_demo
    from betai.seed.demo import SeedRefused

    try:
        status = advance_demo(session, ctx.now(), user.id, stage=ctx.config.stage)
    except SeedRefused:
        status = "OFF"
    return DemoRefreshResponse(status=status)
