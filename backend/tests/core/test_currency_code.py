"""The core currency code accepts normal codes and play-money codes such as PLAY_EUR."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from betai.core.schemas import Money


@pytest.mark.parametrize("code", ["EUR", "USDT", "BTC", "ABC123", "PLAY_EUR", "PLAY_USD"])
def test_accepts_valid_codes(code: str) -> None:
    assert Money(amount="1.00", currency=code).currency == code


@pytest.mark.parametrize(
    "code",
    [
        "PLAY_eur",
        "play_EUR",
        "PLAY_EURO",
        "PLAY_EU",
        "PLAYEUR_",
        "PLAY_",
        "PLAY_E1R",
        "PLAY-EUR",
        "XPLAY_EUR",
        "PLAY_EUR ",
        "EU",
        "EURO1234",
        "eur",
        "EU_R",
        "",
    ],
)
def test_rejects_invalid_codes(code: str) -> None:
    with pytest.raises(ValidationError):
        Money(amount="1.00", currency=code)


def test_paper_settings_currency_refuses_play_money_codes() -> None:
    # A play-money code only means something to a bookmaker adapter, never to the paper wallet.
    from betai.core.schemas import MoneySettings
    from betai.core.settings import DEFAULT_SETTINGS

    money = DEFAULT_SETTINGS.money.model_dump(by_alias=True)
    for code in ("PLAY_EUR", "PLAY_USD"):
        with pytest.raises(ValidationError):
            MoneySettings.model_validate({**money, "currency": code})
    assert MoneySettings.model_validate({**money, "currency": "USDT"}).currency == "USDT"
