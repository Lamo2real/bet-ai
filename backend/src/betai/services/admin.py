"""What the administrator can do with other people's accounts.

Every function takes the id of the person it acts on and writes an audit event (actor
``admin:<id>``). Rules that keep this safe:

* The administrator never accepts or places a bet for someone else, and cannot switch a person's
  STOP BETTING off or change their money limits. Those stay the owner's own decision.
* Money records (recommendations, bet intents, bets, settlements, decisions, the audit trail) are
  append-only. They are shown, never edited or deleted. Removing a person clears their personal data
  and sign-in and keeps those records, under a name that no longer identifies them.
* The administrator cannot disable or remove their own account.
"""

from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from pydantic import Field
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from betai.admin_identity.validate import SUB, InvalidInput, clean_email, safe_name
from betai.api.errors import ApiHttpError, bad_request, not_found
from betai.core.schemas import CamelModel, IsoUtc, Settings
from betai.db import models as m
from betai.services.basics import audit
from betai.services.settings import (
    get_settings,
    get_settings_for_update,
    patch_settings,
    save_settings,
    set_global_stop,
)
from betai.util import iso, new_id

#: The only part of a person's settings the administrator may change: how the app looks. Everything
#: that can affect a bet (money, picks and their tolerances) or where alerts are sent is the owner's.
#: One appearance field is also the owner's: ``timeZone``, because it moves the daily limit window.
ADMIN_EDITABLE_SECTIONS = frozenset({"appearance"})


class AdminUser(CamelModel):
    id: str
    #: The sign-in id (the Cognito sub). The admin screen joins on it with the list of sign-ins.
    sign_in_id: str
    display_name: str
    email: str | None
    role: Literal["USER", "ADMIN"]
    status: Literal["ACTIVE", "DISABLED", "REMOVED"]
    created_at_utc: IsoUtc
    last_seen_at_utc: IsoUtc | None
    picks_waiting: int
    bets: int
    accounts: int


def _count(session: Session, column: Any, user_id: str, *extra: Any) -> int:
    return int(
        session.scalar(select(func.count()).select_from(column.class_).where(column == user_id, *extra)) or 0
    )


def _to_admin_user(session: Session, row: m.User, now: dt.datetime) -> AdminUser:
    return AdminUser(
        id=row.id,
        sign_in_id=row.auth_subject,
        display_name=row.display_name,
        email=row.email,
        role=row.role,
        status=row.status,
        created_at_utc=iso(row.created_at),
        last_seen_at_utc=iso(row.last_seen_at) if row.last_seen_at else None,
        picks_waiting=_count(
            session,
            m.Recommendation.user_id,
            row.id,
            m.Recommendation.status == "AWAITING_USER",
            m.Recommendation.expires_at > now,
        ),
        bets=_count(session, m.BetIntent.user_id, row.id),
        accounts=_count(session, m.BookmakerAccount.user_id, row.id),
    )


def list_users(session: Session, now: dt.datetime) -> list[AdminUser]:
    rows = session.scalars(select(m.User).order_by(m.User.created_at, m.User.id)).all()
    return [_to_admin_user(session, r, now) for r in rows]


class SignInInfo(CamelModel):
    """What the identity function says about one sign-in. Cognito is the source of truth for these."""

    sign_in_id: str = Field(min_length=8, max_length=64)
    email: str | None = Field(default=None, max_length=320)
    name: str | None = Field(default=None, max_length=200)


def sync_sign_ins(
    session: Session, admin_id: str, items: list[SignInInfo], now: dt.datetime
) -> list[AdminUser]:
    """Make the app's rows match the sign-ins: add the missing ones and bring names and emails up to date.

    Safe to repeat: it changes nothing when nothing differs, so a failed step is fixed by the next
    run. A removed person is never brought back, and roles and statuses are never touched here.
    """
    for item in items:
        # One odd sign-in (an address or name the owner never typed, such as one made in the console)
        # must not stop everyone else, so it is skipped or made safe here instead of failing the call.
        if not SUB.match(item.sign_in_id):
            continue
        try:
            email = clean_email(item.email) if item.email else None
        except InvalidInput:
            email = None
        name = safe_name(item.name) if item.name else None
        row = session.scalars(select(m.User).where(m.User.auth_subject == item.sign_in_id)).first()
        if row is None:
            # Conflict safe: the person's first sign-in may be creating the same row right now.
            inserted = session.execute(
                pg_insert(m.User)
                .values(
                    id=new_id(),
                    auth_subject=item.sign_in_id,
                    display_name=name or email or "New person",
                    email=email,
                )
                .on_conflict_do_nothing(index_elements=[m.User.auth_subject])
                .returning(m.User.id)
            )
            row = session.scalars(select(m.User).where(m.User.auth_subject == item.sign_in_id)).one()
            if inserted.first() is not None:
                note = "The administrator added this person."
                _note(session, admin_id, row.id, "ADMIN_USER_ADDED", note, now)
            continue
        if row.status == "REMOVED":
            continue
        # A row made on first sign-in has no name yet: it carries the sign-in id (or "You").
        placeholder = row.display_name in (item.sign_in_id, "You")
        wanted = name or (email if placeholder else None)
        if wanted and row.display_name != wanted:
            row.display_name = wanted
            _note(session, admin_id, row.id, "ADMIN_USER_RENAMED", "The name was updated.", now)
        if email and row.email is None:
            row.email = email
    session.commit()
    return list_users(session, now)


def _target(session: Session, user_id: str) -> m.User:
    row = session.get(m.User, user_id)
    if row is None:
        raise not_found("user")
    return row


