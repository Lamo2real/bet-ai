"""Strategy skill contract.

Skills are pure: they read a :class:`StrategyInput` and return a
:class:`StrategyResult`. They never perform I/O and never place bets.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import AfterValidator, Field

from ..confidence import LineupStatus
from ..numbers import Num
from ..schemas import (
    CamelModel,
    Certainty,
    DataSource,
    DecimalOdds,
    DecimalString,
    DevigMethod,
    Evidence,
    FixtureSummary,
    IsoUtc,
    MarketStatus,
    MarketType,
    MatchRole,
    PlayerSummary,
    Position,
    Selection,
    WireNumber,
)
from ..timeutil import parse_ms

#: Role groups used to split a player's history.
RoleGroup = Literal["GOALKEEPER", "DEFENSIVE", "MIDFIELD", "ATTACKING"]


class RoleHistory(CamelModel):
    """Totals for the matches a player played in one role group. Per-90 rates are derived."""

    appearances: int
    minutes: Num
    shots: int
    shots_on_target: int
    goals: int
    assists: int
    # Optional totals for the designed skills (None = the provider did not supply them).
    #: Completed passes, for PLAYER_PASSES markets.
    passes: int | None = None
    #: Tackles as the provider counts them, for PLAYER_TACKLES markets.
    tackles: int | None = None
    #: Crosses attempted (advanced full-back).
    crosses: int | None = None
    #: Key passes: passes that lead directly to a shot (advanced full-back).
    key_passes: int | None = None
    #: Expected goals (xG) as the provider measures it, penalties included. A model number for
    #: the quality of his chances, not a count. None = not supplied.
    xg: Num | None = None
    #: Non-penalty expected goals (npxG). The goal skills prefer it to shots times conversion.
    npxg: Num | None = None


_FORMATION_RE = re.compile(r"^[1-9](-[1-9]){2,4}$")


def _check_formation(v: str) -> str:
    if not _FORMATION_RE.match(v):
        raise ValueError('Formation must look like "4-3-3" or "4-2-3-1" (outfield lines only).')
    return v


#: Team shape written as outfield lines, e.g. "4-3-3" or "4-2-3-1".
Formation = Annotated[str, AfterValidator(_check_formation)]

#: Pitch channels, named from the ATTACKING player's point of view (facing the goal he attacks).
#: A right winger attacks RIGHT_WING, which is the opponent's left side.
PitchZone = Literal["LEFT_WING", "LEFT_HALF_SPACE", "CENTRE", "RIGHT_HALF_SPACE", "RIGHT_WING"]

#: What a zone weakness index counts.
ZoneMetric = Literal["SHOTS", "SHOTS_ON_TARGET", "GOALS", "CHANCES_CREATED", "CROSSES"]

#: Set-piece duties a team assigns.
SetPieceKind = Literal["PENALTY", "CORNER", "FREE_KICK"]

#: Tactical instruction flags for a player in this match (mainly full-backs).
#: OVERLAPPING: pushes high and wide past the winger (wing-back style).
#: INVERTED: moves inside into midfield when the team has the ball.
#: ONLY_WIDE_PLAYER_ON_SIDE: the only wide player on his side in this shape.
#: STAYS_BACK: told to hold his defensive position.
RoleInstructionFlag = Literal["OVERLAPPING", "INVERTED", "ONLY_WIDE_PLAYER_ON_SIDE", "STAYS_BACK"]

#: Whether a player can play, as the latest news says.
AvailabilityStatus = Literal["AVAILABLE", "DOUBTFUL", "INJURED", "SUSPENDED", "UNKNOWN"]

#: In-play event types.
LiveEventKind = Literal["SUBSTITUTION", "POSITION_CHANGE", "FORMATION_CHANGE", "RED_CARD", "GOAL"]


class FormationObservation(CamelModel):
    """The team's shape for this match, with where it came from."""

    formation: Formation
    #: CONFIRMED = announced by the provider (FACT). INFERRED = read from the lineup (INFERENCE).
    certainty: Certainty
    source: str
    observed_at_utc: IsoUtc


