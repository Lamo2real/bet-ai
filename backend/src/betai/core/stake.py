"""Stake sizing. Decides how much to bet, then applies the caps.

The caps are the "biggest single bet" limit and the money actually available.
Stakes are rounded DOWN to cents so they never break a cap.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Literal

from .decimals import (
    DecimalInput,
    RangeError,
    core_context,
    dec,
    dec_to_string,
    fmt_stake,
    min_dec,
    odds_dec,
    prob_dec,
    to_places,
)
from .schemas import CamelModel, Money, Settings, StakeMethod

StakeCap = Literal["MAX_STAKE_PER_BET", "AVAILABLE_BALANCE"]


class StakeInput(CamelModel):
    settings: Settings
    #: Total bankroll used for percentage and Kelly sizing.
    bankroll: Money
    #: Money available to bet right now; None when unknown (no cap applied).
    available: Money | None
    #: Estimated probability that the bet wins (decimal string).
    probability: DecimalInput
    #: Decimal odds being taken.
    odds: DecimalInput


class StakeResult(CamelModel):
    stake: Money
    method: StakeMethod
    #: Stake before caps, 2 dp rounded down.
    uncapped_amount: str
    #: Which cap reduced the stake, if any.
    capped_by: StakeCap | None
    #: Plain-language explanation for the UI.
    explanation: str


@core_context
def kelly_fraction(probability: DecimalInput, odds: DecimalInput) -> str:
    """Kelly fraction f* = (pO - 1) / (O - 1). Can be negative (no edge)."""
    p = prob_dec(probability)
    o = odds_dec(odds)
    return format(to_places((p * o - 1) / (o - 1), 6), "f")


@core_context
def compute_stake(input: StakeInput) -> StakeResult:
    settings = input.settings
    currency = settings.money.currency
    for label, m in (("bankroll", input.bankroll), ("available balance", input.available)):
        if m is not None and m.currency != currency:
            raise RangeError(f"The {label} is in {m.currency} but your settings use {currency}.")
    method = settings.money.stake.method
    bankroll = dec(input.bankroll.amount, "bankroll")

    if method == "FIXED":
        raw = dec(settings.money.stake.fixed_amount, "fixed stake")
        why = f"You chose a fixed stake of {currency} {fmt_stake(raw)} per bet."
    elif method == "PERCENT_OF_BANKROLL":
        # percent_of_bankroll is a percentage: "1.00" means 1% of the bankroll.
        pct = dec(settings.money.stake.percent_of_bankroll, "percent of bankroll")
        raw = bankroll * pct / 100
        why = (
            f"You chose {dec_to_string(pct)}% of your bankroll ({currency} {fmt_stake(bankroll)})."
        )
    else:
        f = Decimal(kelly_fraction(input.probability, input.odds))
        fraction = dec(settings.money.stake.kelly_fraction, "Kelly fraction")
        if f <= 0:
            raw = Decimal(0)
            why = "The Kelly formula says there is no edge here, so the stake is 0."
        else:
            raw = bankroll * f * fraction
            why = (
                "The Kelly formula (a way to size bets by how big the edge is) suggests "
                f"{dec_to_string(to_places(f * 100, 2))}% of your bankroll. "
                f"You use {dec_to_string(to_places(fraction * 100, 0))}% of that to be careful."
            )
    if raw < 0:
        raw = Decimal(0)

    uncapped = Decimal(fmt_stake(raw))
    amount = uncapped
    capped_by: StakeCap | None = None

    max_stake = dec(settings.money.limits.max_stake_per_bet, "max stake per bet")
    if amount > max_stake:
        amount = max_stake
        capped_by = "MAX_STAKE_PER_BET"
        why += (
            f" That is more than your biggest-bet limit, so it is cut to "
            f"{currency} {fmt_stake(max_stake)}."
        )
    if input.available is not None:
        avail = min_dec(dec(input.available.amount, "available balance"), max_stake)
        avail_non_neg = Decimal(0) if avail < 0 else avail
        if amount > avail_non_neg:
            amount = avail_non_neg
            capped_by = "AVAILABLE_BALANCE"
            why += (
                f" You only have {currency} {fmt_stake(avail_non_neg)} available, "
                "so the stake is cut to that."
            )

    return StakeResult(
        stake=Money(amount=fmt_stake(amount), currency=currency),
        method=method,
        uncapped_amount=fmt_stake(uncapped),
        capped_by=capped_by,
        explanation=f"{why} Final stake: {currency} {fmt_stake(amount)}.",
    )
