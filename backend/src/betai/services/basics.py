"""Users, the audit trail and in-app notifications.

* Dev auth uses one local user. Cognito users are created on first sign-in.
* The audit trail is append-only (database triggers reject UPDATE and DELETE).
* Never put secrets or account details in a notification title or body.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from betai.api.errors import not_found
from betai.core.schemas import Notification
from betai.db import models as m
from betai.util import iso, new_id


@dataclass(frozen=True)
class AppUser:
    id: str
    display_name: str
    email: str | None
    #: ADMIN is decided per request from the token (see api/auth.py), never read back from the database.
    role: str = "USER"
    status: str = "ACTIVE"


#: The one local user is the admin too, so the admin screens can be tried without a sign-in.
LOCAL_USER = AppUser(id="local-user", display_name="You", email=None, role="ADMIN")


def ensure_user(
    session: Session, *, user_id: str, auth_subject: str, display_name: str, email: str | None = None
) -> AppUser:
    """Make sure the user row exists. Returns the stored user (commits the insert)."""
    existing = session.scalars(select(m.User).where(m.User.auth_subject == auth_subject)).first()
    if existing is None:
        session.execute(
            pg_insert(m.User)
            .values(id=user_id, auth_subject=auth_subject, display_name=display_name, email=email)
            .on_conflict_do_nothing()
        )
        session.commit()
        existing = session.scalars(select(m.User).where(m.User.auth_subject == auth_subject)).one()
    return AppUser(
        id=existing.id,
        display_name=existing.display_name,
        email=existing.email,
        status=existing.status,
    )


# ---------------------------------------------------------------------------
# Audit
# ---------------------------------------------------------------------------


def audit(
    session: Session,
    *,
    user_id: str | None,
    actor: str,
    action: str,
    detail: str,
    at: dt.datetime,
    entity_type: str | None = None,
    entity_id: str | None = None,
    data: dict[str, Any] | None = None,
) -> None:
    """Add one audit event to the session (the caller commits)."""
    session.add(
        m.AuditEvent(
            id=new_id(),
            user_id=user_id,
            actor=actor,
            action=action,
            entity_type=entity_type,
            entity_id=entity_id,
            detail=detail,
            data=data,
            at=at,
        )
    )


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------


def notify(
    session: Session,
    *,
    user_id: str,
    kind: str,
    title: str,
    body: str,
    at: dt.datetime,
    link: str | None = None,
) -> None:
    """Add one notification to the session (the caller commits)."""
    session.add(
        m.Notification(
            id=new_id(),
            user_id=user_id,
            kind=kind,
            title=title,
            body=body,
            link=link,
            created_at=at,
            read_at=None,
        )
    )


def _to_api(row: m.Notification) -> Notification:
    return Notification.model_validate(
        {
            "id": row.id,
            "kind": row.kind,
            "title": row.title,
            "body": row.body,
            "createdAtUtc": iso(row.created_at),
            "read": row.read_at is not None,
            "link": row.link,
        }
    )


def list_notifications(session: Session, user_id: str) -> list[Notification]:
    rows = session.scalars(
        select(m.Notification)
        .where(m.Notification.user_id == user_id)
        .order_by(m.Notification.created_at.desc(), m.Notification.id)
        .limit(200)
    ).all()
    return [_to_api(r) for r in rows]


def mark_notification_read(
    session: Session, user_id: str, notification_id: str, now: dt.datetime
) -> Notification:
    row = session.scalars(
        update(m.Notification)
        .where(m.Notification.id == notification_id, m.Notification.user_id == user_id)
        .values(read_at=now)
        .returning(m.Notification)
    ).first()
    if row is None:
        raise not_found("notification")
    session.commit()
    return _to_api(row)