class FormationRecord(CamelModel):
    """The shape a team started a past match in. The usual formation is derived from these."""

    fixture_id: str
    kickoff_utc: IsoUtc
    formation: Formation
    source: str
    observed_at_utc: IsoUtc


class TeamLineup(CamelModel):
    """The team's matchday squad. Player ids match :class:`PlayerSummary` ids."""

    status: LineupStatus
    starter_ids: list[str] = Field(default_factory=list)
    substitute_ids: list[str] = Field(default_factory=list)
    source: str
    #: When the lineup was made public (the news time for market lag). None if unknown.
    published_at_utc: IsoUtc | None = None
    #: When we received it.
    observed_at_utc: IsoUtc


class PlayerAvailability(CamelModel):
    """Latest availability news for one player (injury, suspension, doubt)."""

    player_id: str
    status: AvailabilityStatus
    certainty: Certainty
    source: str
    observed_at_utc: IsoUtc


class SetPieceTakerRecord(CamelModel):
    """How often one player took one kind of set piece for the team over a window of matches."""

    kind: SetPieceKind
    player_id: str
    player_name: str
    #: Set pieces of this kind he took in the window.
    taken: int
    #: Penalties or direct free kicks he scored. None if unknown or not relevant.
    scored: int | None = None
    #: Assists that came straight from his set pieces. None if unknown.
    assists: int | None = None
    #: Team matches the window covers (for example the last 10, or two seasons for penalties).
    window_matches: int
    window_start_utc: IsoUtc
    window_end_utc: IsoUtc
    #: Kickoff of the last match in which he took one. None if he took none in the window.
    last_taken_at_utc: IsoUtc | None = None
    source: str
    observed_at_utc: IsoUtc


class SetPieceTakerOrder(CamelModel):
    """A ranked list of takers for one kind of set piece (first id = first choice)."""

    kind: SetPieceKind
    player_ids: list[str] = Field(default_factory=list)
    #: CONFIRMED = official club statement (FACT). INFERRED = read from history (INFERENCE).
    certainty: Certainty
    source: str
    observed_at_utc: IsoUtc


class TeamSetPieceVolume(CamelModel):
    """Team totals over a window, so a skill can derive set pieces won per match or per 90."""

    matches: int
    minutes: Num
    penalties_won: int
    corners_won: int
    #: Free kicks won in shooting or crossing range, as the provider counts them.
    free_kicks_won: int
    window_start_utc: IsoUtc
    window_end_utc: IsoUtc
    source: str
    observed_at_utc: IsoUtc


class ZoneWeakness(CamelModel):
    """How much the opponent concedes in one pitch zone, compared with the league average."""

    zone: PitchZone
    metric: ZoneMetric
    #: Conceded rate in this zone divided by the league average, 1.0 = league average.
    weakness_index: Num
    #: Opponent matches the index is based on.
    matches: int
    source: str
    observed_at_utc: IsoUtc


class ZoneUsage(CamelModel):
    """Share of the player's actions that happen in one zone."""

    zone: PitchZone
    #: 0 to 1. Shares across zones for one player should add up to about 1.
    share: Num
    matches: int
    source: str
    observed_at_utc: IsoUtc


class RoleInstruction(CamelModel):
    """A tactical instruction for this player in this match."""

    flag: RoleInstructionFlag
    description: str
    #: CONFIRMED = stated by the provider or the club (FACT). INFERRED = our reading (INFERENCE).
    certainty: Certainty
    source: str
    observed_at_utc: IsoUtc


class MatchMinutes(CamelModel):
    """Minutes the player played in one past match (0 = unused substitute)."""

    fixture_id: str
    kickoff_utc: IsoUtc
    started: bool
    minutes: int
    source: str
    observed_at_utc: IsoUtc


