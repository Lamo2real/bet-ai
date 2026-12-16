"""The API Lambda handler: API Gateway events reach the app, operations never come from HTTP."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

import pytest

from apihelpers import ApiEnv

Make = Callable[..., ApiEnv]


def test_lambda_handler_serves_an_api_gateway_http_api_event(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    from mangum import Mangum

    import betai.api.lambda_handler as lh
    from betai.api.app import create_app
    from betai.api.config import make_test_config

    env = env_factory()
    app = create_app(
        make_test_config(), session_factory=lambda: env.factory, now=lambda: __import__("apihelpers").at(1)
    )
    monkeypatch.setattr(lh, "_mangum", Mangum(app, lifespan="off"))
    event = {
        "version": "2.0",
        "routeKey": "GET /v1/health",
        "rawPath": "/v1/health",
        "rawQueryString": "",
        "headers": {"host": "api.example.com", "origin": "http://localhost:5173"},
        "requestContext": {
            "http": {
                "method": "GET",
                "path": "/v1/health",
                "sourceIp": "203.0.113.9",
                "protocol": "HTTP/1.1",
            },
            "stage": "$default",
        },
        "isBase64Encoded": False,
    }
    res = lh.handler(event, None)
    assert res["statusCode"] == 200
    assert json.loads(res["body"])["database"] == "OK"
    assert res["headers"]["x-content-type-options"] == "nosniff"


def test_lambda_handler_sets_the_request_deadline_for_each_invocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import betai.api.lambda_handler as lh
    from betai.db.waking import request_deadline

    seen: list[float | None] = []

    def fake_app(event: Any, context: Any) -> dict[str, Any]:
        seen.append(request_deadline())
        return {"statusCode": 200}

    class Context:
        def get_remaining_time_in_millis(self) -> int:
            return 29_000

    monkeypatch.setattr(lh, "_mangum", fake_app)
    before = time.monotonic()
    lh.handler({"requestContext": {}}, Context())
    assert seen[0] is not None and before + 28.5 <= seen[0] <= time.monotonic() + 29.0
    assert request_deadline() is None  # cleared after the invocation
    lh.handler({"requestContext": {}}, None)  # no Lambda context (tests, local): no deadline
    assert seen[1] is None


def test_lambda_handler_refuses_unknown_operations_and_prod_seeding(monkeypatch: pytest.MonkeyPatch) -> None:
    import betai.api.lambda_handler as lh

    assert lh.handler({"betaiAction": "nope"}, None)["ok"] is False
    monkeypatch.setenv("STAGE", "prod")
    out = lh.handler({"betaiAction": "seed"}, None)
    assert out["ok"] is False and "prod" in out["error"]


def test_an_http_event_can_never_trigger_an_operation(monkeypatch: pytest.MonkeyPatch) -> None:
    from mangum import Mangum

    import betai.api.lambda_handler as lh
    from betai.api.app import create_app
    from betai.api.config import make_test_config

    called: list[str] = []
    monkeypatch.setattr(lh, "_operation", lambda action: called.append(action) or {})
    monkeypatch.setattr(lh, "_mangum", Mangum(create_app(make_test_config()), lifespan="off"))
    event = {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": "/v1/nowhere",
        "rawQueryString": "",
        "headers": {"host": "api.example.com"},
        "requestContext": {
            "http": {
                "method": "GET",
                "path": "/v1/nowhere",
                "sourceIp": "203.0.113.9",
                "protocol": "HTTP/1.1",
            },
            "stage": "$default",
        },
        "isBase64Encoded": False,
        "betaiAction": "migrate",
    }
    res = lh.handler(event, None)
    assert res["statusCode"] == 404  # answered by the API like any other request
    assert called == []
