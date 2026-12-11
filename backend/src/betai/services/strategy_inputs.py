"""Build the optional strategy input fields from what the database stores.

The engine fills ``StrategyInput`` from these helpers (docs/STRATEGY_SKILLS.md, "Input fields").
Every helper is point in time: it only reads rows that were known at ``now`` (lineups published
by then, finished fixtures that kicked off before then, statistics and events recorded by then,
prices captured by then). A field the database cannot fill stays empty or None, and the skills
that need it abstain.

Where each field comes from:

- ``team.lineup``, ``team.formation``: the chosen lineup row and its players.
- ``team.formationHistory``: lineups of the team's past finished fixtures.
- ``team.availability``: tactical observations of kind ``AVAILABILITY_<STATUS>`` for the fixture.
- ``roleInstructions``: tactical observations of kind ``INSTRUCTION_<FLAG>`` for the player.
- ``team.setPieceTakers``, ``team.setPieceVolume``: PENALTY, CORNER and FREE_KICK match events of
  the team's last finished fixtures (the taker is the event's player).
- ``opponent.zoneWeakness``, ``zoneUsage``: SHOT match events with a zone.
- ``minutesHistory``: past lineups (started or on the bench) plus the minutes in the statistics.
- ``oddsSnapshots``: every stored price for the player's markets in this fixture.

Nothing here writes to the database.
"""

from __future__ import annotations

import datetime as dt
import re
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.decimals import fmt4
from betai.core.strategies import (
    FormationObservation,
    FormationRecord,
    MatchMinutes,
    OddsSnapshot,
    PlayerAvailability,
    RoleInstruction,
    SetPieceTakerRecord,
    TeamLineup,
    TeamSetPieceVolume,
    ZoneUsage,
    ZoneWeakness,
)
from betai.db import models as m
from betai.util import decimal_odds, iso, norm_line, utc

#: How many past team fixtures the event-based fields read.
EVENT_WINDOW_MATCHES = 10
#: How many past formations are passed on (the skill reads at most 10).
FORMATION_HISTORY_MATCHES = 10
#: How many past matches of minutes are passed on (the skill reads the last 5).
MINUTES_HISTORY_MATCHES = 10

AVAILABILITY_KIND_PREFIX = "AVAILABILITY_"
INSTRUCTION_KIND_PREFIX = "INSTRUCTION_"
AVAILABILITY_STATUSES = ("AVAILABLE", "DOUBTFUL", "INJURED", "SUSPENDED", "UNKNOWN")
INSTRUCTION_FLAGS = ("OVERLAPPING", "INVERTED", "ONLY_WIDE_PLAYER_ON_SIDE", "STAYS_BACK")
SET_PIECE_EVENT_TYPES = ("PENALTY", "CORNER", "FREE_KICK")
ZONES = ("LEFT_WING", "LEFT_HALF_SPACE", "CENTRE", "RIGHT_HALF_SPACE", "RIGHT_WING")
SCORED = "SCORED"
ON_TARGET = "ON_TARGET"

_FORMATION_RE = re.compile(r"^[1-9](-[1-9]){2,4}$")
_Q4 = Decimal("0.0001")


def _valid_formation(value: str | None) -> bool:
    return value is not None and bool(_FORMATION_RE.match(value))


def _source_label(data_source: str) -> str:
    return f"{data_source} match events"


# ---------------------------------------------------------------------------
# Lineups and formations
# ---------------------------------------------------------------------------


def team_lineup(lineup: m.Lineup, players: Iterable[m.LineupPlayer]) -> TeamLineup:
    """The matchday squad. We do not store when we received a lineup, so its publication time is used."""
    starters = [p.player_id for p in players if p.is_starter]
    subs = [p.player_id for p in players if not p.is_starter]
    return TeamLineup.model_validate(
        {
            "status": lineup.status,
            "starterIds": starters,
            "substituteIds": subs,
            "source": lineup.source,
            "publishedAtUtc": iso(lineup.published_at),
            "observedAtUtc": iso(lineup.published_at),
        }
    )


def formation_observation(lineup: m.Lineup) -> FormationObservation | None:
    """Shape for this match: CONFIRMED with an official lineup (FACT), INFERRED otherwise."""
    if not _valid_formation(lineup.formation):
        return None
    return FormationObservation(
        formation=cast(str, lineup.formation),
        certainty="CONFIRMED" if lineup.status == "CONFIRMED" else "INFERRED",
        source=lineup.source,
        observed_at_utc=iso(lineup.published_at),
    )