class OddsSnapshot(CamelModel):
    """One price seen at one bookmaker at one moment.

    The latest snapshot per (bookmaker, market, line, selection) is the price offered now; older
    ones form the price path used by market lag. Market-implied numbers (for example the minutes a
    price assumes) are derived from these by the skill, never stored.
    """

    bookmaker: str
    market: MarketType
    #: Line for over/under markets ("0.5", "1.5"). None for yes/no markets.
    line: DecimalString | None = None
    selection: Selection
    odds: DecimalOdds
    market_status: MarketStatus
    #: The bookmaker's settlement rules text. Bets are only comparable when these match.
    settlement_rules: str | None = None
    #: True for an in-play price.
    in_play: bool = False
    data_source: DataSource
    captured_at_utc: IsoUtc


class LiveEvent(CamelModel):
    """One in-play event from the live feed."""

    kind: LiveEventKind
    #: Match minute the event happened in.
    match_minute: int
    #: Team the event belongs to (team name as in :class:`TeamContext`).
    team: str
    #: Player concerned (position change, red card, goal). None for team events.
    player_id: str | None = None
    #: Substitution only: who came on and who went off.
    player_in_id: str | None = None
    player_out_id: str | None = None
    #: Position change, or the position of the player coming on.
    new_position: Position | None = None
    #: Formation change only.
    new_formation: Formation | None = None
    source: str
    #: When it happened on the pitch.
    occurred_at_utc: IsoUtc
    #: When our feed delivered it.
    observed_at_utc: IsoUtc


class LiveMatchState(CamelModel):
    """The state of the match in play."""

    #: Current match minute.
    match_minute: int
    #: Delay between the pitch and our feed, in seconds. The latency hard gate reads this.
    feed_delay_seconds: Num
    events: list[LiveEvent] = Field(default_factory=list)
    source: str
    observed_at_utc: IsoUtc


class ExpectedMinutes(CamelModel):
    minutes: Num
    #: How sure we are, 0 to 1.
    certainty: Num


class TeamContext(CamelModel):
    name: str
    #: Team attacking strength, 1.0 = league average. None if unknown.
    attack_index: Num | None = None
    #: Shape for this match. None if unknown.
    formation: FormationObservation | None = None
    #: Shapes of recent past matches, any order (skills sort by kickoff).
    formation_history: list[FormationRecord] = Field(default_factory=list)
    #: The team's matchday squad. None if not known yet.
    lineup: TeamLineup | None = None
    #: Availability news for squad players (this player included).
    availability: list[PlayerAvailability] = Field(default_factory=list)
    #: Who took the team's set pieces, and how often.
    set_piece_takers: list[SetPieceTakerRecord] = Field(default_factory=list)
    #: Announced or inferred taker order per set-piece kind.
    set_piece_orders: list[SetPieceTakerOrder] = Field(default_factory=list)
    #: Team set-piece totals (penalties, corners, free kicks won).
    set_piece_volume: TeamSetPieceVolume | None = None


class GoalkeeperProfile(CamelModel):
    """One goalkeeper of the opponent and his recent record in goal, built point in time.

    Built for the keeper the opponent's lineup names in goal and, when that is someone else, for
    the team's usual starter. Starts come from the team's past lineups; shots on target faced and
    goals conceded from the other teams' statistics in the matches he started in goal (penalties
    included). Every number covers only matches and statistics known at the decision time.
    """

    player_id: str
    player_name: str
    #: True when he started in goal in most of the team's recent matches with a known lineup.
    is_usual_starter: bool
    #: His starts in goal in the team's last 10 matches with a known lineup.
    starts_last_10: int
    #: Team matches with a known lineup in that window (at most 10).
    window_matches: int
    #: Recent matches he started in goal whose statistics are known (the base of the two totals).
    matches_in_goal: int
    #: Shots on target the opponents had in those matches.
    shots_on_target_faced: int
    #: Goals the opponents scored in those matches.
    goals_conceded: int
    source: str
    #: Latest lineup or statistics row the profile was built from.
    observed_at_utc: IsoUtc


