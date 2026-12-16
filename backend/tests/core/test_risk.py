"""Risk checks before a bet: every limit refuses just over its line and lets a bet just under it pass."""

from __future__ import annotations

import re
from typing import Any

import pytest

from betai.core.risk import RiskFail, RiskInput, RiskOk, check_risk
from betai.core.schemas import Settings
from betai.core.settings import default_settings, merge_settings
from demo import NOW, eur


def make(settings: Settings | None = None, **over: Any) -> RiskInput:
    data: dict[str, Any] = {
        "settings": settings or default_settings(),
        "stake": eur("5.00"),
        "bankroll": eur("1000.00"),
        "openExposure": eur("10.00"),
        "todaysLoss": eur("0.00"),
        "betsToday": 1,
        "confidence": 75,
        "expectedValue": "0.4000",
        "recommendationCreatedAt": "2026-11-29T17:50:00Z",
        "now": NOW,
        "bookmaker": "DemoBook Alpha",
        "competition": "Demo Premier League",
        "market": "PLAYER_SHOTS_ON_TARGET",
    }
    data.update(over)
    return RiskInput.model_validate(data)


def code(inp: RiskInput) -> str:
    r = check_risk(inp)
    return "OK" if isinstance(r, RiskOk) else r.code


def test_passes_a_normal_bet() -> None:
    assert check_risk(make()) == RiskOk(ok=True)


def test_global_stop_comes_first_with_a_plain_message() -> None:
    s = merge_settings(default_settings(), {"money": {"globalStop": True}})
    r = check_risk(make(s, stake=eur("999.00")))
    assert r == RiskFail(
        ok=False,
        code="GLOBAL_STOP",
        message="Betting is paused because the STOP BETTING switch is on.",
    )


def test_a_stake_in_another_currency_is_refused() -> None:
    assert code(make(stake={"amount": "5.00", "currency": "USD"})) == "CURRENCY_MISMATCH"


def test_a_zero_stake_is_refused() -> None:
    assert code(make(stake=eur("0.00"))) == "INVALID_STAKE"


#: (what is checked, overrides just under the line, overrides just over it, the refusal code).
#: Defaults: max 10.00 per bet, open exposure 50.00, daily loss 25.00, 5 bets a day, confidence 60,
#: expected value 5%, picks expire after 30 minutes (``make`` starts at stake 5.00, exposure 10.00).
LIMITS = [
    pytest.param(
        {"stake": eur("10.00"), "openExposure": eur("0.00")},
        {"stake": eur("10.01")},
        "MAX_STAKE",
        id="stake above the max per bet is refused",
    ),
    pytest.param(
        {"openExposure": eur("45.00")},
        {"openExposure": eur("46.00")},
        "MAX_EXPOSURE",
        id="open exposure above the limit is refused",
    ),
    pytest.param(
        {"todaysLoss": eur("20.00")},
        {"todaysLoss": eur("21.00")},
        "DAILY_LOSS",
        id="today's loss plus this stake above the daily loss limit is refused",
    ),
    pytest.param(
        {"betsToday": 4},
        {"betsToday": 5},
        "MAX_BETS_PER_DAY",
        id="one bet more than the daily count is refused",
    ),
    pytest.param(
        {"confidence": 60},
        {"confidence": 59},
        "LOW_CONFIDENCE",
        id="confidence below the minimum is refused",
    ),
    pytest.param(
        {"expectedValue": "0.0500"},
        {"expectedValue": "0.0499"},
        "LOW_VALUE",
        id="expected value below the minimum is refused",
    ),
    pytest.param(
        {"recommendationCreatedAt": "2026-11-29T17:30:00Z"},
        {"recommendationCreatedAt": "2026-11-29T17:29:00Z"},
        "TOO_OLD",
        id="a pick older than the maximum age is refused",
    ),
]


@pytest.mark.parametrize(("under", "over", "refusal"), LIMITS)
def test_each_limit_refuses_just_over_its_line_and_passes_just_under(
    under: dict[str, Any], over: dict[str, Any], refusal: str
) -> None:
    assert code(make(**under)) == "OK"
    assert code(make(**over)) == refusal


