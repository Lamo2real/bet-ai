"""Authentication.

* ``dev``: one local user ("local-user", shown as "You"), no password. Local only: the config
  refuses ``AUTH_MODE=dev`` unless ``STAGE=local``.
* ``cognito``: every request needs ``Authorization: Bearer <access token>``. The token is
  verified against the user pool's JWKS (signature RS256, expiry, issuer, token use "access",
  client id). The token ``sub`` is mapped to a user row.

* ``cognito-gateway``: used on AWS. API Gateway's JWT authorizer has already verified the token
  (signature, issuer, audience, expiry), so the Lambda reads the verified claims from the gateway
  event (``request.scope["aws.event"]``) and never fetches the JWKS (the Lambda has no internet
  route). The claims are re-checked (issuer, access token, client id, expiry) so a misconfigured
  authorizer fails closed. The ``Authorization`` header and any ``X-`` header are never used for
  identity. See docs/DECISIONS/0016-gateway-verified-claims.md.

The health route (``GET /v1/health``) is public; everything else needs a user.
"""

from __future__ import annotations

import datetime as dt
import logging
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any, Protocol

import jwt
from fastapi import Depends, Request
from sqlalchemy import update
from sqlalchemy.orm import Session

from betai.api.config import AppConfig, CognitoConfig
from betai.api.deps import AppContext, get_ctx, get_session
from betai.api.errors import ApiHttpError
from betai.db import models as m
from betai.services.basics import LOCAL_USER, AppUser, ensure_user
from betai.util import new_id

log = logging.getLogger("betai.api.auth")

_BEARER = re.compile(r"^Bearer\s+(\S+)$", re.IGNORECASE)


#: The Cognito group whose members are administrators. It holds one person (docs/MULTITENANCY.md).
ADMIN_GROUP = "admin"

#: How long a user row (status, name) is trusted before it is read again. A disabled user is locked
#: out within this many seconds on every running copy of the API.
USER_CACHE_SECONDS = 15.0

#: The last-seen time and the role mirror are written at most this often per user.
TOUCH_EVERY = dt.timedelta(minutes=5)


@dataclass(frozen=True)
class TokenClaims:
    sub: str
    username: str | None = None
    email: str | None = None
    groups: tuple[str, ...] = ()


def parse_groups(raw: Any) -> tuple[str, ...]:
    """``cognito:groups`` as a list (a verified token) or as text such as ``[admin users]`` (API Gateway)."""
    if isinstance(raw, list):
        return tuple(str(g) for g in raw)
    if isinstance(raw, str):
        return tuple(g for g in re.split(r"[\s,\[\]]+", raw) if g)
    return ()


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
        return TokenClaims(
            sub=str(claims["sub"]),
            username=username if isinstance(username, str) else None,
            groups=parse_groups(claims.get("cognito:groups")),
        )


class GatewayClaimsVerifier:
    """Checks the claims API Gateway passes in ``requestContext.authorizer.jwt.claims``.

    The signature was verified by the gateway. This re-checks the claims that tell an access token
    of OUR app client from anything else (defence in depth). Raises on any problem.
    """

    def __init__(self, cfg: CognitoConfig, *, clock: Callable[[], float] = time.time) -> None:
        self.cfg = cfg
        self._clock = clock

    def verify_event(self, event: Any) -> TokenClaims:
        try:
            claims = event["requestContext"]["authorizer"]["jwt"]["claims"]
        except (KeyError, TypeError):
            raise jwt.InvalidTokenError("no gateway claims") from None
        if not isinstance(claims, dict):
            raise jwt.InvalidTokenError("no gateway claims")
        sub = claims.get("sub")
        if not isinstance(sub, str) or not sub:
            raise jwt.InvalidTokenError("no sub")
        if claims.get("iss") != self.cfg.issuer:
            raise jwt.InvalidTokenError("wrong issuer")
        if claims.get("token_use") != "access":
            raise jwt.InvalidTokenError("not an access token")
        if claims.get("client_id") != self.cfg.client_id:
            raise jwt.InvalidTokenError("wrong client")
        try:
            exp = float(claims["exp"])  # the gateway passes numbers as strings
        except (KeyError, TypeError, ValueError):
            raise jwt.InvalidTokenError("no expiry") from None
        if exp <= self._clock():
            raise jwt.InvalidTokenError("expired")
        username = claims.get("username")
        return TokenClaims(
            sub=sub,
            username=username if isinstance(username, str) else None,
            groups=parse_groups(claims.get("cognito:groups")),
        )


