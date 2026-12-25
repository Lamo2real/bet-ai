"""Settings service: stored as jsonb per user, always validated with the core Settings schema.

Uses core ``merge_settings``, ``reset_section`` and ``default_settings``. Every function that
writes commits its own transaction, except where noted: ``get_settings(lock_shared=True)``,
``get_settings_for_update`` and ``save_settings`` run inside the caller's transaction and never
commit it.
"""

from __future__ import annotations

import copy
import datetime as dt
from decimal import Decimal
from typing import Any
from zoneinfo import available_timezones

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from betai.api.errors import ApiHttpError, bad_request
from betai.core.schemas import Settings
from betai.core.settings import (
    SettingsSection,
    default_settings,
    merge_settings,
    reset_section,
    settings_warnings,
)
from betai.db import models as m
from betai.services.basics import audit, notify
from betai.services.bets import paper_wallet
from betai.util import new_id

LIVE_MODE_LOCKED_MESSAGE = (
    "Real-money (LIVE) mode cannot be switched on yet. It stays off until a real bookmaker is "
    "connected and tested. Practice (PAPER) mode stays on."
)

_LIMIT_KEYS = (
    ("maxStakePerBet", "max_stake_per_bet"),
    ("maxOpenExposure", "max_open_exposure"),
    ("maxDailyLoss", "max_daily_loss"),
    ("maxBetsPerDay", "max_bets_per_day"),
    ("maxStakePercentOfBankroll", "max_stake_percent_of_bankroll"),
)
#: Limits that are a count or a percentage, not money, so they are stored without a currency.
_UNITLESS_LIMIT_KEYS = frozenset({"maxBetsPerDay", "maxStakePercentOfBankroll"})


def get_settings(session: Session, user_id: str, *, lock_shared: bool = False) -> Settings:
    """Load the user's settings, creating the safe defaults on first use.

    ``lock_shared`` takes a row lock (FOR SHARE) so that a concurrent STOP BETTING change has to
    wait until this transaction ends. The execution service uses it while it moves a bet to
    SUBMISSION_PENDING, so every bet is either clearly before or clearly after a stop.

    With ``lock_shared`` this function never commits: the caller holds the per-user advisory lock
    in the same transaction, and a commit here would release that lock and the row lock before the
    exposure read and the intent insert. A missing row is then inserted with the defaults and read
    again under the lock; the caller's commit makes it durable. Any caller that already holds a
    lock must pass ``lock_shared=True``. Without it the defaults are committed at once, as before.
    """
    stmt = select(m.UserSettings).where(m.UserSettings.user_id == user_id)
    if lock_shared:
        stmt = stmt.with_for_update(read=True)
    row = session.scalars(stmt).first()
    if row is not None:
        return _parse_stored(row.settings)
    defaults = default_settings()
    session.execute(
        pg_insert(m.UserSettings)
        .values(user_id=user_id, settings=defaults.model_dump(by_alias=True, mode="json"))
        .on_conflict_do_nothing()
    )
    if not lock_shared:
        session.commit()
        return defaults
    # Inside the caller's locked transaction: no commit. Read the row again under the shared lock.
    # It is either the one inserted just now (held by this transaction until the caller commits) or
    # one another transaction committed first (for example STOP BETTING), which then wins.
    row = session.scalars(stmt.execution_options(populate_existing=True)).one()
    return _parse_stored(row.settings)


