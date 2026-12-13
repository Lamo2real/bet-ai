"""Optional strategy input fields for the backtest, strictly point in time.

The live engine fills these fields from the database (``betai.services.strategy_inputs``). The
backtest builds the SAME fields with the same rules, but only through a :class:`PointInTimeView`,
so nothing recorded, observed, published or captured after the decision time can be read (the
view raises :class:`LeakageError` if a store returns such a row). A parity test checks that both
builders give the same values on the same data.

Where each field comes from (as in the live engine):

- ``team.lineup``, ``team.formation``: the lineup known at the decision time.
- ``team.formationHistory``: lineups of the team's past finished fixtures.
- ``team.availability``: observations of kind ``AVAILABILITY_<STATUS>`` for this fixture.
- ``roleInstructions``: observations of kind ``INSTRUCTION_<FLAG>`` for the player.
- ``team.setPieceTakers``, ``team.setPieceVolume``: PENALTY, CORNER and FREE_KICK events of the
  team's last covered fixtures.
- ``opponent.zoneWeakness``, ``zoneUsage``: SHOT events with a zone.
- ``minutesHistory``: past lineups (started or on the bench) plus the minutes in the statistics.
- ``oddsSnapshots``: every price for the player's markets in this fixture captured by then.
- ``opponent.lineup``, ``opponent.goalkeepers``: the opponent's lineup, its keeper in goal and its
  usual starter (past lineups and the other teams' statistics in those matches).
- ``referee``: the referee once the assignment is published, with his and the league's penalties.

In-play data (``live``) is never built here: the backtest decides before kickoff.

Lists are sorted on stable keys, so the inputs (and their hash) do not depend on the store.
"""

from __future__ import annotations

import datetime as dt
import re
from collections import Counter
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from betai.core.decimals import fmt4
from betai.core.strategies import (
    FormationObservation,
    FormationRecord,
    GoalkeeperProfile,
    MatchMinutes,
    OddsSnapshot,
    PlayerAvailability,
    RefereeProfile,
    RoleInstruction,
    SetPieceTakerRecord,
    TeamLineup,
    TeamSetPieceVolume,
    ZoneUsage,
    ZoneWeakness,
)
from betai.services.strategy_inputs import (
    AVAILABILITY_KIND_PREFIX,
    AVAILABILITY_STATUSES,
    COVERAGE_EVENT_TYPES,
    EVENT_WINDOW_MATCHES,
    FORMATION_HISTORY_MATCHES,
    GOALKEEPER_STATS_MATCHES,
    GOALKEEPER_WINDOW_MATCHES,
    INSTRUCTION_FLAGS,
    INSTRUCTION_KIND_PREFIX,
    MINUTES_HISTORY_MATCHES,
    ON_TARGET,
    REFEREE_WINDOW_MATCHES,
    SCORED,
    SET_PIECE_EVENT_TYPES,
    ZONES,
    KeeperTotals,
    goalkeeper_profiles,
    referee_rate,
)
from betai.util import decimal_odds, norm_line

from .pit import PointInTimeView
from .records import FixtureRecord, LineupRecord, MatchEventRecord, StatRecord, iso

_Q4 = Decimal("0.0001")


#: Same rule as the core ``Formation`` type and the live engine: outfield lines only.
_FORMATION_RE = re.compile(r"^[1-9](-[1-9]){2,4}$")


def _valid_formation(value: str | None) -> bool:
    return value is not None and bool(_FORMATION_RE.match(value))


def _source_label(data_source: str) -> str:
    return f"{data_source} match events"


# ---------------------------------------------------------------------------
# Lineups and formations
# ---------------------------------------------------------------------------


def team_lineup(lineup: LineupRecord) -> TeamLineup:
    """The matchday squad (ids sorted). Its publication time stands in for the time we received it."""
    return TeamLineup.model_validate(
        {
            "status": lineup.status,
            "starterIds": sorted(e.player_id for e in lineup.entries if e.is_starter),
            "substituteIds": sorted(e.player_id for e in lineup.entries if not e.is_starter),
            "source": lineup.source,
            "publishedAtUtc": iso(lineup.published_at),
            "observedAtUtc": iso(lineup.published_at),
        }
    )


