"""Port of odds.test.ts: odds math and the rounding policy."""

from __future__ import annotations

from decimal import Decimal

import pytest

from betai.core.decimals import RangeError, fmt4, fmt_money, fmt_stake
from betai.core.odds import (
    DEVIG_MAX_ITERATIONS,
    bookmaker_margin,
    expected_value,
    fair_probabilities,
    fair_probabilities_dec,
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


# ---------------------------------------------------------------------------
# Margin removal methods (fair_probabilities)
# ---------------------------------------------------------------------------

METHODS = ("PROPORTIONAL", "SHIN", "POWER", "ODDS_RATIO")
THREE_WAY = ["2.10", "3.40", "3.60"]
TWO_WAY = ["5.00", "1.18"]


@pytest.mark.parametrize("method", METHODS)
@pytest.mark.parametrize("odds", [THREE_WAY, TWO_WAY, ["1.90", "1.90"], ["1.30", "4.50", "11.00"]])
def test_fair_probabilities_sum_to_one(method: str, odds: list[str]) -> None:
    ps = [Decimal(p) for p in fair_probabilities(odds, method)]  # type: ignore[arg-type]
    assert abs(sum(ps, Decimal(0)) - 1) <= Decimal("0.0001")
    exact = fair_probabilities_dec(odds, method)  # type: ignore[arg-type]
    assert abs(sum(exact, Decimal(0)) - 1) <= Decimal("1e-20")
    assert all(0 < p < 1 for p in exact)


def test_proportional_equals_margin_adjusted_probabilities() -> None:
    for odds in (THREE_WAY, TWO_WAY, ["1.50", "2.50"]):
        assert fair_probabilities(odds, "PROPORTIONAL") == margin_adjusted_probabilities(odds)


def test_known_values_three_way() -> None:
    assert fair_probabilities(THREE_WAY, "PROPORTIONAL") == ["0.4543", "0.2806", "0.2650"]
    assert fair_probabilities(THREE_WAY, "SHIN") == ["0.4587", "0.2787", "0.2626"]
    assert fair_probabilities(THREE_WAY, "POWER") == ["0.4602", "0.2780", "0.2618"]
    assert fair_probabilities(THREE_WAY, "ODDS_RATIO") == ["0.4578", "0.2790", "0.2632"]


def test_known_values_two_way() -> None:
    assert fair_probabilities(TWO_WAY, "PROPORTIONAL") == ["0.1909", "0.8091"]
    # With two outcomes Shin takes the same amount off each side (0.0237 here).
    assert fair_probabilities(TWO_WAY, "SHIN") == ["0.1763", "0.8237"]
    assert fair_probabilities(TWO_WAY, "POWER") == ["0.1677", "0.8323"]
    assert fair_probabilities(TWO_WAY, "ODDS_RATIO") == ["0.1750", "0.8250"]


@pytest.mark.parametrize("method", METHODS)
@pytest.mark.parametrize("odds", [["2.00", "2.00"], ["1.50", "3.00"], ["2.00", "4.00", "4.00"]])
def test_zero_margin_market_returns_the_raw_probabilities(method: str, odds: list[str]) -> None:
    raw = [implied_probability(o) for o in odds]
    assert fair_probabilities(odds, method) == raw  # type: ignore[arg-type]


@pytest.mark.parametrize("method", ["SHIN", "POWER", "ODDS_RATIO"])
@pytest.mark.parametrize("odds", [THREE_WAY, TWO_WAY, ["1.30", "4.50", "11.00"]])
def test_longshot_shading_methods_put_more_margin_on_the_longshot(method: str, odds: list[str]) -> None:
    proportional = fair_probabilities_dec(odds, "PROPORTIONAL")
    shaded = fair_probabilities_dec(odds, method)  # type: ignore[arg-type]
    longshot = max(range(len(odds)), key=lambda i: Decimal(odds[i]))
    favourite = min(range(len(odds)), key=lambda i: Decimal(odds[i]))
    assert shaded[longshot] < proportional[longshot]
    assert shaded[favourite] > proportional[favourite]


def test_fair_probabilities_keep_the_price_order() -> None:
    for method in METHODS:
        ps = fair_probabilities_dec(["1.30", "4.50", "11.00"], method)  # type: ignore[arg-type]
        assert ps[0] > ps[1] > ps[2]


def test_fair_probabilities_reject_incomplete_markets_bad_odds_and_unknown_methods() -> None:
    with pytest.raises(RangeError):
        fair_probabilities(["2.00"], "SHIN")
    with pytest.raises(RangeError, match="greater than 1"):
        fair_probabilities(["1.00", "2.00"], "POWER")
    with pytest.raises(RangeError, match="Unknown margin removal method"):
        fair_probabilities(["1.90", "1.90"], "MAGIC")  # type: ignore[arg-type]
    with pytest.raises(TypeError):
        fair_probabilities([1.9, 1.9], "SHIN")  # type: ignore[list-item]


def test_iteration_cap_is_fixed() -> None:
    assert DEVIG_MAX_ITERATIONS == 200


def test_big_margin_and_many_outcomes_still_solve() -> None:
    odds = ["1.20", "5.00", "8.00", "15.00", "25.00"]
    assert Decimal(bookmaker_margin(odds)) > Decimal("0.15")
    for method in METHODS:
        ps = fair_probabilities_dec(odds, method)  # type: ignore[arg-type]
        assert abs(sum(ps, Decimal(0)) - 1) <= Decimal("1e-20")
