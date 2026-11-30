"""Strategy skill contract.

Skills are pure: they read a :class:`StrategyInput` and return a
:class:`StrategyResult`. They never perform I/O and never place bets.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import Field

from ..confidence import LineupStatus
from ..numbers import Num
from ..schemas import (
    CamelModel,
    Evidence,
    FixtureSummary,
    IsoUtc,
    MarketType,
    MatchRole,
    PlayerSummary,
    Selection,
    WireNumber,
)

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


class ExpectedMinutes(CamelModel):
    minutes: Num
    #: How sure we are, 0 to 1.
    certainty: Num


class TeamContext(CamelModel):
    name: str
    #: Team attacking strength, 1.0 = league average. None if unknown.
    attack_index: Num | None = None


class OpponentContext(CamelModel):
    name: str
    #: How leaky the opponent's defence is, 1.0 = league average. None if unknown.
    defence_weakness_index: Num | None = None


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


class StrategySkillMeta(CamelModel):
    key: str
    name: str
    plain_description: str
    status: StrategyStatus
    version: str
    relevant_markets: list[MarketType]
