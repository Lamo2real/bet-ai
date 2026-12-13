"""Point-in-time data access.

``PointInTimeView`` is the only door the backtest uses to read history for a decision.
It exposes data known at the decision time and nothing else. Two layers protect it:

1. the store filters with ``as_of`` (the normal path);
2. the view re-checks every record the store returns and raises :class:`LeakageError`
   if any is timestamped after the decision time (catches a broken or leaky store).

Anything that would read the future raises :class:`LeakageError`: asking for an
``as_of`` later than the decision time, reading a match result, reading closing odds.
Settlement (results, closing odds) goes through the store directly, never the view.
"""

from __future__ import annotations

import datetime as dt
from abc import ABC, abstractmethod
from bisect import bisect_right
from collections import defaultdict
from collections.abc import Iterable, Sequence

from .records import (
    DataSource,
    FixtureRecord,
    LineupRecord,
    MatchEventRecord,
    ObservationRecord,
    OddsRecord,
    PlayerRecord,
    StatRecord,
    TeamRecord,
)


class LeakageError(RuntimeError):
    """Data from after the decision time was read or used."""


class HistoryStore(ABC):
    """Abstract historical data source. Implementations: in-memory and database."""

    @property
    @abstractmethod
    def data_source(self) -> DataSource: ...

    @abstractmethod
    def fixtures(self) -> list[FixtureRecord]:
        """All fixtures (including postponed and cancelled), without results."""

    @abstractmethod
    def player(self, player_id: str) -> PlayerRecord | None: ...

    @abstractmethod
    def team(self, name: str, as_of: dt.datetime) -> TeamRecord | None:
        """Team strength indices known at ``as_of`` (None if none were known yet)."""

    @abstractmethod
    def lineup(self, fixture_id: str, team: str, as_of: dt.datetime) -> LineupRecord | None:
        """Latest lineup published at or before ``as_of`` (confirmed beats expected)."""

    @abstractmethod
    def stats_history(self, player_id: str, as_of: dt.datetime) -> list[StatRecord]:
        """The player's match statistics recorded at or before ``as_of``."""

    @abstractmethod
    def stats_recorded_between(self, after: dt.datetime | None, until: dt.datetime) -> list[StatRecord]:
        """All players' statistics with ``after < recorded_at <= until``, oldest first."""

    @abstractmethod
    def odds(self, fixture_id: str, player_id: str, as_of: dt.datetime) -> list[OddsRecord]:
        """Every price captured at or before ``as_of`` for this player in this fixture."""

    @abstractmethod
    def match_events(
        self, fixture_ids: Sequence[str], event_types: Sequence[str], as_of: dt.datetime
    ) -> list[MatchEventRecord]:
        """Events of these types in these fixtures recorded at or before ``as_of``."""

    @abstractmethod
    def observations(self, fixture_id: str, kind_prefix: str, as_of: dt.datetime) -> list[ObservationRecord]:
        """Tactical observations for the fixture whose kind starts with the prefix, observed by ``as_of``."""

    @abstractmethod
    def team_stats(self, fixture_ids: Sequence[str], team: str, as_of: dt.datetime) -> list[StatRecord]:
        """Statistics of the team's players in these fixtures recorded at or before ``as_of``."""

    # ---- settlement only (post-match). Never reachable through PointInTimeView. ----

    @abstractmethod
    def result(self, fixture_id: str, player_id: str) -> StatRecord | None:
        """What the player did in the match. ``None`` if he did not appear."""

    @abstractmethod
    def closing_odds(
        self, fixture_id: str, player_id: str, record: OddsRecord, after: dt.datetime
    ) -> OddsRecord | None:
        """Last OPEN price of the same bookmaker and selection captured in
        ``[after, kickoff]``. Used only for closing line value, never for a decision."""