def formation_observation(lineup: LineupRecord) -> FormationObservation | None:
    """Shape for this match: CONFIRMED with an official lineup (FACT), INFERRED otherwise."""
    if lineup.formation is None or not _valid_formation(lineup.formation):
        return None
    return FormationObservation(
        formation=lineup.formation,
        certainty="CONFIRMED" if lineup.status == "CONFIRMED" else "INFERRED",
        source=lineup.source,
        observed_at_utc=iso(lineup.published_at),
    )


def formation_history(view: PointInTimeView, team: str) -> list[FormationRecord]:
    out: list[FormationRecord] = []
    for f in view.past_fixtures(team=team, limit=FORMATION_HISTORY_MATCHES):
        lu = view.lineup(f.id, team)
        if lu is None or lu.formation is None or not _valid_formation(lu.formation):
            continue
        out.append(
            FormationRecord(
                fixture_id=f.id,
                kickoff_utc=iso(f.kickoff_at),
                formation=lu.formation,
                source=lu.source,
                observed_at_utc=iso(lu.published_at),
            )
        )
    return out


# ---------------------------------------------------------------------------
# Observations: availability news and role instructions
# ---------------------------------------------------------------------------


def availability(view: PointInTimeView, fixture_id: str, team: str) -> list[PlayerAvailability]:
    rows = sorted(
        view.observations(fixture_id, AVAILABILITY_KIND_PREFIX),
        key=lambda o: (o.observed_at, o.player_id or "", o.kind),
    )
    out: list[PlayerAvailability] = []
    for o in rows:
        status = o.kind.removeprefix(AVAILABILITY_KIND_PREFIX)
        if o.player_id is None or o.team != team or status not in AVAILABILITY_STATUSES:
            continue
        out.append(
            PlayerAvailability.model_validate(
                {
                    "playerId": o.player_id,
                    "status": status,
                    "certainty": o.certainty,
                    "source": o.source,
                    "observedAtUtc": iso(o.observed_at),
                }
            )
        )
    return out


def role_instructions(view: PointInTimeView, fixture_id: str, player_id: str) -> list[RoleInstruction]:
    rows = sorted(
        view.observations(fixture_id, INSTRUCTION_KIND_PREFIX),
        key=lambda o: (o.observed_at, o.kind),
    )
    out: list[RoleInstruction] = []
    for o in rows:
        flag = o.kind.removeprefix(INSTRUCTION_KIND_PREFIX)
        if o.player_id != player_id or flag not in INSTRUCTION_FLAGS:
            continue
        out.append(
            RoleInstruction.model_validate(
                {
                    "flag": flag,
                    "description": o.description,
                    "certainty": o.certainty,
                    "source": o.source,
                    "observedAtUtc": iso(o.observed_at),
                }
            )
        )
    return out


# ---------------------------------------------------------------------------
# Match events: set pieces and shot zones
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class EventWindow:
    """A team's last finished fixtures that have events known at the decision time, newest first."""

    fixtures: list[FixtureRecord]
    events: list[MatchEventRecord]
    observed_at: dt.datetime | None


def event_window(view: PointInTimeView, team: str, event_types: tuple[str, ...]) -> EventWindow:
    """Fixtures count only when at least one event of these types was recorded for them by then.

    A fixture without such events may simply not be covered by the provider, so it is left out
    instead of being read as zero.
    """
    candidates = view.past_fixtures(team=team, limit=4 * EVENT_WINDOW_MATCHES)
    if not candidates:
        return EventWindow([], [], None)
    events = view.match_events([f.id for f in candidates], event_types)
    covered = {e.fixture_id for e in events}
    fixtures = [f for f in candidates if f.id in covered][:EVENT_WINDOW_MATCHES]
    keep = {f.id for f in fixtures}
    events = sorted(
        (e for e in events if e.fixture_id in keep),
        key=lambda e: (e.fixture_id, e.minute, e.event_type, e.player_id or "", e.zone or "", e.detail or ""),
    )
    observed = max((e.recorded_at for e in events), default=None)
    return EventWindow(fixtures, events, observed)