def test_daily_loss_counts_open_bets_placed_today_as_possible_losses() -> None:
    # Limit 25: 10 open + 5 stake is fine, 21 open + 5 stake is not, even with nothing settled.
    assert code(make(openStakesToday=eur("10.00"))) == "OK"
    r = check_risk(make(openStakesToday=eur("21.00")))
    assert isinstance(r, RiskFail) and r.code == "DAILY_LOSS"
    assert "EUR 21.00" in r.message and "not settled yet" in r.message and "EUR 25.00" in r.message


def test_daily_loss_adds_settled_losses_and_open_stakes_and_the_new_stake() -> None:
    assert code(make(todaysLoss=eur("10.00"), openStakesToday=eur("10.00"))) == "OK"  # exactly 25
    assert code(make(todaysLoss=eur("10.00"), openStakesToday=eur("10.01"))) == "DAILY_LOSS"


def test_open_stakes_in_another_currency_are_refused() -> None:
    assert code(make(openStakesToday={"amount": "1.00", "currency": "USD"})) == "CURRENCY_MISMATCH"


def test_bookmaker_not_allowed_only_when_a_list_is_set() -> None:
    s = merge_settings(default_settings(), {"picks": {"bookmakers": ["DemoBook Beta"]}})
    assert code(make(s)) == "BOOKMAKER_NOT_ALLOWED"
    assert code(make()) == "OK"


def test_competition_not_allowed_only_when_a_list_is_set() -> None:
    s = merge_settings(default_settings(), {"picks": {"competitions": ["Demo Cup"]}})
    assert code(make(s)) == "COMPETITION_NOT_ALLOWED"


def test_a_switched_off_market_is_refused() -> None:
    s = merge_settings(default_settings(), {"picks": {"markets": ["ANYTIME_GOALSCORER"]}})
    assert code(make(s)) == "MARKET_NOT_ALLOWED"


def test_messages_contain_no_em_or_en_dashes() -> None:
    s = merge_settings(default_settings(), {"money": {"globalStop": True}})
    inputs = [
        make(s),
        make(stake=eur("11.00")),
        make(openExposure=eur("49.00")),
        make(confidence=1),
    ]
    for i in inputs:
        r = check_risk(i)
        if isinstance(r, RiskFail):
            assert re.search("[–—]|--", r.message) is None


def test_max_stake_bankroll_blocks_more_than_the_share_of_the_bankroll() -> None:
    # Bankroll 300, cap 1%: one bet may use at most EUR 3.00.
    r = check_risk(make(stake=eur("3.01"), bankroll=eur("300.00")))
    assert isinstance(r, RiskFail) and r.code == "MAX_STAKE_BANKROLL"
    assert "1% of your bankroll (EUR 300.00)" in r.message and "EUR 3.00" in r.message
    assert code(make(stake=eur("3.00"), bankroll=eur("300.00"))) == "OK"


def test_max_stake_bankroll_uses_the_configured_percent() -> None:
    s = merge_settings(default_settings(), {"money": {"limits": {"maxStakePercentOfBankroll": "2"}}})
    assert code(make(s, stake=eur("6.00"), bankroll=eur("300.00"))) == "OK"
    assert code(make(s, stake=eur("6.01"), bankroll=eur("300.00"))) == "MAX_STAKE_BANKROLL"


def test_max_stake_bankroll_blocks_any_stake_on_an_empty_or_negative_bankroll() -> None:
    assert code(make(bankroll=eur("0.00"))) == "MAX_STAKE_BANKROLL"
    assert code(make(bankroll=eur("-10.00"))) == "MAX_STAKE_BANKROLL"


def test_max_stake_comes_before_max_stake_bankroll() -> None:
    assert code(make(stake=eur("11.00"), bankroll=eur("100.00"))) == "MAX_STAKE"


def test_a_bankroll_in_another_currency_is_refused() -> None:
    assert code(make(bankroll={"amount": "1000.00", "currency": "USD"})) == "CURRENCY_MISMATCH"


def test_bankroll_is_required() -> None:
    import pytest
    from pydantic import ValidationError

    data = make().model_dump(by_alias=True)
    del data["bankroll"]
    with pytest.raises(ValidationError):
        RiskInput.model_validate(data)