class RefereeProfile(CamelModel):
    """The referee assigned to this match and how often he awards penalties, built point in time.

    His record covers his past finished matches with match events known at the decision time
    (any competition, the most recent first). The league figure covers the competition's past
    finished matches with events known by then. A penalty awarded to either team counts.
    """

    referee_id: str
    name: str
    #: When the assignment was published. A referee assigned after the decision time is unknown.
    assigned_at_utc: IsoUtc
    #: His past matches in the window, and the penalties he awarded in them (both teams).
    matches: int
    penalties_awarded: int
    #: League comparison: matches and penalties per match (both teams) before the decision.
    league_matches: int
    league_penalties_per_match: Num
    #: Kickoff of his oldest and newest match in the window. None when he has no past match.
    window_start_utc: IsoUtc | None = None
    window_end_utc: IsoUtc | None = None
    source: str
    observed_at_utc: IsoUtc


class OpponentContext(CamelModel):
    name: str
    #: How leaky the opponent's defence is, 1.0 = league average. None if unknown.
    defence_weakness_index: Num | None = None
    #: Per-zone weakness indices over recent matches.
    zone_weakness: list[ZoneWeakness] = Field(default_factory=list)
    #: The opponent's matchday squad. None if not known yet.
    lineup: TeamLineup | None = None
    #: The keeper the opponent's lineup names in goal and, when that is someone else, the usual
    #: starter. Empty when there is no lineup or no keeper in it.
    goalkeepers: list[GoalkeeperProfile] = Field(default_factory=list)


class StrategyTimestamps(CamelModel):
    lineup_at_utc: IsoUtc | None
    stats_at_utc: IsoUtc | None


class StrategyInput(CamelModel):
    fixture: FixtureSummary
    player: PlayerSummary
    #: Role in this match (position, certainty, source, time observed).
    match_role: MatchRole
    #: Is the player's place in the lineup official, expected, or unknown?
    lineup_status: LineupStatus
    #: Player history split by role group (totals, not rates). Missing group = no history.
    history: dict[RoleGroup, RoleHistory]
    expected_minutes: ExpectedMinutes
    team: TeamContext
    opponent: OpponentContext
    timestamps: StrategyTimestamps
    #: "Now" for freshness checks, ISO UTC. Passed in so skills stay pure.
    now: str
    # Optional extras for the designed skills (docs/STRATEGY_SKILLS.md, "Input fields").
    # Every one defaults to empty, so older callers keep working unchanged.
    #: Tactical instructions for this player in this match.
    role_instructions: list[RoleInstruction] = Field(default_factory=list)
    #: Minutes in recent past matches.
    minutes_history: list[MatchMinutes] = Field(default_factory=list)
    #: Where on the pitch the player usually acts.
    zone_usage: list[ZoneUsage] = Field(default_factory=list)
    #: Prices for this player's markets at one or more bookmakers, possibly over time.
    odds_snapshots: list[OddsSnapshot] = Field(default_factory=list)
    #: In-play state. None before kickoff or without a live feed.
    live: LiveMatchState | None = None
    #: How market skills remove the bookmaker's margin (the user's ``picks.devigMethod``).
    devig_method: DevigMethod = "SHIN"
    #: The referee assigned to this match. None when no assignment is known at the decision time.
    referee: RefereeProfile | None = None


