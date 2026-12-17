"""Model evaluation metrics: Brier score, log loss, calibration, ROI, CLV and Wilson intervals."""

from __future__ import annotations

from decimal import Decimal

import pytest

from betai.core.decimals import RangeError
from betai.core.metrics import (
    SettledBet,
    bet_yield,
    brier_score,
    calibration_buckets,
    closing_line_value,
    fair_closing_line_value,
    log_loss,
    roi,
    wilson_interval,
)


def test_brier_score_known_values() -> None:
    assert brier_score(["0.5", "0.5"], [1, 0]) == "0.2500"
    assert brier_score(["1", "0"], [1, 0]) == "0.0000"
    # (0.8-1)^2 = 0.04, (0.3-0)^2 = 0.09, mean 0.065
    assert brier_score(["0.8", "0.3"], [True, False]) == "0.0650"


def test_log_loss_known_values_and_clipping() -> None:
    # -ln(0.5) = 0.693147...
    assert log_loss(["0.5"], [1]) == "0.6931"
    # -(ln 0.8 + ln 0.7) / 2 = (0.22314 + 0.35667) / 2 = 0.28991
    assert log_loss(["0.8", "0.3"], [1, 0]) == "0.2899"
    # Clipped at 1e-15: -ln(1e-15) = 34.5388
    assert log_loss(["0"], [1]) == "34.5388"


def test_rejects_mismatched_or_empty_inputs() -> None:
    with pytest.raises(RangeError):
        brier_score(["0.5"], [1, 0])
    with pytest.raises(RangeError):
        log_loss([], [])


def test_calibration_buckets_count_and_average_each_probability_band() -> None:
    b = calibration_buckets(["0.05", "0.15", "0.12", "0.95", "1"], [0, 1, 0, 1, 1], 10)
    assert len(b) == 10
    assert b[0].model_dump(by_alias=True) == {
        "bin": 0,
        "lower": "0.0000",
        "upper": "0.1000",
        "count": 1,
        "meanPredicted": "0.0500",
        "observedFrequency": "0.0000",
    }
    assert (b[1].count, b[1].mean_predicted, b[1].observed_frequency) == (2, "0.1350", "0.5000")
    assert (b[5].count, b[5].mean_predicted, b[5].observed_frequency) == (0, None, None)
    assert (b[9].count, b[9].mean_predicted, b[9].observed_frequency) == (2, "0.9750", "1.0000")


def test_roi_and_yield_are_profit_over_stake_and_none_without_stake() -> None:
    assert roi("12.50", "250.00") == "0.0500"
    assert roi("5", "0") is None
    bets = [SettledBet("10.00", "25.00"), SettledBet("10.00", "0.00")]
    assert bet_yield(bets) == "0.2500"
    assert bet_yield([]) is None


def test_closing_line_value_is_positive_when_we_beat_the_closing_price() -> None:
    assert closing_line_value("5.00", "4.00") == "0.2500"
    assert closing_line_value("2.00", "2.20") == "-0.0909"


def test_wilson_interval_known_values() -> None:
    # 50 of 100 at 95%: about 0.4038 to 0.5962
    assert wilson_interval(50, 100) == {"lower": "0.4038", "upper": "0.5962"}
    assert wilson_interval(0, 0) == {"lower": "0.0000", "upper": "1.0000"}
    zero = wilson_interval(0, 10)
    assert zero["lower"] == "0.0000"
    assert abs(Decimal(zero["upper"]) - Decimal("0.2775")) < Decimal("0.0005")
    with pytest.raises(RangeError):
        wilson_interval(5, 3)


def test_fair_closing_line_value_takes_the_margin_out() -> None:
    # Took 2.40; the market closed 2.20 / 1.70 (margin 4.28%). Raw CLV +9.09%, fair CLV +4.62%.
    assert closing_line_value("2.40", "2.20") == "0.0909"
    assert fair_closing_line_value("2.40", ["2.20", "1.70"], 0) == "0.0462"
    # The other side of the same market.
    assert fair_closing_line_value("2.10", ["1.70", "2.20"], 1) == "-0.0846"
    # A margin-free coin flip at evens: no edge either way.
    assert fair_closing_line_value("2.00", ["2.00", "2.00"], 1) == "0.0000"


def test_fair_closing_line_value_is_below_raw_clv_when_there_is_a_margin() -> None:
    raw = Decimal(closing_line_value("2.40", "2.20"))
    fair = Decimal(fair_closing_line_value("2.40", ["2.20", "1.70"], 0))
    assert fair < raw


@pytest.mark.parametrize(
    ("market", "index"),
    [(["2.20"], 0), (["2.20", "1.70"], 2), (["2.20", "1.70"], -1), (["2.20", "1.00"], 0)],
)
def test_fair_closing_line_value_rejects_bad_markets(market: list[str], index: int) -> None:
    with pytest.raises(RangeError):
        fair_closing_line_value("2.40", market, index)


def test_fair_closing_line_value_rejects_a_bool_index() -> None:
    with pytest.raises(RangeError):
        fair_closing_line_value("2.40", ["2.20", "1.70"], True)
