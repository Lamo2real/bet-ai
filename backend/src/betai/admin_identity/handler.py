"""Lambda behind ``/v1/admin/identity/...``: who may sign in.

The dashboard API runs in a private network with no route to Cognito, so the few calls that create,
turn off and delete sign-ins live in this small function, which runs outside the network and has no
database access. API Gateway has already verified the token. This function checks again that the
caller is a member of the Cognito group ``admin`` (same rules as the API) and refuses everything
else, so a mistake in the route setup fails closed.

Rules, all enforced here and tested:

* A new sign-in needs an email and a name. The email is folded to lower case and a duplicate is refused.

* Only the ``admin`` group may call. Nobody else, including a valid token of another group.
* Nobody can be added to a group. The ``admin`` group is managed in Terraform and holds one person.
* The administrator's own sign-in, and any other member of the ``admin`` group, can never be
  turned off or deleted from here.
* Self sign-up stays off in the user pool; this is the only way a new person gets a sign-in.
"""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Callable
from typing import Any

from betai.admin_identity.validate import SUB, InvalidInput, clean_email, clean_name
from betai.api.auth import ADMIN_GROUP, GatewayClaimsVerifier
from betai.api.config import CognitoConfig

log = logging.getLogger("betai.admin_identity")

PREFIX = "/v1/admin/identity/users"
#: Cognito returns up to 60 users per call. Ten pages is far more than a private app will ever hold.
PAGE = 60
MAX_PAGES = 10


class Refused(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _attr(user: dict[str, Any], name: str) -> str | None:
    for a in user.get("Attributes") or user.get("UserAttributes") or []:
        if a["Name"] == name:
            return str(a["Value"])
    return None


def _view(user: dict[str, Any], admins: set[str]) -> dict[str, Any]:
    sub = _attr(user, "sub") or ""
    created = user.get("UserCreateDate")
    return {
        "sub": sub,
        "email": _attr(user, "email"),
        "name": _attr(user, "name"),
        "enabled": bool(user.get("Enabled", True)),
        "status": user.get("UserStatus"),
        "createdAtUtc": created.isoformat() if hasattr(created, "isoformat") else None,
        "isAdmin": sub in admins,
    }


class Identity:
    """The few Cognito calls, with the safety rules around them."""

    def __init__(self, client: Any, pool_id: str) -> None:
        self.c = client
        self.pool = pool_id

    def _admin_subs(self) -> set[str]:
        out: set[str] = set()
        token: str | None = None
        for _ in range(MAX_PAGES):
            kwargs: dict[str, Any] = {"UserPoolId": self.pool, "GroupName": ADMIN_GROUP, "Limit": PAGE}
            if token:
                kwargs["NextToken"] = token
            page = self.c.list_users_in_group(**kwargs)
            out.update(s for u in page.get("Users", []) if (s := _attr(u, "sub")))
            token = page.get("NextToken")
            if not token:
                break
        return out

    def list_users(self) -> list[dict[str, Any]]:
        admins = self._admin_subs()
        users: list[dict[str, Any]] = []
        token: str | None = None
        for _ in range(MAX_PAGES):
            kwargs: dict[str, Any] = {"UserPoolId": self.pool, "Limit": PAGE}
            if token:
                kwargs["PaginationToken"] = token
            page = self.c.list_users(**kwargs)
            users.extend(_view(u, admins) for u in page.get("Users", []))
            token = page.get("PaginationToken")
            if not token:
                break
        return users

    def create_user(self, email: str, name: str) -> dict[str, Any]:
        """Add a sign-in. Case is folded first, so the same address twice is always a duplicate."""
        try:
            email, name = clean_email(email), clean_name(name)
        except InvalidInput as e:
            raise Refused(400, "VALIDATION_ERROR", str(e)) from None
        try:
            res = self.c.admin_create_user(
                UserPoolId=self.pool,
                Username=email,
                UserAttributes=[
                    {"Name": "email", "Value": email},
                    {"Name": "email_verified", "Value": "true"},
                    {"Name": "name", "Value": name},
                ],
                DesiredDeliveryMediums=["EMAIL"],
            )
        except self.c.exceptions.UsernameExistsException:
            raise Refused(409, "ALREADY_EXISTS", "Someone with this email already has a sign-in.") from None
        return _view(res["User"], set())

    def _guard(self, caller_sub: str, sub: str) -> None:
        if not SUB.match(sub):
            raise Refused(400, "VALIDATION_ERROR", "That is not a valid user id.")
        if sub == caller_sub or sub in self._admin_subs():
            raise Refused(
                409, "CANNOT_CHANGE_ADMIN", "The administrator's own sign-in cannot be changed here."
            )

    def rename_user(self, caller_sub: str, sub: str, name: str) -> dict[str, Any]:
        """Change the name. The same name again is fine (so a retry after a half finished rename works)."""
        self._guard(caller_sub, sub)
        try:
            name = clean_name(name)
        except InvalidInput as e:
            raise Refused(400, "VALIDATION_ERROR", str(e)) from None
        self._existing(
            self.c.admin_update_user_attributes,
            UserPoolId=self.pool,
            Username=sub,
            UserAttributes=[{"Name": "name", "Value": name}],
        )
        return {"sub": sub, "name": name}

    def set_enabled(self, caller_sub: str, sub: str, enabled: bool) -> None:
        self._guard(caller_sub, sub)
        call = self.c.admin_enable_user if enabled else self.c.admin_disable_user
        self._existing(call, UserPoolId=self.pool, Username=sub)

    def delete_user(self, caller_sub: str, sub: str) -> None:
        self._guard(caller_sub, sub)
        self._existing(self.c.admin_delete_user, UserPoolId=self.pool, Username=sub)

    def resend_invite(self, caller_sub: str, sub: str) -> None:
        self._guard(caller_sub, sub)
        user = self._existing(self.c.admin_get_user, UserPoolId=self.pool, Username=sub)
        email = _attr(user, "email")
        if not email or user.get("UserStatus") != "FORCE_CHANGE_PASSWORD":
            raise Refused(409, "ALREADY_SIGNED_IN", "This person already chose a password.")
        self.c.admin_create_user(
            UserPoolId=self.pool, Username=email, MessageAction="RESEND", DesiredDeliveryMediums=["EMAIL"]
        )

    def _existing(self, call: Callable[..., Any], **kwargs: Any) -> Any:
        try:
            return call(**kwargs)
        except self.c.exceptions.UserNotFoundException:
            raise Refused(
                404, "NOT_FOUND", "We could not find that sign-in. It may already be gone."
            ) from None


def _reply(status: int, body: Any) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body),
    }