def _refuse_admin(row: m.User) -> None:
    if row.role == "ADMIN":
        raise ApiHttpError(
            409, "CANNOT_CHANGE_ADMIN", "An administrator account cannot be turned off or removed here."
        )


def ensure_exists(session: Session, user_id: str) -> None:
    """404 when there is no such person (the read routes use it before they list anything)."""
    _target(session, user_id)


def get_user(session: Session, user_id: str, now: dt.datetime) -> AdminUser:
    return _to_admin_user(session, _target(session, user_id), now)


def _note(session: Session, admin_id: str, target: str, action: str, detail: str, now: dt.datetime) -> None:
    audit(
        session,
        user_id=target,
        actor=f"admin:{admin_id}",
        action=action,
        entity_type="user",
        entity_id=target,
        detail=detail,
        at=now,
    )


def set_status(session: Session, admin_id: str, user_id: str, status: str, now: dt.datetime) -> AdminUser:
    """Turn a person's access off (data kept) or back on."""
    if status not in ("ACTIVE", "DISABLED"):
        raise bad_request("Status must be ACTIVE or DISABLED.")
    if user_id == admin_id:
        raise ApiHttpError(409, "CANNOT_CHANGE_SELF", "You cannot turn off your own account.")
    row = _target(session, user_id)
    _refuse_admin(row)
    if row.status == "REMOVED":
        raise ApiHttpError(409, "USER_REMOVED", "This person was removed. Add them again as a new user.")
    row.status = status
    _note(
        session,
        admin_id,
        user_id,
        "ADMIN_USER_DISABLED" if status == "DISABLED" else "ADMIN_USER_ENABLED",
        "The administrator turned this account off."
        if status == "DISABLED"
        else "The administrator turned this account back on.",
        now,
    )
    session.commit()
    return _to_admin_user(session, row, now)


def remove_user(session: Session, admin_id: str, user_id: str, now: dt.datetime) -> AdminUser:
    """Clear the personal data and close the account. Money records stay (append-only)."""
    if user_id == admin_id:
        raise ApiHttpError(409, "CANNOT_CHANGE_SELF", "You cannot remove your own account.")
    row = _target(session, user_id)
    _refuse_admin(row)
    if row.status == "REMOVED":
        return _to_admin_user(session, row, now)  # Already done: repeating a half finished removal is safe.
    session.execute(delete(m.Notification).where(m.Notification.user_id == user_id))
    # AI analyst answers may repeat what the person asked, so they go too (usage counts stay: numbers only).
    session.execute(delete(m.AiAnalysis).where(m.AiAnalysis.user_id == user_id))
    # The settings row stays: a queued bet must still find STOP BETTING on (a missing row would
    # silently come back as the defaults). Only the personal contact details are cleared.
    current = get_settings_for_update(session, user_id)
    wire = current.model_dump(by_alias=True, mode="json")
    wire["money"]["globalStop"] = True
    wire["alerts"]["channels"]["email"]["address"] = None
    wire["alerts"]["channels"]["telegram"]["chatId"] = None
    save_settings(session, user_id, Settings.model_validate(wire), now)
    row.status = "REMOVED"
    row.role = "USER"
    row.display_name = "Removed user"
    row.email = None
    # The sign-in subject is kept so the same person can never be mapped back onto this row by accident.
    _note(session, admin_id, user_id, "ADMIN_USER_REMOVED", "The administrator removed this account.", now)
    session.commit()
    return _to_admin_user(session, row, now)


def read_settings(session: Session, user_id: str) -> Settings:
    _target(session, user_id)
    return get_settings(session, user_id)


def change_settings(session: Session, admin_id: str, user_id: str, patch: Any, now: dt.datetime) -> Settings:
    row = _target(session, user_id)
    if row.status == "REMOVED":
        raise ApiHttpError(409, "USER_REMOVED", "This person was removed.")
    if not isinstance(patch, dict):
        raise bad_request("Send the settings to change as an object.")
    blocked = sorted(patch.keys() - ADMIN_EDITABLE_SECTIONS)
    if blocked:
        raise ApiHttpError(
            403,
            "OWNER_ONLY",
            "Only how the app looks can be changed for someone else. Money, picks and alert settings "
            "can only be changed by the person themselves.",
            details={"sections": blocked},
        )
    appearance = patch.get("appearance")
    if user_id != admin_id and isinstance(appearance, dict) and "timeZone" in appearance:
        raise ApiHttpError(
            403,
            "OWNER_ONLY",
            "The time zone decides when a person's daily limits start again, so only they can change it.",
            details={"fields": ["appearance.timeZone"]},
        )
    settings, _warnings = patch_settings(session, user_id, patch, now, actor=f"admin:{admin_id}")
    return settings


def stop_betting(session: Session, admin_id: str, user_id: str, now: dt.datetime) -> Settings:
    """Switch STOP BETTING ON for a person. Only on: lifting it is the owner's decision."""
    _target(session, user_id)
    return set_global_stop(session, user_id, True, now, actor=f"admin:{admin_id}")


def delete_notification(
    session: Session, admin_id: str, user_id: str, notification_id: str, now: dt.datetime
) -> None:
    _target(session, user_id)
    result = session.execute(
        delete(m.Notification).where(m.Notification.id == notification_id, m.Notification.user_id == user_id)
    )
    if result.rowcount == 0:  # type: ignore[attr-defined]
        raise not_found("notification")
    _note(
        session,
        admin_id,
        user_id,
        "ADMIN_NOTIFICATION_DELETED",
        "The administrator deleted a notification.",
        now,
    )
    session.commit()
