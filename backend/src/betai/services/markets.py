"""Plain-language market labels and outcome rules for player markets."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from betai.core.decimals import dec
from betai.core.schemas import MarketType, Selection
from betai.util import norm_line

_NOUN: dict[MarketType, str] = {
    "ANYTIME_GOALSCORER": "goals",
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots on target",
    "PLAYER_ASSIST": "assists",
    "PLAYER_PASSES": "passes",
    "PLAYER_TACKLES": "tackles",
}


def market_label(market_type: MarketType, line: Decimal | str | None, selection: Selection) -> str:
    n = norm_line(line)
    if market_type == "ANYTIME_GOALSCORER":
        return "Scores at any time" if selection == "YES" else "Does not score"
    if market_type == "PLAYER_ASSIST":
        return "Gets at least 1 assist" if selection == "YES" else "Gets no assist"
    if selection == "OVER":
        return f"Over {n} {_NOUN[market_type]}"
    if selection == "UNDER":
        return f"Under {n} {_NOUN[market_type]}"
    return f"{selection} {_NOUN[market_type]}"


def demo_settlement_rules(market_type: MarketType) -> str:
    """Fictional DEMO settlement rules. Real rules come from each bookmaker."""
    base = (
        "DEMO rules: the player must start the match. Only the 90 minutes plus stoppage time count, "
        "not extra time. If he does not play, the bet is void and the stake comes back."
    )
    if market_type == "ANYTIME_GOALSCORER":
        return f"{base} Own goals do not count."
    if market_type == "PLAYER_SHOTS_ON_TARGET":
        return f"{base} Shots blocked by a defender do not count as on target."
    return base


@dataclass(frozen=True)
class StatLine:
    minutes: int
    shots: int
    shots_on_target: int
    goals: int
    assists: int
    passes: int | None
    tackles: int | None


def selection_result(
    market_type: MarketType,
    line: Decimal | str | None,
    selection: Selection,
    stats: StatLine | None,
) -> Literal["WON", "LOST", "VOID"]:
    """Did the selection win, given the player's match statistics? VOID if he did not play."""
    if stats is None or stats.minutes <= 0:
        return "VOID"
    counts: dict[MarketType, int | None] = {
        "ANYTIME_GOALSCORER": stats.goals,
        "PLAYER_ASSIST": stats.assists,
        "PLAYER_SHOTS": stats.shots,
        "PLAYER_SHOTS_ON_TARGET": stats.shots_on_target,
        "PLAYER_PASSES": stats.passes,
        "PLAYER_TACKLES": stats.tackles,
    }
    count = counts[market_type]
    if count is None:
        return "VOID"
    if selection in ("YES", "NO"):
        happened = count >= 1
        return "WON" if (selection == "YES") == happened else "LOST"
    threshold = dec(line) if line is not None else Decimal(0)
    happened = Decimal(count) > threshold
    return "WON" if (selection == "OVER") == happened else "LOST"
