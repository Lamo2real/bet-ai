"""Port of hardening.test.ts and config.test.ts, plus the auth and packaging checks of the Python port."""

from __future__ import annotations

import io
import json
import logging
import subprocess
import sys
import time
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from apihelpers import ApiEnv
from betai.api.auth import CognitoVerifier
from betai.api.config import CognitoConfig, ConfigError, load_config
from betai.api.deps import RateLimits
from betai.api.logs import REDACTED, JsonFormatter, RedactingFilter, redact, scrub_text
from betai.api.middleware import RateLimiter

Make = Callable[..., ApiEnv]
BACKEND = Path(__file__).resolve().parents[2]


# ---------------------------------------------------------------------------
# hardening
# ---------------------------------------------------------------------------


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
    limiter = RateLimiter(window_seconds=60, clock=lambda: now[0])
    assert [limiter.allow("k", 2) for _ in range(3)] == [True, True, False]
    assert limiter.allow("other", 2) is True
    now[0] = 61
    assert limiter.allow("k", 2) is True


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


# ---------------------------------------------------------------------------
# config
# ---------------------------------------------------------------------------


def test_config_uses_safe_local_defaults() -> None:
    c = load_config({"STAGE": "local"})
    assert c.port == 4000 and c.host == "127.0.0.1"
    assert c.auth_mode == "dev" and c.web_origin == "http://localhost:5173"
    assert c.seed_demo is True and c.cognito is None and c.is_local


def test_config_refuses_dev_sign_in_unless_the_stage_is_local() -> None:
    for env in ({}, {"STAGE": "prod"}, {"STAGE": "dev", "AUTH_MODE": "dev"}, {"STAGE": "test"}):
        with pytest.raises(ConfigError, match="AUTH_MODE=dev"):
            load_config(env)


def test_config_needs_cognito_ids_when_auth_mode_is_cognito() -> None:
    with pytest.raises(ConfigError, match="COGNITO_USER_POOL_ID"):
        load_config({"AUTH_MODE": "cognito", "STAGE": "dev"})
    c = load_config(
        {
            "STAGE": "prod",
            "AUTH_MODE": "cognito",
            "COGNITO_USER_POOL_ID": "eu-north-1_example",
            "COGNITO_CLIENT_ID": "exampleclient",
            "SEED_DEMO": "false",
            "LOG_LEVEL": "INFO",
            "WEB_ORIGIN": "https://app.example.com",
        }
    )
    assert c.cognito == CognitoConfig("eu-north-1_example", "exampleclient")
    assert c.cognito.region == "eu-north-1"
    assert c.cognito.jwks_url == (
        "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_example/.well-known/jwks.json"
    )
    assert c.seed_demo is False and c.log_level_number == logging.INFO


def test_config_reports_invalid_values_in_plain_words() -> None:
    with pytest.raises(ConfigError, match="PORT"):
        load_config({"STAGE": "local", "PORT": "abc"})
    with pytest.raises(ConfigError, match="WEB_ORIGIN"):
        load_config({"STAGE": "local", "WEB_ORIGIN": "not a url"})
    with pytest.raises(ConfigError, match="SEED_DEMO"):
        load_config({"STAGE": "local", "SEED_DEMO": "maybe"})
    with pytest.raises(ConfigError, match="LOG_LEVEL"):
        load_config({"STAGE": "local", "LOG_LEVEL": "loud"})
    with pytest.raises(ConfigError, match="AUTH_MODE"):
        load_config({"STAGE": "local", "AUTH_MODE": "basic"})


# ---------------------------------------------------------------------------
# Cognito verification (real RS256 signatures against a locally generated key)
# ---------------------------------------------------------------------------

POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_OTHER = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _token(over: dict[str, Any] | None = None, key: Any = _KEY, drop: tuple[str, ...] = ()) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {
        "sub": "user-sub-1",
        "iss": POOL.issuer,
        "client_id": POOL.client_id,
        "token_use": "access",
        "username": "casey",
        "iat": now,
        "exp": now + 600,
    }
    claims.update(over or {})
    for k in drop:
        claims.pop(k, None)
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "k1"})


def _verifier() -> CognitoVerifier:
    return CognitoVerifier(POOL, key_resolver=lambda _t: _KEY.public_key())


def test_cognito_accepts_a_valid_access_token() -> None:
    claims = _verifier().verify(_token())
    assert claims.sub == "user-sub-1" and claims.username == "casey"


@pytest.mark.parametrize(
    "token",
    [
        _token({"exp": int(time.time()) - 3600}),
        _token({"iss": "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_Other"}),
        _token({"client_id": "someone-else"}),
        _token({"token_use": "id"}),
        _token(key=_OTHER),
        _token(drop=("client_id",)),
        _token(drop=("token_use",)),
        _token(drop=("exp",)),
        _token(drop=("sub",)),
        "not.a.jwt",
        "",
    ],
)
def test_cognito_rejects_bad_tokens(token: str) -> None:
    with pytest.raises(Exception):  # noqa: B017 - any failure means "not signed in"
        _verifier().verify(token)


