"""Shared domain contract for bet-ai (ported from the original TypeScript draft, removed under ADR 0013).

Every value that crosses the API boundary is defined here with pydantic. Field
names are snake_case in Python and camelCase on the wire (aliases, with
``populate_by_name=True``). Dump with ``model_dump(by_alias=True, mode="json")``.

Conventions:

* Money, odds and probabilities travel as decimal STRINGS ("10.00", "5.00",
  "0.2800"). The models keep the canonical wire string (so "5.00" stays "5.00");
  calculations convert with :func:`betai.core.decimals.dec` and use ``Decimal``.
* Timestamps are ISO-8601 strings with an offset (UTC in storage).
* ``data_source`` says where a record came from. DEMO data must always be shown
  with a visible DEMO badge and never presented as a real quote.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    StringConstraints,
    model_validator,
)
from pydantic.alias_generators import to_camel

from .ai_models import is_known_ai_model
from .decimals import dec

# ---------------------------------------------------------------------------
# Base model and primitives
# ---------------------------------------------------------------------------


class CamelModel(BaseModel):
    """Strict, immutable model that uses camelCase names on the wire."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        strict=True,
        frozen=True,
    )


class LooseCamelModel(CamelModel):
    """Like :class:`CamelModel` but not strict: used for inputs that accept numeric strings."""

    model_config = ConfigDict(strict=False)


JsonNumber = int | float  # float-ok: JSON number type for non-money wire fields


def json_number(value: Decimal) -> JsonNumber:
    """Serialise a Decimal as a JSON number (only for wire fields that are numbers).

    Used for ``ConfidenceFactor.weight`` and strategy feature numbers, which are
    plain numbers in the TypeScript contract. Never used for money, odds or
    probabilities, which are decimal strings.
    """
    if value == value.to_integral_value():
        return int(value)
    return float(value)  # float-ok: JSON number on the wire, not used in calculations


def _to_decimal(value: Any) -> Any:
    if isinstance(value, int) and not isinstance(value, bool):
        return Decimal(value)
    return value


WireNumber = Annotated[
    Decimal,
    BeforeValidator(_to_decimal),
    PlainSerializer(json_number, return_type=JsonNumber, when_used="json"),
]