class UserResolver:
    """Maps a request to a user row (created on first sign-in) with a small in-process cache."""

    def __init__(
        self,
        config: AppConfig,
        verifier: TokenVerifier | None,
        *,
        clock: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if config.auth_mode == "cognito" and verifier is None:
            raise RuntimeError("Cognito sign-in is selected but not configured.")
        self.config = config
        self.verifier = verifier
        self.gateway: GatewayClaimsVerifier | None = None
        if config.auth_mode == "cognito-gateway":
            if config.cognito is None:
                raise RuntimeError("Cognito sign-in is selected but not configured.")
            self.gateway = GatewayClaimsVerifier(config.cognito)
        self._clock = clock
        self._monotonic = monotonic
        self._cache: dict[str, tuple[float, AppUser]] = {}
        self._lock = threading.Lock()

    def resolve(self, request: Request, session: Session) -> AppUser:
        if self.config.auth_mode == "dev":
            stored = self._cached(LOCAL_USER.id, lambda: self._load_local(session))
            return self._allowed(replace(stored, role="ADMIN"))
        if self.gateway is not None:
            # Identity comes ONLY from the gateway event. No header is read here.
            try:
                claims = self.gateway.verify_event(request.scope.get("aws.event"))
            except Exception:
                log.info("gateway claims missing or rejected")
                raise unauthorized("Please sign in first.") from None
            return self._for_claims(claims, session)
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
        return self._for_claims(claims, session)

    def _for_claims(self, claims: TokenClaims, session: Session) -> AppUser:
        user = self._cached(
            claims.sub,
            lambda: self._load(claims, session),
        )
        # Admin rights come from the token on every request, never from the cached row.
        role = "ADMIN" if ADMIN_GROUP in claims.groups else "USER"
        return self._allowed(replace(user, role=role))

    def _load_local(self, session: Session) -> AppUser:
        user = ensure_user(
            session,
            user_id=LOCAL_USER.id,
            auth_subject=LOCAL_USER.id,
            display_name=LOCAL_USER.display_name,
        )
        self._touch(session, user.id, "ADMIN")
        return user

    def _load(self, claims: TokenClaims, session: Session) -> AppUser:
        user = ensure_user(
            session,
            user_id=new_id(),
            auth_subject=claims.sub,
            display_name=claims.username or "You",
            email=claims.email,
        )
        role = "ADMIN" if ADMIN_GROUP in claims.groups else "USER"
        self._touch(session, user.id, role)
        return user

    def _touch(self, session: Session, user_id: str, role: str) -> None:
        """Records the last sign-in and mirrors the role, at most once per TOUCH_EVERY per user."""
        now = self._clock()
        session.execute(
            update(m.User)
            .where(m.User.id == user_id)
            .where(
                (m.User.last_seen_at.is_(None))
                | (m.User.last_seen_at < now - TOUCH_EVERY)
                | (m.User.role != role)
            )
            .values(last_seen_at=now, role=role)
        )
        session.commit()

    @staticmethod
    def _allowed(user: AppUser) -> AppUser:
        if user.status != "ACTIVE":
            raise ApiHttpError(
                403,
                "ACCOUNT_DISABLED",
                "This account has been turned off. Ask the administrator if you think this is a mistake.",
            )
        return user

    def _cached(self, key: str, make: Callable[[], AppUser]) -> AppUser:
        now = self._monotonic()
        with self._lock:
            hit = self._cache.get(key)
        if hit is not None and now - hit[0] < USER_CACHE_SECONDS:
            return hit[1]
        user = make()
        with self._lock:
            self._cache[key] = (now, user)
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


def require_admin(user: AppUser = Depends(require_user)) -> AppUser:
    """Dependency for the admin routes: only a member of the Cognito group ``admin`` passes."""
    if user.role != "ADMIN":
        raise ApiHttpError(403, "FORBIDDEN", "Only the administrator can do this.")
    return user