@dataclass(frozen=True)
class SetPieceData:
    takers: list[SetPieceTakerRecord]
    volume: TeamSetPieceVolume | None


def set_piece_data(view: PointInTimeView, team: str, data_source: str) -> SetPieceData:
    window = event_window(view, team, SET_PIECE_EVENT_TYPES)
    if not window.fixtures or window.observed_at is None:
        return SetPieceData([], None)
    kickoff = {f.id: f.kickoff_at for f in window.fixtures}
    start, end = min(kickoff.values()), max(kickoff.values())
    own = [e for e in window.events if e.team == team]
    taken: Counter[tuple[str, str]] = Counter()
    scored: Counter[tuple[str, str]] = Counter()
    last: dict[tuple[str, str], dt.datetime] = {}
    for e in own:
        if e.player_id is None:
            continue
        key = (e.event_type, e.player_id)
        taken[key] += 1
        if e.detail == SCORED:
            scored[key] += 1
        at = kickoff[e.fixture_id]
        if key not in last or at > last[key]:
            last[key] = at
    source = _source_label(data_source)
    observed = iso(window.observed_at)

    def name(player_id: str) -> str:
        p = view.player(player_id)
        return p.name if p is not None else "Unknown player"

    takers = [
        SetPieceTakerRecord.model_validate(
            {
                "kind": kind,
                "playerId": player_id,
                "playerName": name(player_id),
                "taken": n,
                "scored": scored[(kind, player_id)] if kind in ("PENALTY", "FREE_KICK") else None,
                "assists": None,
                "windowMatches": len(window.fixtures),
                "windowStartUtc": iso(start),
                "windowEndUtc": iso(end),
                "lastTakenAtUtc": iso(last[(kind, player_id)]),
                "source": source,
                "observedAtUtc": observed,
            }
        )
        for (kind, player_id), n in sorted(taken.items())
    ]
    count = Counter(e.event_type for e in own)
    volume = TeamSetPieceVolume(
        matches=len(window.fixtures),
        minutes=Decimal(90 * len(window.fixtures)),
        penalties_won=count["PENALTY"],
        corners_won=count["CORNER"],
        free_kicks_won=count["FREE_KICK"],
        window_start_utc=iso(start),
        window_end_utc=iso(end),
        source=source,
        observed_at_utc=observed,
    )
    return SetPieceData(takers, volume)


def league_shots_per_team_match(
    view: PointInTimeView, competition: str
) -> tuple[dict[str, Decimal], dict[str, Decimal]] | None:
    """League average shots (and shots on target) per team and match, per zone, before the decision."""
    fixtures = view.past_fixtures(competition=competition)
    rows = [e for e in view.match_events([f.id for f in fixtures], ("SHOT",)) if e.zone is not None]
    covered = {e.fixture_id for e in rows}
    if not covered:
        return None
    team_matches = Decimal(2 * len(covered))
    shots: Counter[str] = Counter()
    on_target: Counter[str] = Counter()
    for e in rows:
        assert e.zone is not None
        shots[e.zone] += 1
        if e.detail == ON_TARGET:
            on_target[e.zone] += 1
    return (
        {z: Decimal(shots[z]) / team_matches for z in ZONES},
        {z: Decimal(on_target[z]) / team_matches for z in ZONES},
    )


def zone_weakness(
    window: EventWindow,
    team: str,
    league: tuple[dict[str, Decimal], dict[str, Decimal]] | None,
    data_source: str,
) -> list[ZoneWeakness]:
    """How many shots ``team`` concedes per zone, against the league average (1.0 = average)."""
    if not window.fixtures or league is None or window.observed_at is None:
        return []
    against = [e for e in window.events if e.team != team and e.zone is not None]
    matches = Decimal(len(window.fixtures))
    shots = Counter(e.zone for e in against if e.zone is not None)
    on_target = Counter(e.zone for e in against if e.zone is not None and e.detail == ON_TARGET)
    out: list[ZoneWeakness] = []
    for metric, counts, avg in (("SHOTS", shots, league[0]), ("SHOTS_ON_TARGET", on_target, league[1])):
        for zone in ZONES:
            if avg[zone] <= 0:
                continue
            index = (Decimal(counts[zone]) / matches / avg[zone]).quantize(_Q4)
            out.append(
                ZoneWeakness.model_validate(
                    {
                        "zone": zone,
                        "metric": metric,
                        "weaknessIndex": fmt4(index),
                        "matches": len(window.fixtures),
                        "source": _source_label(data_source),
                        "observedAtUtc": iso(window.observed_at),
                    }
                )
            )
    return out