def input_observation_times(inp: StrategyInput) -> list[str]:
    """Every timestamp in the input that must not be later than ``inp.now`` (leakage check).

    Covers observed-at, captured-at, published-at, assigned-at, window-end and past kickoff times. A skill
    abstains when any time it reads is after ``now``.
    """
    times: list[str | None] = [
        inp.timestamps.lineup_at_utc,
        inp.timestamps.stats_at_utc,
        inp.match_role.observed_at_utc,
    ]
    team = inp.team
    if team.formation is not None:
        times.append(team.formation.observed_at_utc)
    for f in team.formation_history:
        times += [f.kickoff_utc, f.observed_at_utc]
    if team.lineup is not None:
        times += [team.lineup.published_at_utc, team.lineup.observed_at_utc]
    times += [a.observed_at_utc for a in team.availability]
    for r in team.set_piece_takers:
        times += [r.window_end_utc, r.last_taken_at_utc, r.observed_at_utc]
    times += [o.observed_at_utc for o in team.set_piece_orders]
    if team.set_piece_volume is not None:
        times += [team.set_piece_volume.window_end_utc, team.set_piece_volume.observed_at_utc]
    times += [z.observed_at_utc for z in inp.opponent.zone_weakness]
    if inp.opponent.lineup is not None:
        times += [inp.opponent.lineup.published_at_utc, inp.opponent.lineup.observed_at_utc]
    times += [g.observed_at_utc for g in inp.opponent.goalkeepers]
    if inp.referee is not None:
        times += [inp.referee.assigned_at_utc, inp.referee.window_end_utc, inp.referee.observed_at_utc]
    times += [i.observed_at_utc for i in inp.role_instructions]
    for m in inp.minutes_history:
        times += [m.kickoff_utc, m.observed_at_utc]
    times += [z.observed_at_utc for z in inp.zone_usage]
    times += [o.captured_at_utc for o in inp.odds_snapshots]
    if inp.live is not None:
        times.append(inp.live.observed_at_utc)
        for e in inp.live.events:
            times += [e.occurred_at_utc, e.observed_at_utc]
    return [t for t in times if t is not None]


#: Abstain reason when any input time is after the decision time.
FUTURE_DATA_REASON = "Some data is dated after the decision time. We never use information from the future."


def has_future_data(inp: StrategyInput, stamps: Iterable[str | None] | None = None) -> bool:
    """True when any input time is after ``inp.now``.

    Fails closed: an unparsable ``now`` or stamp counts as future data, because we cannot prove it
    was known at the decision time. ``stamps`` narrows the check (default: every time the input
    carries, see :func:`input_observation_times`); missing (None) stamps are skipped.
    """
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        return True
    times = input_observation_times(inp) if stamps is None else [t for t in stamps if t is not None]
    for stamp in times:
        stamp_ms = parse_ms(stamp)
        if stamp_ms is None or stamp_ms > now_ms:
            return True
    return False


class StrategySignal(CamelModel):
    key: str
    headline: str


class StrategyFeature(CamelModel):
    #: Stable key. When combining skills, each feature key is counted once.
    key: str
    value: str | bool | int | WireNumber


class MarketEstimate(CamelModel):
    market: MarketType
    line: str | None
    selection: Selection
    #: Estimated probability, decimal string with 4 dp.
    probability: str


class StrategyAbstain(CamelModel):
    kind: Literal["ABSTAIN"]
    reasons: list[str]


class StrategySignalResult(CamelModel):
    kind: Literal["SIGNAL"]
    signals: list[StrategySignal]
    evidence: list[Evidence]
    features: list[StrategyFeature]
    estimates: list[MarketEstimate]


StrategyResult = Annotated[StrategyAbstain | StrategySignalResult, Field(discriminator="kind")]

StrategyStatus = Literal["IMPLEMENTED", "DESIGNED"]

#: EV floor for skills whose probability comes from our own model of a player's role, minutes,
#: duties or opponent (research report, "Stale odds and role changes": bet only with about 5% EV or more,
#: because the role estimate is uncertain).
MODEL_DERIVED_EV_FLOOR = "0.05"


@dataclass(frozen=True)
class StrategySkill:
    key: str
    version: str
    name: str
    #: Technical description.
    description: str
    #: One or two sentences a 12-year-old understands.
    plain_description: str
    relevant_markets: tuple[MarketType, ...]
    evaluate: Callable[[StrategyInput], StrategyAbstain | StrategySignalResult]
    #: Lowest expected value this skill's picks need, whatever Settings says (a decimal fraction,
    #: "0.05" = +5%). Skills that build their own probability from a model of the player's role
    #: are less sure than the market, so they need a bigger cushion. Skills that read the prices
    #: alone use "0" (only the Settings minimum applies).
    min_expected_value_floor: str = "0"


class StrategySkillMeta(CamelModel):
    key: str
    name: str
    plain_description: str
    status: StrategyStatus
    version: str
    relevant_markets: list[MarketType]
    #: See :attr:`StrategySkill.min_expected_value_floor`. "0" for designed skills.
    min_expected_value_floor: DecimalString = "0"
