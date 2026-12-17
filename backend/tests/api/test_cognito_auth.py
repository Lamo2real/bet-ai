"""Cognito sign-in: real RS256 signatures against a locally generated key, never the network."""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from apihelpers import ApiEnv
from betai.api.auth import CognitoVerifier
from betai.api.config import CognitoConfig

Make = Callable[..., ApiEnv]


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