def zone_usage(window: EventWindow, player_id: str, data_source: str) -> list[ZoneUsage]:
    """Share of the player's shots per zone over the team's recent covered fixtures."""
    mine = [e for e in window.events if e.player_id == player_id and e.zone is not None]
    if not mine or window.observed_at is None:
        return []
    total = Decimal(len(mine))
    counts = Counter(e.zone for e in mine if e.zone is not None)
    matches = len({e.fixture_id for e in mine})
    return [
        ZoneUsage.model_validate(
            {
                "zone": z,
                "share": fmt4((Decimal(counts[z]) / total).quantize(_Q4)),
                "matches": matches,
                "source": _source_label(data_source),
                "observedAtUtc": iso(window.observed_at),
            }
        )
        for z in ZONES
        if counts[z]
    ]


# ---------------------------------------------------------------------------
# Minutes per past match
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _PastSquads:
    """The team's recent past fixtures with the lineup and the statistics known by then."""

    fixtures: list[FixtureRecord]
    lineups: dict[str, LineupRecord]
    #: When the fixture's statistics became known (any player of the team).
    recorded: dict[str, dt.datetime]
    own: dict[tuple[str, str], StatRecord]


def _past_squads(view: PointInTimeView, team: str) -> _PastSquads:
    fixtures = view.past_fixtures(team=team, limit=4 * MINUTES_HISTORY_MATCHES)
    lineups: dict[str, LineupRecord] = {}
    for f in fixtures:
        lu = view.lineup(f.id, team)
        if lu is not None:
            lineups[f.id] = lu
    recorded: dict[str, dt.datetime] = {}
    own: dict[tuple[str, str], StatRecord] = {}
    for s in view.team_stats(list(lineups), team):
        if s.fixture_id not in recorded or s.recorded_at > recorded[s.fixture_id]:
            recorded[s.fixture_id] = s.recorded_at
        own[(s.fixture_id, s.player_id)] = s
    return _PastSquads(fixtures, lineups, recorded, own)


def minutes_history(squads: _PastSquads, player_id: str) -> list[MatchMinutes]:
    """Minutes in the team's recent past fixtures where he was in the matchday squad.

    Started or not comes from the lineup; minutes from his statistics (0 when he stayed on the
    bench). A fixture without a lineup, or without statistics recorded by then, is skipped.
    """
    out: list[MatchMinutes] = []
    for f in squads.fixtures:
        lu = squads.lineups.get(f.id)
        entry = next((e for e in lu.entries if e.player_id == player_id), None) if lu else None
        if lu is None or entry is None or f.id not in squads.recorded:
            continue
        mine = squads.own.get((f.id, player_id))
        out.append(
            MatchMinutes(
                fixture_id=f.id,
                kickoff_utc=iso(f.kickoff_at),
                started=entry.is_starter,
                minutes=mine.minutes if mine is not None else 0,
                source=lu.source,
                observed_at_utc=iso(mine.recorded_at if mine is not None else squads.recorded[f.id]),
            )
        )
        if len(out) >= MINUTES_HISTORY_MATCHES:
            break
    return out


# ---------------------------------------------------------------------------
# Goalkeepers and referee
# ---------------------------------------------------------------------------


