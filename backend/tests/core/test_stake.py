"""Port of stake.test.ts."""

from __future__ import annotations

from typing import Any

import pytest

from betai.core.decimals import RangeError
from betai.core.schemas import Money, Settings
from betai.core.settings import default_settings, merge_settings
from betai.core.stake import StakeInput, compute_stake, kelly_fraction
from demo import eur


def stake_input(settings: Settings, **over: Any) -> StakeInput:
    data: dict[str, Any] = {
        "settings": settings,
        "bankroll": eur("1000.00"),
        "available": eur("500.00"),
        "probability": "0.28",
        "odds": "5.00",
    }
    data.update(over)
    return StakeInput.model_validate(data)


def test_fixed_uses_the_fixed_amount() -> None:
    r = compute_stake(stake_input(default_settings()))
    assert r.stake == eur("5.00")
    assert r.capped_by is None
    assert "fixed stake" in r.explanation


def test_fixed_is_capped_by_max_stake_per_bet() -> None:
    s = merge_settings(default_settings(), {"money": {"stake": {"fixedAmount": "25.00"}}})
    r = compute_stake(stake_input(s))
    assert r.stake == eur("10.00")
    assert r.uncapped_amount == "25.00"
    assert r.capped_by == "MAX_STAKE_PER_BET"


def test_is_capped_by_available_balance() -> None:
    r = compute_stake(stake_input(default_settings(), available=eur("3.50")))
    assert r.stake == eur("3.50")
    assert r.capped_by == "AVAILABLE_BALANCE"


def test_negative_available_balance_gives_stake_zero() -> None:
    r = compute_stake(stake_input(default_settings(), available=eur("-2.00")))
    assert r.stake == eur("0.00")


def test_percent_of_bankroll_is_a_percentage_and_rounds_down() -> None:
    s = merge_settings(
        default_settings(),
        {"money": {"stake": {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "0.75"}}},
    )
    r = compute_stake(stake_input(s, bankroll=eur("1234.56")))
    # 0.75% of 1234.56 = 9.2592, rounded down
    assert r.stake == eur("9.25")


def test_fractional_kelly_uses_fstar_times_the_fraction() -> None:
    assert kelly_fraction("0.28", "5.00") == "0.100000"
    s = merge_settings(
        default_settings(),
        {
            "money": {
                "stake": {"method": "FRACTIONAL_KELLY", "kellyFraction": "0.25"},
                "limits": {"maxStakePerBet": "100.00"},
            }
        },
    )
    r = compute_stake(stake_input(s))
    # 1000 * 0.10 * 0.25 = 25.00
    assert r.stake == eur("25.00")
    assert "Kelly" in r.explanation


def test_fractional_kelly_is_never_negative() -> None:
    s = merge_settings(default_settings(), {"money": {"stake": {"method": "FRACTIONAL_KELLY"}}})
    r = compute_stake(stake_input(s, probability="0.10"))
    assert r.stake == eur("0.00")
    assert "no edge" in r.explanation


def test_fractional_kelly_is_capped_by_max_stake() -> None:
    s = merge_settings(default_settings(), {"money": {"stake": {"method": "FRACTIONAL_KELLY"}}})
    r = compute_stake(stake_input(s))
    assert r.stake == eur("10.00")
    assert r.capped_by == "MAX_STAKE_PER_BET"


def test_refuses_a_currency_mismatch() -> None:
    with pytest.raises(RangeError, match="USD"):
        compute_stake(stake_input(default_settings(), bankroll=Money(amount="100", currency="USD")))


def test_unknown_available_balance_applies_only_the_max_stake_cap() -> None:
    r = compute_stake(stake_input(default_settings(), available=None))
    assert r.stake == eur("5.00")
