"""Liveness (GET /v1/health, public) and the System Health page (GET /v1/system/health)."""

from __future__ import annotations

import datetime as dt
import logging

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from betai.api.contracts import PublicHealthResponse
from betai.core.schemas import HealthReport
from betai.db import models as m
from betai.services.accounts import capabilities_by_provider
from betai.services.engine import DEMO_MODEL_VERSION
from betai.services.feeds import feed_statuses
from betai.util import iso
from betai.version import API_VERSION

log = logging.getLogger(__name__)


def database_ok(session: Session) -> bool:
    try:
        session.execute(text("select 1"))
        return True
    except Exception:
        # Health checks report DOWN rather than raise; the log keeps the reason.
        log.warning("database health check failed", exc_info=True)
        session.rollback()
        return False


def public_health(session: Session, now: dt.datetime) -> PublicHealthResponse:
    ok = database_ok(session)
    return PublicHealthResponse.model_validate(
        {
            "status": "OK" if ok else "DOWN",
            "database": "OK" if ok else "DOWN",
            "version": API_VERSION,
            "modelVersion": DEMO_MODEL_VERSION,
            "timeUtc": iso(now),
        }
    )


def system_health(session: Session, user_id: str) -> HealthReport:
    if not database_ok(session):
        return HealthReport.model_validate(
            {
                "status": "DOWN",
                "version": API_VERSION,
                "modelVersion": DEMO_MODEL_VERSION,
                "database": "DOWN",
                "feeds": [],
                "integrations": [],
                "recentAuditEvents": [],
            }
        )
    feeds = feed_statuses(session)
    providers = session.scalars(
        select(m.DataProvider)
        .where(m.DataProvider.kind.in_(["BOOKMAKER", "PAPER"]))
        .order_by(m.DataProvider.name)
    ).all()
    caps = capabilities_by_provider(session, [p.id for p in providers])
    audits = session.scalars(
        select(m.AuditEvent).where(m.AuditEvent.user_id == user_id).order_by(m.AuditEvent.at.desc()).limit(20)
    ).all()
    # Real feeds are not configured yet; that is expected, not a failure.
    degraded = any(f.status in ("DOWN", "DEGRADED") for f in feeds)
    return HealthReport.model_validate(
        {
            "status": "DEGRADED" if degraded else "OK",
            "version": API_VERSION,
            "modelVersion": DEMO_MODEL_VERSION,
            "database": "OK",
            "feeds": [f.model_dump(by_alias=True, mode="json") for f in feeds],
            "integrations": [
                {
                    "provider": p.name,
                    "capabilities": [c.model_dump(by_alias=True, mode="json") for c in caps.get(p.id, [])],
                }
                for p in providers
            ],
            "recentAuditEvents": [
                {
                    "atUtc": iso(a.at),
                    "actor": "You" if a.actor == user_id else a.actor,
                    "action": a.action,
                    "detail": a.detail,
                }
                for a in audits
            ],
        }
    )
