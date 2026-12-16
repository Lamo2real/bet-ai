"""Stake sizing. Decides how much to bet, then applies the caps.

Order of work (see docs/STRATEGY_SKILLS.md, "How much to stake"):

1. Size the bet with the chosen method (fixed amount, share of bankroll, or fractional Kelly).
   Kelly needs a bankroll: when the bankroll is unknown (no practice wallet balance in the
   settings currency) the fixed amount is used instead, never an invented bankroll. An empty
   bankroll (zero or less) means no stake at all, with a plain reason.
2. Round DOWN to cents and, when ``money.stake.roundTo`` is set, DOWN to a whole number of
   rounding steps. Never up. Less than one step means no stake.
3. Apply the caps: the smaller of the "biggest single bet" limit and the per-bet share of the
   bankroll (``money.limits.maxStakePercentOfBankroll``), then the money actually available.
   A cut amount is rounded down to the step again, so a cap is never broken.
"""

from __future__ import annotations

from decimal import ROUND_DOWN, Decimal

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
from .schemas import STAKE_CAPS, CamelModel, Money, Settings, StakeCap, StakeMethod

__all__ = [
    "STAKE_CAPS",
    "StakeCap",
    "StakeInput",
    "StakeResult",
    "bankroll_cap",
    "compute_stake",
    "kelly_fraction",
    "kelly_name",
    "round_down_to_step",
]


class StakeInput(CamelModel):
    settings: Settings
    #: Total bankroll used for percentage and Kelly sizing and for the per-bet bankroll cap.
    #: None when unknown (no practice wallet, or one in another currency): the fixed amount is
    #: used and the bankroll cap
    #: cannot be applied. Never pass an invented bankroll.
    bankroll: Money | None
    #: Money available to bet right now; None when unknown (no cap applied).
    available: Money | None
    #: Estimated probability that the bet wins (decimal string).
    probability: DecimalInput
    #: Decimal odds being taken.
    odds: DecimalInput


class StakeResult(CamelModel):
    stake: Money
    #: The method the stake was sized with (FIXED when Kelly or a share fell back for lack of a
    #: bankroll).
    method: StakeMethod
    #: Stake before caps and before the rounding step, 2 dp rounded down.
    uncapped_amount: str
    #: Which cap reduced the stake, if any.
    capped_by: StakeCap | None
    #: Plain-language explanation for the UI (several sentences).
    explanation: str
    #: One short line for the pick card in plain words, e.g. "Sized to 3.5% of your money, capped at
    #: your 1% limit". The method name (Kelly) stays in ``explanation`` for the model details.
    summary: str = ""


@core_context
def kelly_fraction(probability: DecimalInput, odds: DecimalInput) -> str:
    """Kelly fraction f* = (pO - 1) / (O - 1). Can be negative (no edge)."""
    p = prob_dec(probability)
    o = odds_dec(odds)
    return format(to_places((p * o - 1) / (o - 1), 6), "f")


@core_context
def kelly_name(fraction: DecimalInput) -> str:
    """Plain name of a Kelly fraction: "Quarter Kelly", "Half Kelly", "35% Kelly"."""
    f = dec(fraction, "Kelly fraction")
    names = {
        Decimal("0.1"): "Tenth Kelly",
        Decimal("0.25"): "Quarter Kelly",
        Decimal("0.5"): "Half Kelly",
        Decimal("1"): "Full Kelly",
    }
    for value, name in names.items():
        if f == value:
            return name
    return f"{_pct(f * 100)}% Kelly"


@core_context
def round_down_to_step(amount: Decimal, step: Decimal | None) -> Decimal:
    """``amount`` rounded DOWN to a whole number of ``step`` (cents when step is None)."""
    cents = Decimal(fmt_stake(amount))
    if step is None or step <= 0:
        return cents
    steps = (cents / step).to_integral_value(rounding=ROUND_DOWN)
    return Decimal(fmt_stake(steps * step))


@core_context
def bankroll_cap(settings: Settings, bankroll: DecimalInput) -> Decimal:
    """Per-bet cap from the bankroll: bankroll * maxStakePercentOfBankroll / 100, cents down, >= 0."""
    pct = dec(settings.money.limits.max_stake_percent_of_bankroll, "max stake percent of bankroll")
    cap = Decimal(fmt_stake(dec(bankroll, "bankroll") * pct / 100))
    return cap if cap > 0 else Decimal(0)


def _pct(value: Decimal) -> str:
    """Percent for a sentence: "3.5", "1", "0.88" (2 dp at most, no trailing zeros)."""
    return dec_to_string(to_places(value, 2))


