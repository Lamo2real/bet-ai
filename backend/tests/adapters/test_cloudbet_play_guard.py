"""Offline checks for the PLAY_EUR placement helper (cloudbet_play.py). No network: MockTransport only.

They prove the guard used by the live placement contract tests refuses every currency except PLAY_EUR
before any adapter is built or any request is made, and that the opt in needs both variables.
"""

from __future__ import annotations

from decimal import Decimal

import httpx
import pytest
from cloudbet_play import (
    PLAY_CURRENCY,
    PLAY_PLACEMENT_ENV,
    NotPlayCurrency,
    armed_play_adapter,
    below_minimum,
    live_marker_selected,
    place_play,
    play_intent,
    play_placement_enabled,
    require_play_currency,
)

from betai.adapters.cloudbet import API_KEY_ENV, TEST_CURRENCY, CloudbetSelection
from betai.adapters.types import SubmitAccepted
from support.cloudbet import EVENT_ID, MARKET_URL, make_client, make_intent, place_answer
from support.http import json_response

SELECTION = CloudbetSelection(EVENT_ID, MARKET_URL)
NOT_PLAY = ["EUR", "USDT", "BTC", "PLAY_USD", "play_eur", "PLAY_EUR ", ""]


def _no_network(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"no request may be made, got {request.method} {request.url.path}")


def test_the_play_currency_is_the_adapter_test_currency() -> None:
    assert PLAY_CURRENCY == TEST_CURRENCY == "PLAY_EUR"
    require_play_currency("PLAY_EUR")


@pytest.mark.parametrize("currency", NOT_PLAY)
def test_the_guard_refuses_a_non_play_currency(currency: str) -> None:
    with pytest.raises(NotPlayCurrency):
        require_play_currency(currency)


@pytest.mark.parametrize("currency", ["EUR", "USDT", "BTC"])
def test_no_intent_and_no_armed_adapter_is_built_for_a_non_play_currency(currency: str) -> None:
    client, rec, _ = make_client(_no_network)
    with pytest.raises(NotPlayCurrency):
        play_intent(stake=Decimal("1"), odds=Decimal("2.5"), currency=currency)
    with pytest.raises(NotPlayCurrency):
        armed_play_adapter(client, SELECTION, currency=currency)
    assert rec.requests == []


@pytest.mark.parametrize("currency", ["EUR", "USDT"])
def test_placing_a_non_play_intent_is_refused_before_any_call(currency: str) -> None:
    client, rec, _ = make_client(_no_network)
    adapter = armed_play_adapter(client, SELECTION)
    with pytest.raises(NotPlayCurrency):
        place_play(adapter, make_intent(currency=currency))
    assert rec.requests == []


def test_a_play_intent_is_sent_once_in_play_eur() -> None:
    intent = play_intent(stake=Decimal("5.00"), odds=Decimal("2.76"))
    answer = place_answer(intent, currency="PLAY_EUR")
    client, rec, _ = make_client(lambda r: json_response(answer))
    result = place_play(armed_play_adapter(client, SELECTION), intent)
    assert isinstance(result, SubmitAccepted)
    assert len(rec.posts) == 1
    assert intent.stake.currency == "PLAY_EUR"


def test_the_opt_in_needs_both_the_key_and_the_explicit_flag() -> None:
    assert play_placement_enabled({}) is False
    assert play_placement_enabled({API_KEY_ENV: "synthetic"}) is False
    assert play_placement_enabled({PLAY_PLACEMENT_ENV: "1"}) is False
    assert play_placement_enabled({API_KEY_ENV: "synthetic", PLAY_PLACEMENT_ENV: "yes"}) is False
    assert play_placement_enabled({API_KEY_ENV: "  ", PLAY_PLACEMENT_ENV: "1"}) is False
    assert play_placement_enabled({API_KEY_ENV: "synthetic", PLAY_PLACEMENT_ENV: "1"}) is True


@pytest.mark.parametrize(
    ("minimum", "expected"),
    [("1", "0.50000000"), ("0.1", "0.05000000"), ("0.00000003", "0.00000001")],
)
def test_below_minimum_is_positive_and_below_the_minimum(minimum: str, expected: str) -> None:
    value = below_minimum(Decimal(minimum))
    assert value == Decimal(expected)
    assert Decimal("0") < value < Decimal(minimum)


def test_below_minimum_refuses_when_the_minimum_is_the_smallest_step() -> None:
    with pytest.raises(ValueError):
        below_minimum(Decimal("0.00000001"))


@pytest.mark.parametrize(
    ("minimum", "odds"),
    [("1", "2.76"), ("0.1", "1.909"), ("0.5", "1.952"), ("0.20000000", "1.952"), ("0.00012345", "1.909")],
)
def test_a_below_minimum_play_intent_is_valid(minimum: str, odds: str) -> None:
    # An 8 digit stake times a fractional price must still give a valid intent (at most 8 digits).
    stake = below_minimum(Decimal(minimum))
    intent = play_intent(stake=stake, odds=Decimal(odds))
    assert intent.stake.amount == format(stake, "f")
    assert Decimal(intent.potential_return.amount) <= stake * Decimal(odds)
    assert Decimal(intent.potential_return.amount) > stake * Decimal(odds) - Decimal("0.00000001")


@pytest.mark.parametrize(
    ("markexpr", "expected"),
    [
        ("live", True),
        (" live ", True),
        ("", False),
        (None, False),
        ("not live", False),
        ("live or slow", False),
        ("slow", False),
    ],
)
def test_placement_needs_the_live_marker_selected_explicitly(markexpr: str | None, expected: bool) -> None:
    assert live_marker_selected(markexpr) is expected
