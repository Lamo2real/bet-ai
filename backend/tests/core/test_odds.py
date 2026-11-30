"""Port of odds.test.ts: odds math and the rounding policy."""

from __future__ import annotations

from decimal import Decimal

import pytest

from betai.core.decimals import RangeError, fmt4, fmt_money, fmt_stake
from betai.core.odds import (
    bookmaker_margin,
    expected_value,
    implied_probability,
    margin_adjusted_probabilities,
    potential_return,
    probability_to_fraction,
    relative_odds_change,
)
from betai.core.schemas import Money
from demo import eur


def test_brief_example_p028_at_odds_500() -> None:
    assert expected_value("0.28", "5.00") == "0.4000"
    assert implied_probability("5.00") == "0.2000"


def test_ev_can_be_negative_and_zero() -> None:
    assert expected_value("0.10", "5.00") == "-0.5000"
    assert expected_value("0.20", "5.00") == "0.0000"


def test_implied_probability_rounds_to_4dp() -> None:
    assert implied_probability("3.00") == "0.3333"
    assert implied_probability("1.90") == "0.5263"


def test_margin_normalisation_for_two_way_market() -> None:
    assert margin_adjusted_probabilities(["1.90", "1.90"]) == ["0.5000", "0.5000"]
    # 1/1.5 = 0.6667, 1/2.5 = 0.4, sum 1.0667, so 0.625 and 0.375
    assert margin_adjusted_probabilities(["1.50", "2.50"]) == ["0.6250", "0.3750"]


def test_margin_adjusted_probabilities_sum_to_about_one_for_three_way_market() -> None:
    ps = [Decimal(p) for p in margin_adjusted_probabilities(["2.10", "3.40", "3.60"])]
    assert abs(sum(ps, Decimal(0)) - 1) <= Decimal("0.0002")


def test_bookmaker_margin() -> None:
    assert bookmaker_margin(["1.90", "1.90"]) == "0.0526"
    assert bookmaker_margin(["2.00", "2.00"]) == "0.0000"


def test_rejects_incomplete_markets_and_bad_inputs() -> None:
    with pytest.raises(RangeError):
        margin_adjusted_probabilities(["2.00"])
    with pytest.raises(RangeError):
        bookmaker_margin([])
    with pytest.raises(RangeError, match="greater than 1"):
        implied_probability("1.00")
    with pytest.raises(RangeError):
        implied_probability("abc")
    with pytest.raises(RangeError, match="between 0 and 1"):
        expected_value("1.2", "2.00")


def test_potential_return_is_stake_times_odds_2dp() -> None:
    assert potential_return(eur("5.00"), "5.00") == Money(amount="25.00", currency="EUR")
    assert potential_return(eur("3.33"), "1.85") == Money(amount="6.16", currency="EUR")
    with pytest.raises(RangeError):
        potential_return(eur("-1"), "2.00")


def test_relative_odds_change() -> None:
    assert relative_odds_change("5.00", "4.80") == "-0.0400"
    assert relative_odds_change("5.00", "5.25") == "0.0500"
    assert relative_odds_change("2.00", "2.00") == "0.0000"


def test_probability_to_plain_fraction() -> None:
    assert probability_to_fraction("0.28") == "28 in 100"
    assert probability_to_fraction("0.2849") == "28 in 100"
    assert probability_to_fraction("0") == "0 in 100"
    assert probability_to_fraction("0.001") == "less than 1 in 100"
    assert probability_to_fraction("0.999") == "more than 99 in 100"
    assert probability_to_fraction("1") == "100 in 100"


def test_rounding_policy_bankers_for_4dp_and_money_and_stakes_round_down() -> None:
    assert fmt4(Decimal("0.12345")) == "0.1234"
    assert fmt4(Decimal("0.12355")) == "0.1236"
    assert fmt_money(Decimal("2.675")) == "2.68"
    assert fmt_money(Decimal("2.665")) == "2.66"
    assert fmt_stake(Decimal("9.999")) == "9.99"
    assert fmt4(Decimal("-0.00001")) == "0.0000"


def test_floats_are_rejected_for_odds_and_probabilities() -> None:
    with pytest.raises(TypeError):
        implied_probability(5.0)  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        expected_value(0.28, "5.00")  # type: ignore[arg-type]