@core_context
def compute_stake(input: StakeInput) -> StakeResult:
    settings = input.settings
    currency = settings.money.currency
    for label, m in (("bankroll", input.bankroll), ("available balance", input.available)):
        if m is not None and m.currency != currency:
            raise RangeError(f"The {label} is in {m.currency} but your settings use {currency}.")
    method: StakeMethod = settings.money.stake.method
    bankroll = dec(input.bankroll.amount, "bankroll") if input.bankroll is not None else None
    step = dec(settings.money.stake.round_to, "round to") if settings.money.stake.round_to else None

    def money(x: Decimal) -> str:
        return f"{currency} {fmt_stake(x)}"

    if bankroll is not None and bankroll <= 0:
        # An empty (or overdrawn) practice wallet: nothing to stake, whatever the method.
        return StakeResult(
            stake=Money(amount=fmt_stake(Decimal(0)), currency=currency),
            method=method,
            uncapped_amount=fmt_stake(Decimal(0)),
            capped_by=None,
            explanation=(
                f"Your practice wallet is empty ({money(bankroll)}), so there is no stake. "
                f"Final stake: {money(Decimal(0))}."
            ),
            summary="Practice wallet is empty, so no stake",
        )
    if method != "FIXED" and bankroll is None:
        # No practice wallet: there is no bankroll to take a share of. Never invent one.
        method = "FIXED"
        raw = dec(settings.money.stake.fixed_amount, "fixed stake")
        why = (
            f"We could not find a practice wallet balance in {currency}, so there is no bankroll "
            f"to size this bet from. We used your fixed stake of {money(raw)} instead."
        )
        summary = f"Fixed {money(raw)} (no practice wallet balance in {currency} to size from)"
    elif method == "FIXED":
        raw = dec(settings.money.stake.fixed_amount, "fixed stake")
        why = f"You chose a fixed stake of {currency} {fmt_stake(raw)} per bet."
        summary = f"Fixed stake: {money(raw)}"
    elif method == "PERCENT_OF_BANKROLL":
        assert bankroll is not None
        # percent_of_bankroll is a percentage: "1.00" means 1% of the bankroll.
        pct = dec(settings.money.stake.percent_of_bankroll, "percent of bankroll")
        raw = bankroll * pct / 100
        why = f"You chose {dec_to_string(pct)}% of your bankroll ({currency} {fmt_stake(bankroll)})."
        summary = f"Sized to {_pct(pct)}% of your money"
    else:
        assert bankroll is not None
        f = Decimal(kelly_fraction(input.probability, input.odds))
        fraction = dec(settings.money.stake.kelly_fraction, "Kelly fraction")
        if f <= 0:
            raw = Decimal(0)
            why = "The Kelly formula says there is no edge here, so the stake is 0."
            summary = "No edge, so no stake"
        else:
            raw = bankroll * f * fraction
            why = (
                "The Kelly formula (a way to size bets by how big the edge is) suggests "
                f"{dec_to_string(to_places(f * 100, 2))}% of your bankroll. "
                f"You use {dec_to_string(to_places(fraction * 100, 0))}% of that to be careful."
            )
            summary = f"Sized to {_pct(f * fraction * 100)}% of your money"
    if raw < 0:
        raw = Decimal(0)

    uncapped = Decimal(fmt_stake(raw))
    amount = uncapped
    capped_by: StakeCap | None = None

    # Rounding step: DOWN, after sizing and before the caps. Less than one step means no stake.
    if step is not None and amount > 0:
        rounded = round_down_to_step(amount, step)
        if rounded <= 0:
            why += (
                f" That is less than your rounding step of {money(step)}, and stakes are only "
                "ever rounded down, so there is no stake."
            )
            summary += f", below one {money(step)} step, so no stake"
        elif rounded < amount:
            why += f" Rounded down to {money(rounded)} (steps of {money(step)})."
            summary += f", rounded down to {money(rounded)}"
        amount = rounded

    # Caps: the smaller of the biggest-bet limit and the per-bet share of the bankroll.
    max_stake = dec(settings.money.limits.max_stake_per_bet, "max stake per bet")
    cap = max_stake
    cap_kind: StakeCap = "MAX_STAKE_PER_BET"
    if bankroll is not None:
        b_cap = bankroll_cap(settings, bankroll)
        if b_cap < max_stake:
            cap = b_cap
            cap_kind = "BANKROLL_PERCENT"
    below_step = False
    if amount > cap:
        amount = round_down_to_step(cap, step)
        below_step = cap > 0 and amount <= 0
        capped_by = cap_kind
        if cap_kind == "MAX_STAKE_PER_BET":
            why += (
                f" That is more than your biggest-bet limit, so it is cut to {currency} "
                f"{fmt_stake(max_stake)}."
            )
            summary += f", cut to your {money(max_stake)} biggest-bet limit"
        else:
            pct_cap = dec(settings.money.limits.max_stake_percent_of_bankroll)
            why += (
                f" That is more than your per-bet cap of {_pct(pct_cap)}% of your bankroll "
                f"({money(cap)}), so it is cut to {money(amount)}."
            )
            summary += f", capped at your {_pct(pct_cap)}% limit"
    if input.available is not None:
        avail = min_dec(dec(input.available.amount, "available balance"), cap)
        avail_non_neg = Decimal(0) if avail < 0 else avail
        if amount > avail_non_neg:
            amount = round_down_to_step(avail_non_neg, step)
            below_step = avail_non_neg > 0 and amount <= 0
            capped_by = "AVAILABLE_BALANCE"
            why += (
                f" You only have {currency} {fmt_stake(avail_non_neg)} available, "
                "so the stake is cut to that."
            )
            summary += f", cut to the {money(avail_non_neg)} available"
    if step is not None and below_step:
        why += f" That is less than one rounding step of {money(step)}, so there is no stake."
        summary += ", below one step, so no stake"

    return StakeResult(
        stake=Money(amount=fmt_stake(amount), currency=currency),
        method=method,
        uncapped_amount=fmt_stake(uncapped),
        capped_by=capped_by,
        explanation=f"{why} Final stake: {currency} {fmt_stake(amount)}.",
        summary=summary,
    )
