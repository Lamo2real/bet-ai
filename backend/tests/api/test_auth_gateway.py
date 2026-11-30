"""AUTH_MODE=cognito-gateway: identity comes only from the claims API Gateway verified."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient
from mangum import Mangum

from apihelpers import ApiEnv
from betai.api.app import create_app
from betai.api.auth import GatewayClaimsVerifier
from betai.api.config import CognitoConfig, ConfigError, load_config, make_test_config

Make = Callable[..., ApiEnv]
POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
CFG = make_test_config(stage="dev", auth_mode="cognito-gateway", cognito=POOL)


def _claims(over: dict[str, Any] | None = None, drop: tuple[str, ...] = ()) -> dict[str, str]:
    # API Gateway passes every claim value as a string.
    c = {
        "sub": "user-sub-1",
        "iss": POOL.issuer,
        "client_id": POOL.client_id,
        "token_use": "access",
        "username": "casey",
        "exp": str(int(time.time()) + 600),
    }
    c.update({k: str(v) for k, v in (over or {}).items()})
    for k in drop:
        c.pop(k, None)
    return c


def _event(
    claims: dict[str, str] | None, headers: dict[str, str] | None = None, path: str = "/v1/me"
) -> dict[str, Any]:
    rc: dict[str, Any] = {
        "http": {"method": "GET", "path": path, "sourceIp": "203.0.113.9", "protocol": "HTTP/1.1"},
        "stage": "$default",
    }
    if claims is not None:
        rc["authorizer"] = {"jwt": {"claims": claims, "scopes": None}}
    return {
        "version": "2.0",
        "routeKey": f"GET {path}",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"host": "api.example.com", **(headers or {})},
        "requestContext": rc,
        "isBase64Encoded": False,
    }


def _call(env: ApiEnv, event: dict[str, Any]) -> tuple[int, Any]:
    app = create_app(CFG, session_factory=lambda: env.factory)
    res = Mangum(app, lifespan="off")(event, None)
    return res["statusCode"], json.loads(res["body"])


def test_valid_gateway_claims_sign_the_user_in(env_factory: Make) -> None:
    env = env_factory()
    status, body = _call(env, _event(_claims()))
    assert status == 200 and body["displayName"] == "casey"
    assert body["authMode"] == "cognito"


def test_a_forged_header_without_gateway_claims_is_401(env_factory: Make) -> None:
    env = env_factory()
    forged = jwt.encode(_claims(), "secret-secret-secret-secret-1234", algorithm="HS256")
    headers = {
        "authorization": f"Bearer {forged}",
        "x-user-id": "user-sub-1",
        "x-amzn-oidc-identity": "user-sub-1",
        "x-forwarded-user": "casey",
    }
    status, body = _call(env, _event(None, headers))
    assert status == 401 and body["error"]["code"] == "UNAUTHORIZED"
    # Also with an authorizer block that has no claims.
    event = _event(None, headers)
    event["requestContext"]["authorizer"] = {"jwt": {}}
    assert _call(env, event)[0] == 401


def test_headers_cannot_override_or_replace_gateway_claims(env_factory: Make) -> None:
    env = env_factory()
    status, body = _call(env, _event(_claims(), {"authorization": "Bearer x", "x-user-id": "someone-else"}))
    assert status == 200 and body["displayName"] == "casey"
    # And the other way round: bad claims plus a "good looking" header stay 401.
    status, _ = _call(env, _event(_claims({"client_id": "other"}), {"authorization": "Bearer ok"}))
    assert status == 401


def test_a_request_without_the_gateway_event_is_401(env_factory: Make) -> None:
    env = env_factory()
    # A plain ASGI client (no Lambda event in the scope) can never sign in.
    app = create_app(CFG, session_factory=lambda: env.factory)
    with TestClient(app) as client:
        res = client.get("/v1/me", headers={"authorization": "Bearer anything", "x-user-id": "u"})
    assert res.status_code == 401
    assert res.json()["error"]["message"] == "Please sign in first."


@pytest.mark.parametrize(
    ("over", "drop"),
    [
        ({"iss": "https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_OtherPool"}, ()),
        ({"client_id": "another-client"}, ()),
        ({"token_use": "id"}, ()),
        ({"exp": int(time.time()) - 5}, ()),
        ({"exp": "soon"}, ()),
        ({}, ("sub",)),
        ({"sub": ""}, ()),
        ({}, ("iss",)),
        ({}, ("client_id",)),
        ({}, ("token_use",)),
        ({}, ("exp",)),
    ],
)
def test_claims_for_another_pool_client_or_expired_are_401(
    env_factory: Make, over: dict[str, Any], drop: tuple[str, ...]
) -> None:
    env = env_factory()
    status, body = _call(env, _event(_claims(over, drop)))
    assert status == 401 and body["error"]["code"] == "UNAUTHORIZED"


def test_health_stays_public(env_factory: Make) -> None:
    env = env_factory()
    assert _call(env, _event(None, path="/v1/health"))[0] == 200


def test_verifier_unit_accepts_numeric_exp_and_rejects_malformed_events() -> None:
    v = GatewayClaimsVerifier(POOL, clock=lambda: 100.0)
    ok = {"requestContext": {"authorizer": {"jwt": {"claims": {**_claims(), "exp": 200}}}}}
    assert v.verify_event(ok).sub == "user-sub-1"
    bad_events: list[Any] = [None, {}, {"requestContext": None}]
    bad_events.append({"requestContext": {"authorizer": {"jwt": {"claims": "x"}}}})
    for bad in bad_events:
        with pytest.raises(jwt.InvalidTokenError):
            v.verify_event(bad)


def test_the_jwks_is_never_fetched_in_gateway_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_a: Any, **_k: Any) -> None:
        raise AssertionError("JWKS client must not be created in cognito-gateway mode")

    monkeypatch.setattr(jwt, "PyJWKClient", boom)
    create_app(CFG, session_factory=lambda: None)  # type: ignore[arg-type, return-value]


# ---- config ----

GOOD_ENV = {
    "AUTH_MODE": "cognito-gateway",
    "STAGE": "dev",
    "COGNITO_USER_POOL_ID": "eu-north-1_example",
    "COGNITO_CLIENT_ID": "exampleclient",
}


def test_config_accepts_gateway_mode_with_ids() -> None:
    c = load_config(GOOD_ENV)
    assert c.auth_mode == "cognito-gateway"
    assert c.cognito == CognitoConfig("eu-north-1_example", "exampleclient")
    assert c.cognito.region == "eu-north-1"


@pytest.mark.parametrize("missing", ["COGNITO_USER_POOL_ID", "COGNITO_CLIENT_ID"])
def test_config_refuses_gateway_mode_without_ids(missing: str) -> None:
    env = {k: v for k, v in GOOD_ENV.items() if k != missing}
    with pytest.raises(ConfigError, match="cognito-gateway needs both"):
        load_config(env)


@pytest.mark.parametrize("pool", ["nopool", "_x"])
def test_config_refuses_a_pool_id_without_a_region(pool: str) -> None:
    with pytest.raises(ConfigError, match="COGNITO_USER_POOL_ID"):
        load_config({**GOOD_ENV, "COGNITO_USER_POOL_ID": pool})


def test_dev_mode_and_a_missing_mode_are_still_refused_outside_local() -> None:
    for env in ({}, {"STAGE": "dev"}, {"STAGE": "prod", "AUTH_MODE": "dev"}):
        with pytest.raises(ConfigError, match="AUTH_MODE=dev"):
            load_config(env)
    assert load_config({"STAGE": "local", "AUTH_MODE": "dev"}).auth_mode == "dev"
