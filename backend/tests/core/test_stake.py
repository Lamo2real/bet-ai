"""Port of stake.test.ts, plus the staking update (bankroll cap, quarter Kelly, rounding step)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest

from betai.core.decimals import RangeError
from betai.core.schemas import Money, Settings
from betai.core.settings import default_settings, merge_settings
from betai.core.stake import (
    StakeInput,
    bankroll_cap,
    compute_stake,
    kelly_fraction,
    kelly_name,
    round_down_to_step,
)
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


def settings_with(money: dict[str, Any]) -> Settings:
    return merge_settings(default_settings(), {"money": money})


def fixed(**stake: Any) -> Settings:
    return settings_with({"stake": {"method": "FIXED", **stake}})


# ---------------------------------------------------------------------------
# Sizing methods (from the original port)
# ---------------------------------------------------------------------------


def test_fixed_uses_the_fixed_amount() -> None:
    r = compute_stake(stake_input(fixed()))
    assert r.stake == eur("5.00")
    assert r.capped_by is None
    assert "fixed stake" in r.explanation
    assert r.summary == "Fixed stake: EUR 5.00"


def test_fixed_is_capped_by_max_stake_per_bet() -> None:
    s = fixed(fixedAmount="25.00")
    r = compute_stake(stake_input(s))
    assert r.stake == eur("10.00")
    assert r.uncapped_amount == "25.00"
    assert r.capped_by == "MAX_STAKE_PER_BET"
    assert r.summary == "Fixed stake: EUR 25.00, cut to your EUR 10.00 biggest-bet limit"


def test_is_capped_by_available_balance() -> None:
    r = compute_stake(stake_input(fixed(), available=eur("3.50")))
    assert r.stake == eur("3.50")
    assert r.capped_by == "AVAILABLE_BALANCE"
    assert "EUR 3.50 available" in r.summary


def test_negative_available_balance_gives_stake_zero() -> None:
    r = compute_stake(stake_input(fixed(), available=eur("-2.00")))
    assert r.stake == eur("0.00")


def test_percent_of_bankroll_is_a_percentage_and_rounds_down() -> None:
    s = settings_with({"stake": {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "0.75"}})
    r = compute_stake(stake_input(s, bankroll=eur("1234.56")))
    # 0.75% of 1234.56 = 9.2592, rounded down
    assert r.stake == eur("9.25")
    assert r.summary == "0.75% of bankroll"


def test_fractional_kelly_uses_fstar_times_the_fraction() -> None:
    assert kelly_fraction("0.28", "5.00") == "0.100000"
    s = settings_with(
        {
            "stake": {"method": "FRACTIONAL_KELLY", "kellyFraction": "0.25"},
            "limits": {"maxStakePerBet": "100.00", "maxStakePercentOfBankroll": "5"},
        }
    )
    r = compute_stake(stake_input(s))
    # 1000 * 0.10 * 0.25 = 25.00
    assert r.stake == eur("25.00")
    assert "Kelly" in r.explanation
    assert r.summary == "Quarter Kelly: 2.5% of bankroll"


def test_fractional_kelly_is_never_negative() -> None:
    r = compute_stake(stake_input(default_settings(), probability="0.10"))
    assert r.stake == eur("0.00")
    assert "no edge" in r.explanation
    assert r.summary == "Quarter Kelly: no edge, so no stake"


def test_fractional_kelly_is_capped_by_max_stake() -> None:
    s = settings_with({"limits": {"maxStakePercentOfBankroll": "100"}})
    r = compute_stake(stake_input(s))
    assert r.stake == eur("10.00")
    assert r.capped_by == "MAX_STAKE_PER_BET"


def test_refuses_a_currency_mismatch() -> None:
    with pytest.raises(RangeError, match="USD"):
        compute_stake(stake_input(default_settings(), bankroll=Money(amount="100", currency="USD")))


def test_unknown_available_balance_applies_only_the_size_caps() -> None:
    r = compute_stake(stake_input(fixed(), available=None))
    assert r.stake == eur("5.00")


# ---------------------------------------------------------------------------
# Default: quarter Kelly
# ---------------------------------------------------------------------------


def test_default_is_quarter_kelly() -> None:
    s = default_settings()
    assert s.money.stake.method == "FRACTIONAL_KELLY"
    assert s.money.stake.kelly_fraction == "0.25"


def test_report_example_quarter_kelly_is_under_the_1_percent_cap() -> None:
    # Report example: odds 2.30, p 0.454 -> f* about 3.5%; quarter Kelly about 0.88% of bankroll.
    assert kelly_fraction("0.454", "2.30") == "0.034000"
    r = compute_stake(stake_input(default_settings(), probability="0.454", odds="2.30"))
    # 1000 * 0.034 * 0.25 = 8.50, under both the 1% cap (10.00) and the biggest-bet limit (10.00)
    assert r.stake == eur("8.50")
    assert r.capped_by is None
    assert r.summary == "Quarter Kelly: 0.85% of bankroll"


@pytest.mark.parametrize(
    ("fraction", "name"),
    [("0.25", "Quarter Kelly"), ("0.5", "Half Kelly"), ("0.50", "Half Kelly"), ("1", "Full Kelly"),
     ("0.1", "Tenth Kelly"), ("0.35", "35% Kelly")],
)  # fmt: skip
def test_kelly_names_are_plain(fraction: str, name: str) -> None:
    assert kelly_name(fraction) == name


# ---------------------------------------------------------------------------
# Per-bet bankroll cap
# ---------------------------------------------------------------------------


def test_bankroll_cap_cuts_kelly_to_1_percent() -> None:
    s = settings_with({"limits": {"maxStakePerBet": "100.00"}})
    r = compute_stake(stake_input(s, bankroll=eur("1000.00")))
    # Quarter Kelly: 1000 * 0.10 * 0.25 = 25.00; the 1% cap is 10.00
    assert r.uncapped_amount == "25.00"
    assert r.stake == eur("10.00")
    assert r.capped_by == "BANKROLL_PERCENT"
    assert r.summary == "Quarter Kelly: 2.5% of bankroll, cut to the 1% cap"
    assert "per-bet cap of 1% of your bankroll (EUR 10.00)" in r.explanation


def test_the_smaller_cap_wins() -> None:
    # Bankroll 5000: the 1% cap is 50.00, the biggest-bet limit 10.00 is smaller.
    r = compute_stake(stake_input(default_settings(), bankroll=eur("5000.00"), available=None))
    assert r.stake == eur("10.00")
    assert r.capped_by == "MAX_STAKE_PER_BET"
    # Bankroll 300: the 1% cap is 3.00, smaller than the 10.00 limit.
    r = compute_stake(stake_input(fixed(), bankroll=eur("300.00")))
    assert r.stake == eur("3.00")
    assert r.capped_by == "BANKROLL_PERCENT"


def test_bankroll_cap_applies_to_fixed_and_percent_too() -> None:
    s = fixed(fixedAmount="8.00")
    assert compute_stake(stake_input(s, bankroll=eur("500.00"))).stake == eur("5.00")
    p = settings_with(
        {
            "stake": {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "3"},
            "limits": {"maxStakePerBet": "999"},
        }
    )
    r = compute_stake(stake_input(p, bankroll=eur("1000.00")))
    assert r.stake == eur("10.00")
    assert r.capped_by == "BANKROLL_PERCENT"


def test_bankroll_cap_rounds_down_and_is_never_negative() -> None:
    r = compute_stake(stake_input(fixed(), bankroll=eur("333.33")))
    assert r.stake == eur("3.33")  # 1% of 333.33 = 3.3333, down to cents
    assert bankroll_cap(fixed(), "-50.00") == Decimal(0)
    # An overdrawn wallet is treated as empty: no stake, with a plain reason (not a cap).
    r = compute_stake(stake_input(fixed(), bankroll=eur("-50.00")))
    assert r.stake == eur("0.00")
    assert r.summary == "Practice wallet is empty, so no stake"


def test_bankroll_cap_percentage_is_configurable() -> None:
    s = settings_with(
        {
            "stake": {"method": "FIXED", "fixedAmount": "40.00"},
            "limits": {"maxStakePerBet": "100", "maxStakePercentOfBankroll": "2.5"},
        }
    )
    r = compute_stake(stake_input(s, bankroll=eur("1000.00"), available=None))
    assert r.stake == eur("25.00")
    assert r.summary.endswith("cut to the 2.5% cap")


def test_available_balance_still_cuts_below_the_bankroll_cap() -> None:
    r = compute_stake(stake_input(fixed(), bankroll=eur("1000.00"), available=eur("2.00")))
    assert r.stake == eur("2.00")
    assert r.capped_by == "AVAILABLE_BALANCE"


# ---------------------------------------------------------------------------
# Rounding step
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("amount", "step", "expected"),
    [("7.99", "1.00", "7.00"), ("9.99", "5.00", "5.00"), ("10.00", "5.00", "10.00"), ("4.99", "5.00", "0.00"),
     ("7.777", None, "7.77"), ("12.34", "0.50", "12.00")],
)  # fmt: skip
def test_round_down_to_step_never_rounds_up(amount: str, step: str | None, expected: str) -> None:
    from decimal import Decimal

    got = round_down_to_step(Decimal(amount), Decimal(step) if step else None)
    assert got == Decimal(expected)
    assert got <= Decimal(amount)


def test_round_to_rounds_the_sized_stake_down() -> None:
    s = settings_with({"stake": {"roundTo": "1.00"}, "limits": {"maxStakePerBet": "100"}})
    r = compute_stake(stake_input(s, probability="0.454", odds="2.30"))
    # Quarter Kelly 8.50 -> 8.00
    assert r.stake == eur("8.00")
    assert r.uncapped_amount == "8.50"
    assert r.capped_by is None
    assert "Rounded down to EUR 8.00" in r.explanation
    assert r.summary == "Quarter Kelly: 0.85% of bankroll, rounded down to EUR 8.00"


def test_round_to_below_one_step_means_no_stake() -> None:
    s = fixed(fixedAmount="4.99", roundTo="5.00")
    r = compute_stake(stake_input(s))
    assert r.stake == eur("0.00")
    assert "less than your rounding step of EUR 5.00" in r.explanation
    assert "no stake" in r.summary


def test_a_cut_amount_is_rounded_down_to_the_step_too() -> None:
    # Fixed 12.00 -> 10.00 in steps of 5.00. Bankroll 730: the 1% cap is 7.30, cut to it and down
    # to the step again: 5.00 (never up to 10.00).
    s = fixed(fixedAmount="12.00", roundTo="5.00")
    r = compute_stake(stake_input(s, bankroll=eur("730.00")))
    assert r.stake == eur("5.00")
    assert r.capped_by == "BANKROLL_PERCENT"


def test_a_cap_below_one_step_means_no_stake() -> None:
    s = fixed(fixedAmount="5.00", roundTo="5.00")
    r = compute_stake(stake_input(s, bankroll=eur("300.00")))
    assert r.stake == eur("0.00")
    assert "less than one rounding step" in r.explanation


def test_no_round_to_keeps_cents() -> None:
    r = compute_stake(stake_input(fixed(fixedAmount="7.77")))
    assert r.stake == eur("7.77")


# ---------------------------------------------------------------------------
# Empty bankroll
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("balance", ["0.00", "-3.00"])
@pytest.mark.parametrize(
    "stake",
    [
        {"method": "FRACTIONAL_KELLY"},
        {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "2"},
        {"method": "FIXED", "fixedAmount": "5.00"},
    ],
)
def test_an_empty_wallet_means_no_stake_with_a_plain_reason(balance: str, stake: dict[str, str]) -> None:
    s = settings_with({"stake": stake})
    r = compute_stake(stake_input(s, bankroll=eur(balance), available=eur(balance)))
    assert r.stake == eur("0.00")
    assert r.capped_by is None
    assert r.summary == "Practice wallet is empty, so no stake"
    assert r.explanation.startswith("Your practice wallet is empty")
    assert "% of bankroll" not in r.summary


# ---------------------------------------------------------------------------
# Unknown bankroll (no practice wallet)
# ---------------------------------------------------------------------------


def test_unknown_bankroll_falls_back_to_the_fixed_amount_for_kelly() -> None:
    r = compute_stake(stake_input(default_settings(), bankroll=None, available=None))
    assert r.method == "FIXED"
    assert r.stake == eur("5.00")
    assert r.capped_by is None
    assert "could not find a practice wallet balance in EUR" in r.explanation
    assert r.summary == "Fixed EUR 5.00 (no practice wallet balance in EUR to size from)"


def test_unknown_bankroll_falls_back_to_the_fixed_amount_for_percent() -> None:
    s = settings_with({"stake": {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "50"}})
    r = compute_stake(stake_input(s, bankroll=None, available=None))
    assert r.method == "FIXED"
    assert r.stake == eur("5.00")


def test_unknown_bankroll_still_applies_the_biggest_bet_limit() -> None:
    s = settings_with({"stake": {"fixedAmount": "50.00"}})
    r = compute_stake(stake_input(s, bankroll=None, available=None))
    assert r.stake == eur("10.00")
    assert r.capped_by == "MAX_STAKE_PER_BET"