def _past_team_fixtures(session: Session, team_id: str, now: dt.datetime, limit: int) -> list[m.Fixture]:
    """The team's finished fixtures that kicked off before ``now``, newest first."""
    return list(
        session.scalars(
            select(m.Fixture)
            .where(
                (m.Fixture.home_team_id == team_id) | (m.Fixture.away_team_id == team_id),
                m.Fixture.status == "FINISHED",
                m.Fixture.kickoff_at < utc(now),
            )
            .order_by(m.Fixture.kickoff_at.desc(), m.Fixture.id)
            .limit(limit)
        )
    )


def lineup_rank(lu: m.Lineup) -> tuple[int, dt.datetime, str]:
    """Order of preference between lineups of one team and fixture: CONFIRMED beats EXPECTED,
    then the latest published (a correction replaces the original), then the id as a stable
    tie-break. The backtest stores (``betai.evaluation``) use the same rule."""
    return (1 if lu.status == "CONFIRMED" else 0, utc(lu.published_at), lu.id)


def _best_lineups(
    session: Session, fixture_ids: list[str], team_id: str, now: dt.datetime
) -> dict[str, m.Lineup]:
    """Per fixture, the team's best lineup published by ``now`` (see :func:`lineup_rank`)."""
    if not fixture_ids:
        return {}
    rows = session.scalars(
        select(m.Lineup)
        .where(
            m.Lineup.fixture_id.in_(fixture_ids),
            m.Lineup.team_id == team_id,
            m.Lineup.published_at <= utc(now),
        )
        .order_by(m.Lineup.fixture_id, m.Lineup.status, m.Lineup.id)
    ).all()
    out: dict[str, m.Lineup] = {}
    for lu in rows:
        cur = out.get(lu.fixture_id)
        if cur is None or lineup_rank(lu) > lineup_rank(cur):
            out[lu.fixture_id] = lu
    return out


def formation_history(session: Session, team_id: str, now: dt.datetime) -> list[FormationRecord]:
    fixtures = _past_team_fixtures(session, team_id, now, FORMATION_HISTORY_MATCHES)
    lineups = _best_lineups(session, [f.id for f in fixtures], team_id, now)
    out: list[FormationRecord] = []
    for f in fixtures:
        lu = lineups.get(f.id)
        if lu is None or not _valid_formation(lu.formation):
            continue
        out.append(
            FormationRecord(
                fixture_id=f.id,
                kickoff_utc=iso(f.kickoff_at),
                formation=cast(str, lu.formation),
                source=lu.source,
                observed_at_utc=iso(lu.published_at),
            )
        )
    return out


# ---------------------------------------------------------------------------
# Tactical observations: availability news and role instructions
# ---------------------------------------------------------------------------


def _observations(
    session: Session, fixture_id: str, prefix: str, now: dt.datetime
) -> list[m.TacticalObservation]:
    return list(
        session.scalars(
            select(m.TacticalObservation)
            .where(
                m.TacticalObservation.fixture_id == fixture_id,
                m.TacticalObservation.kind.startswith(prefix),
                m.TacticalObservation.observed_at <= utc(now),
            )
            .order_by(m.TacticalObservation.observed_at, m.TacticalObservation.id)
        )
    )


def availability(
    session: Session, fixture_id: str, team_id: str, now: dt.datetime
) -> list[PlayerAvailability]:
    out: list[PlayerAvailability] = []
    for o in _observations(session, fixture_id, AVAILABILITY_KIND_PREFIX, now):
        status = o.kind.removeprefix(AVAILABILITY_KIND_PREFIX)
        if o.player_id is None or o.team_id != team_id or status not in AVAILABILITY_STATUSES:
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


def role_instructions(
    session: Session, fixture_id: str, player_id: str, now: dt.datetime
) -> list[RoleInstruction]:
    out: list[RoleInstruction] = []
    for o in _observations(session, fixture_id, INSTRUCTION_KIND_PREFIX, now):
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
class _EventWindow:
    """A team's last finished fixtures that have events known by ``now``, newest first."""

    fixtures: list[m.Fixture]
    events: list[m.MatchEvent]
    observed_at: dt.datetime | None