class PointInTimeView:
    """Everything known at ``decision_time`` and nothing later."""

    def __init__(
        self,
        store: HistoryStore,
        decision_time: dt.datetime,
        *,
        allow_undated_team_indices: bool = False,
    ) -> None:
        if decision_time.tzinfo is None:
            raise ValueError("decision_time must be timezone aware (UTC).")
        self._store = store
        self.decision_time = decision_time
        self._allow_undated = allow_undated_team_indices
        # One view is one decision time, so repeated reads give the same rows: keep them.
        self._stats_cache: dict[str, list[StatRecord]] = {}
        self._odds_cache: dict[tuple[str, str], list[OddsRecord]] = {}

    # ---- guards -------------------------------------------------------------
    def guard(self, stamp: dt.datetime | None, what: str) -> None:
        if stamp is not None and stamp > self.decision_time:
            raise LeakageError(
                f"{what} is timestamped {stamp.isoformat()}, after the decision time "
                f"{self.decision_time.isoformat()}."
            )

    def read_as_of(self, when: dt.datetime) -> None:
        """Raise unless ``when`` is not later than the decision time."""
        self.guard(when, "Requested read time")

    # ---- reads ----------------------------------------------------------------
    def player(self, player_id: str) -> PlayerRecord | None:
        return self._store.player(player_id)

    def team_context(self, name: str) -> TeamRecord | None:
        rec = self._store.team(name, self.decision_time)
        if rec is None:
            return None
        if rec.valid_from is None:
            return rec if self._allow_undated else None
        self.guard(rec.valid_from, f"Team indices of {name}")
        return rec

    def lineup(self, fixture_id: str, team: str) -> LineupRecord | None:
        rec = self._store.lineup(fixture_id, team, self.decision_time)
        if rec is not None:
            self.guard(rec.published_at, f"Lineup of {team}")
        return rec

    def stats_history(self, player_id: str, *, exclude_fixture: str | None = None) -> list[StatRecord]:
        if player_id not in self._stats_cache:
            self._stats_cache[player_id] = self._store.stats_history(player_id, self.decision_time)
        rows = list(self._stats_cache[player_id])
        for r in rows:
            self.guard(r.recorded_at, f"Statistics of match {r.fixture_id}")
            if exclude_fixture is not None and r.fixture_id == exclude_fixture:
                raise LeakageError("Statistics of the match being predicted are in the history.")
        return rows

    def odds(self, fixture_id: str, player_id: str) -> list[OddsRecord]:
        key = (fixture_id, player_id)
        if key not in self._odds_cache:
            self._odds_cache[key] = self._store.odds(fixture_id, player_id, self.decision_time)
        rows = list(self._odds_cache[key])
        for r in rows:
            self.guard(r.captured_at, f"Price from {r.bookmaker}")
        return rows

    def past_fixtures(
        self, *, team: str | None = None, competition: str | None = None, limit: int | None = None
    ) -> list[FixtureRecord]:
        """Finished fixtures that kicked off before the decision time, newest first.

        A past fixture's final status is known by then (a postponement is announced before kickoff).
        """
        out = [
            f
            for f in self._store.fixtures()
            if f.status == "FINISHED"
            and f.kickoff_at < self.decision_time
            and (team is None or team in (f.home_team, f.away_team))
            and (competition is None or f.competition == competition)
        ]
        out.sort(key=lambda f: f.id)
        out.sort(key=lambda f: f.kickoff_at, reverse=True)
        for f in out:
            if f.kickoff_at >= self.decision_time:  # pragma: no cover (filtered above)
                raise LeakageError(f"Fixture {f.id} has not kicked off at the decision time.")
        return out if limit is None else out[:limit]

    def referee_known(self, fixture: FixtureRecord) -> bool:
        """True when the fixture's referee assignment was published by the decision time."""
        at = fixture.referee_assigned_at
        return fixture.referee_id is not None and at is not None and at <= self.decision_time

    def match_events(self, fixture_ids: Sequence[str], event_types: Sequence[str]) -> list[MatchEventRecord]:
        if not fixture_ids:
            return []
        rows = self._store.match_events(fixture_ids, event_types, self.decision_time)
        for r in rows:
            self.guard(r.recorded_at, f"Match event of {r.fixture_id}")
        return rows

    def observations(self, fixture_id: str, kind_prefix: str) -> list[ObservationRecord]:
        rows = self._store.observations(fixture_id, kind_prefix, self.decision_time)
        for r in rows:
            self.guard(r.observed_at, f"Observation {r.kind} for {r.fixture_id}")
        return rows

    def team_stats(self, fixture_ids: Sequence[str], team: str) -> list[StatRecord]:
        if not fixture_ids:
            return []
        rows = self._store.team_stats(fixture_ids, team, self.decision_time)
        for r in rows:
            self.guard(r.recorded_at, f"Statistics of match {r.fixture_id}")
        return rows

    def league_stats_between(self, after: dt.datetime | None) -> list[StatRecord]:
        rows = self._store.stats_recorded_between(after, self.decision_time)
        for r in rows:
            self.guard(r.recorded_at, "League statistics")
        return rows

    # ---- forbidden reads --------------------------------------------------------
    def result(self, fixture_id: str, player_id: str) -> StatRecord:
        raise LeakageError("Match results are post-match data and cannot be read for a decision.")

    def closing_odds(self, *args: object, **kwargs: object) -> OddsRecord:
        raise LeakageError("Closing odds are for closing line value only, never for a decision.")


