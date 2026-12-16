"""Safe default settings, deep merge for PATCH /v1/settings, section reset.

Also holds the thresholds at which the UI must ask "are you sure?".
"""

from __future__ import annotations

import copy
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from .decimals import dec
from .schemas import MARKET_TYPES, AiModelChoice, Settings
from .strategies.registry import default_strategy_toggles

SettingsSection = Literal["money", "picks", "alerts", "appearance"]
SETTINGS_SECTIONS: tuple[SettingsSection, ...] = ("money", "picks", "alerts", "appearance")


def default_settings() -> Settings:
    """Safe defaults.

    Notes on units: ``percent_of_bankroll`` is a PERCENTAGE ("1.00" means 1%),
    ``kelly_fraction`` is a FRACTION ("0.25" is a quarter Kelly), and
    ``min_expected_value``, ``min_edge_over_fair`` and ``max_odds_movement`` are FRACTIONS
    ("0.05" = 5%). Odds band multipliers multiply ``min_expected_value`` ("1.50" = one and a half
    times). ``max_stake_percent_of_bankroll`` is a PERCENTAGE ("1.00" caps each bet at 1% of the
    bankroll).

    Staking default (research report, "Kelly, then cut it"): quarter Kelly, capped at 1% of the
    bankroll and at the biggest-bet limit. Only NEW settings get this default: a stored settings
    row keeps the method it was saved with (the stored JSON always holds ``method``).
    """
    return Settings.model_validate(
        {
            "money": {
                "mode": "PAPER",
                "currency": "EUR",
                "stake": {
                    "method": "FRACTIONAL_KELLY",
                    "fixedAmount": "5.00",
                    "percentOfBankroll": "1.00",
                    "kellyFraction": "0.25",
                    "roundTo": None,
                },
                "limits": {
                    "maxStakePerBet": "10.00",
                    "maxStakePercentOfBankroll": "1.00",
                    "maxOpenExposure": "50.00",
                    "maxDailyLoss": "25.00",
                    "maxBetsPerDay": 5,
                },
                "globalStop": False,
            },
            "picks": {
                "minConfidence": 60,
                "minExpectedValue": "0.05",
                "maxOddsMovement": "0.03",
                "maxRecommendationAgeMinutes": 30,
                "competitions": [],
                "markets": list(MARKET_TYPES),
                "bookmakers": [],
                "strategies": default_strategy_toggles(),
                "devigMethod": "SHIN",
                "minEdgeOverFair": "0.02",
                "oddsBands": {
                    "shortUpTo": "3.00",
                    "midUpTo": "6.00",
                    "shortMultiplier": "1.00",
                    "midMultiplier": "1.50",
                    "longMultiplier": "2.00",
                },
                "maxOdds": None,
                "aiModel": None,
            },
            "alerts": {
                "inApp": True,
                "minConfidenceToNotify": 60,
                "channels": {
                    "email": {"enabled": False, "address": None},
                    "push": {"enabled": False},
                    "telegram": {"enabled": False, "chatId": None},
                },
                "triggers": {
                    "newRecommendation": True,
                    "lineupChange": True,
                    "oddsMoved": True,
                    "marketSuspended": True,
                    "betResult": True,
                    "feedFailure": True,
                    "riskLimit": True,
                },
            },
            "appearance": {
                "background": "STRIPES",
                "backgroundDim": 30,
                "glass": "FULL",
                "timeZone": "Europe/Stockholm",
                "textScale": 100,
                "motion": "SYSTEM",
                "oddsFormat": "DECIMAL",
            },
        }
    )


#: The safe defaults. Models are immutable, so this can be shared safely.
DEFAULT_SETTINGS: Settings = default_settings()

_FORBIDDEN_KEYS = frozenset({"__proto__", "constructor", "prototype"})


def _deep_merge(base: Any, patch: Any) -> Any:
    """Deep merge: dicts merge key by key, lists and primitives replace."""
    if not isinstance(patch, dict) or not isinstance(base, dict):
        return copy.deepcopy(patch)
    out: dict[str, Any] = copy.deepcopy(base)
    for k, v in patch.items():
        if k in _FORBIDDEN_KEYS:
            continue
        out[k] = _deep_merge(out[k], v) if k in out else copy.deepcopy(v)
    return out


def _wire(settings: Settings) -> dict[str, Any]:
    return settings.model_dump(by_alias=True, mode="json")


def merge_settings(current: Settings, patch: Any) -> Settings:
    """Apply a partial update and validate the whole result.

    Raises pydantic ``ValidationError`` if the result is not valid Settings
    (nothing is half-applied). A newly chosen AI model must be one that is offered: an unknown id is
    an error here, while an unknown id already stored quietly reads as "off" (see ``PicksSettings``).
    """
    picks = patch.get("picks") if isinstance(patch, dict) else None
    if isinstance(picks, dict) and "aiModel" in picks:
        AiModelChoice.model_validate({"aiModel": picks["aiModel"]})
    return Settings.model_validate(_deep_merge(_wire(current), patch))


def reset_section(current: Settings, section: SettingsSection) -> Settings:
    """Restore one section to safe defaults.

    The STOP BETTING switch is never turned off by a reset: if it was on, it stays on.
    """
    nxt = _wire(current)
    nxt[section] = _wire(default_settings())[section]
    if section == "money" and current.money.global_stop:
        nxt["money"]["globalStop"] = True
    return Settings.model_validate(nxt)


