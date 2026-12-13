"""Risk checks run before any bet is submitted (paper or live).

The first failing rule wins. Messages are written so a 12-year-old understands
why the bet was stopped.

Allowed lists:

* ``picks.markets``: only listed markets are allowed (an empty list allows none).
* ``picks.bookmakers`` and ``picks.competitions``: an EMPTY list means "all
  allowed"; a non-empty list allows only the names in it.

Value gates (the same functions :func:`betai.core.opportunity.evaluate_opportunity` uses, from
:mod:`betai.core.value_gates`, so ACCEPT BET agrees with the pick):

* ``LOW_VALUE``: expected value below ``picks.min_expected_value``.
* ``LOW_VALUE_FOR_STRATEGY``: above the Settings minimum, but below the skill's own floor.
* ``LOW_VALUE_FOR_ODDS``: below the minimum after the odds band multiplier (needs ``odds``).
* ``ODDS_TOO_LONG``: odds above ``picks.max_odds`` (needs ``odds``).
* ``SMALL_EDGE_OVER_FAIR``: our probability does not beat the fair market probability by
  ``picks.min_edge_over_fair`` (needs ``estimated_probability`` and ``fair_probability``).

The optional inputs are None only for older callers; ACCEPT BET always passes them.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from .decimals import DecimalInput, core_context, dec, dec_to_string, fmt_stake, to_places
from .schemas import CamelModel, DecimalOdds, MarketType, Money, Probability, Settings
from .stake import bankroll_cap
from .timeutil import minutes_between
from .value_gates import (
    edge_over_fair,
    low_value_message,
    odds_too_long,
    odds_too_long_message,
    required_value,
    small_edge_message,
)

RiskCode = Literal[
    "GLOBAL_STOP",
    "INVALID_STAKE",
    "CURRENCY_MISMATCH",
    "MAX_STAKE",
    "MAX_STAKE_BANKROLL",
    "MAX_EXPOSURE",
    "DAILY_LOSS",
    "MAX_BETS_PER_DAY",
    "LOW_CONFIDENCE",
    "LOW_VALUE",
    "LOW_VALUE_FOR_STRATEGY",
    "LOW_VALUE_FOR_ODDS",
    "ODDS_TOO_LONG",
    "SMALL_EDGE_OVER_FAIR",
    "TOO_OLD",
    "BOOKMAKER_NOT_ALLOWED",
    "COMPETITION_NOT_ALLOWED",
    "MARKET_NOT_ALLOWED",
]
RISK_CODES: tuple[RiskCode, ...] = (
    "GLOBAL_STOP",
    "INVALID_STAKE",
    "CURRENCY_MISMATCH",
    "MAX_STAKE",
    "MAX_STAKE_BANKROLL",
    "MAX_EXPOSURE",
    "DAILY_LOSS",
    "MAX_BETS_PER_DAY",
    "LOW_CONFIDENCE",
    "LOW_VALUE",
    "LOW_VALUE_FOR_STRATEGY",
    "LOW_VALUE_FOR_ODDS",
    "ODDS_TOO_LONG",
    "SMALL_EDGE_OVER_FAIR",
    "TOO_OLD",
    "BOOKMAKER_NOT_ALLOWED",
    "COMPETITION_NOT_ALLOWED",
    "MARKET_NOT_ALLOWED",
)


class RiskOk(CamelModel):
    ok: Literal[True]


class RiskFail(CamelModel):
    ok: Literal[False]
    code: RiskCode
    message: str


RiskResult = Annotated[RiskOk | RiskFail, Field(discriminator="ok")]


class RiskInput(CamelModel):
    settings: Settings
    stake: Money
    #: Bankroll (paper wallet balance) the per-bet share cap is measured against. Required: a bet
    #: with an unknown bankroll is never checked against an invented one.
    bankroll: Money
    #: Money already riding on open bets.
    open_exposure: Money
    #: Money lost today so far, as a positive number ("0.00" if none).
    todays_loss: Money
    #: Stakes of bets placed today (user's time zone) that are still open. They could all lose, so
    #: the daily loss limit counts them as losses. ``None`` means none (older callers).
    open_stakes_today: Money | None = None
    bets_today: int
    confidence: int
    expected_value: DecimalInput
    recommendation_created_at: str
    now: str
    bookmaker: str
    competition: str
    market: MarketType
    #: The odds the bet would be placed at (the accepted price). Turns on the odds band and the
    #: longest odds gates.
    odds: DecimalOdds | None = None
    #: The odds that pick the odds band, when they differ from ``odds``. ACCEPT BET passes the
    #: lower of the tip's price and the accepted price, so a price that got better between the tip
    #: and the click never moves the bet into a stricter band (the expected value already rose).
    #: The longest odds cap always uses ``odds``. None: the band follows ``odds``.
    band_odds: DecimalOdds | None = None
    #: Our probability for the bet, and the fair (margin-free) market probability stored with the
    #: tip. Both together turn on the edge over the fair price gate.
    estimated_probability: Probability | None = None
    fair_probability: Probability | None = None
    #: The skill whose estimate the tip uses (the first strategy of the recommendation). Its floor
    #: raises the minimum expected value.
    strategy_key: str | None = None


def _fail(code: RiskCode, message: str) -> RiskFail:
    return RiskFail(ok=False, code=code, message=message)


@core_context
def check_risk(input: RiskInput) -> RiskOk | RiskFail:
    s = input.settings
    cur = s.money.currency

    def money(x: DecimalInput) -> str:
        return f"{cur} {fmt_stake(dec(x))}"

    if s.money.global_stop:
        return _fail("GLOBAL_STOP", "Betting is paused because the STOP BETTING switch is on.")
    checked = [input.stake, input.bankroll, input.open_exposure, input.todays_loss]
    if input.open_stakes_today is not None:
        checked.append(input.open_stakes_today)
    for m in checked:
        if m.currency != cur:
            return _fail(
                "CURRENCY_MISMATCH",
                f"This uses {m.currency}, but your account is set to {cur}. We stopped it to be safe.",
            )
    stake = dec(input.stake.amount, "stake")
    if stake <= 0:
        return _fail("INVALID_STAKE", "The stake is zero, so there is nothing to bet.")

    max_stake = dec(s.money.limits.max_stake_per_bet)
    if stake > max_stake:
        return _fail(
            "MAX_STAKE",
            f"This bet ({money(stake)}) is bigger than your limit for one bet ({money(max_stake)}).",
        )
    pct_cap = dec(s.money.limits.max_stake_percent_of_bankroll)
    bankroll_limit = bankroll_cap(s, input.bankroll.amount)
    if stake > bankroll_limit:
        return _fail(
            "MAX_STAKE_BANKROLL",
            f"This bet ({money(stake)}) is more than {dec_to_string(to_places(pct_cap, 2))}% of "
            f"your bankroll ({money(input.bankroll.amount)}). Your limit for one bet is "
            f"{money(bankroll_limit)}.",
        )
    max_exposure = dec(s.money.limits.max_open_exposure)
    exposure_after = dec(input.open_exposure.amount) + stake
    if exposure_after > max_exposure:
        return _fail(
            "MAX_EXPOSURE",
            f"You already have {money(input.open_exposure.amount)} on open bets. "
            f"Adding this would go over your limit of {money(max_exposure)}.",
        )
    max_loss = dec(s.money.limits.max_daily_loss)
    loss = dec(input.todays_loss.amount)
    open_today = dec(input.open_stakes_today.amount) if input.open_stakes_today is not None else Decimal(0)
    # Worst case: everything already lost today, plus every open bet placed today losing, plus this bet.
    if loss + open_today + stake > max_loss:
        if open_today > 0:
            return _fail(
                "DAILY_LOSS",
                f"You lost {money(loss)} today and have {money(open_today)} on bets placed today "
                f"that are not settled yet. If those and this bet all lose, you would pass your "
                f"daily loss limit of {money(max_loss)}.",
            )
        return _fail(
            "DAILY_LOSS",
            f"You lost {money(loss)} today. If this bet loses too, you would pass your "
            f"daily loss limit of {money(max_loss)}.",
        )
    if input.bets_today >= s.money.limits.max_bets_per_day:
        return _fail(
            "MAX_BETS_PER_DAY",
            f"You already made {input.bets_today} bets today. "
            f"Your limit is {s.money.limits.max_bets_per_day}.",
        )
    if input.confidence < s.picks.min_confidence:
        return _fail(
            "LOW_CONFIDENCE",
            f"We only trust this analysis {input.confidence} out of 100. "
            f"You asked for at least {s.picks.min_confidence}.",
        )
    ev = dec(input.expected_value, "expected value")
    min_ev = dec(s.picks.min_expected_value)
    if ev < min_ev:
        return _fail(
            "LOW_VALUE",
            "The price is not good enough. Expected value is "
            f"{dec_to_string(to_places(ev * 100, 1))}%, you asked for at least "
            f"{dec_to_string(to_places(min_ev * 100, 1))}%.",
        )
    if input.odds is not None and s.picks.max_odds is not None and odds_too_long(s.picks, input.odds):
        return _fail("ODDS_TOO_LONG", odds_too_long_message(input.odds, s.picks.max_odds))
    band_odds = input.band_odds if input.band_odds is not None else input.odds
    req = required_value(s.picks, band_odds, input.strategy_key)
    if ev < req.base:
        return _fail("LOW_VALUE_FOR_STRATEGY", low_value_message(ev, req, band_odds))
    if ev < req.required:
        return _fail("LOW_VALUE_FOR_ODDS", low_value_message(ev, req, band_odds))
    if (
        input.estimated_probability is not None
        and input.fair_probability is not None
        and edge_over_fair(input.estimated_probability, input.fair_probability)
        < dec(s.picks.min_edge_over_fair)
    ):
        return _fail(
            "SMALL_EDGE_OVER_FAIR",
            small_edge_message(
                input.estimated_probability, input.fair_probability, s.picks.min_edge_over_fair
            ),
        )
    age_minutes = minutes_between(input.recommendation_created_at, input.now)
    if age_minutes is None or age_minutes > s.picks.max_recommendation_age_minutes:
        return _fail(
            "TOO_OLD",
            f"This tip is too old. Tips expire after {s.picks.max_recommendation_age_minutes} "
            "minutes because things change fast.",
        )
    if s.picks.bookmakers and input.bookmaker not in s.picks.bookmakers:
        return _fail(
            "BOOKMAKER_NOT_ALLOWED",
            f"{input.bookmaker} is not on your list of allowed bookmakers.",
        )
    if s.picks.competitions and input.competition not in s.picks.competitions:
        return _fail(
            "COMPETITION_NOT_ALLOWED",
            f"{input.competition} is not on your list of allowed competitions.",
        )
    if input.market not in s.picks.markets:
        return _fail("MARKET_NOT_ALLOWED", "You switched off this type of bet in Settings.")
    return RiskOk(ok=True)