class InMemoryHistoryStore(HistoryStore):
    """Plain Python store. Used by the synthetic dataset and the tests."""

    def __init__(
        self,
        *,
        fixtures: Sequence[FixtureRecord],
        players: Iterable[PlayerRecord],
        teams: Iterable[TeamRecord],
        lineups: Iterable[LineupRecord],
        stats: Iterable[StatRecord],
        odds: Iterable[OddsRecord],
        events: Iterable[MatchEventRecord] = (),
        observations: Iterable[ObservationRecord] = (),
        data_source: DataSource = "DEMO",
    ) -> None:
        self._data_source: DataSource = data_source
        self._fixtures = list(fixtures)
        self._kickoff = {f.id: f.kickoff_at for f in self._fixtures}
        self._players = {p.id: p for p in players}
        self._teams: dict[str, list[TeamRecord]] = defaultdict(list)
        for t in teams:
            self._teams[t.name].append(t)
        self._lineups: dict[tuple[str, str], list[LineupRecord]] = defaultdict(list)
        for lu in lineups:
            self._lineups[(lu.fixture_id, lu.team)].append(lu)
        self._stats_by_player: dict[str, list[StatRecord]] = defaultdict(list)
        self._stats_by_match: dict[tuple[str, str], StatRecord] = {}
        for s in sorted(stats, key=lambda r: (r.recorded_at, r.fixture_id, r.player_id)):
            self._stats_by_player[s.player_id].append(s)
            self._stats_by_match[(s.fixture_id, s.player_id)] = s
        self._all_stats = sorted(
            self._stats_by_match.values(), key=lambda r: (r.recorded_at, r.fixture_id, r.player_id)
        )
        self._stat_times = [s.recorded_at for s in self._all_stats]
        self._stats_by_fixture: dict[str, list[StatRecord]] = defaultdict(list)
        for s in self._all_stats:
            self._stats_by_fixture[s.fixture_id].append(s)
        self._odds: dict[tuple[str, str], list[OddsRecord]] = defaultdict(list)
        for o in sorted(odds, key=lambda r: r.captured_at):
            self._odds[(o.fixture_id, o.player_id)].append(o)
        self._events: dict[str, list[MatchEventRecord]] = defaultdict(list)
        for e in events:
            self._events[e.fixture_id].append(e)
        self._observations: dict[str, list[ObservationRecord]] = defaultdict(list)
        for ob in observations:
            self._observations[ob.fixture_id].append(ob)

    @property
    def data_source(self) -> DataSource:
        return self._data_source

    def fixtures(self) -> list[FixtureRecord]:
        return list(self._fixtures)

    def player(self, player_id: str) -> PlayerRecord | None:
        return self._players.get(player_id)

    def team(self, name: str, as_of: dt.datetime) -> TeamRecord | None:
        best: TeamRecord | None = None
        for t in self._teams.get(name, []):
            if t.valid_from is None:
                best = best or t
            elif t.valid_from <= as_of and (
                best is None or best.valid_from is None or t.valid_from > best.valid_from
            ):
                best = t
        return best

    def lineup(self, fixture_id: str, team: str, as_of: dt.datetime) -> LineupRecord | None:
        known = [lu for lu in self._lineups.get((fixture_id, team), []) if lu.published_at <= as_of]
        if not known:
            return None
        confirmed = [lu for lu in known if lu.status == "CONFIRMED"]
        pool = confirmed or known
        return max(pool, key=lambda lu: lu.published_at)

    def stats_history(self, player_id: str, as_of: dt.datetime) -> list[StatRecord]:
        return [s for s in self._stats_by_player.get(player_id, []) if s.recorded_at <= as_of]

    def stats_recorded_between(self, after: dt.datetime | None, until: dt.datetime) -> list[StatRecord]:
        hi = bisect_right(self._stat_times, until)
        lo = 0 if after is None else bisect_right(self._stat_times, after)
        return self._all_stats[lo:hi]

    def odds(self, fixture_id: str, player_id: str, as_of: dt.datetime) -> list[OddsRecord]:
        return [o for o in self._odds.get((fixture_id, player_id), []) if o.captured_at <= as_of]

    def match_events(
        self, fixture_ids: Sequence[str], event_types: Sequence[str], as_of: dt.datetime
    ) -> list[MatchEventRecord]:
        types = set(event_types)
        return [
            e
            for fid in fixture_ids
            for e in self._events.get(fid, [])
            if e.event_type in types and e.recorded_at <= as_of
        ]

    def observations(self, fixture_id: str, kind_prefix: str, as_of: dt.datetime) -> list[ObservationRecord]:
        return [
            o
            for o in self._observations.get(fixture_id, [])
            if o.kind.startswith(kind_prefix) and o.observed_at <= as_of
        ]

    def team_stats(self, fixture_ids: Sequence[str], team: str, as_of: dt.datetime) -> list[StatRecord]:
        return [
            s
            for fid in fixture_ids
            for s in self._stats_by_fixture.get(fid, [])
            if s.team == team and s.recorded_at <= as_of
        ]

    def result(self, fixture_id: str, player_id: str) -> StatRecord | None:
        return self._stats_by_match.get((fixture_id, player_id))

    def closing_odds(
        self, fixture_id: str, player_id: str, record: OddsRecord, after: dt.datetime
    ) -> OddsRecord | None:
        kickoff = self._kickoff[fixture_id]
        best: OddsRecord | None = None
        for o in self._odds.get((fixture_id, player_id), []):
            if (
                o.bookmaker == record.bookmaker
                and o.key() == record.key()
                and o.market_status == "OPEN"
                and after <= o.captured_at <= kickoff
            ):
                best = o
        return best
