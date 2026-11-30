"""Feed status for the Overview and System Health pages.

Until licensed feeds are connected, the honest answer is: DEMO data is available, the real
providers are NOT_CONFIGURED.
"""

from __future__ import annotations

import datetime as dt

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from betai.core.schemas import Feed
from betai.db import models as m
from betai.util import iso_or_none


def feed_statuses(session: Session) -> list[Feed]:
    odds_at = session.scalars(
        select(func.max(m.OddsSnapshot.captured_at)).where(m.OddsSnapshot.data_source == "DEMO")
    ).one()
    lineup_at = session.scalars(
        select(func.max(m.Lineup.published_at)).where(m.Lineup.data_source == "DEMO")
    ).one()
    stats_at = session.scalars(
        select(func.max(m.PlayerMatchStatistic.recorded_at)).where(
            m.PlayerMatchStatistic.data_source == "DEMO"
        )
    ).one()
    candidates: list[dt.datetime] = [d for d in (lineup_at, stats_at) if d is not None]
    football_at = max(candidates) if candidates else None

    def feed(name: str, status: str, at: dt.datetime | None) -> Feed:
        return Feed.model_validate({"name": name, "status": status, "lastUpdateUtc": iso_or_none(at)})

    return [
        feed(
            "DEMO football data (made-up matches and players)",
            "OK" if football_at else "DOWN",
            football_at,
        ),
        feed("DEMO odds (made-up prices)", "OK" if odds_at else "DOWN", odds_at),
        feed("Licensed football data provider", "NOT_CONFIGURED", None),
        feed("Licensed odds feed", "NOT_CONFIGURED", None),
    ]