def goalkeepers(
    view: PointInTimeView, team: str, lineup: LineupRecord | None, data_source: str
) -> list[GoalkeeperProfile]:
    """The team's keeper(s) named in goal in this lineup, and its usual starter, point in time."""
    if lineup is None:
        return []
    today = sorted(e.player_id for e in lineup.entries if e.is_starter and e.position == "GK")
    if not today:
        return []
    in_goal: list[tuple[str, str | None]] = []
    observed: list[dt.datetime] = []
    opponent_of: dict[str, str] = {}
    for f in view.past_fixtures(team=team, limit=GOALKEEPER_STATS_MATCHES):
        lu = view.lineup(f.id, team)
        if lu is None:
            continue
        keepers = sorted(e.player_id for e in lu.entries if e.is_starter and e.position == "GK")
        in_goal.append((f.id, keepers[0] if keepers else None))
        if len(in_goal) <= GOALKEEPER_WINDOW_MATCHES:
            observed.append(lu.published_at)
        if keepers:
            opponent_of[f.id] = f.away_team if f.home_team == team else f.home_team
    by_opponent: dict[str, list[str]] = {}
    for fid, opp in opponent_of.items():
        by_opponent.setdefault(opp, []).append(fid)
    conceded: dict[str, list[int]] = {}
    for opp, fids in sorted(by_opponent.items()):
        for s in view.team_stats(sorted(fids), opp):
            row = conceded.setdefault(s.fixture_id, [0, 0])
            row[0] += s.shots_on_target
            row[1] += s.goals
            observed.append(s.recorded_at)
    totals: dict[str, tuple[int, int, int]] = {}
    for fid, keeper in in_goal:
        if keeper is None or fid not in conceded:
            continue
        n, sot, goals = totals.get(keeper, (0, 0, 0))
        totals[keeper] = (n + 1, sot + conceded[fid][0], goals + conceded[fid][1])

    def name(player_id: str) -> str:
        p = view.player(player_id)
        return p.name if p is not None else "Unknown player"

    ids = set(today) | {k for _, k in in_goal if k is not None}
    data = KeeperTotals(in_goal, totals, max(observed, default=None))
    return goalkeeper_profiles(today, data, {i: name(i) for i in ids}, data_source)


def _covered_penalties(
    view: PointInTimeView, fixture_ids: list[str]
) -> tuple[dict[str, int], dt.datetime | None]:
    """Penalties per covered fixture (any event recorded by then), and the latest event time."""
    events = view.match_events(fixture_ids, COVERAGE_EVENT_TYPES)
    out: dict[str, int] = {}
    for e in events:
        out[e.fixture_id] = out.get(e.fixture_id, 0) + (1 if e.event_type == "PENALTY" else 0)
    return out, max((e.recorded_at for e in events), default=None)


def referee_profile(view: PointInTimeView, fixture: FixtureRecord, data_source: str) -> RefereeProfile | None:
    """The fixture's referee once his assignment is published, with his penalty record by then."""
    if not view.referee_known(fixture):
        return None
    assert fixture.referee_id is not None and fixture.referee_assigned_at is not None
    past = [f for f in view.past_fixtures() if f.referee_id == fixture.referee_id and view.referee_known(f)][
        : 4 * REFEREE_WINDOW_MATCHES
    ]
    covered, _ = _covered_penalties(view, [f.id for f in past])
    mine = [f for f in past if f.id in covered][:REFEREE_WINDOW_MATCHES]
    league, _ = _covered_penalties(view, [f.id for f in view.past_fixtures(competition=fixture.competition)])
    _, latest = _covered_penalties(view, [f.id for f in mine])
    assigned = fixture.referee_assigned_at
    return RefereeProfile(
        referee_id=fixture.referee_id,
        name=fixture.referee_name or "Unknown referee",
        assigned_at_utc=iso(assigned),
        matches=len(mine),
        penalties_awarded=sum(covered[f.id] for f in mine),
        league_matches=len(league),
        league_penalties_per_match=referee_rate(sum(league.values()), len(league)),
        window_start_utc=iso(mine[-1].kickoff_at) if mine else None,
        window_end_utc=iso(mine[0].kickoff_at) if mine else None,
        source=f"{data_source} referee assignments and match events",
        observed_at_utc=iso(max(assigned, latest) if latest is not None else assigned),
    )


# ---------------------------------------------------------------------------
# Prices
# ---------------------------------------------------------------------------


