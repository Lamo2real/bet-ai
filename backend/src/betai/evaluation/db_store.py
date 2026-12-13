"""``HistoryStore`` over the ``betai.db`` models (SQLAlchemy).

Read only. Every query that feeds a decision filters on the capture or publication
timestamp (``captured_at``, ``published_at``, ``recorded_at``) with ``<= as_of``.
Team strength indices in the database are current values with no timestamp, so they are
returned undated and the point-in-time view hides them unless explicitly allowed.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Sequence
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from betai.core.schemas import Position
from betai.db import models as m
from betai.services.strategy_inputs import lineup_rank

from .pit import HistoryStore
from .records import (
    DataSource,
    FixtureRecord,
    LineupEntry,
    LineupRecord,
    MatchEventRecord,
    ObservationRecord,
    OddsRecord,
    PlayerRecord,
    StatRecord,
    TeamRecord,
)


def _utc(value: dt.datetime) -> dt.datetime:
    return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


class DbHistoryStore(HistoryStore):
    def __init__(self, session: Session) -> None:
        self._s = session
        # Teams and kickoff times do not change during a backtest; look each one up once.
        self._names: dict[str, str] | None = None
        self._kickoffs: dict[str, dt.datetime] = {}
        self._closing_rows: dict[tuple[str, str], list[OddsRecord]] = {}
        self._results: dict[tuple[str, str], StatRecord | None] = {}

    def _team_id(self, name: str) -> str | None:
        ids = {n: i for i, n in self._team_names().items()}
        return ids.get(name)

    @property
    def data_source(self) -> DataSource:
        sources = set(self._s.scalars(select(m.Fixture.data_source).distinct()))
        return "LIVE" if "LIVE" in sources else "DEMO"

    def fixtures(self) -> list[FixtureRecord]:
        home, away = aliased(m.Team), aliased(m.Team)
        rows = self._s.execute(
            select(m.Fixture, m.Competition.name, home.name, away.name, m.Referee.name)
            .join(m.Competition, m.Competition.id == m.Fixture.competition_id)
            .join(home, home.id == m.Fixture.home_team_id)
            .join(away, away.id == m.Fixture.away_team_id)
            .outerjoin(m.Referee, m.Referee.id == m.Fixture.referee_id)
            .order_by(m.Fixture.kickoff_at, m.Fixture.id)
        ).all()
        return [
            FixtureRecord(
                f.id,
                comp,
                h,
                a,
                _utc(f.kickoff_at),
                f.status,
                cast(DataSource, f.data_source),
                f.referee_id,
                ref,
                _utc(f.referee_assigned_at) if f.referee_assigned_at is not None else None,
            )
            for f, comp, h, a, ref in rows
        ]

    def player(self, player_id: str) -> PlayerRecord | None:
        row = self._s.execute(
            select(m.Player, m.Team.name)
            .outerjoin(m.Team, m.Team.id == m.Player.team_id)
            .where(m.Player.id == player_id)
        ).first()
        if row is None:
            return None
        p, team = row
        return PlayerRecord(p.id, p.name, team or "", cast(Position, p.usual_position))

    def team(self, name: str, as_of: dt.datetime) -> TeamRecord | None:
        t = self._s.scalars(select(m.Team).where(m.Team.name == name)).first()
        if t is None:
            return None
        return TeamRecord(name, t.attack_index, t.defence_weakness_index, None)

    def lineup(self, fixture_id: str, team: str, as_of: dt.datetime) -> LineupRecord | None:
        team_id = self._team_id(team)
        if team_id is None:
            return None
        lineups = self._s.scalars(
            select(m.Lineup).where(
                m.Lineup.fixture_id == fixture_id, m.Lineup.team_id == team_id, m.Lineup.published_at <= as_of
            )
        ).all()
        if not lineups:
            return None
        # Same preference as the live engine (CONFIRMED, then latest published, then id).
        lu = max(lineups, key=lineup_rank)
        entries = self._s.scalars(select(m.LineupPlayer).where(m.LineupPlayer.lineup_id == lu.id)).all()
        return LineupRecord(
            fixture_id,
            team,
            cast(Any, lu.status),
            _utc(lu.published_at),
            lu.source,
            tuple(
                LineupEntry(
                    e.player_id,
                    cast(Position, e.position),
                    e.role_description,
                    cast(Any, e.certainty),
                    e.is_starter,
                    e.expected_minutes,
                    e.minutes_certainty,
                )
                for e in sorted(entries, key=lambda x: x.player_id)
            ),
            lu.formation,
        )

    def _stat_query(self) -> Any:
        return (
            select(m.PlayerMatchStatistic, m.Fixture.kickoff_at, m.Team.name)
            .join(m.Fixture, m.Fixture.id == m.PlayerMatchStatistic.fixture_id)
            .join(m.Team, m.Team.id == m.PlayerMatchStatistic.team_id)
        )

    @staticmethod
    def _stat(row: Any) -> StatRecord:
        s, kickoff, team = row
        return StatRecord(
            s.fixture_id,
            s.player_id,
            team,
            cast(Position, s.position_played),
            s.minutes,
            s.shots,
            s.shots_on_target,
            s.goals,
            s.assists,
            _utc(s.recorded_at),
            _utc(kickoff),
            s.passes,
            s.tackles,
            s.crosses,
            s.key_passes,
            s.xg,
            s.npxg,
        )

    def stats_history(self, player_id: str, as_of: dt.datetime) -> list[StatRecord]:
        q = (
            self._stat_query()
            .where(m.PlayerMatchStatistic.player_id == player_id, m.PlayerMatchStatistic.recorded_at <= as_of)
            .order_by(m.PlayerMatchStatistic.recorded_at)
        )
        return [self._stat(r) for r in self._s.execute(q).all()]

    def stats_recorded_between(self, after: dt.datetime | None, until: dt.datetime) -> list[StatRecord]:
        q = self._stat_query().where(m.PlayerMatchStatistic.recorded_at <= until)
        if after is not None:
            q = q.where(m.PlayerMatchStatistic.recorded_at > after)
        q = q.order_by(m.PlayerMatchStatistic.recorded_at, m.PlayerMatchStatistic.id)
        return [self._stat(r) for r in self._s.execute(q).all()]

    def odds(self, fixture_id: str, player_id: str, as_of: dt.datetime) -> list[OddsRecord]:
        q = (
            select(m.OddsSnapshot, m.Market, m.MarketSelection.selection, m.DataProvider.name)
            .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
            .join(m.Market, m.Market.id == m.MarketSelection.market_id)
            .join(m.DataProvider, m.DataProvider.id == m.Market.bookmaker_provider_id)
            .where(
                m.Market.fixture_id == fixture_id,
                m.Market.player_id == player_id,
                m.OddsSnapshot.captured_at <= as_of,
            )
            .order_by(m.OddsSnapshot.captured_at, m.OddsSnapshot.id)
        )
        return [
            OddsRecord(
                fixture_id,
                player_id,
                mk.market_type,
                mk.line,
                sel,
                book,
                snap.odds,
                snap.market_status,
                _utc(snap.captured_at),
                cast(DataSource, snap.data_source),
                mk.settlement_rules,
            )
            for snap, mk, sel, book in self._s.execute(q).all()
        ]

    def _team_names(self) -> dict[str, str]:
        if self._names is None:
            self._names = dict(self._s.execute(select(m.Team.id, m.Team.name)).all())
        return self._names

    def match_events(
        self, fixture_ids: Sequence[str], event_types: Sequence[str], as_of: dt.datetime
    ) -> list[MatchEventRecord]:
        if not fixture_ids:
            return []
        names = self._team_names()
        rows = self._s.scalars(
            select(m.MatchEvent)
            .where(
                m.MatchEvent.fixture_id.in_(list(fixture_ids)),
                m.MatchEvent.event_type.in_(list(event_types)),
                m.MatchEvent.recorded_at.is_not(None),
                m.MatchEvent.recorded_at <= as_of,
            )
            .order_by(m.MatchEvent.fixture_id, m.MatchEvent.minute, m.MatchEvent.id)
        )
        return [
            MatchEventRecord(
                e.fixture_id,
                names.get(e.team_id or "", ""),
                e.player_id,
                e.minute,
                e.event_type,
                e.detail,
                e.zone,
                _utc(cast(dt.datetime, e.recorded_at)),
            )
            for e in rows
        ]

    def observations(self, fixture_id: str, kind_prefix: str, as_of: dt.datetime) -> list[ObservationRecord]:
        names = self._team_names()
        rows = self._s.scalars(
            select(m.TacticalObservation)
            .where(
                m.TacticalObservation.fixture_id == fixture_id,
                m.TacticalObservation.kind.startswith(kind_prefix),
                m.TacticalObservation.observed_at <= as_of,
            )
            .order_by(m.TacticalObservation.observed_at, m.TacticalObservation.id)
        )
        return [
            ObservationRecord(
                o.fixture_id,
                names.get(o.team_id) if o.team_id else None,
                o.player_id,
                o.kind,
                o.description,
                o.certainty,
                o.source,
                _utc(o.observed_at),
            )
            for o in rows
        ]

    def team_stats(self, fixture_ids: Sequence[str], team: str, as_of: dt.datetime) -> list[StatRecord]:
        if not fixture_ids:
            return []
        q = (
            self._stat_query()
            .where(
                m.PlayerMatchStatistic.fixture_id.in_(list(fixture_ids)),
                m.Team.name == team,
                m.PlayerMatchStatistic.recorded_at <= as_of,
            )
            .order_by(m.PlayerMatchStatistic.recorded_at, m.PlayerMatchStatistic.id)
        )
        return [self._stat(r) for r in self._s.execute(q).all()]

    def result(self, fixture_id: str, player_id: str) -> StatRecord | None:
        key = (fixture_id, player_id)
        if key not in self._results:
            q = self._stat_query().where(
                m.PlayerMatchStatistic.fixture_id == fixture_id, m.PlayerMatchStatistic.player_id == player_id
            )
            row = self._s.execute(q).first()
            self._results[key] = None if row is None else self._stat(row)
        return self._results[key]

    def closing_odds(
        self, fixture_id: str, player_id: str, record: OddsRecord, after: dt.datetime
    ) -> OddsRecord | None:
        if fixture_id not in self._kickoffs:
            self._kickoffs[fixture_id] = _utc(
                self._s.scalars(select(m.Fixture.kickoff_at).where(m.Fixture.id == fixture_id)).one()
            )
        key = (fixture_id, player_id)
        if key not in self._closing_rows:
            self._closing_rows[key] = self.odds(fixture_id, player_id, self._kickoffs[fixture_id])
        best: OddsRecord | None = None
        for o in self._closing_rows[key]:
            if (
                o.bookmaker == record.bookmaker
                and o.key() == record.key()
                and o.market_status == "OPEN"
                and o.captured_at >= after
            ):
                best = o
        return best
