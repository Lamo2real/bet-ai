"""The optional AI analyst (ADR 0020): ``/v1/ai/...``, ``/v1/recommendations/{id}/analysis`` and the
administrator's caps under ``/v1/admin/ai/limits``.

Read only: these routes call ``betai.services.ai_analyst`` and nothing else. They never reach the
bet execution service or an adapter (``tests/ai/test_ai_boundaries.py``). The AI keys themselves are
handled by a separate function (``betai.ai.keys_admin``), because the API holds no secrets rights.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response
from sqlalchemy.orm import Session

from betai.api.auth import require_admin, require_user
from betai.api.deps import AppContext, get_ctx, get_session
from betai.api.limits import RATE_LIMITED_RESPONSE, ai_rate_limit
from betai.core.schemas import ApiError, CamelModel
from betai.services import ai_analyst as svc
from betai.services.basics import AppUser

IdPath = Annotated[str, Path(min_length=1, max_length=128)]

router = APIRouter(dependencies=[Depends(require_user)])
admin_router = APIRouter(dependencies=[Depends(require_admin)])


class AnalysisListResponse(CamelModel):
    analyses: list[svc.Analysis]


@router.get(
    "/v1/ai/usage",
    response_model=svc.AiUsageToday,
    summary="AI analyst: is it on, which model you chose, and how many reads you used today",
)
def usage(
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.AiUsageToday:
    return svc.usage_today(session, user.id, ctx.now(), ctx.ai_runner)


@router.get(
    "/v1/recommendations/{id}/analysis",
    response_model=AnalysisListResponse,
    summary="AI reads of this pick you asked for before (newest first, at most 5)",
)
def analyses(
    id: IdPath,
    user: AppUser = Depends(require_user),
    session: Session = Depends(get_session),
) -> AnalysisListResponse:
    return AnalysisListResponse(analyses=svc.latest_analyses(session, user.id, id))


@router.post(
    "/v1/recommendations/{id}/analysis",
    response_model=svc.Analysis,
    status_code=202,
    summary="Ask the AI analyst for a read of this pick, or a follow-up answer",
    description=(
        "Writes words only: it never creates a bet intent, never places a bet and never changes a stake "
        "or a setting. Uses the model chosen in Settings (picks.aiModel). The answer comes back later: "
        "read GET /v1/recommendations/{id}/analysis/{analysisId} until the status is no longer PENDING. "
        "A recent read of the same pick by the same model is reused (reused = true). AI written, can be "
        "wrong, not financial advice."
    ),
    responses={
        200: {"model": svc.Analysis, "description": "Already finished (reused or answered at once)."},
        409: {"model": ApiError, "description": "No AI model chosen in Settings."},
        429: {"model": ApiError, **RATE_LIMITED_RESPONSE},
        503: {"model": ApiError, "description": "The AI analyst is switched off or unreachable."},
    },
)
def ask(
    id: IdPath,
    body: svc.AnalysisRequest,
    response: Response,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.Analysis:
    ai_rate_limit(user, ctx)
    result = svc.request_analysis(session, user.id, id, body, ctx.now(), ctx.ai_runner)
    if result.status != "PENDING":
        response.status_code = 200
    return result


@router.get(
    "/v1/recommendations/{id}/analysis/{analysis_id}",
    response_model=svc.Analysis,
    summary="One AI read of this pick (picks up the answer when it is ready)",
)
def analysis(
    id: IdPath,
    analysis_id: IdPath,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.Analysis:
    return svc.get_analysis(session, user.id, id, analysis_id, ctx.now(), ctx.ai_runner)


@admin_router.get(
    "/v1/admin/ai/limits",
    response_model=svc.AiLimitsView,
    summary="AI analyst caps and this month's usage (counts only)",
)
def limits(ctx: AppContext = Depends(get_ctx), session: Session = Depends(get_session)) -> svc.AiLimitsView:
    return svc.limits_view(session, ctx.now())


@admin_router.patch(
    "/v1/admin/ai/limits",
    response_model=svc.AiLimitsView,
    summary="Change the AI analyst caps (per person per day, and the monthly total for everyone)",
)
def change_limits(
    body: svc.AiLimitsPatch,
    admin: AppUser = Depends(require_admin),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> svc.AiLimitsView:
    return svc.change_limits(session, admin.id, body, ctx.now())