def get_settings_for_update(session: Session, user_id: str) -> Settings:
    """Load the settings under an exclusive row lock (SELECT ... FOR UPDATE), creating the row first.

    Every function that reads the whole settings document and writes it back uses this, so two
    writers (a settings change, a section reset, the STOP BETTING switch) run one after the other
    and the second one sees the first one's result. The lock is held until the caller commits.
    """
    session.execute(
        pg_insert(m.UserSettings)
        .values(user_id=user_id, settings=default_settings().model_dump(by_alias=True, mode="json"))
        .on_conflict_do_nothing()
    )
    row = session.scalars(
        select(m.UserSettings)
        .where(m.UserSettings.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()
    return _parse_stored(row.settings)


def _parse_stored(stored: Any) -> Settings:
    try:
        return Settings.model_validate(stored)
    except ValidationError:
        # Stored settings are broken (should never happen): safe defaults with STOP BETTING on.
        safe = default_settings()
        return safe.model_copy(update={"money": safe.money.model_copy(update={"global_stop": True})})


def save_settings(session: Session, user_id: str, value: Settings, now: dt.datetime) -> None:
    """Write settings as they are (already validated). The caller commits."""
    wire = value.model_dump(by_alias=True, mode="json")
    session.execute(
        pg_insert(m.UserSettings)
        .values(user_id=user_id, settings=wire, updated_at=now)
        .on_conflict_do_update(
            index_elements=[m.UserSettings.user_id], set_={"settings": wire, "updated_at": now}
        )
    )


def _record_limit_changes(
    session: Session, user_id: str, before: Settings, after: Settings, now: dt.datetime
) -> None:
    for wire_key, attr in _LIMIT_KEYS:
        a = str(getattr(before.money.limits, attr))
        b = str(getattr(after.money.limits, attr))
        if a != b or before.money.currency != after.money.currency:
            session.add(
                m.RiskLimit(
                    id=new_id(),
                    user_id=user_id,
                    limit_key=wire_key,
                    value=Decimal(b),
                    currency=None if wire_key in _UNITLESS_LIMIT_KEYS else after.money.currency,
                    effective_from=now,
                )
            )


def _assert_not_live(s: Settings) -> None:
    if s.money.mode == "LIVE":
        raise ApiHttpError(
            400,
            "VALIDATION_ERROR",
            LIVE_MODE_LOCKED_MESSAGE,
            [{"path": "money.mode", "message": LIVE_MODE_LOCKED_MESSAGE}],
        )


def _assert_currency_change_allowed(
    session: Session, user_id: str, before: Settings, after: Settings
) -> None:
    """A currency change is refused while the practice wallet is in another currency."""
    if after.money.currency == before.money.currency:
        return
    wallet = paper_wallet(session, user_id)
    if wallet is not None and wallet.currency != after.money.currency:
        message = (
            f"Your practice wallet is in {wallet.currency}, so the currency cannot be changed to "
            f"{after.money.currency} while that wallet exists."
        )
        raise ApiHttpError(400, "VALIDATION_ERROR", message, [{"path": "money.currency", "message": message}])


def _assert_time_zone_known(before: Settings, after: Settings) -> None:
    """Only a changed value is checked, so an odd value stored earlier never blocks other changes."""
    zone = after.appearance.time_zone
    if zone != before.appearance.time_zone and zone not in available_timezones():
        message = "That time zone is not known. Pick one from the list, for example Europe/Stockholm."
        raise ApiHttpError(
            400, "VALIDATION_ERROR", message, [{"path": "appearance.timeZone", "message": message}]
        )


#: Where alerts are sent. Never copied into the audit trail: it is append-only, so the value would
#: stay there after the person is removed.
_CONTACT_PATHS = (
    ("alerts", "channels", "email", "address"),
    ("alerts", "channels", "telegram", "chatId"),
)


def _without_contacts(patch: dict[str, Any]) -> dict[str, Any]:
    """A copy of a valid patch for the audit trail: a contact value reads 'changed', or null if cleared."""
    out = copy.deepcopy(patch)
    for *parents, leaf in _CONTACT_PATHS:
        node: Any = out
        for key in parents:
            node = node.get(key) if isinstance(node, dict) else None
        if isinstance(node, dict) and node.get(leaf) is not None:
            node[leaf] = "changed"
    return out


def patch_settings(
    session: Session, user_id: str, patch: Any, now: dt.datetime, *, actor: str | None = None
) -> tuple[Settings, list[dict[str, str]]]:
    """Merge a patch. ``actor`` is who made the change (the person, unless the administrator did)."""
    if not isinstance(patch, dict):
        raise bad_request(
            'Send the settings you want to change as an object, for example {"picks": {"minConfidence": 70}}.'
        )
    current = get_settings_for_update(session, user_id)
    try:
        nxt = merge_settings(current, patch)  # raises ValidationError (400), nothing is saved
        _assert_not_live(nxt)
        _assert_time_zone_known(current, nxt)
        _assert_currency_change_allowed(session, user_id, current, nxt)
    except (ValidationError, ApiHttpError):
        session.rollback()  # release the row lock
        raise
    save_settings(session, user_id, nxt, now)
    _record_limit_changes(session, user_id, current, nxt, now)
    audit(
        session,
        user_id=user_id,
        actor=actor or user_id,
        action="SETTINGS_UPDATED",
        entity_type="user_settings",
        entity_id=user_id,
        detail="Settings were changed.",
        data={"patch": _without_contacts(patch)},
        at=now,
    )
    session.commit()
    return nxt, settings_warnings(nxt, current)


def reset_settings_section(
    session: Session, user_id: str, section: SettingsSection, now: dt.datetime
) -> Settings:
    current = get_settings_for_update(session, user_id)
    nxt = reset_section(current, section)
    try:
        _assert_currency_change_allowed(session, user_id, current, nxt)
    except ApiHttpError:
        session.rollback()
        raise
    save_settings(session, user_id, nxt, now)
    _record_limit_changes(session, user_id, current, nxt, now)
    audit(
        session,
        user_id=user_id,
        actor=user_id,
        action="SETTINGS_RESET",
        entity_type="user_settings",
        entity_id=user_id,
        detail=f'The "{section}" settings were reset to safe values.',
        data={"section": section},
        at=now,
    )
    session.commit()
    return nxt


def set_global_stop(
    session: Session, user_id: str, stopped: bool, now: dt.datetime, *, actor: str | None = None
) -> Settings:
    """Switch STOP BETTING. ``actor`` is the administrator's id when they switched it on for the person."""
    by_admin = actor is not None and actor != user_id
    current = get_settings_for_update(session, user_id)
    wire = current.model_dump(by_alias=True, mode="json")
    wire["money"]["globalStop"] = stopped
    nxt = Settings.model_validate(wire)
    save_settings(session, user_id, nxt, now)
    audit(
        session,
        user_id=user_id,
        actor=actor or user_id,
        action="GLOBAL_STOP_ON" if stopped else "GLOBAL_STOP_OFF",
        entity_type="user_settings",
        entity_id=user_id,
        detail=(
            "STOP BETTING was switched on. No new bets can be placed."
            if stopped
            else "STOP BETTING was switched off. Bets are allowed again."
        ),
        at=now,
    )
    notify(
        session,
        user_id=user_id,
        kind="RISK_LIMIT",
        title="Betting is stopped" if stopped else "Betting is allowed again",
        body=(
            "The administrator switched on STOP BETTING for you. "
            "No new bets will be placed until you switch it off."
            if by_admin
            else "You switched on STOP BETTING. No new bets will be placed until you switch it off."
            if stopped
            else "You switched off STOP BETTING. Bets you accept can be placed again."
        ),
        link="/settings",
        at=now,
    )
    session.commit()
    return nxt
