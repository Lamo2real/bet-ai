"""Read side of recommendations: rows to the core Recommendation shape."""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.api.errors import not_found
from betai.core.schemas import Recommendation, RecommendationFilter, RecommendationStatus
from betai.db import models as m
from betai.services.lookups import (
    RECOMMENDATION_STATUSES,
    as_literal,
    fixture_infos,
    player_infos,
    selection_infos,
    snapshot_to_quote,
)
from betai.util import iso, iso_or_none, money2, prob4, utc


def effective_status(status: str, expires_at: dt.datetime, now: dt.datetime) -> RecommendationStatus:
    """Stored status, except that an unanswered tip past its expiry time is EXPIRED."""
    if status == "AWAITING_USER" and utc(expires_at) <= utc(now):
        return "EXPIRED"
    return as_literal(RECOMMENDATION_STATUSES, status)


def _factor_dicts(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Stored weights are JSON numbers (floats); the contract wants exact Decimals."""
    return [{**f, "weight": Decimal(str(f["weight"]))} for f in raw]


def _assemble(session: Session, rows: Sequence[m.Recommendation], now: dt.datetime) -> list[Recommendation]:
    if not rows:
        return []
    ids = [r.id for r in rows]
    fx = fixture_infos(session, [r.fixture_id for r in rows])
    pl = player_infos(session, [r.player_id for r in rows])
    sel = selection_infos(session, [r.market_selection_id for r in rows])
    snaps = {
        s.id: s
        for s in session.scalars(
            select(m.OddsSnapshot).where(m.OddsSnapshot.id.in_([r.odds_snapshot_id for r in rows]))
        )
    }
    evidence: dict[str, list[dict[str, Any]]] = {}
    for e in session.scalars(
        select(m.RecommendationEvidence)
        .where(m.RecommendationEvidence.recommendation_id.in_(ids))
        .order_by(m.RecommendationEvidence.recommendation_id, m.RecommendationEvidence.position)
    ):
        evidence.setdefault(e.recommendation_id, []).append(
            {"kind": e.kind, "text": e.text, "source": e.source, "observedAtUtc": iso(e.observed_at)}
        )

    out: list[Recommendation] = []
    for r in rows:
        f, p, s, snap = (
            fx.get(r.fixture_id),
            pl.get(r.player_id),
            sel.get(r.market_selection_id),
            snaps.get(r.odds_snapshot_id),
        )
        if f is None or p is None or s is None or snap is None:
            raise RuntimeError(f"Recommendation {r.id} points at missing data.")
        out.append(
            Recommendation.model_validate(
                {
                    "id": r.id,
                    "status": effective_status(r.status, r.expires_at, now),
                    "mode": r.mode,
                    "dataSource": r.data_source,
                    "createdAtUtc": iso(r.created_at),
                    "expiresAtUtc": iso(r.expires_at),
                    "fixture": f.summary.model_dump(by_alias=True, mode="json"),
                    "player": p.summary.model_dump(by_alias=True, mode="json"),
                    "matchRole": r.match_role,
                    "tacticalChange": {"headline": r.tactical_headline, "evidence": evidence.get(r.id, [])},
                    "market": s.market.model_dump(by_alias=True, mode="json"),
                    "quote": snapshot_to_quote(snap, s.bookmaker).model_dump(by_alias=True, mode="json"),
                    "comparablePrices": r.comparable_prices,
                    "estimatedProbability": prob4(r.estimated_probability),
                    "modelProbability": prob4(r.model_probability),
                    "marketProbability": None
                    if r.market_probability is None
                    else prob4(r.market_probability),
                    "blendedProbability": None
                    if r.blended_probability is None
                    else prob4(r.blended_probability),
                    "blendVersion": r.blend_version,
                    "impliedProbability": prob4(r.implied_probability),
                    "marginAdjustedProbability": None
                    if r.margin_adjusted_probability is None
                    else prob4(r.margin_adjusted_probability),
                    "devigMethod": r.devig_method,
                    "expectedValue": prob4(r.expected_value),
                    "confidence": r.confidence,
                    "confidenceFactors": _factor_dicts(r.confidence_factors),
                    "proposedStake": {"amount": money2(r.proposed_stake), "currency": r.currency},
                    "stakeExplanation": r.stake_explanation,
                    "stakeCappedBy": r.stake_capped_by,
                    "potentialReturn": {"amount": money2(r.potential_return), "currency": r.currency},
                    "reasons": r.reasons,
                    "risks": r.risks,
                    "strategies": r.strategies,
                    "freshness": {
                        "lineupAtUtc": iso_or_none(r.lineup_at),
                        "statsAtUtc": iso_or_none(r.stats_at),
                        "oddsCheckedAtUtc": iso(r.odds_checked_at),
                    },
                    "modelVersion": r.model_version,
                }
            )
        )
    return out


def _status_prefilter(status: RecommendationStatus | None, now: dt.datetime) -> Any:
    """SQL condition that keeps only the rows that can have `status`, or None for no filter.

    The list used to load and assemble every tip the user ever had, then drop most of them. The
    status filter (the Home and Picks lists ask for AWAITING_USER every 30 s) now runs in the
    database, on the (user_id, status, created_at) index. It matches effective_status: an
    AWAITING_USER row past its expiry time counts as EXPIRED. The Python filter below still runs.
    """
    col = m.Recommendation.status
    if status is None:
        return None
    if status == "AWAITING_USER":
        # utc(now), as in effective_status: a naive `now` would otherwise be read by PostgreSQL in the
        # session time zone.
        return (col == "AWAITING_USER") & (m.Recommendation.expires_at > utc(now))
    if status == "EXPIRED":
        return col.in_(("EXPIRED", "AWAITING_USER"))
    return col == status


_STATUS_ORDER = {"AWAITING_USER": 0, "ACCEPTED": 1, "REJECTED": 2, "EXPIRED": 3, "INVALIDATED": 4}


def list_recommendations(
    session: Session, user_id: str, flt: RecommendationFilter, now: dt.datetime
) -> list[Recommendation]:
    query = select(m.Recommendation).where(m.Recommendation.user_id == user_id)
    status_rows = _status_prefilter(flt.status, now)
    if status_rows is not None:
        query = query.where(status_rows)
    rows = session.scalars(query).all()
    recs = _assemble(session, rows, now)
    kept = [
        r
        for r in recs
        if (flt.status is None or r.status == flt.status)
        and (flt.competition is None or r.fixture.competition == flt.competition)
        and (flt.bookmaker is None or r.quote.bookmaker == flt.bookmaker)
        and (flt.strategy is None or any(s.key == flt.strategy for s in r.strategies))
        and (flt.market is None or r.market.type == flt.market)
        and (flt.min_confidence is None or r.confidence >= flt.min_confidence)
    ]
    # Awaiting first, then newest first, then most trusted first.
    kept.sort(key=lambda r: (-r.confidence, r.id))
    kept.sort(key=lambda r: r.created_at_utc, reverse=True)
    kept.sort(key=lambda r: _STATUS_ORDER[r.status])
    return kept


def get_recommendation(session: Session, user_id: str, rec_id: str, now: dt.datetime) -> Recommendation:
    rows = session.scalars(
        select(m.Recommendation).where(m.Recommendation.id == rec_id, m.Recommendation.user_id == user_id)
    ).all()
    recs = _assemble(session, rows, now)
    if not recs:
        raise not_found("tip")
    return recs[0]


def get_recommendation_row(session: Session, user_id: str, rec_id: str) -> m.Recommendation | None:
    return session.scalars(
        select(m.Recommendation).where(m.Recommendation.id == rec_id, m.Recommendation.user_id == user_id)
    ).first()