def _event_window(
    session: Session, team_id: str, now: dt.datetime, event_types: tuple[str, ...]
) -> _EventWindow:
    """Fixtures count only when at least one event of these types was recorded for them by ``now``.

    A fixture without such events may simply not be covered by the provider, so it is left out
    instead of being read as zero.
    """
    candidates = _past_team_fixtures(session, team_id, now, 4 * EVENT_WINDOW_MATCHES)
    if not candidates:
        return _EventWindow([], [], None)
    events = list(
        session.scalars(
            select(m.MatchEvent)
            .where(
                m.MatchEvent.fixture_id.in_([f.id for f in candidates]),
                m.MatchEvent.event_type.in_(event_types),
                m.MatchEvent.recorded_at.is_not(None),
                m.MatchEvent.recorded_at <= utc(now),
            )
            .order_by(m.MatchEvent.fixture_id, m.MatchEvent.minute, m.MatchEvent.id)
        )
    )
    covered = {e.fixture_id for e in events}
    fixtures = [f for f in candidates if f.id in covered][:EVENT_WINDOW_MATCHES]
    keep = {f.id for f in fixtures}
    events = [e for e in events if e.fixture_id in keep]
    observed = max((utc(cast(dt.datetime, e.recorded_at)) for e in events), default=None)
    return _EventWindow(fixtures, events, observed)


@dataclass(frozen=True)
class SetPieceData:
    takers: list[SetPieceTakerRecord]
    volume: TeamSetPieceVolume | None