_DECIMAL_RE = re.compile(r"^-?\d+(\.\d{1,8})?$")
_ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$")
#: Normal codes (EUR, USDT) or a bookmaker play-money code of the form PLAY_ plus three
#: uppercase letters (Cloudbet test funds are PLAY_EUR).
_CURRENCY_RE = re.compile(r"^(?:[A-Z0-9]{3,6}|PLAY_[A-Z]{3})$")
#: The paper practice wallet currency: normal codes only. A play-money code means something only to
#: a bookmaker adapter, so paper settings never accept one.
_SETTINGS_CURRENCY_RE = re.compile(r"^[A-Z0-9]{3,6}$")
_UUID_RE = re.compile(
    r"^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"
    r"|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _check_decimal(v: str) -> str:
    if not _DECIMAL_RE.match(v):
        raise ValueError('Must be a decimal number written as text, e.g. "10.00"')
    return v


def _check_odds(v: str) -> str:
    _check_decimal(v)
    if dec(v) <= 1:
        raise ValueError("Decimal odds must be greater than 1.00")
    return v


def _check_probability(v: str) -> str:
    _check_decimal(v)
    d = dec(v)
    if d < 0 or d > 1:
        raise ValueError("Probability must be between 0 and 1")
    return v


def _check_iso(v: str) -> str:
    if not _ISO_RE.match(v):
        raise ValueError("Must be an ISO-8601 timestamp with an offset, e.g. 2026-11-29T18:00:00Z")
    from .timeutil import parse_ms

    if parse_ms(v) is None:
        raise ValueError("Not a valid date and time")
    return v


def _check_uuid(v: str) -> str:
    if not _UUID_RE.match(v):
        raise ValueError("Must be a UUID")
    return v


def _check_email(v: str) -> str:
    if not _EMAIL_RE.match(v):
        raise ValueError("Must be an email address")
    return v


#: Decimal string with up to 8 fractional digits, e.g. "10.00".
DecimalString = Annotated[str, AfterValidator(_check_decimal)]

#: Largest money amount a limit or stake setting may hold (documented in docs/SECURITY.md).
MAX_SETTINGS_MONEY = "1000000.00"


def _bounded(low: str, high: str) -> Callable[[str], str]:
    def check(v: str) -> str:
        _check_decimal(v)
        d = dec(v)
        if d < dec(low) or d > dec(high):
            raise ValueError(f"Must be between {low} and {high}")
        return v

    return check


#: Settings amount of money: 0 up to MAX_SETTINGS_MONEY, never negative.
SettingsMoney = Annotated[str, AfterValidator(_bounded("0", MAX_SETTINGS_MONEY))]
#: A percentage, 0 to 100.
SettingsPercent = Annotated[str, AfterValidator(_bounded("0", "100"))]
#: Per-bet bankroll cap, a percentage from 0.1 to 100 (0 would block every bet silently).
SettingsCapPercent = Annotated[str, AfterValidator(_bounded("0.1", "100"))]
#: Stake rounding step: a positive amount up to 1000.00, e.g. "1.00" or "5.00".
SettingsRoundTo = Annotated[str, AfterValidator(_bounded("0.01", "1000.00"))]
#: A fraction, 0 to 1.
SettingsFraction = Annotated[str, AfterValidator(_bounded("0", "1"))]
#: Decimal odds strictly greater than 1.0, e.g. "5.00".
DecimalOdds = Annotated[str, AfterValidator(_check_odds)]
#: Probability between 0 and 1 inclusive, e.g. "0.2800".
Probability = Annotated[str, AfterValidator(_check_probability)]
#: Odds band boundary or odds cap setting: decimal odds from 1.01 to 1000.
SettingsOdds = Annotated[str, AfterValidator(_bounded("1.01", "1000"))]
#: Multiplier on the minimum expected value for one odds band, 1 to 10 (a band only raises the bar).
SettingsEvMultiplier = Annotated[str, AfterValidator(_bounded("1", "10"))]
#: Smallest gap between our probability and the fair market probability, 0 to 0.5.
SettingsEdge = Annotated[str, AfterValidator(_bounded("0", "0.5"))]
IsoUtc = Annotated[str, AfterValidator(_check_iso)]
CurrencyCode = Annotated[
    str,
    StringConstraints(pattern=_CURRENCY_RE.pattern),
    Field(description="e.g. EUR, USDT, or a play-money code such as PLAY_EUR"),
]
#: Currency of the paper practice wallet (settings): normal codes only, never PLAY_ codes.
SettingsCurrencyCode = Annotated[
    str,
    StringConstraints(pattern=_SETTINGS_CURRENCY_RE.pattern),
    Field(description="e.g. EUR, USDT (play-money codes are not allowed here)"),
]
UuidString = Annotated[str, AfterValidator(_check_uuid)]
EmailString = Annotated[str, AfterValidator(_check_email)]


class Money(CamelModel):
    amount: DecimalString
    currency: CurrencyCode


DataSource = Literal["DEMO", "LIVE"]
#: PAPER = simulated bet, never sent to a bookmaker. LIVE = real money.
ExecutionMode = Literal["PAPER", "LIVE"]

# ---------------------------------------------------------------------------
# Football domain
# ---------------------------------------------------------------------------

PositionGroup = Literal["GK", "DEF", "MID", "FWD"]
Position = Literal[
    "GK",
    "CB", "LB", "RB", "LWB", "RWB",
    "DM", "CM", "AM", "LM", "RM",
    "LW", "RW", "SS", "CF", "ST",
]  # fmt: skip
POSITIONS: tuple[Position, ...] = (
    "GK", "CB", "LB", "RB", "LWB", "RWB", "DM", "CM", "AM", "LM", "RM",
    "LW", "RW", "SS", "CF", "ST",
)  # fmt: skip
#: How sure we are about a lineup or role fact.
Certainty = Literal["CONFIRMED", "INFERRED", "UNCERTAIN"]
FixtureStatus = Literal["SCHEDULED", "LIVE", "FINISHED", "POSTPONED", "CANCELLED"]


class FixtureSummary(CamelModel):
    id: str
    competition: str
    home_team: str
    away_team: str
    kickoff_utc: IsoUtc
    status: FixtureStatus


class PlayerSummary(CamelModel):
    id: str
    name: str
    team: str
    usual_position: Position


class MatchRole(CamelModel):
    position: Position
    role_description: str
    certainty: Certainty
    source: str
    observed_at_utc: IsoUtc


# ---------------------------------------------------------------------------
# Markets and odds
# ---------------------------------------------------------------------------

MarketType = Literal[
    "ANYTIME_GOALSCORER",
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_ASSIST",
    "PLAYER_PASSES",
    "PLAYER_TACKLES",
]
MARKET_TYPES: tuple[MarketType, ...] = (
    "ANYTIME_GOALSCORER",
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_ASSIST",
    "PLAYER_PASSES",
    "PLAYER_TACKLES",
)
Selection = Literal["YES", "NO", "OVER", "UNDER"]

#: How the bookmaker's margin is removed from a complete market to get "fair" probabilities
#: (see :func:`betai.core.odds.fair_probabilities`). PROPORTIONAL spreads the margin evenly by
#: price; SHIN, POWER and ODDS_RATIO put more of it on the longshots.
DevigMethod = Literal["PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO"]
DEVIG_METHODS: tuple[DevigMethod, ...] = ("PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO")
MarketStatus = Literal["OPEN", "SUSPENDED", "CLOSED"]


class MarketSpec(CamelModel):
    type: MarketType
    #: Line for over/under markets ("0.5", "1.5"); None for yes/no markets.
    line: DecimalString | None
    selection: Selection
    #: Human readable, e.g. "Over 0.5 shots on target".
    label: str
    settlement_rules: str


class OddsQuote(CamelModel):
    bookmaker: str
    odds: DecimalOdds
    captured_at_utc: IsoUtc
    market_status: MarketStatus
    data_source: DataSource


# ---------------------------------------------------------------------------
# Recommendations
# ---------------------------------------------------------------------------

RecommendationStatus = Literal["AWAITING_USER", "ACCEPTED", "REJECTED", "EXPIRED", "INVALIDATED"]
ConfidenceFactorKey = Literal[
    "LINEUP_STATUS",
    "ROLE_CERTAINTY",
    "DATA_FRESHNESS",
    "STATS_QUALITY",
    "MINUTES_CERTAINTY",
    "SAMPLE_SIZE",
    "MODEL_CALIBRATION",
    "MARKET_STABILITY",
    "MODEL_AGREEMENT",
    "ASSUMPTION_SENSITIVITY",
]


def _check_weight(v: Decimal) -> Decimal:
    if v < 0 or v > 1:
        raise ValueError("Weight must be between 0 and 1")
    return v


class ConfidenceFactor(CamelModel):
    key: ConfidenceFactorKey
    #: 0 to 100 for this factor.
    score: Annotated[int, Field(ge=0, le=100)]
    #: Weight in the overall score, 0 to 1; weights sum to 1.
    weight: Annotated[WireNumber, AfterValidator(_check_weight)]
    note: str


class StrategyRef(CamelModel):
    key: str
    version: str


EvidenceKind = Literal["FACT", "INFERENCE", "STATISTIC", "MARKET"]


class Evidence(CamelModel):
    kind: EvidenceKind
    text: str
    source: str
    observed_at_utc: IsoUtc


class TacticalChange(CamelModel):
    headline: str
    evidence: list[Evidence]


class Freshness(CamelModel):
    lineup_at_utc: IsoUtc | None
    stats_at_utc: IsoUtc | None
    odds_checked_at_utc: IsoUtc


#: Which cap cut a stake: the biggest-bet limit, the per-bet share of the bankroll, or the money
#: available right now.
StakeCap = Literal["MAX_STAKE_PER_BET", "BANKROLL_PERCENT", "AVAILABLE_BALANCE"]
STAKE_CAPS: tuple[StakeCap, ...] = ("MAX_STAKE_PER_BET", "BANKROLL_PERCENT", "AVAILABLE_BALANCE")


class Recommendation(CamelModel):
    id: str
    status: RecommendationStatus
    mode: ExecutionMode
    data_source: DataSource
    created_at_utc: IsoUtc
    expires_at_utc: IsoUtc
    fixture: FixtureSummary
    player: PlayerSummary
    match_role: MatchRole
    tactical_change: TacticalChange
    market: MarketSpec
    quote: OddsQuote
    comparable_prices: list[OddsQuote]
    #: The probability expected value, value gates and stake use, and the one ACCEPT BET re-checks
    #: with: ``blended_probability`` when there is one, otherwise ``model_probability``.
    estimated_probability: Probability
    #: Our model's own estimate (the strategy skill's), before any blend with the market.
    model_probability: Probability
    #: Fair market probability the blend used. None when no blend was made.
    market_probability: Probability | None = None
    #: Benter-style blend of model and market (``betai.core.blend``). None when no blend was made:
    #: the market was not complete, or the skill already reads the prices.
    blended_probability: Probability | None = None
    #: Version of the blend weights, None when no blend was made.
    blend_version: str | None = None
    implied_probability: Probability
    #: Only when the complete comparable market is available.
    margin_adjusted_probability: Probability | None
    #: How the margin was removed for ``margin_adjusted_probability``. None when there is none.
    devig_method: DevigMethod | None = None
    #: Expected net return per unit staked, e.g. "0.4000" = +40%.
    expected_value: DecimalString
    confidence: Annotated[int, Field(ge=1, le=100)]
    confidence_factors: list[ConfidenceFactor]
    proposed_stake: Money
    #: Short plain sentence on how the stake was sized, e.g.
    #: "Quarter Kelly: 3.5% of bankroll, cut to the 1% cap". None on tips made before it existed.
    stake_explanation: str | None = None
    #: Which cap cut the stake, if any (see ``StakeCap``).
    stake_capped_by: StakeCap | None = None
    potential_return: Money
    reasons: list[str]
    risks: list[str]
    strategies: list[StrategyRef]
    freshness: Freshness
    model_version: str

    @model_validator(mode="before")
    @classmethod
    def _model_probability_default(cls, data: Any) -> Any:
        """Records from before the blend existed carry no ``modelProbability``: they were never
        blended, so the model probability is the estimated probability."""
        if isinstance(data, dict) and "modelProbability" not in data and "model_probability" not in data:
            estimated = data.get("estimatedProbability", data.get("estimated_probability"))
            if estimated is not None:
                return {**data, "modelProbability": estimated}
        return data

    @model_validator(mode="after")
    def _decision_probability_matches(self) -> Recommendation:
        """The decision probability is the blend when there is one, otherwise the model's own."""
        blended = self.blended_probability
        expected = blended if blended is not None else self.model_probability
        if Decimal(expected) != Decimal(self.estimated_probability):
            raise ValueError(
                "estimatedProbability must equal blendedProbability, or modelProbability without a blend."
            )
        if blended is not None and (self.market_probability is None or self.blend_version is None):
            raise ValueError("A blended probability needs the market probability and the blend version.")
        return self


class RecommendationFilter(LooseCamelModel):
    """Query filter. Not strict: ``minConfidence`` arrives as a query string."""

    status: RecommendationStatus | None = None
    competition: str | None = None
    bookmaker: str | None = None
    strategy: str | None = None
    market: MarketType | None = None
    min_confidence: Annotated[int, Field(ge=1, le=100)] | None = None


# ---------------------------------------------------------------------------
# Decisions and bet intents
# ---------------------------------------------------------------------------


class AcceptRecommendationRequest(CamelModel):
    #: Client-generated UUID. Re-sending the same key never creates a second bet.
    idempotency_key: UuidString
    #: Odds the user saw when clicking ACCEPT BET.
    seen_odds: DecimalOdds
    #: Stake the user saw. The final stake is recalculated server-side under limits.
    seen_stake: Money


RejectReason = Literal["PRICE_TOO_LOW", "DO_NOT_TRUST_LINEUP", "TOO_RISKY", "ALREADY_BET", "OTHER"]


class RejectRecommendationRequest(CamelModel):
    reason: RejectReason | None = None
    note: Annotated[str, Field(max_length=500)] | None = None


#: Explicit execution state machine from the project brief (section 12).
BetIntentState = Literal[
    "CREATED",
    "AWAITING_USER",
    "ACCEPTED_BY_USER",
    "REVALIDATING",
    "SUBMISSION_PENDING",
    "BOOKMAKER_ACCEPTED",
    "BOOKMAKER_REJECTED",
    "SUBMISSION_UNKNOWN",
    "FAILED",
    "SETTLED",
    "VOIDED",
]
BET_INTENT_STATES: tuple[BetIntentState, ...] = (
    "CREATED",
    "AWAITING_USER",
    "ACCEPTED_BY_USER",
    "REVALIDATING",
    "SUBMISSION_PENDING",
    "BOOKMAKER_ACCEPTED",
    "BOOKMAKER_REJECTED",
    "SUBMISSION_UNKNOWN",
    "FAILED",
    "SETTLED",
    "VOIDED",
)
BetResult = Literal["WON", "LOST", "VOID", "HALF_WON", "HALF_LOST"]


class BetIntentHistoryEntry(CamelModel):
    from_state: BetIntentState | None = Field(alias="from")
    to: BetIntentState
    at_utc: IsoUtc
    reason: str | None


class BetIntent(CamelModel):
    id: str
    recommendation_id: str
    idempotency_key: str
    mode: ExecutionMode
    state: BetIntentState
    bookmaker: str
    requested_odds: DecimalOdds
    accepted_odds: DecimalOdds | None
    stake: Money
    potential_return: Money
    platform_reference: str | None
    result: BetResult | None
    payout: Money | None
    #: Short plain-language reason for the current state.
    state_reason: str | None
    created_at_utc: IsoUtc
    updated_at_utc: IsoUtc
    history: list[BetIntentHistoryEntry]


class BetIntentView(BetIntent):
    """A bet intent as the My bets page and the bet detail show it: the intent plus its closing line.

    Filled once the bet settles (``bet_closing_lines``); every field is None until then or when the
    price history is not enough to work it out. Ratios are 4 dp decimal strings (``"0.0909"`` = 9.09%).
    """

    #: First price seen for the selection (at or before kick-off).
    opening_odds: DecimalOdds | None
    #: Last OPEN price after the bet was placed and at or before kick-off.
    closing_odds: DecimalOdds | None
    #: Closing line value: accepted odds / closing odds - 1. Positive = better than the final price.
    clv: DecimalString | None
    #: Closing line value against the fair closing price (bookmaker margin taken out).
    fair_clv: DecimalString | None
    #: Bookmaker margin of the complete market at the close (sum of 1 / odds - 1).
    margin_at_close: DecimalString | None
    #: PENDING: not worked out yet (bet not settled, or settled before the record existed and not
    #: backfilled yet). RECORDED: worked out (the numbers above may still be None when the price
    #: history was not enough). FAILED: working it out raised an error, so nothing is known.
    closing_line_status: Literal["PENDING", "RECORDED", "FAILED"]


class SubmittedOutcome(CamelModel):
    outcome: Literal["SUBMITTED"]
    bet_intent: BetIntent


class NeedsReapprovalOutcome(CamelModel):
    outcome: Literal["NEEDS_REAPPROVAL"]
    reason: str
    new_odds: DecimalOdds | None
    new_stake: Money | None


class BlockedOutcome(CamelModel):
    outcome: Literal["BLOCKED"]
    reason: str
    code: str


#: Result of ACCEPT BET. ``NEEDS_REAPPROVAL`` = terms moved; nothing was submitted.
AcceptOutcome = Annotated[
    SubmittedOutcome | NeedsReapprovalOutcome | BlockedOutcome, Field(discriminator="outcome")
]

# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------

Capability = Literal[
    "ODDS_FEED",
    "PLAYER_PROPS",
    "BALANCE",
    "BET_HISTORY",
    "BET_PLACEMENT",
    "STATUS_RECONCILIATION",
]
CapabilityStatus = Literal["SUPPORTED", "NOT_SUPPORTED", "PARTNER_ONLY", "UNVERIFIED", "PENDING_CREDENTIALS"]
Connection = Literal["CONNECTED", "DISCONNECTED", "ERROR", "PENDING_CREDENTIALS", "DEMO"]


class CapabilityEntry(CamelModel):
    capability: Capability
    status: CapabilityStatus


class BookmakerAccount(CamelModel):
    id: str
    provider: str
    display_name: str
    connection: Connection
    currency: CurrencyCode
    balance: Money | None
    available_balance: Money | None
    open_exposure: Money | None
    balance_at_utc: IsoUtc | None
    capabilities: list[CapabilityEntry]
    data_source: DataSource


# ---------------------------------------------------------------------------
# Overview, performance, health, notifications
# ---------------------------------------------------------------------------

FeedStatus = Literal["OK", "DEGRADED", "DOWN", "NOT_CONFIGURED"]


class Feed(CamelModel):
    name: str
    status: FeedStatus
    last_update_utc: IsoUtc | None


class Overview(CamelModel):
    mode: ExecutionMode
    data_source: DataSource
    bankroll: Money
    open_exposure: Money
    open_bets: int
    settled_bets: int
    profit_loss: Money
    #: ROI on settled stakes as a decimal string, e.g. "0.0520" = +5.2%.
    roi: DecimalString | None
    awaiting_recommendations: int
    global_stop: bool
    feeds: list[Feed]


#: What the closing line evidence says so far (``betai.core.evidence.clv_verdict``).
EvidenceVerdictCode = Literal["TOO_EARLY", "EDGE_LIKELY", "WEAK_POSITIVE", "NO_EDGE", "NEGATIVE"]
#: Which closing line value the verdict used: FAIR_CLV (margin taken out) or CLV (raw).
ClvBasis = Literal["FAIR_CLV", "CLV"]
#: Where the edge behind ``bets_needed`` came from: the measured CLV, or the planning edge (4%).
BetsNeededBasis = Literal["MEASURED_CLV", "PLANNING_EDGE"]


class DecimalInterval(CamelModel):
    """A 95% range for a figure, as decimal strings (lower <= upper)."""

    lower: DecimalString
    upper: DecimalString


class EvidenceVerdict(CamelModel):
    code: EvidenceVerdictCode
    #: One plain sentence or two. Never promises profit.
    reason: str
    basis: ClvBasis | None
    #: Bets with a closing price the verdict is based on.
    bets: int
    #: Bets with a closing price needed before the verdict can be more than TOO_EARLY.
    min_bets: int


class StrategyPerformance(CamelModel):
    strategy_key: str
    strategy_name: str
    recommendations: int
    accepted: int
    settled: int
    wins: int
    roi: DecimalString | None
    brier_score: DecimalString | None
    avg_closing_line_value: DecimalString | None
    #: Below MIN_SETTLED_SAMPLE finished bets the UI shows "too early to tell" for ROI and scores.
    sample_size_warning: bool
    #: Finished bets with a closing price (raw CLV known).
    clv_count: int
    #: Below MIN_CLV_SAMPLE bets with a closing price the UI shows no CLV figure.
    clv_sample_warning: bool
    #: Share of those bets that got a better price than the close (0 to 1).
    clv_share_positive: DecimalString | None
    #: 95% bootstrap range of the average raw CLV.
    clv_interval: DecimalInterval | None
    #: Finished bets whose fair (margin-free) CLV is known.
    fair_clv_count: int
    #: Below MIN_CLV_SAMPLE bets with a fair CLV the UI shows no fair CLV figure and no margin claim.
    fair_clv_sample_warning: bool
    #: Average fair CLV: the price taken against the closing price with the margin taken out.
    fair_clv: DecimalString | None
    fair_clv_interval: DecimalInterval | None
    #: Average bookmaker margin in the closing prices.
    avg_margin_at_close: DecimalString | None
    #: True when the average fair CLV is above zero (beats the price after the margin). None when
    #: fair CLV is known for fewer than MIN_CLV_SAMPLE bets.
    beats_margin: bool | None
    #: 95% bootstrap range of the ROI (yield over finished bets).
    roi_interval: DecimalInterval | None
    #: 95% Wilson range of the win rate.
    win_rate_interval: DecimalInterval | None
    #: Average odds taken on finished bets.
    avg_odds: DecimalString | None
    #: About how many finished bets before profit can tell skill from luck (normal approximation).
    bets_needed: int | None
    bets_needed_basis: BetsNeededBasis | None
    #: The edge per bet ``bets_needed`` assumed.
    bets_needed_edge: DecimalString | None
    #: settled / bets_needed, 0 to 1.
    progress: DecimalString | None
    #: Log loss of the model's chances on finished matches. Lower is better.
    log_loss: DecimalString | None
    verdict: EvidenceVerdict


class EdgeSummary(CamelModel):
    """'Is there an edge?' over every finished paper bet (each bet counted once)."""

    settled: int
    clv_count: int
    #: Below MIN_CLV_SAMPLE bets with a closing price the UI shows no CLV figure.
    clv_sample_warning: bool
    avg_closing_line_value: DecimalString | None
    clv_interval: DecimalInterval | None
    fair_clv_count: int
    #: Below MIN_CLV_SAMPLE bets with a fair CLV the UI shows no fair CLV figure and no margin claim.
    fair_clv_sample_warning: bool
    fair_clv: DecimalString | None
    fair_clv_interval: DecimalInterval | None
    beats_margin: bool | None
    avg_odds: DecimalString | None
    bets_needed: int | None
    bets_needed_basis: BetsNeededBasis | None
    bets_needed_edge: DecimalString | None
    progress: DecimalString | None
    verdict: EvidenceVerdict


NotificationKind = Literal[
    "NEW_RECOMMENDATION",
    "LINEUP_CHANGE",
    "ODDS_MOVED",
    "MARKET_SUSPENDED",
    "BET_ACCEPTED",
    "BET_REJECTED",
    "BET_FAILED",
    "FEED_FAILURE",
    "RISK_LIMIT",
]


class Notification(CamelModel):
    id: str
    kind: NotificationKind
    title: str
    body: str
    created_at_utc: IsoUtc
    read: bool
    link: str | None


class IntegrationStatus(CamelModel):
    provider: str
    capabilities: list[CapabilityEntry]


class AuditEvent(CamelModel):
    at_utc: IsoUtc
    actor: str
    action: str
    detail: str


class HealthReport(CamelModel):
    status: Literal["OK", "DEGRADED", "DOWN"]
    version: str
    model_version: str
    database: Literal["OK", "DOWN"]
    feeds: list[Feed]
    integrations: list[IntegrationStatus]
    recent_audit_events: list[AuditEvent]


# ---------------------------------------------------------------------------
# Settings (orchards, trees, branches and leaves in the UI)
# ---------------------------------------------------------------------------

StakeMethod = Literal["FIXED", "PERCENT_OF_BANKROLL", "FRACTIONAL_KELLY"]
BackgroundPreset = Literal["STRIPES", "CITY", "SILK", "EMBER", "CODE", "CUSTOM", "COLOR"]
SETTINGS_BACKGROUND_PRESETS: tuple[BackgroundPreset, ...] = (
    "STRIPES", "CITY", "SILK", "EMBER", "CODE", "CUSTOM", "COLOR",
)  # fmt: skip


class SettingsModel(CamelModel):
    """Base of every settings model: unknown keys are an error, never silently dropped."""

    model_config = ConfigDict(extra="forbid")


class StakeSettings(SettingsModel):
    method: StakeMethod
    fixed_amount: SettingsMoney
    percent_of_bankroll: SettingsPercent
    kelly_fraction: SettingsFraction
    #: Optional rounding step, e.g. "1.00" or "5.00". Stakes are rounded DOWN to a whole number of
    #: steps (never up). None (the default) keeps cents. Settings stored before this field existed
    #: read as None, so nothing changes for them.
    round_to: SettingsRoundTo | None = None


class LimitSettings(SettingsModel):
    max_stake_per_bet: SettingsMoney
    #: Per-bet cap as a PERCENTAGE of the bankroll ("1.00" = 1%). A stake is never more than
    #: min(max_stake_per_bet, bankroll * this / 100). Settings stored before this field existed
    #: read as the default "1.00".
    max_stake_percent_of_bankroll: SettingsCapPercent = "1.00"
    max_open_exposure: SettingsMoney
    max_daily_loss: SettingsMoney
    max_bets_per_day: Annotated[int, Field(ge=0, le=100)]


class MoneySettings(SettingsModel):
    """Orchard 1: Money and Safety."""

    mode: ExecutionMode
    currency: SettingsCurrencyCode
    stake: StakeSettings
    limits: LimitSettings
    global_stop: bool


class OddsBandSettings(SettingsModel):
    """Required expected value by price band.

    Long odds win rarely, so the estimate behind them is less sure and a small error is a big
    loss of edge. The minimum expected value is multiplied by the band's multiplier: odds up to
    ``short_up_to`` use ``short_multiplier``, odds above that and up to ``mid_up_to`` use
    ``mid_multiplier``, and anything longer uses ``long_multiplier``.
    """

    short_up_to: SettingsOdds = "3.00"
    mid_up_to: SettingsOdds = "6.00"
    short_multiplier: SettingsEvMultiplier = "1.00"
    mid_multiplier: SettingsEvMultiplier = "1.50"
    long_multiplier: SettingsEvMultiplier = "2.00"

    @model_validator(mode="after")
    def _ordered(self) -> OddsBandSettings:
        if dec(self.mid_up_to) <= dec(self.short_up_to):
            raise ValueError("The middle price band must end above the short price band.")
        return self


def _ai_model_or_off(value: Any) -> Any:
    """A stored model id that is no longer offered reads as "off" (None), so old settings always load.

    A NEW choice of an unknown id is refused by :func:`betai.core.settings.merge_settings` instead.
    """
    if isinstance(value, str) and not is_known_ai_model(value):
        return None
    return value


def _known_ai_model(value: str) -> str:
    if not is_known_ai_model(value):
        raise ValueError("That AI model is not offered. Choose one from the list.")
    return value


#: The AI analyst's model id, as stored. Validated against ``betai.core.ai_models``.
StoredAiModel = Annotated[str | None, BeforeValidator(_ai_model_or_off)]


class AiModelChoice(SettingsModel):
    """Checks a NEW choice of AI model (used by ``merge_settings``)."""

    ai_model: Annotated[str, AfterValidator(_known_ai_model)] | None


class PicksSettings(SettingsModel):
    """Orchard 2: Picks and Strategy."""

    min_confidence: Annotated[int, Field(ge=1, le=100)]
    #: Minimum expected value as a decimal fraction, "0.05" = +5%.
    min_expected_value: DecimalString
    #: Max relative odds drop accepted at revalidation, "0.03" = 3%.
    max_odds_movement: DecimalString
    max_recommendation_age_minutes: Annotated[int, Field(ge=1, le=1440)]
    competitions: list[str]
    markets: list[MarketType]
    bookmakers: list[str]
    strategies: dict[str, bool]
    #: How the bookmaker's margin is removed to get a fair probability. Settings stored before
    #: this field existed get the default.
    devig_method: DevigMethod = "SHIN"
    #: Smallest gap between our probability and the fair (margin-free) market probability, as a
    #: fraction: "0.02" means our estimate must be at least 2 percentage points higher. Only used
    #: when a fair market probability exists. Settings stored before this field get the default.
    min_edge_over_fair: SettingsEdge = "0.02"
    #: Required expected value grows with the odds (see :class:`OddsBandSettings`).
    odds_bands: OddsBandSettings = OddsBandSettings()
    #: Longest odds we suggest. None means no cap.
    max_odds: SettingsOdds | None = None
    #: Which language model writes the optional AI analyst's read of a pick (``betai.core.ai_models``).
    #: None (the default) means no AI read. ADR 0020: there is no default model, and the model only ever
    #: writes words; it never changes a probability, a stake or a decision.
    ai_model: StoredAiModel = None


class EmailChannel(SettingsModel):
    enabled: bool
    address: EmailString | None


class PushChannel(SettingsModel):
    enabled: bool


class TelegramChannel(SettingsModel):
    enabled: bool
    chat_id: str | None


class AlertChannels(SettingsModel):
    email: EmailChannel
    push: PushChannel
    telegram: TelegramChannel


class AlertTriggers(SettingsModel):
    new_recommendation: bool
    lineup_change: bool
    odds_moved: bool
    market_suspended: bool
    bet_result: bool
    feed_failure: bool
    risk_limit: bool


class AlertSettings(SettingsModel):
    """Orchard 3: Accounts and Alerts."""

    in_app: Literal[True]
    min_confidence_to_notify: Annotated[int, Field(ge=1, le=100)]
    channels: AlertChannels
    triggers: AlertTriggers


class AppearanceSettings(SettingsModel):
    """Orchard 4: Look and Feel."""

    background: BackgroundPreset
    #: 0 to 80: how much to darken the background behind the app.
    background_dim: Annotated[int, Field(ge=0, le=80)]
    glass: Literal["FULL", "LITE", "OFF"]
    time_zone: str
    text_scale: Literal[100, 115, 130]
    motion: Literal["SYSTEM", "REDUCED", "FULL"]
    odds_format: Literal["DECIMAL"]


class Settings(SettingsModel):
    money: MoneySettings
    picks: PicksSettings
    alerts: AlertSettings
    appearance: AppearanceSettings


#: Partial update; deep-merged server-side and re-validated as a whole.
SettingsPatch = dict[str, Any]

# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class ApiErrorBody(CamelModel):
    code: str
    message: str
    details: Any | None = None


class ApiError(CamelModel):
    """All API errors use this shape. ``message`` is written for a non-expert."""

    error: ApiErrorBody
