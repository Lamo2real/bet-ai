"""Where ACCEPT BET gets the current price from.

``DemoOddsSource`` reads the latest odds_snapshots row (DEMO data). A licensed odds feed or
bookmaker API will implement the same interface later. Tests can wrap it to simulate odds
moving or markets closing.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.orm import Session

from betai.core.schemas import MarketSpec, OddsQuote
from betai.services.lookups import latest_snapshot, selection_infos, snapshot_to_quote


@dataclass(frozen=True)
class CurrentQuote:
    quote: OddsQuote | None
    market: MarketSpec | None
    player_id: str | None


class OddsSource(Protocol):
    name: str

    def current_quote(self, session: Session, market_selection_id: str, now: dt.datetime) -> CurrentQuote:
        """Latest price and market terms for one selection."""
        ...


class DemoOddsSource:
    name = "DEMO odds (latest stored snapshot)"

    def current_quote(self, session: Session, market_selection_id: str, now: dt.datetime) -> CurrentQuote:
        info = selection_infos(session, [market_selection_id]).get(market_selection_id)
        if info is None:
            return CurrentQuote(None, None, None)
        snap = latest_snapshot(session, market_selection_id, now)
        return CurrentQuote(
            quote=snapshot_to_quote(snap, info.bookmaker) if snap else None,
            market=info.market,
            player_id=info.player_id,
        )