def set_piece_data(session: Session, team_id: str, now: dt.datetime, data_source: str) -> SetPieceData:
    window = _event_window(session, team_id, now, SET_PIECE_EVENT_TYPES)
    if not window.fixtures or window.observed_at is None:
        return SetPieceData([], None)
    kickoff = {f.id: f.kickoff_at for f in window.fixtures}
    start = min(kickoff.values())
    end = max(kickoff.values())
    own = [e for e in window.events if e.team_id == team_id]
    names = dict(
        session.execute(
            select(m.Player.id, m.Player.name).where(
                m.Player.id.in_({e.player_id for e in own if e.player_id})
            )
        ).all()
    )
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
    takers = [
        SetPieceTakerRecord.model_validate(
            {
                "kind": kind,
                "playerId": player_id,
                "playerName": names.get(player_id, "Unknown player"),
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


def _league_shots_per_team_match(
    session: Session, now: dt.datetime, competition_id: str
) -> tuple[dict[str, Decimal], dict[str, Decimal]] | None:
    """League average shots (and shots on target) per team and match, per zone, before ``now``."""
    rows = session.execute(
        select(m.MatchEvent.zone, m.MatchEvent.detail, m.MatchEvent.fixture_id)
        .join(m.Fixture, m.Fixture.id == m.MatchEvent.fixture_id)
        .where(
            m.Fixture.competition_id == competition_id,
            m.Fixture.status == "FINISHED",
            m.Fixture.kickoff_at < utc(now),
            m.MatchEvent.event_type == "SHOT",
            m.MatchEvent.zone.is_not(None),
            m.MatchEvent.recorded_at.is_not(None),
            m.MatchEvent.recorded_at <= utc(now),
        )
    ).all()
    fixtures = {fid for _, _, fid in rows}
    if not fixtures:
        return None
    team_matches = Decimal(2 * len(fixtures))
    shots: Counter[str] = Counter()
    on_target: Counter[str] = Counter()
    for zone, detail, _ in rows:
        zone = cast(str, zone)
        shots[zone] += 1
        if detail == ON_TARGET:
            on_target[zone] += 1
    return (
        {z: Decimal(shots[z]) / team_matches for z in ZONES},
        {z: Decimal(on_target[z]) / team_matches for z in ZONES},
    )


def zone_weakness(
    session: Session, opponent_id: str, competition_id: str, now: dt.datetime, data_source: str
) -> list[ZoneWeakness]:
    """How many shots the opponent concedes per zone, against the league average (1.0 = average)."""
    window = _event_window(session, opponent_id, now, ("SHOT",))
    league = _league_shots_per_team_match(session, now, competition_id)
    if not window.fixtures or league is None or window.observed_at is None:
        return []
    against = [e for e in window.events if e.team_id != opponent_id and e.zone is not None]
    matches = Decimal(len(window.fixtures))
    shots = Counter(cast(str, e.zone) for e in against)
    on_target = Counter(cast(str, e.zone) for e in against if e.detail == ON_TARGET)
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


def zone_usage(
    session: Session, player_id: str, team_id: str, now: dt.datetime, data_source: str
) -> list[ZoneUsage]:
    """Share of the player's shots per zone over the team's recent covered fixtures."""
    window = _event_window(session, team_id, now, ("SHOT",))
    mine = [e for e in window.events if e.player_id == player_id and e.zone is not None]
    if not mine or window.observed_at is None:
        return []
    total = Decimal(len(mine))
    counts = Counter(cast(str, e.zone) for e in mine)
    matches = len({e.fixture_id for e in mine})
    shares = {z: (Decimal(counts[z]) / total).quantize(_Q4) for z in ZONES if counts[z]}
    return [
        ZoneUsage.model_validate(
            {
                "zone": z,
                "share": fmt4(share),
                "matches": matches,
                "source": _source_label(data_source),
                "observedAtUtc": iso(window.observed_at),
            }
        )
        for z, share in shares.items()
    ]


# ---------------------------------------------------------------------------
# Minutes per past match
# ---------------------------------------------------------------------------


def minutes_history(session: Session, player_id: str, team_id: str, now: dt.datetime) -> list[MatchMinutes]:
    """Minutes in the team's recent past fixtures where he was in the matchday squad.

    Started or not comes from the stored lineup; minutes from his statistics (0 when he stayed on
    the bench). A fixture without a lineup, or without statistics recorded by ``now``, is skipped.
    """
    fixtures = _past_team_fixtures(session, team_id, now, 4 * MINUTES_HISTORY_MATCHES)
    lineups = _best_lineups(session, [f.id for f in fixtures], team_id, now)
    if not lineups:
        return []
    entries = {
        lp.lineup_id: lp
        for lp in session.scalars(
            select(m.LineupPlayer).where(
                m.LineupPlayer.lineup_id.in_([lu.id for lu in lineups.values()]),
                m.LineupPlayer.player_id == player_id,
            )
        )
    }
    # When the fixture's statistics became known (any player of the team), and his own row.
    recorded: dict[str, dt.datetime] = defaultdict(lambda: dt.datetime.min.replace(tzinfo=dt.UTC))
    own: dict[str, m.PlayerMatchStatistic] = {}
    for s in session.scalars(
        select(m.PlayerMatchStatistic).where(
            m.PlayerMatchStatistic.fixture_id.in_(list(lineups)),
            m.PlayerMatchStatistic.team_id == team_id,
            m.PlayerMatchStatistic.recorded_at <= utc(now),
        )
    ):
        recorded[s.fixture_id] = max(recorded[s.fixture_id], utc(s.recorded_at))
        if s.player_id == player_id:
            own[s.fixture_id] = s
    out: list[MatchMinutes] = []
    for f in fixtures:
        lu = lineups.get(f.id)
        entry = entries.get(lu.id) if lu is not None else None
        if lu is None or entry is None or f.id not in recorded:
            continue
        mine = own.get(f.id)
        out.append(
            MatchMinutes(
                fixture_id=f.id,
                kickoff_utc=iso(f.kickoff_at),
                started=entry.is_starter,
                minutes=mine.minutes if mine is not None else 0,
                source=lu.source,
                observed_at_utc=iso(mine.recorded_at if mine is not None else recorded[f.id]),
            )
        )
        if len(out) >= MINUTES_HISTORY_MATCHES:
            break
    return out


# ---------------------------------------------------------------------------
# Prices
# ---------------------------------------------------------------------------


def odds_snapshots(session: Session, fixture_id: str, player_id: str, now: dt.datetime) -> list[OddsSnapshot]:
    """Every price captured by ``now`` for the player's markets in this fixture, at every bookmaker."""
    rows = session.execute(
        select(m.OddsSnapshot, m.MarketSelection.selection, m.Market, m.DataProvider.name)
        .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .join(m.DataProvider, m.DataProvider.id == m.Market.bookmaker_provider_id)
        .where(
            m.Market.fixture_id == fixture_id,
            m.Market.player_id == player_id,
            m.OddsSnapshot.captured_at <= utc(now),
        )
        .order_by(m.OddsSnapshot.captured_at, m.OddsSnapshot.id)
    ).all()
    out: list[OddsSnapshot] = []
    for snap, selection, market, bookmaker in rows:
        data: dict[str, Any] = {
            "bookmaker": bookmaker,
            "market": market.market_type,
            "line": norm_line(market.line),
            "selection": selection,
            "odds": decimal_odds(snap.odds),
            "marketStatus": snap.market_status,
            "settlementRules": market.settlement_rules,
            "inPlay": False,
            "dataSource": snap.data_source,
            "capturedAtUtc": iso(snap.captured_at),
        }
        out.append(OddsSnapshot.model_validate(data))
    return out


__all__ = [
    "AVAILABILITY_KIND_PREFIX",
    "INSTRUCTION_KIND_PREFIX",
    "SetPieceData",
    "availability",
    "formation_history",
    "formation_observation",
    "minutes_history",
    "odds_snapshots",
    "role_instructions",
    "set_piece_data",
    "team_lineup",
    "zone_usage",
    "zone_weakness",
]