def test_cognito_rejects_an_unsigned_token() -> None:
    unsigned = jwt.encode({"sub": "x", "iss": POOL.issuer}, key=None, algorithm="none")
    with pytest.raises(Exception):  # noqa: B017
        _verifier().verify(unsigned)


def test_cognito_signing_keys_are_fetched_through_a_cached_jwks_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    created: list[dict[str, Any]] = []

    class FakeClient:
        def __init__(self, url: str, **kw: Any) -> None:
            created.append({"url": url, **kw})

    monkeypatch.setattr(jwt, "PyJWKClient", FakeClient)
    CognitoVerifier(POOL)
    assert created[0]["url"] == POOL.jwks_url
    assert created[0]["cache_keys"] is True and created[0]["cache_jwk_set"] is True


def test_api_end_to_end_with_a_signed_cognito_token(env_factory: Make) -> None:
    from betai.api.config import make_test_config

    cfg = make_test_config(stage="dev", auth_mode="cognito", cognito=POOL)
    env = env_factory(config=cfg, verifier=_verifier())
    assert env.client.get("/v1/me").status_code == 401
    good = env.client.get("/v1/me", headers={"authorization": f"Bearer {_token()}"})
    assert good.status_code == 200 and good.json()["displayName"] == "casey"
    expired = _token({"exp": int(time.time()) - 3600})
    assert env.client.get("/v1/me", headers={"authorization": f"Bearer {expired}"}).status_code == 401
    # The settings of one user are created for that user only.
    assert env.client.get("/v1/settings", headers={"authorization": f"Bearer {_token()}"}).status_code == 200
    other = _token({"sub": "user-sub-2", "username": "dana"})
    assert (
        env.client.get("/v1/me", headers={"authorization": f"Bearer {other}"}).json()["displayName"] == "dana"
    )


# ---------------------------------------------------------------------------
# Lambda handler and packaging
# ---------------------------------------------------------------------------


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


def test_an_http_event_can_never_trigger_an_operation() -> None:
    import betai.api.lambda_handler as lh

    called: list[str] = []
    original = lh._operation
    lh._operation = lambda a: called.append(a) or {}  # type: ignore[assignment]
    try:
        event = {"betaiAction": "migrate", "requestContext": {"http": {}}}
        with pytest.raises(Exception):  # noqa: B017 - not a valid API Gateway event, but never an action
            lh.handler(event, None)
    finally:
        lh._operation = original
    assert called == []


def test_the_openapi_file_is_current_and_deterministic() -> None:
    script = BACKEND / "scripts" / "export_openapi.py"
    first = subprocess.run(
        [sys.executable, str(script), "--check"], capture_output=True, text=True, timeout=120
    )
    assert first.returncode == 0, first.stderr
    doc = json.loads((BACKEND / "openapi.json").read_text(encoding="utf-8"))
    assert doc["info"]["version"] == "0.1.0"
    assert len(doc["paths"]) == 33  # 22 for people (3 AI analyst paths), 11 admin paths (AI limits)
    assert all(p.startswith("/v1/") for p in doc["paths"])
    assert "\r" not in (BACKEND / "openapi.json").read_text(encoding="utf-8")
    assert "422" not in json.dumps(doc["paths"])


def test_the_lambda_package_has_the_handler_the_migrations_and_no_dev_files(tmp_path: Path) -> None:
    out = tmp_path / "api.zip"
    run = subprocess.run(
        [sys.executable, str(BACKEND / "scripts" / "build_lambda.py"), "--skip-install", "--out", str(out)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert run.returncode == 0, run.stderr + run.stdout
    names = zipfile.ZipFile(out).namelist()
    assert "betai/api/lambda_handler.py" in names
    assert "migrations/env.py" in names and any(n.startswith("migrations/versions/") for n in names)
    assert not [n for n in names if "__pycache__" in n or n.endswith(".pyc") or "/tests/" in n]
    assert "betai/execution/lambda_handler.py" in names
    # Same input, same bytes.
    again = tmp_path / "again.zip"
    subprocess.run(
        [sys.executable, str(BACKEND / "scripts" / "build_lambda.py"), "--skip-install", "--out", str(again)],
        check=True,
        capture_output=True,
        timeout=120,
    )
    assert out.read_bytes() == again.read_bytes()


def test_the_packaged_migrations_directory_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    from betai.db import migrate

    monkeypatch.setattr(migrate, "_CHECKOUT_ALEMBIC_DIR", Path("/nowhere"))
    assert migrate.alembic_dir() == migrate._PACKAGED_ALEMBIC_DIR
    monkeypatch.setenv("BETAI_ALEMBIC_DIR", "/custom")
    assert migrate.alembic_dir() == Path("/custom")