def odds_snapshots(view: PointInTimeView, fixture_id: str, player_id: str) -> list[OddsSnapshot]:
    """Every pre-match price captured by the decision time for the player's markets in this fixture."""
    rows = sorted(
        view.odds(fixture_id, player_id),
        key=lambda o: (o.captured_at, o.bookmaker, o.market, o.line or Decimal(-1), o.selection),
    )
    out: list[OddsSnapshot] = []
    for o in rows:
        data: dict[str, Any] = {
            "bookmaker": o.bookmaker,
            "market": o.market,
            "line": norm_line(o.line),
            "selection": o.selection,
            "odds": decimal_odds(o.odds),
            "marketStatus": o.market_status,
            "settlementRules": o.settlement_rules,
            "inPlay": False,
            "dataSource": o.data_source,
            "capturedAtUtc": iso(o.captured_at),
        }
        out.append(OddsSnapshot.model_validate(data))
    return out


# ---------------------------------------------------------------------------
# Per decision: team data built once per team, player data per player
# ---------------------------------------------------------------------------


@dataclass
class TeamInputs:
    """Team-level input fields for one fixture at one decision time."""

    lineup: TeamLineup | None
    formation: FormationObservation | None
    formation_history: list[FormationRecord]
    availability: list[PlayerAvailability]
    set_pieces: SetPieceData
    #: How weak this team is per zone, read by the other team's players.
    zone_weakness: list[ZoneWeakness]
    #: This team's keeper in goal and usual starter, read by the other team's players.
    goalkeepers: list[GoalkeeperProfile]
    shots: EventWindow
    squads: _PastSquads


@dataclass
class FixtureInputs:
    """Builds and caches the optional input fields for one fixture at one decision time."""

    view: PointInTimeView
    fixture: FixtureRecord
    data_source: str
    _teams: dict[str, TeamInputs] = field(default_factory=dict)
    _league: tuple[dict[str, Decimal], dict[str, Decimal]] | None = None
    _league_done: bool = False
    _referee: RefereeProfile | None = None
    _referee_done: bool = False

    def referee(self) -> RefereeProfile | None:
        if not self._referee_done:
            self._referee = referee_profile(self.view, self.fixture, self.data_source)
            self._referee_done = True
        return self._referee

    def league(self) -> tuple[dict[str, Decimal], dict[str, Decimal]] | None:
        if not self._league_done:
            self._league = league_shots_per_team_match(self.view, self.fixture.competition)
            self._league_done = True
        return self._league

    def team(self, team: str) -> TeamInputs:
        cached = self._teams.get(team)
        if cached is not None:
            return cached
        lineup = self.view.lineup(self.fixture.id, team)
        shots = event_window(self.view, team, ("SHOT",))
        built = TeamInputs(
            lineup=team_lineup(lineup) if lineup else None,
            formation=formation_observation(lineup) if lineup else None,
            formation_history=formation_history(self.view, team),
            availability=availability(self.view, self.fixture.id, team),
            set_pieces=set_piece_data(self.view, team, self.data_source),
            zone_weakness=zone_weakness(shots, team, self.league(), self.data_source),
            goalkeepers=goalkeepers(self.view, team, lineup, self.data_source),
            shots=shots,
            squads=_past_squads(self.view, team),
        )
        self._teams[team] = built
        return built

    def player_fields(self, team: str, player_id: str) -> dict[str, Any]:
        """``StrategyInput`` keyword arguments for the player's own optional fields."""
        t = self.team(team)
        return {
            "role_instructions": role_instructions(self.view, self.fixture.id, player_id),
            "minutes_history": minutes_history(t.squads, player_id),
            "zone_usage": zone_usage(t.shots, player_id, self.data_source),
            "odds_snapshots": odds_snapshots(self.view, self.fixture.id, player_id),
        }


__all__ = [
    "EventWindow",
    "FixtureInputs",
    "SetPieceData",
    "TeamInputs",
    "availability",
    "event_window",
    "formation_history",
    "formation_observation",
    "goalkeepers",
    "league_shots_per_team_match",
    "referee_profile",
    "minutes_history",
    "odds_snapshots",
    "role_instructions",
    "set_piece_data",
    "team_lineup",
    "zone_usage",
    "zone_weakness",
]
