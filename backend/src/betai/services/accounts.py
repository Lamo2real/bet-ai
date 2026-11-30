"""GET /v1/accounts: bookmaker accounts (DEMO ones are fictional) and what each can do."""

from __future__ import annotations

from collections.abc import Iterable
from typing import get_args

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.schemas import BookmakerAccount, Capability, CapabilityEntry
from betai.db import models as m
from betai.services.bets import latest_wallet_state
from betai.util import iso_or_none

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


def list_accounts(session: Session, user_id: str) -> list[BookmakerAccount]:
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
    return out
