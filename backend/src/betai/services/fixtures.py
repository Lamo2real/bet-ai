"""GET /v1/fixtures: monitored matches with lineup status and role changes."""

from __future__ import annotations

import datetime as dt
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.api.contracts import MonitoredFixturesResponse
from betai.db import models as m
from betai.services.lookups import fixture_infos, player_infos
from betai.util import iso, utc


def list_monitored_fixtures(session: Session, now: dt.datetime) -> MonitoredFixturesResponse:
    """Matches that kicked off up to 3 hours ago or start in the next 7 days."""
    start = utc(now) - dt.timedelta(hours=3)
    end = utc(now) + dt.timedelta(days=7)
    ids = list(
        session.scalars(
            select(m.Fixture.id)
            .where(
                m.Fixture.status.in_(["SCHEDULED", "LIVE"]),
                m.Fixture.kickoff_at >= start,
                m.Fixture.kickoff_at <= end,
            )
            .order_by(m.Fixture.kickoff_at, m.Fixture.id)
        )
    )
    if not ids:
        return MonitoredFixturesResponse(fixtures=[])

    summaries = fixture_infos(session, ids)
    all_lineups = [
        lu
        for lu in session.scalars(select(m.Lineup).where(m.Lineup.fixture_id.in_(ids)))
        if utc(lu.published_at) <= utc(now)
    ]
    lps = (
        list(
            session.scalars(
                select(m.LineupPlayer).where(m.LineupPlayer.lineup_id.in_([lu.id for lu in all_lineups]))
            )
        )
        if all_lineups
        else []
    )
    people = player_infos(session, [p.player_id for p in lps])

    out: list[dict[str, Any]] = []
    for fid in ids:
        f = summaries[fid]
        # Best lineup per team: CONFIRMED beats EXPECTED.
        best: dict[str, m.Lineup] = {}
        for lu in all_lineups:
            if lu.fixture_id != fid:
                continue
            cur = best.get(lu.team_id)
            if cur is None or (cur.status == "EXPECTED" and lu.status == "CONFIRMED"):
                best[lu.team_id] = lu
        home, away = best.get(f.home_team_id), best.get(f.away_team_id)
        chosen = [x for x in (home, away) if x is not None]
        if not chosen:
            status = "UNKNOWN"
        elif len(chosen) == 2 and all(x.status == "CONFIRMED" for x in chosen):
            status = "CONFIRMED"
        else:
            status = "EXPECTED"

        role_changes: list[dict[str, Any]] = []
        for lu in chosen:
            for lp in lps:
                if lp.lineup_id != lu.id or not lp.is_starter:
                    continue
                p = people.get(lp.player_id)
                if p is None or lp.position == p.summary.usual_position:
                    continue
                role_changes.append(
                    {
                        "player": p.summary.model_dump(by_alias=True, mode="json"),
                        "matchRole": {
                            "position": lp.position,
                            "roleDescription": lp.role_description,
                            "certainty": lp.certainty,
                            "source": lu.source,
                            "observedAtUtc": iso(lu.published_at),
                        },
                    }
                )
        updated = max((utc(x.published_at) for x in chosen), default=None)
        out.append(
            {
                "fixture": f.summary.model_dump(by_alias=True, mode="json"),
                "dataSource": f.data_source,
                "lineupStatus": status,
                "formationHome": home.formation if home else None,
                "formationAway": away.formation if away else None,
                "roleChanges": role_changes,
                "lineupUpdatedAtUtc": None if updated is None else iso(updated),
            }
        )
    return MonitoredFixturesResponse.model_validate({"fixtures": out})
