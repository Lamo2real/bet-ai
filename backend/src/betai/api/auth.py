"""Authentication.

* ``dev``: one local user ("local-user", shown as "You"), no password. Local only: the config
  refuses ``AUTH_MODE=dev`` unless ``STAGE=local``.
* ``cognito``: every request needs ``Authorization: Bearer <access token>``. The token is
  verified against the user pool's JWKS (signature RS256, expiry, issuer, token use "access",
  client id). The token ``sub`` is mapped to a user row.

The health route (``GET /v1/health``) is public; everything else needs a user.
"""

from __future__ import annotations

import logging
import re
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

import jwt
from fastapi import Depends, Request
from sqlalchemy.orm import Session

from betai.api.config import AppConfig, CognitoConfig
from betai.api.deps import AppContext, get_ctx, get_session
from betai.api.errors import ApiHttpError
from betai.services.basics import LOCAL_USER, AppUser, ensure_user
from betai.util import new_id

log = logging.getLogger("betai.api.auth")

_BEARER = re.compile(r"^Bearer\s+(\S+)$", re.IGNORECASE)


@dataclass(frozen=True)
class TokenClaims:
    sub: str
    username: str | None = None
    email: str | None = None


class TokenVerifier(Protocol):
    def verify(self, token: str) -> TokenClaims:
        """Return the claims of a valid token. Raise any exception for an invalid one."""
        ...


class CognitoVerifier:
    """Verifies Cognito ACCESS tokens. Signing keys are fetched from the JWKS URL and cached."""

    def __init__(
        self,
        cfg: CognitoConfig,
        *,
        key_resolver: Callable[[str], Any] | None = None,
        leeway_seconds: int = 30,
    ) -> None:
        self.cfg = cfg
        self.leeway = leeway_seconds
        if key_resolver is None:
            client = jwt.PyJWKClient(
                cfg.jwks_url, cache_keys=True, cache_jwk_set=True, lifespan=3600, timeout=5
            )

            def resolve(token: str) -> Any:
                return client.get_signing_key_from_jwt(token).key

            key_resolver = resolve
        self._resolve = key_resolver

    def verify(self, token: str) -> TokenClaims:
        key = self._resolve(token)
        claims: dict[str, Any] = jwt.decode(
            token,
            key=key,
            algorithms=["RS256"],
            issuer=self.cfg.issuer,
            leeway=self.leeway,
            options={"require": ["exp", "iss", "sub", "token_use", "client_id"], "verify_aud": False},
        )
        if claims.get("token_use") != "access":
            raise jwt.InvalidTokenError("not an access token")
        if claims.get("client_id") != self.cfg.client_id:
            raise jwt.InvalidTokenError("wrong client")
        username = claims.get("username")
        return TokenClaims(sub=str(claims["sub"]), username=username if isinstance(username, str) else None)


class UserResolver:
    """Maps a request to a user row (created on first sign-in) with a small in-process cache."""

    def __init__(self, config: AppConfig, verifier: TokenVerifier | None) -> None:
        if config.auth_mode == "cognito" and verifier is None:
            raise RuntimeError("Cognito sign-in is selected but not configured.")
        self.config = config
        self.verifier = verifier
        self._cache: dict[str, AppUser] = {}
        self._lock = threading.Lock()

    def resolve(self, request: Request, session: Session) -> AppUser:
        if self.config.auth_mode == "dev":
            return self._cached(
                LOCAL_USER.id,
                lambda: ensure_user(
                    session,
                    user_id=LOCAL_USER.id,
                    auth_subject=LOCAL_USER.id,
                    display_name=LOCAL_USER.display_name,
                ),
            )
        header = request.headers.get("authorization")
        match = _BEARER.match(header) if header else None
        if match is None:
            raise unauthorized("Please sign in first.")
        assert self.verifier is not None
        try:
            claims = self.verifier.verify(match.group(1))
        except Exception:
            # The reason (expired, wrong issuer, bad signature) is not sent to the client.
            log.info("sign-in token rejected")
            raise unauthorized("Your sign-in has expired or is not valid. Please sign in again.") from None
        return self._cached(
            claims.sub,
            lambda: ensure_user(
                session,
                user_id=new_id(),
                auth_subject=claims.sub,
                display_name=claims.username or "You",
                email=claims.email,
            ),
        )

    def _cached(self, key: str, make: Callable[[], AppUser]) -> AppUser:
        with self._lock:
            hit = self._cache.get(key)
        if hit is not None:
            return hit
        user = make()
        with self._lock:
            self._cache[key] = user
        return user


def unauthorized(message: str) -> ApiHttpError:
    return ApiHttpError(401, "UNAUTHORIZED", message)


def require_user(
    request: Request,
    ctx: AppContext = Depends(get_ctx),
    session: Session = Depends(get_session),
) -> AppUser:
    """Dependency for every route except the public health check."""
    return ctx.users.resolve(request, session)
