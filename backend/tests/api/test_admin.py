"""Multitenancy and the administrator: who may use /v1/admin, and what the administrator cannot do."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

import pytest
from mangum import Mangum
from sqlalchemy import select

from apihelpers import ApiEnv
from betai.api.app import create_app
from betai.api.auth import parse_groups
from betai.api.config import CognitoConfig, make_test_config
from betai.api.errors import ApiHttpError
from betai.db import models as m

Make = Callable[..., ApiEnv]
POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
CFG = make_test_config(stage="dev", auth_mode="cognito-gateway", cognito=POOL)


def _claims(sub: str, name: str, groups: str | None = None) -> dict[str, str]:
    c = {
        "sub": sub,
        "iss": POOL.issuer,
        "client_id": POOL.client_id,
        "token_use": "access",
        "username": name,
        "exp": str(int(time.time()) + 600),
    }
    if groups is not None:
        c["cognito:groups"] = groups
    return c


ADMIN = _claims("admin-sub", "boss", "[admin]")
ALICE = _claims("alice-sub", "alice")
BOB = _claims("bob-sub", "bob")


def _call(env: ApiEnv, claims: dict[str, str], method: str, path: str, body: Any = None) -> tuple[int, Any]:
    event = {
        "version": "2.0",
        "routeKey": f"{method} {path}",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"host": "api.example.com", "content-type": "application/json"},
        "requestContext": {
            "http": {"method": method, "path": path, "sourceIp": "203.0.113.9", "protocol": "HTTP/1.1"},
            "stage": "$default",
            "authorizer": {"jwt": {"claims": claims, "scopes": None}},
        },
        "body": json.dumps(body) if body is not None else None,
        "isBase64Encoded": False,
    }
    app = create_app(CFG, session_factory=lambda: env.factory)
    res = Mangum(app, lifespan="off")(event, None)
    raw = res["body"]
    return res["statusCode"], (json.loads(raw) if raw else None)


def _ids(env: ApiEnv) -> dict[str, str]:
    """Everyone signs in once so they have a user row. Returns sub to user id."""
    out = {}
    for claims in (ADMIN, ALICE, BOB):
        status, me = _call(env, claims, "GET", "/v1/me")
        assert status == 200
        out[claims["sub"]] = me["id"]
    return out


def test_groups_are_read_from_a_list_or_from_gateway_text() -> None:
    assert parse_groups(["admin", "users"]) == ("admin", "users")
    assert parse_groups("[admin users]") == ("admin", "users")
    assert parse_groups("admin") == ("admin",)
    assert parse_groups(None) == ()


def test_only_the_admin_group_reaches_the_admin_routes(env_factory: Make) -> None:
    env = env_factory()
    _ids(env)
    assert _call(env, ALICE, "GET", "/v1/admin/users")[0] == 403
    # A group with a similar name is not the admin group.
    assert _call(env, _claims("alice-sub", "alice", "[administrators]"), "GET", "/v1/admin/users")[0] == 403
    status, body = _call(env, ADMIN, "GET", "/v1/admin/users")
    assert status == 200
    assert {u["displayName"] for u in body["users"]} >= {"boss", "alice", "bob"}


def test_me_says_who_is_the_admin(env_factory: Make) -> None:
    env = env_factory()
    assert _call(env, ADMIN, "GET", "/v1/me")[1]["role"] == "ADMIN"
    assert _call(env, ALICE, "GET", "/v1/me")[1]["role"] == "USER"


def test_each_person_only_sees_their_own_data(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    path = f"/v1/admin/users/{ids['alice-sub']}/settings"
    status, _ = _call(env, ADMIN, "PATCH", path, {"appearance": {"textScale": 130}})
    assert status == 200
    assert _call(env, ALICE, "GET", "/v1/settings")[1]["appearance"]["textScale"] == 130
    assert _call(env, BOB, "GET", "/v1/settings")[1]["appearance"]["textScale"] != 130


def test_the_admin_can_only_change_how_the_app_looks(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    path = f"/v1/admin/users/{ids['alice-sub']}/settings"
    for patch in (
        {"money": {"globalStop": False}},
        {"picks": {"maxOddsMovement": "0.9"}},
        {"alerts": {"channels": {"email": {"address": "elsewhere@example.test"}}}},
    ):
        status, body = _call(env, ADMIN, "PATCH", path, patch)
        assert status == 403 and body["error"]["code"] == "OWNER_ONLY", patch


def test_the_admin_can_switch_stop_betting_on_but_not_off(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    status, settings = _call(env, ADMIN, "POST", f"/v1/admin/users/{ids['alice-sub']}/stop")
    assert status == 200 and settings["money"]["globalStop"] is True
    assert _call(env, ALICE, "GET", "/v1/settings")[1]["money"]["globalStop"] is True
    # The trail says the administrator did it, not the person, and the person is told so.
    with env.session() as s:
        actors = s.scalars(
            select(m.AuditEvent.actor).where(
                m.AuditEvent.user_id == ids["alice-sub"], m.AuditEvent.action == "GLOBAL_STOP_ON"
            )
        ).all()
    assert actors == [f"admin:{ids['admin-sub']}"]
    notes = _call(env, ALICE, "GET", "/v1/notifications")[1]["notifications"]
    assert any("The administrator switched on STOP BETTING" in n["body"] for n in notes)


def test_turning_a_person_off_locks_them_out_and_back_on_lets_them_in(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    alice = ids["alice-sub"]
    status, user = _call(env, ADMIN, "POST", f"/v1/admin/users/{alice}/status", {"status": "DISABLED"})
    assert status == 200 and user["status"] == "DISABLED"
    status, body = _call(env, ALICE, "GET", "/v1/me")
    assert status == 403 and body["error"]["code"] == "ACCOUNT_DISABLED"
    assert _call(env, BOB, "GET", "/v1/me")[0] == 200
    assert _call(env, ADMIN, "POST", f"/v1/admin/users/{alice}/status", {"status": "ACTIVE"})[0] == 200
    assert _call(env, ALICE, "GET", "/v1/me")[0] == 200


def test_the_admin_cannot_turn_off_or_remove_themselves(env_factory: Make) -> None:
    env = env_factory()
    me = _ids(env)["admin-sub"]
    status, body = _call(env, ADMIN, "POST", f"/v1/admin/users/{me}/status", {"status": "DISABLED"})
    assert status == 409 and body["error"]["code"] == "CANNOT_CHANGE_SELF"
    assert _call(env, ADMIN, "DELETE", f"/v1/admin/users/{me}")[0] == 409


def test_removing_a_person_clears_their_personal_data_and_closes_the_account(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    bob = ids["bob-sub"]
    status, user = _call(env, ADMIN, "DELETE", f"/v1/admin/users/{bob}")
    assert (
        status == 200
        and user["status"] == "REMOVED"
        and user["displayName"] == "Removed user"
        and user["email"] is None
    )
    status, body = _call(env, BOB, "GET", "/v1/me")
    assert status == 403 and body["error"]["code"] == "ACCOUNT_DISABLED"
    # Their money records are kept: an audit event for the removal exists.
    with env.session() as s:
        actions = s.scalars(select(m.AuditEvent.action).where(m.AuditEvent.user_id == bob)).all()
        stored = s.get(m.UserSettings, bob)
    assert "ADMIN_USER_REMOVED" in actions
    # The settings stay, with STOP BETTING on: a queued bet must never see fresh defaults.
    assert stored is not None and stored.settings["money"]["globalStop"] is True


def test_the_admin_can_read_a_persons_data(env_factory: Make) -> None:
    env = env_factory()
    ids = _ids(env)
    alice = ids["alice-sub"]
    for part, key in (
        ("accounts", "accounts"),
        ("bets", "bets"),
        ("picks", "recommendations"),
        ("notifications", "notifications"),
    ):
        status, body = _call(env, ADMIN, "GET", f"/v1/admin/users/{alice}/{part}")
        assert status == 200 and key in body
    assert _call(env, ADMIN, "GET", "/v1/admin/users/nobody/bets")[0] == 404
    assert _call(env, ALICE, "GET", f"/v1/admin/users/{alice}/bets")[0] == 403


def test_a_turned_off_person_is_let_in_until_the_cache_expires_and_refused_after() -> None:
    """One running copy of the API trusts a user row for USER_CACHE_SECONDS, then reads it again."""
    from betai.api.auth import USER_CACHE_SECONDS, TokenClaims, UserResolver
    from betai.services.basics import AppUser

    clock = [1000.0]
    resolver = UserResolver(CFG, None, monotonic=lambda: clock[0])
    row = {"status": "ACTIVE"}
    resolver._load = lambda claims, session: AppUser(  # type: ignore[method-assign]
        id="u1", display_name="a", email=None, status=row["status"]
    )
    claims = TokenClaims(sub="s1")
    assert resolver._for_claims(claims, None).id == "u1"  # type: ignore[arg-type]
    row["status"] = "DISABLED"
    clock[0] += USER_CACHE_SECONDS - 1
    assert resolver._for_claims(claims, None).status == "ACTIVE"  # type: ignore[arg-type]
    clock[0] += 2
    with pytest.raises(ApiHttpError) as refused:
        resolver._for_claims(claims, None)  # type: ignore[arg-type]
    assert refused.value.status_code == 403 and refused.value.code == "ACCOUNT_DISABLED"
