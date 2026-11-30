"""Settlement from recorded results. Decimal only.

Rules (documented in docs/EVALUATION.md):

* Fixture postponed or cancelled: VOID, stake returned.
* Player did not play (no record or 0 minutes): VOID, stake returned.
* The statistic the market needs is missing (for example passes): VOID.
* OVER line L wins when stat > L, loses when stat < L, pushes (VOID) when stat == L.
  UNDER is the mirror. YES/NO markets (goalscorer, assist) use "stat >= 1".
* Quarter lines (1.25, 1.75) split the stake over the two neighbouring half lines:
  win and push gives HALF_WON, loss and push gives HALF_LOST.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from betai.core.decimals import core_context, fmt_money

from .records import StatRecord

Result = Literal["WON", "LOST", "VOID", "HALF_WON", "HALF_LOST"]

_STAT_FOR_MARKET = {
    "ANYTIME_GOALSCORER": "goals",
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots_on_target",
    "PLAYER_ASSIST": "assists",
    "PLAYER_PASSES": "passes",
    "PLAYER_TACKLES": "tackles",
}
_QUARTER = Decimal("0.25")
_HALF = Decimal("0.5")


@dataclass(frozen=True, slots=True)
class Settled:
    result: Result
    #: 1 if the selection won, 0 if it lost, None when void or partial (not a clean yes/no).
    outcome: int | None
    reason: str
    #: Statistic value the market was settled on, if any.
    value: int | None


def _leg(value: int, line: Decimal, over: bool) -> int:
    """+1 win, 0 push, -1 loss for one half-or-whole line."""
    diff = Decimal(value) - line
    sign = (diff > 0) - (diff < 0)
    return sign if over else -sign


def _legs_score(value: int, line: Decimal, over: bool) -> int:
    """Sum over the (one or two) legs: 2 won, 1 half won, 0 push, -1 half lost, -2 lost."""
    if (line % _HALF) == _QUARTER:
        return _leg(value, line - _QUARTER, over) + _leg(value, line + _QUARTER, over)
    return 2 * _leg(value, line, over)


_FROM_SCORE: dict[int, Result] = {
    2: "WON",
    1: "HALF_WON",
    0: "VOID",
    -1: "HALF_LOST",
    -2: "LOST",
}


def settle_selection(
    market: str,
    line: Decimal | None,
    selection: str,
    stat: StatRecord | None,
    fixture_status: str = "FINISHED",
) -> Settled:
    """Settle one selection from the recorded result."""
    if fixture_status in ("POSTPONED", "CANCELLED"):
        return Settled("VOID", None, f"Match {fixture_status.lower()}: stake returned.", None)
    if stat is None or stat.minutes <= 0:
        return Settled("VOID", None, "Player did not play: stake returned.", None)
    field = _STAT_FOR_MARKET.get(market)
    if field is None:
        return Settled("VOID", None, f"Market {market} has no settlement rule.", None)
    raw = getattr(stat, field)
    if raw is None:
        return Settled("VOID", None, f"No recorded {field}: cannot settle, stake returned.", None)
    value = int(raw)
    if selection in ("YES", "NO"):
        hit = value >= 1
        won = hit if selection == "YES" else not hit
        return Settled("WON" if won else "LOST", 1 if won else 0, "Yes/no market.", value)
    if selection not in ("OVER", "UNDER") or line is None:
        return Settled("VOID", None, f"Unknown selection {selection}.", value)
    score = _legs_score(value, line, selection == "OVER")
    result = _FROM_SCORE[score]
    outcome = 1 if result == "WON" else 0 if result == "LOST" else None
    return Settled(result, outcome, f"{selection} {line}: value {value}.", value)


@core_context
def payout_for(stake: Decimal, odds: Decimal, result: Result) -> Decimal:
    """Money returned to the bettor (stake included), unrounded."""
    if result == "WON":
        return stake * odds
    if result == "LOST":
        return Decimal(0)
    if result == "VOID":
        return stake
    half = stake / 2
    if result == "HALF_WON":
        return half * odds + half
    return half  # HALF_LOST


def profit_for(stake: Decimal, odds: Decimal, result: Result) -> Decimal:
    return payout_for(stake, odds, result) - stake


def money(value: Decimal) -> str:
    return fmt_money(value)
