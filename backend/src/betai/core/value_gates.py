"""Value gates shared by the pick decision and the ACCEPT BET risk check.

Research report, "Stale odds and role changes": bet only where the offered price beats your fair
price by a clear margin. Three gates sit on top of the plain minimum expected value:

* **Required expected value.** The Settings minimum, raised to the skill's own floor (skills built
  on our own model of the player, such as his role, minutes, duties or opponent, need more cushion
  than skills that read prices), then multiplied by the odds band multiplier (long odds win
  rarely, so a small error in the estimate costs more).
* **Edge over the fair price.** When the margin-free market probability is known, our probability
  must beat it by at least ``picks.min_edge_over_fair``.
* **Longest odds.** Optional cap ``picks.max_odds``.

:func:`betai.core.opportunity.evaluate_opportunity` and :func:`betai.core.risk.check_risk` both use
these functions, so a pick that was shown is judged by the same rules when ACCEPT BET re-checks it.
Pure: no I/O.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import ROUND_FLOOR, ROUND_HALF_EVEN, Decimal

from .decimals import DecimalInput, dec, dec_to_string, to_places
from .schemas import PicksSettings
from .strategies.registry import get_strategy_skill


def pct(value: DecimalInput, rounding: str = ROUND_HALF_EVEN) -> str:
    """Fraction as a percent with at most one decimal, e.g. "0.075" -> "7.5%", "0.05" -> "5%"."""
    return f"{dec_to_string(to_places(dec(value) * 100, 1, rounding))}%"


def _points(value: Decimal) -> str:
    """Probability gap in percentage points, one decimal, e.g. 0.02 -> "2.0"."""
    return dec_to_string(to_places(value * 100, 1))


def strategy_ev_floor(strategy_key: str | None) -> Decimal:
    """The skill's own minimum expected value. Unknown, designed or missing skills: 0."""
    if strategy_key is None:
        return Decimal(0)
    skill = get_strategy_skill(strategy_key)
    return dec(skill.min_expected_value_floor) if skill is not None else Decimal(0)


@dataclass(frozen=True)
class OddsBand:
    #: "SHORT", "MID" or "LONG".
    name: str
    multiplier: Decimal
    #: The band's lower boundary (the odds are above it). None for the short band.
    above: str | None


def odds_band(picks: PicksSettings, odds: DecimalInput) -> OddsBand:
    """The price band of ``odds``. Boundaries are inclusive at the top ("up to 3.00")."""
    o = dec(odds, "odds")
    bands = picks.odds_bands
    if o <= dec(bands.short_up_to):
        return OddsBand("SHORT", dec(bands.short_multiplier), None)
    if o <= dec(bands.mid_up_to):
        return OddsBand("MID", dec(bands.mid_multiplier), bands.short_up_to)
    return OddsBand("LONG", dec(bands.long_multiplier), bands.mid_up_to)


@dataclass(frozen=True)
class RequiredValue:
    #: ``picks.min_expected_value``.
    setting: Decimal
    #: The skill's floor (0 when none).
    floor: Decimal
    #: max(setting, floor), or just the setting when the skill has no floor.
    base: Decimal
    band: OddsBand | None
    #: What the pick needs: ``base`` times the band multiplier (a base of 0 or less is not scaled,
    #: so a multiplier can only raise the bar).
    required: Decimal

    @property
    def floor_applies(self) -> bool:
        return self.floor > 0 and self.floor > self.setting

    @property
    def band_applies(self) -> bool:
        return self.band is not None and self.required > self.base


def required_value(
    picks: PicksSettings, odds: DecimalInput | None, strategy_key: str | None
) -> RequiredValue:
    setting = dec(picks.min_expected_value)
    floor = strategy_ev_floor(strategy_key)
    # A floor of 0 means "no floor of its own": only the Settings minimum applies.
    base = max(setting, floor) if floor > 0 else setting
    band = odds_band(picks, odds) if odds is not None else None
    required = base * band.multiplier if band is not None and base > 0 else base
    return RequiredValue(setting=setting, floor=floor, base=base, band=band, required=required)


def low_value_message(ev: DecimalInput, req: RequiredValue, odds: DecimalInput | None) -> str:
    """Plain reason why ``ev`` is below what the pick needs (the floor and band explain the bar)."""
    if not req.floor_applies and not req.band_applies:
        return (
            f"The price is not good enough. We expect {pct(ev)} per bet on average, "
            f"but you asked for at least {pct(req.setting)}."
        )
    # Rounded down, so a value just under the bar never prints as equal to it.
    parts = [
        f"The price is not good enough. We expect {pct(ev, ROUND_FLOOR)} per bet on average, "
        f"but this pick needs at least {pct(req.required)}."
    ]
    if req.floor_applies:
        parts.append(
            f"Picks worked out from our own model of the player, not from the prices, need at least "
            f"{pct(req.floor)} (more than the {pct(req.setting)} in your Settings), "
            "because that estimate is less sure than the market."
        )
    if req.band_applies and req.band is not None and odds is not None:
        above = f" are above {req.band.above}" if req.band.above is not None else ""
        parts.append(
            f"Odds of {odds}{above}, so we ask for {dec_to_string(req.band.multiplier)} times the "
            "usual minimum. Longer odds win less often, so a small mistake in our estimate costs more."
        )
    return " ".join(parts)


def edge_over_fair(probability: DecimalInput, fair_probability: DecimalInput) -> Decimal:
    """Our probability minus the fair (margin-free) market probability."""
    return dec(probability) - dec(fair_probability)


def small_edge_message(
    probability: DecimalInput, fair_probability: DecimalInput, minimum: DecimalInput
) -> str:
    return (
        "Our estimate is not far enough above the fair price. Without the bookmaker's margin the "
        f"price means about {pct(fair_probability)}, and we think {pct(probability)}. We need ours "
        f"to be at least {_points(dec(minimum))} points higher to trust that the price is really "
        "better than fair."
    )


def odds_too_long(picks: PicksSettings, odds: DecimalInput) -> bool:
    return picks.max_odds is not None and dec(odds, "odds") > dec(picks.max_odds)


def odds_too_long_message(odds: DecimalInput, max_odds: str) -> str:
    return (
        f"The odds of {odds} are longer than your limit of {max_odds}. "
        "Long shots win rarely and are the hardest to price well."
    )