@dataclass(frozen=True)
class SafeLimitWarning:
    #: Dotted wire path of the leaf, e.g. "money.limits.maxStakePerBet".
    path: str
    #: Plain description of the threshold, for docs and tooltips.
    rule: str
    #: True when the value is risky enough to need a confirmation.
    is_risky: Callable[[Settings], bool]
    #: Message shown in the confirmation dialog.
    message: Callable[[Settings], str]


def _gt(v: str, limit: str) -> bool:
    return dec(v) > dec(limit)


def _lt(v: str, limit: str) -> bool:
    return dec(v) < dec(limit)


#: Thresholds where the UI asks for confirmation before saving.
SAFE_LIMIT_WARNINGS: tuple[SafeLimitWarning, ...] = (
    SafeLimitWarning(
        "money.mode",
        "mode is LIVE",
        lambda s: s.money.mode == "LIVE",
        lambda s: "LIVE mode uses real money. Bets you accept will really be placed. Are you sure?",
    ),
    SafeLimitWarning(
        "money.limits.maxStakePerBet",
        "above 50",
        lambda s: _gt(s.money.limits.max_stake_per_bet, "50"),
        lambda s: (
            f"Your biggest single bet would be {s.money.currency} "
            f"{s.money.limits.max_stake_per_bet}. That is a lot. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.limits.maxStakePercentOfBankroll",
        "above 5 (percent)",
        lambda s: _gt(s.money.limits.max_stake_percent_of_bankroll, "5"),
        lambda s: (
            f"One bet could use up to {s.money.limits.max_stake_percent_of_bankroll}% of your money. "
            "A few losses in a row would hurt. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.limits.maxOpenExposure",
        "above 250",
        lambda s: _gt(s.money.limits.max_open_exposure, "250"),
        lambda s: (
            f"Up to {s.money.currency} {s.money.limits.max_open_exposure} could be riding on "
            "open bets at once. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.limits.maxDailyLoss",
        "above 100",
        lambda s: _gt(s.money.limits.max_daily_loss, "100"),
        lambda s: (
            f"You could lose up to {s.money.currency} {s.money.limits.max_daily_loss} "
            "in one day. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.limits.maxBetsPerDay",
        "above 20",
        lambda s: s.money.limits.max_bets_per_day > 20,
        lambda s: f"{s.money.limits.max_bets_per_day} bets a day is a lot. Are you sure?",
    ),
    SafeLimitWarning(
        "money.stake.percentOfBankroll",
        "above 5 (percent)",
        lambda s: (
            s.money.stake.method == "PERCENT_OF_BANKROLL" and _gt(s.money.stake.percent_of_bankroll, "5")
        ),
        lambda s: (
            f"Each bet would use {s.money.stake.percent_of_bankroll}% of your money. "
            "A few losses in a row would hurt. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.stake.kellyFraction",
        "above 0.5",
        lambda s: s.money.stake.method == "FRACTIONAL_KELLY" and _gt(s.money.stake.kelly_fraction, "0.5"),
        lambda s: (
            "More than half Kelly makes your bets big and swingy if our estimates are "
            "a bit off. Are you sure?"
        ),
    ),
    SafeLimitWarning(
        "money.globalStop",
        "switching the STOP BETTING switch off",
        lambda s: not s.money.global_stop,
        lambda s: "Betting will be allowed again. Are you sure?",
    ),
    SafeLimitWarning(
        "picks.minConfidence",
        "below 40",
        lambda s: s.picks.min_confidence < 40,
        lambda s: f"You would see tips we only trust {s.picks.min_confidence} out of 100. Are you sure?",
    ),
    SafeLimitWarning(
        "picks.minExpectedValue",
        "below 0.02",
        lambda s: _lt(s.picks.min_expected_value, "0.02"),
        lambda s: "Tips with a tiny edge can easily be wrong. Are you sure?",
    ),
    SafeLimitWarning(
        "picks.maxOddsMovement",
        "above 0.10",
        lambda s: _gt(s.picks.max_odds_movement, "0.10"),
        lambda s: "Bets would go through even if the odds drop by more than 10%. Are you sure?",
    ),
    SafeLimitWarning(
        "picks.minEdgeOverFair",
        "below 0.01",
        lambda s: _lt(s.picks.min_edge_over_fair, "0.01"),
        lambda s: (
            "Tips that only just beat the fair price could easily be no better than fair. Are you sure?"
        ),
    ),
)


def _get_path(obj: Any, path: str) -> Any:
    acc = obj
    for key in path.split("."):
        acc = acc.get(key) if isinstance(acc, dict) else None
    return acc


def settings_warnings(nxt: Settings, current: Settings | None = None) -> list[dict[str, str]]:
    """Warnings that a change from ``current`` to ``nxt`` newly triggers.

    Only leaves that changed and became risky are returned. Without ``current``
    every risky leaf is returned except the global stop switch.
    """
    next_wire = _wire(nxt)
    current_wire = _wire(current) if current is not None else None
    out: list[dict[str, str]] = []
    for w in SAFE_LIMIT_WARNINGS:
        if not w.is_risky(nxt):
            continue
        if current is None or current_wire is None:
            if w.path == "money.globalStop":
                continue
        elif _get_path(next_wire, w.path) == _get_path(current_wire, w.path) or w.is_risky(current):
            continue
        out.append({"path": w.path, "message": w.message(nxt)})
    return out
