"""GET /v1/accounts: bookmaker accounts (DEMO ones are fictional) and what each can do."""

from __future__ import annotations

import datetime as dt
import os
from collections.abc import Iterable
from typing import get_args

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.adapters import CloudbetReadAdapter
from betai.core.schemas import BookmakerAccount, Capability, CapabilityEntry, CapabilityStatus
from betai.db import models as m
from betai.services.bets import latest_wallet_state
from betai.util import iso, iso_or_none, utc

_CAPABILITY_ORDER = list(get_args(Capability))


def capabilities_by_provider(
    session: Session, provider_ids: Iterable[str]
) -> dict[str, list[CapabilityEntry]]:
    wanted = list(dict.fromkeys(provider_ids))
    out: dict[str, list[CapabilityEntry]] = {}
    if not wanted:
        return out
    rows = session.scalars(select(m.BookmakerCapability).where(m.BookmakerCapability.provider_id.in_(wanted)))
    for r in rows:
        if r.capability not in _CAPABILITY_ORDER:
            continue
        out.setdefault(r.provider_id, []).append(
            CapabilityEntry.model_validate({"capability": r.capability, "status": r.status})
        )
    for entries in out.values():
        entries.sort(key=lambda c: _CAPABILITY_ORDER.index(c.capability))
    return out


#: Currency shown for the Cloudbet row. The documented test currency PLAY_EUR does not fit the app's 3 to 6
#: character currency code, so it cannot be shown here (see docs/BOOKMAKER_CLOUDBET.md). Override with
#: ``CLOUDBET_ACCOUNT_CURRENCY``.
CLOUDBET_ACCOUNT_CURRENCY_DEFAULT = "USDT"


def _cap_key(item: tuple[Capability, CapabilityStatus]) -> int:
    return _CAPABILITY_ORDER.index(item[0])


def cloudbet_account(read: CloudbetReadAdapter, now: dt.datetime) -> BookmakerAccount:
    """Optional Cloudbet row (read only). PENDING_CREDENTIALS when no API key is configured."""
    currency = os.environ.get("CLOUDBET_ACCOUNT_CURRENCY", CLOUDBET_ACCOUNT_CURRENCY_DEFAULT)
    view = read.account_view(currency)
    balance = (
        None if view.balance is None else {"amount": format(view.balance, "f"), "currency": view.currency}
    )
    return BookmakerAccount.model_validate(
        {
            "id": "cloudbet-read-only",
            "provider": "Cloudbet",
            "displayName": "Cloudbet (read only)",
            "connection": view.connection,
            "currency": view.currency,
            "balance": balance,
            "availableBalance": None,
            "openExposure": None,
            "balanceAtUtc": iso(utc(now)) if balance is not None else None,
            "capabilities": [
                {"capability": c, "status": st} for c, st in sorted(view.capabilities.items(), key=_cap_key)
            ],
            "dataSource": "LIVE",
        }
    )


def list_accounts(
    session: Session,
    user_id: str,
    cloudbet: CloudbetReadAdapter | None = None,
    now: dt.datetime | None = None,
) -> list[BookmakerAccount]:
    rows = session.execute(
        select(m.BookmakerAccount, m.DataProvider)
        .join(m.DataProvider, m.DataProvider.id == m.BookmakerAccount.provider_id)
        .where(m.BookmakerAccount.user_id == user_id)
        .order_by(m.BookmakerAccount.created_at, m.BookmakerAccount.display_name)
    ).all()
    caps = capabilities_by_provider(session, [p.id for _, p in rows])
    out: list[BookmakerAccount] = []
    for a, provider in rows:
        w = latest_wallet_state(session, a.id)
        out.append(
            BookmakerAccount.model_validate(
                {
                    "id": a.id,
                    "provider": provider.name,
                    "displayName": a.display_name,
                    "connection": a.connection,
                    "currency": a.currency,
                    "balance": None if w is None else {"amount": w.balance, "currency": w.currency},
                    "availableBalance": None
                    if w is None
                    else {"amount": w.available, "currency": w.currency},
                    "openExposure": None
                    if w is None
                    else {"amount": w.open_exposure, "currency": w.currency},
                    "balanceAtUtc": iso_or_none(w.at if w else None),
                    "capabilities": [
                        c.model_dump(by_alias=True, mode="json") for c in caps.get(provider.id, [])
                    ],
                    "dataSource": a.data_source,
                }
            )
        )
    if cloudbet is not None:
        out.append(cloudbet_account(cloudbet, now or dt.datetime.now(dt.UTC)))
    return out
