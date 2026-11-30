"""Typed Cloudbet wire models. Only fields the official documentation defines are modelled.

Sources (all read on 2026-11-30, see ``docs/BOOKMAKER_CLOUDBET.md``):

* Trading API v4: https://www.cloudbet.com/api/openapi-trading-v2.yaml
* Account API v1: https://www.cloudbet.com/api/swagger-account.yaml
* Feed API v2: https://www.cloudbet.com/api/swagger.yaml

Money, odds and probabilities are ``Decimal``. The JSON is parsed with ``parse_float=Decimal`` and
these models refuse floats (``Num``), so no value passes through binary floating point.
Unknown extra fields are ignored on purpose (the providers add fields over time), while missing
required fields make validation fail, and the adapter then treats the answer as unexpected.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from betai.core.numbers import Num

BetState = Literal["PENDING_ACCEPTANCE", "ACCEPTED", "REJECTED", "COMPLETED", "CANCELLED"]

#: Rejection codes of the Trading spec (RejectionCode enum). Anything else is treated as unexpected.
REJECTION_CODES: frozenset[str] = frozenset(
    {
        "INTERNAL_SERVER_ERROR",
        "UNAUTHORIZED",
        "DUPLICATE_REQUEST",
        "MALFORMED_REQUEST",
        "PRICE_ABOVE_MARKET",
        "INSUFFICIENT_FUNDS",
        "STAKE_ABOVE_MAX",
        "STAKE_BELOW_MIN",
        "LIABILITY_LIMIT_EXCEEDED",
        "MARKET_SUSPENDED",
        "RESTRICTED",
        "VERIFICATION_REQUIRED",
        "CASHOUT_PAYOUT_ABOVE_LIMIT",
        "CASHOUT_RATIO_BELOW_LIMIT",
        "CASHOUT_RATIO_ABOVE_LIMIT",
        "NOT_FOUND",
    }
)

#: ErrorStatus enum of the Trading spec (the ``status`` of a non-2xx ``Error`` body).
ERROR_STATUSES: frozenset[str] = frozenset(
    {
        "INTERNAL_SERVER_ERROR",
        "UNAUTHORIZED",
        "DUPLICATE_REQUEST",
        "MALFORMED_REQUEST",
        "NOT_FOUND",
        "NOT_IMPLEMENTED",
        "PRICE_ABOVE_MARKET",
        "INSUFFICIENT_FUNDS",
        "STAKE_ABOVE_MAX",
        "STAKE_BELOW_MIN",
        "LIABILITY_LIMIT_EXCEEDED",
        "MARKET_SUSPENDED",
        "RESTRICTED",
        "GEO_RESTRICTION",
        "VERIFICATION_REQUIRED",
        "CASHOUT_RATIO_BELOW_LIMIT",
    }
)


class _Model(BaseModel):
    model_config = ConfigDict(frozen=True, extra="ignore", populate_by_name=True)


# ---------------------------------------------------------------------------
# Trading API v4: place and status
# ---------------------------------------------------------------------------


class PriceChange(_Model):
    value: Literal["NONE", "BETTER", "SLIPPAGE_TOLERANCE"]
    slippage_tolerance_ratio: str | None = Field(default=None, alias="slippageToleranceRatio")


class PriceSelection(_Model):
    event_id: str = Field(alias="eventId")
    market_url: str = Field(alias="marketUrl")
    price: Num
    rejection_code: str | None = Field(default=None, alias="rejectionCode")
    reoffer_price: Num | None = Field(default=None, alias="reofferPrice")
    result: str | None = None


class PlaceStraightRequest(_Model):
    """Body of ``POST /pub/v4/bets/place/straight``. Required: referenceId, currency, stake,
    acceptPartialStake, priceChange, selection."""

    reference_id: str = Field(alias="referenceId")
    currency: str
    stake: str  # decimal string, max 16 integer and 8 fractional digits, not zero
    accept_partial_stake: bool = Field(alias="acceptPartialStake")
    price_change: PriceChange = Field(alias="priceChange")
    selection: PriceSelectionRequest

    def wire(self) -> dict[str, object]:
        return self.model_dump(by_alias=True, mode="json", exclude_none=True)


class PriceSelectionRequest(_Model):
    event_id: str = Field(alias="eventId")
    market_url: str = Field(alias="marketUrl")
    price: str  # the docs type it as a "float as a string"


PlaceStraightRequest.model_rebuild()


class PlaceStraightResponse(_Model):
    """200 answer of the place endpoint. ``state`` PENDING_ACCEPTANCE means "poll again"."""

    reference_id: str = Field(alias="referenceId")
    bet_id: str = Field(alias="betId")
    position_id: str | None = Field(default=None, alias="positionId")
    state: BetState
    currency: str
    stake: Num
    rejection_code: str | None = Field(default=None, alias="rejectionCode")
    reoffer_stake: Num | None = Field(default=None, alias="reofferStake")
    reoffer_max_stake: Num | None = Field(default=None, alias="reofferMaxStake")
    selection: PriceSelection


class HistoryBet(_Model):
    """One item of ``GET /pub/v4/bets``. The schema is a ``oneOf`` on ``betType``; the fields below are
    the ones this adapter reads. Cashout items have no ``price`` or ``stake`` per the spec."""

    bet_type: Literal["STRAIGHT", "MULTIPLE", "CASHOUT", "SAME_GAME_PARLAY"] = Field(alias="betType")
    bet_id: str = Field(alias="betId")
    position_id: str | None = Field(default=None, alias="positionId")
    currency: str
    create_time: str = Field(alias="createTime")
    state: BetState
    result: str
    is_settled: bool | None = Field(default=None, alias="isSettled")
    rejection_code: str | None = Field(default=None, alias="rejectionCode")
    #: The spec examples show ``status`` carrying a rejection code although the schema omits it. UNVERIFIED.
    status: str | None = None
    price: Num | None = None
    stake: Num | None = None
    potential_return_amount: Num | None = Field(default=None, alias="potentialReturnAmount")
    win_loss: Num | None = Field(default=None, alias="winLoss")
    selection: PriceSelection | None = None
    selections: list[PriceSelection] | None = None


class HistoryPage(_Model):
    items: list[HistoryBet]
    has_next: bool = Field(alias="hasNext")


class ApiError(_Model):
    """Non-2xx body: ``{"error": "...", "status": "MALFORMED_REQUEST"}``."""

    error: str | None = None
    status: str | None = None


# ---------------------------------------------------------------------------
# Account API v1
# ---------------------------------------------------------------------------


class AccountCurrencies(_Model):
    currencies: list[str]


class AccountBalance(_Model):
    amount: Num


# ---------------------------------------------------------------------------
# Feed API v2
# ---------------------------------------------------------------------------


class FeedSelection(_Model):
    outcome: str
    params: str | None = None
    market_url: str = Field(alias="marketUrl")
    price: Num
    probability: Num | None = None
    status: Literal["SELECTION_ENABLED", "SELECTION_DISABLED"]
    side: Literal["BACK", "LAY"] | None = None
    min_stake: Num | None = Field(default=None, alias="minStake")
    max_stake: Num | None = Field(default=None, alias="maxStake")


class FeedSubmarket(_Model):
    sequence: int | None = None
    selections: list[FeedSelection] = Field(default_factory=list)


class FeedMarket(_Model):
    submarkets: dict[str, FeedSubmarket] = Field(default_factory=dict)


class FeedTeam(_Model):
    name: str | None = None
    key: str | None = None


class FeedEvent(_Model):
    """``GET /v2/odds/events/{id}`` (``EventResponse``)."""

    id: int | str
    key: str | None = None
    name: str | None = None
    status: str
    cutoff_time: str | None = Field(default=None, alias="cutoffTime")
    home: FeedTeam | None = None
    away: FeedTeam | None = None
    markets: dict[str, FeedMarket] = Field(default_factory=dict)


class FeedFixture(_Model):
    id: int | str
    key: str | None = None
    name: str | None = None
    status: str
    cutoff_time: str | None = Field(default=None, alias="cutoffTime")


class FeedFixtureCompetition(_Model):
    key: str
    name: str | None = None
    events: list[FeedFixture] = Field(default_factory=list)


class FeedFixtures(_Model):
    competitions: list[FeedFixtureCompetition] = Field(default_factory=list)


class FeedLine(_Model):
    """``POST /v2/odds/lines`` (``LineResponse``)."""

    outcome: str | None = None
    market_url: str | None = Field(default=None, alias="marketUrl")
    price: Num
    probability: Num | None = None
    status: Literal["SELECTION_ENABLED", "SELECTION_DISABLED"]
    side: Literal["BACK", "LAY"] | None = None
    min_stake: Num | None = Field(default=None, alias="minStake")
    max_stake: Num | None = Field(default=None, alias="maxStake")
