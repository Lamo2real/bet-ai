"""Per-provider kill switch and first-trial caps (docs/BOOKMAKER_CLOUDBET.md section 6, step 8).

These are ADDITIONAL safety layers for a real (non-paper) bookmaker. They never replace
``LIVE_DISABLED`` in the execution service and they can only ever refuse a bet, never allow one.
While LIVE is disabled they are inert for real money.

Fail closed:

* The kill switch is ON (provider refused) unless its setting is exactly ``off`` (any case).
  Unset, empty or any other value keeps the provider killed.
* The stake cap and the daily loss cap are decimal strings. Unset, empty, not a number,
  negative, NaN or infinite all mean a cap of zero, which refuses every bet.
* The caps are in one currency. An unset or invalid cap currency, or a stake in a different
  currency, refuses the bet (caps are never converted).

The daily loss check is worst case: today's realised loss plus the stakes of ALL open bets with
the provider (whenever they were placed) plus the new stake must not exceed the cap. An open bet
from an earlier day can still settle as a loss today, so it is counted too. That way the cap holds
even if every open bet loses today.

Pure: no I/O. Configuration is parsed from a mapping the caller passes in (for example
``os.environ``); amounts are computed by the caller.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Literal

from .decimals import dec_to_string, fmt_money

#: Adapter keys that are real bookmakers and are always guarded, whatever mode they claim.
GUARDED_PROVIDER_KEYS: frozenset[str] = frozenset({"cloudbet"})

#: The only kill switch value that lets a provider through (compared case-insensitively).
KILL_SWITCH_RELEASED = "off"

ProviderGuardCode = Literal[
    "PROVIDER_KILLED",
    "PROVIDER_CAP_CURRENCY",
    "PROVIDER_STAKE_CAP",
    "PROVIDER_DAILY_LOSS_CAP",
]

_KEY_RE = re.compile(r"[^A-Z0-9]+")


def env_prefix(provider_key: str) -> str:
    """``cloudbet`` becomes ``BETAI_PROVIDER_CLOUDBET_``."""
    name = _KEY_RE.sub("_", provider_key.strip().upper()).strip("_") or "UNKNOWN"
    return f"BETAI_PROVIDER_{name}_"


def env_names(provider_key: str) -> tuple[str, str, str, str]:
    """The four setting names for a provider: kill switch, stake cap, daily loss cap, cap currency."""
    p = env_prefix(provider_key)
    return (f"{p}KILL_SWITCH", f"{p}MAX_STAKE", f"{p}DAILY_LOSS_CAP", f"{p}CAP_CURRENCY")


@dataclass(frozen=True)
class ProviderGuardConfig:
    provider_key: str
    killed: bool
    max_stake: Decimal
    daily_loss_cap: Decimal
    cap_currency: str | None


@dataclass(frozen=True)
class ProviderGuardOk:
    ok: Literal[True] = True


@dataclass(frozen=True)
class ProviderGuardFail:
    code: ProviderGuardCode
    message: str
    ok: Literal[False] = False


ProviderGuardResult = ProviderGuardOk | ProviderGuardFail

_CURRENCY_RE = re.compile(r"^(?:[A-Z0-9]{3,6}|PLAY_[A-Z]{3})$")


def _cap(raw: str | None) -> Decimal:
    """A cap from text. Anything unclear is zero (refuse everything)."""
    if raw is None or raw.strip() == "":
        return Decimal(0)
    try:
        value = Decimal(raw.strip())
    except InvalidOperation:
        return Decimal(0)
    if not value.is_finite() or value < 0:
        return Decimal(0)
    return value


def _currency(raw: str | None) -> str | None:
    if raw is None:
        return None
    code = raw.strip()
    return code if _CURRENCY_RE.match(code) else None


def parse_provider_guard(provider_key: str, env: Mapping[str, str]) -> ProviderGuardConfig:
    """Read one provider's guard settings from ``env``. Missing or invalid values fail closed."""
    kill_name, stake_name, loss_name, currency_name = env_names(provider_key)
    switch = (env.get(kill_name) or "").strip().lower()
    return ProviderGuardConfig(
        provider_key=provider_key,
        killed=switch != KILL_SWITCH_RELEASED,
        max_stake=_cap(env.get(stake_name)),
        daily_loss_cap=_cap(env.get(loss_name)),
        cap_currency=_currency(env.get(currency_name)),
    )


def needs_provider_guard(adapter_key: str, adapter_mode: str) -> bool:
    """True for every adapter that could reach a real bookmaker.

    The paper adapter (mode PAPER, not a known real provider) is never guarded, so the paper
    path is unchanged. Anything in LIVE mode, or any known real provider key, is guarded.
    """
    return adapter_mode != "PAPER" or adapter_key.strip().lower() in GUARDED_PROVIDER_KEYS


def check_provider_guard(
    config: ProviderGuardConfig,
    *,
    stake: Decimal,
    stake_currency: str,
    todays_loss: Decimal,
    open_stakes: Decimal,
) -> ProviderGuardResult:
    """Check the kill switch, then the cap currency, the stake cap and the daily loss cap.

    The first failing rule wins. Every amount is a ``Decimal`` in the stake currency.
    """
    for label, value in (
        ("stake", stake),
        ("todays_loss", todays_loss),
        ("open_stakes", open_stakes),
    ):
        if not isinstance(value, Decimal) or not value.is_finite():
            raise TypeError(f"{label} must be a finite Decimal")

    if config.killed:
        return ProviderGuardFail(
            "PROVIDER_KILLED",
            "Betting with this bookmaker is switched off by its kill switch. Nothing was placed.",
        )
    if config.cap_currency is None or stake_currency != config.cap_currency:
        return ProviderGuardFail(
            "PROVIDER_CAP_CURRENCY",
            "The safety caps for this bookmaker are not set for this currency. Nothing was placed.",
        )
    if stake <= 0 or stake > config.max_stake:
        return ProviderGuardFail(
            "PROVIDER_STAKE_CAP",
            f"The stake {stake_currency} {fmt_money(stake)} is above the trial cap of "
            f"{stake_currency} {dec_to_string(config.max_stake)} for this bookmaker. Nothing was placed.",
        )
    worst_case = todays_loss + open_stakes + stake
    if worst_case > config.daily_loss_cap:
        return ProviderGuardFail(
            "PROVIDER_DAILY_LOSS_CAP",
            f"If this bet lost, today's possible loss with this bookmaker would be {stake_currency} "
            f"{fmt_money(worst_case)}, above the daily cap of {stake_currency} "
            f"{dec_to_string(config.daily_loss_cap)}. Nothing was placed.",
        )
    return ProviderGuardOk()
