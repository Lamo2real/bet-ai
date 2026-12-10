"""Shared helpers and payloads for the Cloudbet tests. No network: every client uses httpx.MockTransport.

Payload provenance (labels used across the Cloudbet test files):

* DOCS_EXAMPLE: values copied from the examples inside the official specs
  (https://www.cloudbet.com/api/openapi-trading-v2.yaml, https://www.cloudbet.com/api/swagger-account.yaml).
* SYNTHETIC_FROM_SCHEMA: built by hand from the documented schema because the docs show no example.
  They prove the parser, not the real service.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from typing import Any

import httpx

from betai.adapters.cloudbet import CloudbetTradingClient, reference_id_for
from betai.core.schemas import BetIntent, MarketSpec
from betai.providers.http import RateLimiter

#: SYNTHETIC key shaped like a JWT. Not a real credential.
KEY = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMtdGVzdCJ9.c3ludGhldGljLXNpZ25hdHVyZS1ub3QtcmVhbA"  # noqa: E501

EVENT_ID = "25892195"
MARKET_URL = "soccer.anytime_goalscorer/dynamic.player"  # UNVERIFIED shape, only used as an opaque string

Responder = Callable[[httpx.Request], httpx.Response]


class FakeTime:
    def __init__(self) -> None:
        self.t = 0.0
        self.sleeps: list[float] = []

    def now(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.t += seconds


class Recorder:
    """MockTransport handler that records every request and answers with ``responder``."""

    def __init__(self, responder: Responder) -> None:
        self.responder = responder
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responder(request)

    @property
    def posts(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == "POST"]

    @property
    def gets(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == "GET"]


def make_client(
    responder: Responder, key: str | None = KEY, fake: FakeTime | None = None
) -> tuple[CloudbetTradingClient, Recorder, FakeTime]:
    fake = fake or FakeTime()
    rec = Recorder(responder)
    limiter = RateLimiter(2, 1.0, clock=fake.now, sleep=fake.sleep)
    client = CloudbetTradingClient(
        lambda: key, transport=httpx.MockTransport(rec), limiter=limiter, clock=fake.now, sleep=fake.sleep
    )
    return client, rec, fake


def json_response(status: int, body: Any) -> httpx.Response:
    return httpx.Response(status, content=json.dumps(body), headers={"content-type": "application/json"})


def make_intent(
    *, key: str | None = None, odds: str = "2.76", stake: str = "5.00", currency: str = "EUR"
) -> BetIntent:
    """A bet intent. Most tests use EUR and build the adapter with ``allowed_currencies={"EUR"}``;
    pass ``currency="PLAY_EUR"`` to test the default test-currency path end to end."""
    return BetIntent.model_validate(
        {
            "id": str(uuid.uuid4()),
            "recommendationId": str(uuid.uuid4()),
            "idempotencyKey": key or str(uuid.uuid4()),
            "mode": "LIVE",
            "state": "SUBMISSION_PENDING",
            "bookmaker": "Cloudbet",
            "requestedOdds": odds,
            "acceptedOdds": None,
            "stake": {"amount": stake, "currency": currency},
            "potentialReturn": {"amount": "13.80", "currency": currency},
            "platformReference": None,
            "result": None,
            "payout": None,
            "stateReason": None,
            "createdAtUtc": "2026-11-30T10:00:00.000Z",
            "updatedAtUtc": "2026-11-30T10:00:00.000Z",
            "history": [],
        }
    )


def resolver(_intent: BetIntent) -> Any:
    from betai.adapters.cloudbet import CloudbetSelection

    return CloudbetSelection(EVENT_ID, MARKET_URL)


def sent_body(request: httpx.Request) -> dict[str, Any]:
    body: dict[str, Any] = json.loads(request.content)
    return body


def place_answer(
    intent: BetIntent,
    *,
    state: str = "ACCEPTED",
    price: str = "2.76",
    stake: str = "5.00",
    currency: str = "EUR",
    rejection_code: str | None = None,
    reference_id: str | None = None,
) -> dict[str, Any]:
    """SYNTHETIC_FROM_SCHEMA: ``PlaceStraightResponse`` (field names from the Trading spec)."""
    body: dict[str, Any] = {
        "referenceId": reference_id or reference_id_for(intent.idempotency_key),
        "betId": "550e8400-e29b-41d4-a716-446655440000",
        "positionId": "428d3c97e8d791390a8f28460ecb45744929e1c5",
        "state": state,
        "currency": currency,
        "stake": stake,
        "acceptPartialStake": False,
        "priceChange": {"value": "NONE"},
        "selection": {"eventId": EVENT_ID, "marketUrl": MARKET_URL, "price": price},
    }
    if rejection_code:
        body["rejectionCode"] = rejection_code
    return body


#: DOCS_EXAMPLE: the GET /pub/v4/bets example of the Trading spec (REJECTED straight, settled multiple,
#: cashout). Values are copied, including the ``status`` field the schema omits.
HISTORY_DOCS_EXAMPLE: dict[str, Any] = {
    "items": [
        {
            "betType": "STRAIGHT",
            "betId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "betslipId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "positionId": "428d3c97e8d791390a8f28460ecb45744929e1c5",
            "price": "1.648",
            "stake": "0.0000001",
            "currency": "BTC",
            "createTime": "2021-05-18T04:02:55Z",
            "state": "REJECTED",
            "channel": "WEB",
            "status": "PRICE_ABOVE_MARKET",
            "result": "PENDING",
            "completeTime": "2021-05-18T04:02:55Z",
            "potentialReturnAmount": "0.0000001648",
            "selection": {
                "eventId": "5945044",
                "marketUrl": "soccer.total_goals/over?total=3",
                "price": "1.648",
            },
        },
        {
            "betType": "MULTIPLE",
            "betId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "betslipId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "positionId": "428d3c97e8d791390a8f28460ecb45744929e1c6",
            "price": "2.5",
            "stake": "0.0000001",
            "currency": "BTC",
            "createTime": "2021-05-18T04:02:55Z",
            "state": "COMPLETED",
            "channel": "WEB",
            "completeTime": "2021-05-18T04:02:55Z",
            "settleTime": "2021-05-18T04:02:55Z",
            "result": "WIN",
            "potentialReturnAmount": "0.00000025",
            "selections": [
                {
                    "eventId": "5945044",
                    "marketUrl": "soccer.match_odds/home",
                    "price": "2.76",
                    "result": "WIN",
                },
                {
                    "eventId": "5941304",
                    "marketUrl": "soccer.match_odds/away",
                    "price": "2.76",
                    "result": "WIN",
                },
            ],
        },
        {
            "betType": "CASHOUT",
            "betId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "betslipId": "21b40aef-01ed-41cb-8254-27aeba7d8133",
            "positionId": "428d3c97e8d791390a8f28460ecb45744929e1c6",
            "price": "1.648",
            "stake": "0.0000001",
            "currency": "BTC",
            "createTime": "2021-05-18T04:02:55Z",
            "state": "COMPLETED",
            "channel": "WEB",
            "completeTime": "2021-05-18T04:02:55Z",
            "settleTime": "2021-05-18T04:02:55Z",
            "result": "CASHED_OUT",
        },
    ],
    "hasNext": False,
}


def history_item(
    *,
    state: str,
    bet_type: str = "STRAIGHT",
    price: str | None = "2.76",
    stake: str | None = "5.00",
    **extra: Any,
) -> dict[str, Any]:
    """SYNTHETIC_FROM_SCHEMA: one GetBetsBase item."""
    item: dict[str, Any] = {
        "betType": bet_type,
        "betId": "550e8400-e29b-41d4-a716-446655440000",
        "betslipId": "550e8400-e29b-41d4-a716-446523441000",
        "positionId": "428d3c97e8d791390a8f28460ecb45744929e1c5",
        "currency": "EUR",
        "createTime": "2026-11-30T10:00:00Z",
        "state": state,
        "channel": "API",
        "result": "PENDING",
    }
    if price is not None:
        item["price"] = price
    if stake is not None:
        item["stake"] = stake
    item.update(extra)
    return item


def goalscorer_spec(selection: str = "YES") -> MarketSpec:
    return MarketSpec.model_validate(
        {
            "type": "ANYTIME_GOALSCORER",
            "line": None,
            "selection": selection,
            "label": "Anytime goalscorer",
            "settlementRules": "90 minutes plus stoppage time",
        }
    )
