"""Per-provider kill switch and trial caps: pure checks, fail closed (docs/BOOKMAKER_CLOUDBET.md)."""

from __future__ import annotations

from decimal import Decimal

import pytest

from betai.core.provider_guard import (
    ProviderGuardFail,
    ProviderGuardOk,
    ProviderGuardResult,
    check_provider_guard,
    env_names,
    needs_provider_guard,
    parse_provider_guard,
)

KILL, STAKE, LOSS, CUR = env_names("cloudbet")
OPEN = {KILL: "off", STAKE: "5.00", LOSS: "20.00", CUR: "PLAY_EUR"}


def check(
    env: dict[str, str], stake: str = "2.00", currency: str = "PLAY_EUR", loss: str = "0", open_: str = "0"
) -> ProviderGuardResult:
    return check_provider_guard(
        parse_provider_guard("cloudbet", env),
        stake=Decimal(stake),
        stake_currency=currency,
        todays_loss=Decimal(loss),
        open_stakes=Decimal(open_),
    )


def code(result: object) -> str:
    assert isinstance(result, ProviderGuardFail)
    return result.code


def test_provider_variable_names_are_derived_from_the_provider_key() -> None:
    assert env_names("cloudbet") == (
        "BETAI_PROVIDER_CLOUDBET_KILL_SWITCH",
        "BETAI_PROVIDER_CLOUDBET_MAX_STAKE",
        "BETAI_PROVIDER_CLOUDBET_DAILY_LOSS_CAP",
        "BETAI_PROVIDER_CLOUDBET_CAP_CURRENCY",
    )


def test_unset_means_killed_and_zero_caps() -> None:
    cfg = parse_provider_guard("cloudbet", {})
    assert cfg.killed and cfg.max_stake == 0 and cfg.daily_loss_cap == 0 and cfg.cap_currency is None
    assert code(check({})) == "PROVIDER_KILLED"


@pytest.mark.parametrize("value", ["", "on", "0", "false", "no", "of", "off now", "disabled"])
def test_only_off_releases_the_kill_switch(value: str) -> None:
    assert code(check({**OPEN, KILL: value})) == "PROVIDER_KILLED"


@pytest.mark.parametrize("value", ["off", "OFF", " Off "])
def test_off_releases_the_kill_switch(value: str) -> None:
    assert isinstance(check({**OPEN, KILL: value}), ProviderGuardOk)


def test_killed_wins_even_with_generous_caps() -> None:
    assert code(check({**OPEN, KILL: "on", STAKE: "1000", LOSS: "1000"})) == "PROVIDER_KILLED"


@pytest.mark.parametrize("value", [None, "", "abc", "-1", "NaN", "Infinity"])
def test_unclear_stake_cap_refuses(value: str | None) -> None:
    env = {**OPEN}
    if value is None:
        del env[STAKE]
    else:
        env[STAKE] = value
    assert code(check(env)) == "PROVIDER_STAKE_CAP"


@pytest.mark.parametrize("value", [None, "", "abc", "-5", "sNaN"])
def test_unclear_daily_loss_cap_refuses(value: str | None) -> None:
    env = {**OPEN}
    if value is None:
        del env[LOSS]
    else:
        env[LOSS] = value
    assert code(check(env)) == "PROVIDER_DAILY_LOSS_CAP"


@pytest.mark.parametrize("value", [None, "", "eur", "EURO_PLAY"])
def test_unclear_cap_currency_refuses(value: str | None) -> None:
    env = {**OPEN}
    if value is None:
        del env[CUR]
    else:
        env[CUR] = value
    assert code(check(env)) == "PROVIDER_CAP_CURRENCY"


def test_stake_in_another_currency_refuses() -> None:
    assert code(check(OPEN, currency="EUR")) == "PROVIDER_CAP_CURRENCY"


def test_stake_above_the_provider_cap_or_zero_is_refused() -> None:
    assert isinstance(check(OPEN, stake="5.00"), ProviderGuardOk)
    assert code(check(OPEN, stake="5.01")) == "PROVIDER_STAKE_CAP"
    assert code(check(OPEN, stake="0")) == "PROVIDER_STAKE_CAP"


def test_daily_loss_cap_is_worst_case() -> None:
    # 10 lost + 8 open + 2 new = 20: allowed exactly at the cap.
    assert isinstance(check(OPEN, loss="10", open_="8"), ProviderGuardOk)
    assert code(check(OPEN, loss="10", open_="8.01")) == "PROVIDER_DAILY_LOSS_CAP"
    assert code(check(OPEN, loss="20")) == "PROVIDER_DAILY_LOSS_CAP"


def test_float_amounts_are_refused() -> None:
    cfg = parse_provider_guard("cloudbet", OPEN)
    with pytest.raises(TypeError):
        check_provider_guard(
            cfg,
            stake=2.0,  # type: ignore[arg-type]
            stake_currency="PLAY_EUR",
            todays_loss=Decimal(0),
            open_stakes=Decimal(0),
        )


def test_only_paper_and_scripted_adapters_in_paper_mode_skip_the_guard() -> None:
    assert not needs_provider_guard("paper", "PAPER")
    assert not needs_provider_guard("scripted", "PAPER")
    assert needs_provider_guard("cloudbet", "PAPER")
    assert needs_provider_guard("Cloudbet", "LIVE")
    assert needs_provider_guard("paper", "LIVE")
    assert needs_provider_guard("anything", "LIVE")


def test_settings_are_per_provider() -> None:
    other = env_names("otherbook")
    assert parse_provider_guard("otherbook", OPEN).killed
    assert not parse_provider_guard("otherbook", {other[0]: "off"}).killed
