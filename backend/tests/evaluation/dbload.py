"""Load a synthetic in-memory history store into the database (parity tests). All DEMO data."""

from __future__ import annotations

import uuid
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.evaluation.pit import InMemoryHistoryStore


def uid() -> str:
    return str(uuid.uuid4())


def load_into_db(session: Session, store: InMemoryHistoryStore) -> None:
    comp = {f.competition for f in store.fixtures()}.pop()
    comp_id = uid()
    session.add(m.Competition(id=comp_id, name=comp, data_source="DEMO"))
    team_ids: dict[str, str] = {}
    for name, recs in store._teams.items():  # noqa: SLF001
        team_ids[name] = uid()
        session.add(
            m.Team(
                id=team_ids[name],
                name=name,
                attack_index=recs[0].attack_index,
                defence_weakness_index=recs[0].defence_weakness_index,
                data_source="DEMO",
            )
        )
    providers = {}
    for rows in store._odds.values():  # noqa: SLF001
        for o in rows:
            providers.setdefault(o.bookmaker, uid())
    for name, pid in providers.items():
        session.add(
            m.DataProvider(id=pid, key=f"demo-{pid}", name=name, kind="BOOKMAKER", data_source="DEMO")
        )
    session.flush()
    for p in store._players.values():  # noqa: SLF001
        session.add(
            m.Player(
                id=p.id,
                name=p.name,
                team_id=team_ids[p.team],
                usual_position=p.usual_position,
                data_source="DEMO",
            )
        )
    referees = {f.referee_id: f.referee_name for f in store.fixtures() if f.referee_id is not None}
    for ref_id, ref_name in sorted(referees.items()):
        session.add(m.Referee(id=ref_id, name=ref_name or "Unknown referee", data_source="DEMO"))
    session.flush()
    for f in store.fixtures():
        session.add(
            m.Fixture(
                id=f.id,
                competition_id=comp_id,
                home_team_id=team_ids[f.home_team],
                away_team_id=team_ids[f.away_team],
                kickoff_at=f.kickoff_at,
                status=f.status,
                referee_id=f.referee_id,
                referee_assigned_at=f.referee_assigned_at,
                data_source="DEMO",
            )
        )
    session.flush()
    for lineups in store._lineups.values():  # noqa: SLF001
        for lu in lineups:
            lid = uid()
            session.add(
                m.Lineup(
                    id=lid,
                    fixture_id=lu.fixture_id,
                    team_id=team_ids[lu.team],
                    status=lu.status,
                    formation=lu.formation,
                    published_at=lu.published_at,
                    source=lu.source,
                    data_source="DEMO",
                )
            )
            session.flush()
            for e in lu.entries:
                session.add(
                    m.LineupPlayer(
                        id=uid(),
                        lineup_id=lid,
                        player_id=e.player_id,
                        position=e.position,
                        role_description=e.role_description,
                        certainty=e.certainty,
                        is_starter=e.is_starter,
                        expected_minutes=e.expected_minutes,
                        minutes_certainty=e.minutes_certainty,
                    )
                )
    for s in store._all_stats:  # noqa: SLF001
        session.add(
            m.PlayerMatchStatistic(
                id=uid(),
                fixture_id=s.fixture_id,
                player_id=s.player_id,
                team_id=team_ids[s.team],
                position_played=s.position_played,
                minutes=s.minutes,
                shots=s.shots,
                shots_on_target=s.shots_on_target,
                goals=s.goals,
                assists=s.assists,
                passes=s.passes,
                tackles=s.tackles,
                crosses=s.crosses,
                key_passes=s.key_passes,
                recorded_at=s.recorded_at,
                data_source="DEMO",
            )
        )
    for events in store._events.values():  # noqa: SLF001
        for e in events:
            session.add(
                m.MatchEvent(
                    id=uid(),
                    fixture_id=e.fixture_id,
                    player_id=e.player_id,
                    team_id=team_ids[e.team],
                    minute=e.minute,
                    event_type=e.event_type,
                    detail=e.detail,
                    zone=e.zone,
                    recorded_at=e.recorded_at,
                    data_source="DEMO",
                )
            )
    for observations in store._observations.values():  # noqa: SLF001
        for ob in observations:
            session.add(
                m.TacticalObservation(
                    id=uid(),
                    fixture_id=ob.fixture_id,
                    player_id=ob.player_id,
                    team_id=team_ids[ob.team] if ob.team else None,
                    kind=ob.kind,
                    description=ob.description,
                    certainty=ob.certainty,
                    source=ob.source,
                    observed_at=ob.observed_at,
                    data_source="DEMO",
                )
            )
    session.flush()
    markets: dict[tuple[str, str, str, str, Decimal | None], str] = {}
    selections: dict[tuple[str, str], str] = {}
    for rows in store._odds.values():  # noqa: SLF001
        for o in rows:
            mk = (o.fixture_id, o.player_id, o.bookmaker, o.market, o.line)
            if mk not in markets:
                markets[mk] = uid()
                session.add(
                    m.Market(
                        id=markets[mk],
                        fixture_id=o.fixture_id,
                        player_id=o.player_id,
                        bookmaker_provider_id=providers[o.bookmaker],
                        market_type=o.market,
                        line=o.line,
                        settlement_rules=o.settlement_rules or "demo",
                        data_source="DEMO",
                    )
                )
    session.flush()
    for mk, mid in markets.items():
        for sel in ("OVER", "UNDER", "YES", "NO"):
            if any(
                o.selection == sel
                for o in store._odds[(mk[0], mk[1])]
                if (o.bookmaker, o.market, o.line) == mk[2:]
            ):  # noqa: SLF001
                selections[(mid, sel)] = uid()
                session.add(
                    m.MarketSelection(id=selections[(mid, sel)], market_id=mid, selection=sel, label=sel)
                )
    session.flush()
    snaps = []
    for rows in store._odds.values():  # noqa: SLF001
        for o in rows:
            mid = markets[(o.fixture_id, o.player_id, o.bookmaker, o.market, o.line)]
            snaps.append(
                m.OddsSnapshot(
                    id=uid(),
                    market_selection_id=selections[(mid, o.selection)],
                    odds=o.odds,
                    market_status=o.market_status,
                    captured_at=o.captured_at,
                    data_source="DEMO",
                )
            )
    session.add_all(snaps)
    session.flush()
    # Fresh statistics that include this transaction's own rows. Without them an autovacuum ANALYZE
    # from another connection, which sees none of these uncommitted rows, can leave the planner believing
    # the tables are empty: the odds join then scans every snapshot once per selection and the backtest
    # takes many minutes. The lock ANALYZE takes also keeps autovacuum out until this transaction ends.
    session.execute(
        text(
            "ANALYZE competitions, teams, data_providers, players, referees, fixtures, lineups, "
            "lineup_players, player_match_statistics, match_events, tactical_observations, markets, "
            "market_selections, odds_snapshots"
        )
    )
