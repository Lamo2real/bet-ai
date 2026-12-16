"""Request hardening: security headers, body size and rate limits, log redaction, plain 500s, docs."""

from __future__ import annotations

import io
import json
import logging
from collections.abc import Callable
from typing import Any

from apihelpers import ApiEnv
from betai.api.config import CognitoConfig
from betai.api.deps import RateLimits
from betai.api.middleware import RequestLimiter
from betai.logs import REDACTED, JsonFormatter, RedactingFilter, redact, scrub_text

Make = Callable[..., ApiEnv]


def test_sends_security_headers(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.get("/v1/health")
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"
    assert "default-src 'none'" in res.headers["content-security-policy"]
    assert res.headers["cache-control"] == "no-store"
    assert "strict-transport-security" in res.headers
    # Error answers carry them too.
    assert env.client.get("/v1/nope").headers["x-content-type-options"] == "nosniff"


def test_rejects_bodies_over_the_size_limit_with_a_plain_413(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"picks": {"note": "x" * (100 * 1024)}})
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_rejects_a_chunked_body_over_the_limit(env_factory: Make) -> None:
    env = env_factory()

    def chunks() -> Any:
        for _ in range(10):
            yield b"x" * 20_000

    res = env.client.patch("/v1/settings", content=chunks(), headers={"content-type": "application/json"})
    assert res.status_code == 413
    assert res.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_applies_the_global_rate_limit(env_factory: Make) -> None:
    env = env_factory(rate_limits=RateLimits(global_per_minute=3, accept_per_minute=10))
    codes = [env.client.get("/v1/health").status_code for _ in range(5)]
    assert codes == [200, 200, 200, 429, 429]
    res = env.client.get("/v1/health")
    assert res.json()["error"]["code"] == "RATE_LIMITED"
    assert 1 <= int(res.headers["retry-after"]) <= 60


def test_a_rate_limited_answer_still_carries_cors_headers(env_factory: Make) -> None:
    env = env_factory(rate_limits=RateLimits(global_per_minute=1, accept_per_minute=10))
    env.client.get("/v1/health")
    res = env.client.get("/v1/health", headers={"origin": "http://localhost:5173"})
    assert res.status_code == 429
    assert res.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_the_rate_limiter_window_slides() -> None:
    now = [0.0]
    limiter = RequestLimiter(window_seconds=60, clock=lambda: now[0])
    assert [limiter.acquire([("k", 2)]) is None for _ in range(3)] == [True, True, False]
    assert limiter.acquire([("other", 2)]) is None
    now[0] = 61
    assert limiter.acquire([("k", 2)]) is None


def test_redacts_tokens_cookies_and_secrets_from_log_lines() -> None:
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter())
    handler.addFilter(RedactingFilter())
    log = logging.getLogger("betai.test.redaction")
    log.setLevel(logging.INFO)
    log.propagate = False
    log.addHandler(handler)
    log.info(
        "request with Authorization: Bearer SECRET-TOKEN-0 and password=SECRET-PW-0",
        extra={
            "req": {"headers": {"authorization": "Bearer SECRET-TOKEN-1", "cookie": "sid=SECRET-COOKIE-2"}},
            "body": {"password": "SECRET-PW-3", "token": "SECRET-TOKEN-4", "apiKey": "SECRET-KEY-5"},
            "note": "see Bearer SECRET-TOKEN-6",
        },
    )
    out = stream.getvalue()
    assert "SECRET-" not in out
    assert REDACTED in out
    assert json.loads(out)["level"] == "INFO"


def test_redact_and_scrub_helpers() -> None:
    assert redact({"a": {"Set-Cookie": "x", "ok": 1}, "l": [{"accessToken": "t"}]}) == {
        "a": {"Set-Cookie": REDACTED, "ok": 1},
        "l": [{"accessToken": REDACTED}],
    }
    assert scrub_text("Bearer abc.def.ghi") == f"Bearer {REDACTED}"


def test_unexpected_errors_are_a_plain_500_without_details(env_factory: Make) -> None:
    env = env_factory()

    def boom(*_a: Any, **_k: Any) -> Any:
        raise RuntimeError("secret database detail")

    env.client.app.state.ctx.odds_source = None  # type: ignore[attr-defined]
    import betai.api.routes.read as read_routes

    original = read_routes.get_overview
    read_routes.get_overview = boom  # type: ignore[assignment]
    try:
        from fastapi.testclient import TestClient

        client = TestClient(env.client.app, raise_server_exceptions=False)
        res = client.get("/v1/overview")
    finally:
        read_routes.get_overview = original
    assert res.status_code == 500
    assert res.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "secret" not in res.text


def test_docs_are_only_served_on_the_local_stage(env_factory: Make) -> None:
    from betai.api.config import make_test_config

    local = env_factory()
    assert local.client.get("/openapi.json").status_code == 200
    cognito = make_test_config(stage="dev", auth_mode="cognito", cognito=CognitoConfig("eu-north-1_x", "c"))

    class Never:
        def verify(self, token: str) -> Any:
            raise ValueError

    other = env_factory(config=cognito, verifier=Never())
    assert other.client.get("/openapi.json").status_code == 404
    assert other.client.get("/docs").status_code == 404
