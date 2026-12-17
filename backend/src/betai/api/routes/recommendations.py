"""Inbox: list, detail, ACCEPT BET, DON'T BET."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from betai.api.auth import require_user
from betai.api.contracts import RecommendationListResponse
from betai.api.deps import AppContext, IdPath, execution_deps, get_ctx, get_session
from betai.api.limits import RATE_LIMITED_RESPONSE, accept_rate_limit, reject_rate_limit
from betai.core.schemas import (
    AcceptOutcome,
    AcceptRecommendationRequest,
    ApiError,
    MarketType,
    Recommendation,
    RecommendationFilter,
    RecommendationStatus,
    RejectRecommendationRequest,
)
from betai.services.basics import AppUser
from betai.services.execution import accept_recommendation, reject_recommendation
from betai.services.recommendations import get_recommendation, list_recommendations

router = APIRouter(dependencies=[Depends(require_user)])


@router.get(
    "/v1/recommendations",
    response_model=RecommendationListResponse,
    summary="Inbox list (filterable)",
)
def recommendations(
    status: Annotated[RecommendationStatus | None, Query()] = None,
    competition: Annotated[str | None, Query()] = None,
    bookmaker: Annotated[str | None, Query()] = None,
    strategy: Annotated[str | None, Query()] = None,
    market: Annotated[MarketType | None, Query()] = None,
    min_confidence: Annotated[int | None, Query(alias="minConfidence", ge=1, le=100)] = None,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> RecommendationListResponse:
    flt = RecommendationFilter(
        status=status,
        competition=competition,
        bookmaker=bookmaker,
        strategy=strategy,
        market=market,
        min_confidence=min_confidence,
    )
    return RecommendationListResponse(recommendations=list_recommendations(session, user.id, flt, ctx.now()))


@router.get(
    "/v1/recommendations/{id}",
    response_model=Recommendation,
    summary="One recommendation with its full evidence",
)
def recommendation(
    id: IdPath,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Recommendation:
    return get_recommendation(session, user.id, id, ctx.now())


@router.post(
    "/v1/recommendations/{id}/accept",
    response_model=AcceptOutcome,
    summary="ACCEPT BET (paper mode)",
    description=(
        "The only way a bet intent is created. Checks the price, the market terms, the limits and the "
        "STOP BETTING switch again, then places a PAPER bet. The answer says what really happened: "
        "SUBMITTED (with the intent and its state), NEEDS_REAPPROVAL (nothing placed) or BLOCKED. "
        "On AWS the bet is placed by the execution worker, so SUBMITTED can carry an intent that is "
        "still SUBMISSION_PENDING: read GET /v1/bets/{id} until it moves on."
    ),
    responses={429: {"model": ApiError, **RATE_LIMITED_RESPONSE}},
)
def accept(
    id: IdPath,
    body: AcceptRecommendationRequest,
    request: Request,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> AcceptOutcome:
    # First line on purpose: after body validation (a 400 never uses up a click), before any write.
    accept_rate_limit(request, user, ctx)
    return accept_recommendation(execution_deps(ctx, session), user.id, id, body)


@router.post(
    "/v1/recommendations/{id}/reject",
    response_model=Recommendation,
    summary="DON'T BET",
    responses={429: {"model": ApiError, **RATE_LIMITED_RESPONSE}},
)
def reject(
    id: IdPath,
    body: RejectRecommendationRequest | None = None,
    user: AppUser = Depends(require_user),
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> Recommendation:
    reject_rate_limit(user, ctx)
    request_body = body or RejectRecommendationRequest()
    return reject_recommendation(execution_deps(ctx, session), user.id, id, request_body)
