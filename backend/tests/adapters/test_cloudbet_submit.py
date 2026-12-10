"""Cloudbet submit: accept, reject, malformed, timeout, duplicate, rate limit, no retry.

Payloads: SYNTHETIC_FROM_SCHEMA (see cloudbet_helpers.py); error bodies follow the DOCS_EXAMPLE
``{"error": "...", "status": "MALFORMED_REQUEST"}`` of the Trading spec. No network.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from cloudbet_helpers import (
    EVENT_ID,
    KEY,
    MARKET_URL,
    json_response,
    make_client,
    make_intent,
    place_answer,
    resolver,
    sent_body,
)

from betai.adapters.cloudbet import CloudbetAdapter, reference_id_for
from betai.adapters.types import SubmitAccepted, SubmitRejected, SubmitUnknown
from betai.core.schemas import BetIntent


def armed(responder: Any, **kw: Any) -> tuple[CloudbetAdapter, Any]:
    client, rec, _ = make_client(responder)
    adapter = CloudbetAdapter(
        client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}), **kw
    )
    return adapter, rec


def test_a_normal_accept_returns_the_provider_bet_id_odds_and_stake() -> None:
    intent = make_intent()
    adapter, rec = armed(lambda r: json_response(200, place_answer(intent)))
    result = adapter.submit(intent)
    assert isinstance(result, SubmitAccepted)
    assert result.platform_reference == "550e8400-e29b-41d4-a716-446655440000"  # betId, to be persisted
    assert result.accepted_odds == "2.76" and result.accepted_stake == "5.00"
    assert len(rec.requests) == 1


def test_the_request_follows_the_documented_shape() -> None:
    intent = make_intent(key="intent-key-1")
    adapter, rec = armed(lambda r: json_response(200, place_answer(intent)))
    adapter.submit(intent)
    (req,) = rec.requests
    assert req.method == "POST" and req.url.path == "/pub/v4/bets/place/straight"
    assert req.headers["x-api-key"] == KEY
    body = sent_body(req)
    assert body["referenceId"] == reference_id_for("intent-key-1")
    assert str(uuid.UUID(body["referenceId"])) == body["referenceId"]
    assert body["currency"] == "EUR" and body["stake"] == "5.00"
    assert body["acceptPartialStake"] is False
    assert body["priceChange"] == {"value": "NONE"}
    assert body["selection"] == {"eventId": EVENT_ID, "marketUrl": MARKET_URL, "price": "2.76"}
    assert isinstance(body["stake"], str) and isinstance(body["selection"]["price"], str)


def test_the_reference_id_is_a_deterministic_uuid_per_intent() -> None:
    assert reference_id_for("a") == reference_id_for("a")
    assert reference_id_for("a") != reference_id_for("b")
    assert uuid.UUID(reference_id_for("a")).version == 5


@pytest.mark.parametrize(
    "code",
    ["PRICE_ABOVE_MARKET", "STAKE_ABOVE_MAX", "MARKET_SUSPENDED", "INSUFFICIENT_FUNDS", "RESTRICTED"],
)
def test_a_documented_rejection_is_rejected_with_the_code(code: str) -> None:
    intent = make_intent()
    answer = place_answer(intent, state="REJECTED", rejection_code=code)
    adapter, _ = armed(lambda r: json_response(200, answer))
    result = adapter.submit(intent)
    assert isinstance(result, SubmitRejected) and code in result.reason


def test_a_reoffer_is_reported_but_never_taken_automatically() -> None:
    intent = make_intent()
    answer = place_answer(intent, state="REJECTED", rejection_code="STAKE_ABOVE_MAX")
    answer["reofferStake"] = "2.0"
    adapter, rec = armed(lambda r: json_response(200, answer))
    result = adapter.submit(intent)
    assert isinstance(result, SubmitRejected) and "reoffer stake 2.0" in result.reason
    assert len(rec.requests) == 1


@pytest.mark.parametrize("code", ["DUPLICATE_REQUEST", "INTERNAL_SERVER_ERROR"])
def test_ambiguous_rejection_codes_are_unknown_not_rejected(code: str) -> None:
    intent = make_intent()
    answer = place_answer(intent, state="REJECTED", rejection_code=code)
    adapter, _ = armed(lambda r: json_response(200, answer))
    assert isinstance(adapter.submit(intent), SubmitUnknown)


@pytest.mark.parametrize(
    "text",
    ["not json at all", "[]", "{}", '{"state": "ACCEPTED"}', '{"referenceId": 5, "betId": 1}'],
)
def test_a_malformed_answer_is_unknown(text: str) -> None:
    adapter, _ = armed(lambda r: httpx.Response(200, content=text))
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)


def test_an_accepted_answer_with_the_wrong_reference_or_values_is_unknown() -> None:
    intent = make_intent()
    for answer in (
        place_answer(intent, reference_id=str(uuid.uuid4())),
        place_answer(intent, currency="BTC"),
        place_answer(intent, price="0.50"),
        place_answer(intent, stake="0"),
    ):
        adapter, _ = armed(lambda r, a=answer: json_response(200, a))  # type: ignore[misc]
        assert isinstance(adapter.submit(intent), SubmitUnknown)


def test_a_float_in_the_answer_is_not_accepted_as_money_without_decimal_parsing() -> None:
    # JSON numbers are parsed as Decimal (never float) and printed back exactly.
    intent = make_intent()
    text = (
        '{"referenceId": "REF", "betId": "b-1", "state": "ACCEPTED", "currency": "EUR", "stake": 5.10,'
        ' "selection": {"eventId": "1", "marketUrl": "m/x", "price": 2.760}}'
    ).replace("REF", reference_id_for(intent.idempotency_key))
    adapter, _ = armed(lambda r: httpx.Response(200, content=text))
    result = adapter.submit(intent)
    assert isinstance(result, SubmitAccepted)
    assert result.accepted_stake == "5.10" and result.accepted_odds == "2.760"


@pytest.mark.parametrize("state", ["PENDING_ACCEPTANCE", "COMPLETED", "CANCELLED"])
def test_a_non_final_or_unexpected_state_is_unknown(state: str) -> None:
    intent = make_intent()
    adapter, _ = armed(lambda r: json_response(200, place_answer(intent, state=state)))
    assert isinstance(adapter.submit(intent), SubmitUnknown)


def test_a_timeout_is_unknown_and_is_not_retried() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    adapter, rec = armed(boom)
    intent = make_intent()
    result = adapter.submit(intent)
    assert isinstance(result, SubmitUnknown)
    assert len(rec.requests) == 1  # exactly one attempt


@pytest.mark.parametrize("error", [httpx.ConnectError("refused"), httpx.RemoteProtocolError("dropped")])
def test_any_transport_failure_is_unknown(error: Exception) -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise error

    adapter, rec = armed(boom)
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)
    assert len(rec.requests) == 1


@pytest.mark.parametrize("status", [500, 502, 503, 504, 418, 302])
def test_unexpected_http_statuses_are_unknown_and_not_retried(status: int) -> None:
    adapter, rec = armed(lambda r: httpx.Response(status, content="oops"))
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)
    assert len(rec.requests) == 1


def test_a_duplicate_reference_id_per_the_docs_is_unknown_and_points_to_reconciliation() -> None:
    # Trading spec: submitting the same referenceId twice returns 400 (DUPLICATE_REQUEST).
    adapter, _ = armed(lambda r: json_response(400, {"error": "duplicate", "status": "DUPLICATE_REQUEST"}))
    result = adapter.submit(make_intent())
    assert isinstance(result, SubmitUnknown) and "may exist" in result.reason


def test_a_documented_400_is_rejected_and_an_odd_400_is_unknown() -> None:
    adapter, _ = armed(lambda r: json_response(400, {"error": "Bad Request", "status": "MALFORMED_REQUEST"}))
    assert isinstance(adapter.submit(make_intent()), SubmitRejected)
    adapter, _ = armed(lambda r: json_response(400, {"error": "x", "status": "SOMETHING_NEW"}))
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)
    adapter, _ = armed(lambda r: httpx.Response(400, content="<html>"))
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)
    adapter, _ = armed(lambda r: json_response(400, {"error": "x", "status": "INTERNAL_SERVER_ERROR"}))
    assert isinstance(adapter.submit(make_intent()), SubmitUnknown)


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (401, {"error": "Unauthorized", "status": "UNAUTHORIZED"}),
        (403, {"error": "Forbidden", "status": "GEO_RESTRICTION"}),
        (429, {"error": "slow down", "status": "x"}),
    ],
)
def test_refused_before_processing_is_rejected_and_not_retried(status: int, body: dict[str, str]) -> None:
    adapter, rec = armed(lambda r: json_response(status, body))
    assert isinstance(adapter.submit(make_intent()), SubmitRejected)
    assert len(rec.requests) == 1


def test_the_rate_limit_is_respected_before_sending() -> None:
    intent = make_intent()

    def answer(r: httpx.Request) -> httpx.Response:
        if r.method == "POST":
            return json_response(200, place_answer(intent))
        return json_response(200, {"items": [], "hasNext": False})

    client, rec, fake = make_client(answer)
    # Spend the 2 requests per second budget with reads, then place: the placement must wait.
    client.bets(limit=1)
    client.bets(limit=1)  # both within the same fake second
    adapter = CloudbetAdapter(client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    adapter.submit(intent)
    assert fake.sleeps and fake.sleeps[0] == pytest.approx(1.0)
    assert len(rec.requests) == 3


# --- guards before any network call -------------------------------------------------------------


def test_submit_is_locked_by_default_and_never_touches_the_network() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {}))
    adapter = CloudbetAdapter(client, resolver, allowed_currencies=frozenset({"EUR"}))
    result = adapter.submit(make_intent())
    assert isinstance(result, SubmitRejected) and "locked" in result.reason
    assert rec.requests == []


def test_only_the_test_currency_is_allowed_by_default() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {}))
    adapter = CloudbetAdapter(client, resolver, submit_armed=True)  # default allowed: PLAY_EUR only
    result = adapter.submit(make_intent(currency="EUR"))
    assert isinstance(result, SubmitRejected) and "PLAY_EUR" in result.reason
    assert rec.requests == []


def test_the_default_test_currency_play_eur_passes_end_to_end() -> None:
    intent = make_intent(currency="PLAY_EUR")
    client, rec, _ = make_client(lambda r: json_response(200, place_answer(intent, currency="PLAY_EUR")))
    adapter = CloudbetAdapter(client, resolver, submit_armed=True)  # default allowed: PLAY_EUR only
    result = adapter.submit(intent)
    assert isinstance(result, SubmitAccepted)
    (req,) = rec.requests
    assert sent_body(req)["currency"] == "PLAY_EUR"


@pytest.mark.parametrize("stake", ["0", "0.000000001", "12345678901234567.00"])
def test_an_invalid_stake_is_rejected_locally(stake: str) -> None:
    adapter, rec = armed(lambda r: json_response(200, {}))
    intent = make_intent().model_copy(
        update={"stake": make_intent().stake.model_copy(update={"amount": stake})}
    )
    assert isinstance(adapter.submit(intent), SubmitRejected)
    assert rec.requests == []


def test_without_a_resolved_market_nothing_is_sent() -> None:
    client, rec, _ = make_client(lambda r: json_response(200, {}))
    adapter = CloudbetAdapter(client, None, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    result = adapter.submit(make_intent())
    assert isinstance(result, SubmitRejected) and "unsupported" in result.reason
    assert rec.requests == []


def test_without_an_api_key_nothing_is_sent_and_it_can_be_tried_again_later() -> None:
    intent: BetIntent = make_intent()
    calls: list[Any] = []
    client, rec, _ = make_client(lambda r: json_response(200, place_answer(intent)), key=None)
    adapter = CloudbetAdapter(client, resolver, submit_armed=True, allowed_currencies=frozenset({"EUR"}))
    assert isinstance(adapter.submit(intent), SubmitRejected)
    assert rec.requests == [] and calls == []
    assert adapter.capabilities["BET_PLACEMENT"] == "PENDING_CREDENTIALS"