_EMPTY = {"statusCode": 204, "headers": {"cache-control": "no-store"}, "body": ""}


def _error(e: Refused) -> dict[str, Any]:
    return _reply(e.status, {"error": {"code": e.code, "message": e.message}})


def handle(event: dict[str, Any], identity: Identity, verifier: GatewayClaimsVerifier) -> dict[str, Any]:
    """Pure request handling (the Cognito client is injected, so tests need no AWS)."""
    try:
        claims = verifier.verify_event(event)
    except Exception:
        return _error(Refused(401, "UNAUTHORIZED", "Please sign in first."))
    if ADMIN_GROUP not in claims.groups:
        return _error(Refused(403, "FORBIDDEN", "Only the administrator can do this."))

    http = event.get("requestContext", {}).get("http", {})
    method = str(http.get("method", "")).upper()
    path = str(event.get("rawPath", "")).rstrip("/")
    try:
        if path == PREFIX and method == "GET":
            return _reply(200, {"users": identity.list_users()})
        if path == PREFIX and method == "POST":
            body = json.loads(event.get("body") or "{}")
            if not isinstance(body, dict):
                raise ValueError("body")
            created = identity.create_user(str(body.get("email", "")), str(body.get("name", "")))
            log.info("admin %s invited %s", claims.sub, created["sub"])
            return _reply(201, created)
        if path.startswith(PREFIX + "/"):
            rest = path[len(PREFIX) + 1 :].split("/")
            sub = rest[0]
            action = rest[1] if len(rest) > 1 else None
            if len(rest) == 1 and method == "PATCH":
                body = json.loads(event.get("body") or "{}")
                if not isinstance(body, dict):
                    raise ValueError("body")
                renamed = identity.rename_user(claims.sub, sub, str(body.get("name", "")))
                log.info("admin %s renamed sign-in %s", claims.sub, sub)
                return _reply(200, renamed)
            if len(rest) == 1 and method == "DELETE":
                identity.delete_user(claims.sub, sub)
                log.info("admin %s deleted sign-in %s", claims.sub, sub)
                return _EMPTY
            if len(rest) == 2 and method == "POST" and action in ("enable", "disable"):
                identity.set_enabled(claims.sub, sub, action == "enable")
                log.info("admin %s %sd sign-in %s", claims.sub, action, sub)
                return _EMPTY
            if len(rest) == 2 and method == "POST" and action == "resend":
                identity.resend_invite(claims.sub, sub)
                log.info("admin %s sent the invite again to %s", claims.sub, sub)
                return _EMPTY
        return _error(Refused(404, "NOT_FOUND", "Not found."))
    except Refused as e:
        return _error(e)
    except (ValueError, TypeError):
        return _error(Refused(400, "VALIDATION_ERROR", "The request is not valid. Nothing was changed."))
    except Exception:
        log.exception("identity call failed")
        return _error(Refused(500, "INTERNAL", "Something went wrong on our side."))


_state: dict[str, Any] = {}


def handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    """Lambda entry point. Built once per container."""
    if not _state:
        import boto3

        cfg = CognitoConfig(os.environ["COGNITO_USER_POOL_ID"], os.environ["COGNITO_CLIENT_ID"])
        _state["identity"] = Identity(boto3.client("cognito-idp"), cfg.user_pool_id)
        _state["verifier"] = GatewayClaimsVerifier(cfg)
    return handle(event, _state["identity"], _state["verifier"])
