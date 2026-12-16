"""The identity function: only the admin group, and never the administrator's own sign-in."""

from __future__ import annotations

import json
import time
from typing import Any

import pytest

from betai.admin_identity.handler import PREFIX, Identity, handle
from betai.api.auth import GatewayClaimsVerifier
from betai.api.config import CognitoConfig

POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
ADMIN_SUB = "11111111-aaaa-bbbb-cccc-000000000001"
ALICE_SUB = "22222222-aaaa-bbbb-cccc-000000000002"


class _Exceptions:
    class UsernameExistsException(Exception):
        pass

    class UserNotFoundException(Exception):
        pass


class FakeCognito:
    exceptions = _Exceptions

    def __init__(self) -> None:
        self.users = {
            ADMIN_SUB: {"email": "boss@example.test", "status": "CONFIRMED", "enabled": True},
            ALICE_SUB: {"email": "alice@example.test", "status": "FORCE_CHANGE_PASSWORD", "enabled": True},
        }
        self.calls: list[str] = []

    @staticmethod
    def _u(sub: str, u: dict[str, Any]) -> dict[str, Any]:
        return {
            "Username": sub,
            "Enabled": u["enabled"],
            "UserStatus": u["status"],
            "Attributes": [{"Name": "sub", "Value": sub}, {"Name": "email", "Value": u["email"]}],
        }

    def list_users(self, **_: Any) -> dict[str, Any]:
        return {"Users": [self._u(s, u) for s, u in self.users.items()]}

    def list_users_in_group(self, **_: Any) -> dict[str, Any]:
        return {"Users": [self._u(ADMIN_SUB, self.users[ADMIN_SUB])]}

    def admin_create_user(self, **kw: Any) -> dict[str, Any]:
        self.calls.append("create:" + kw["Username"])
        if kw.get("MessageAction") == "RESEND":
            return {}
        if any(u["email"] == kw["Username"] for u in self.users.values()):
            raise _Exceptions.UsernameExistsException
        sub = "33333333-aaaa-bbbb-cccc-000000000003"
        self.users[sub] = {"email": kw["Username"], "status": "FORCE_CHANGE_PASSWORD", "enabled": True}
        return {"User": self._u(sub, self.users[sub])}

    def admin_get_user(self, **kw: Any) -> dict[str, Any]:
        if kw["Username"] not in self.users:
            raise _Exceptions.UserNotFoundException
        return self._u(kw["Username"], self.users[kw["Username"]])

    def admin_disable_user(self, **kw: Any) -> None:
        self.admin_get_user(**kw)
        self.users[kw["Username"]]["enabled"] = False

    def admin_enable_user(self, **kw: Any) -> None:
        self.admin_get_user(**kw)
        self.users[kw["Username"]]["enabled"] = True

    def admin_delete_user(self, **kw: Any) -> None:
        self.admin_get_user(**kw)
        del self.users[kw["Username"]]


def _event(
    method: str, path: str, groups: str | None, body: Any = None, sub: str = ADMIN_SUB
) -> dict[str, Any]:
    claims = {
        "sub": sub,
        "iss": POOL.issuer,
        "client_id": POOL.client_id,
        "token_use": "access",
        "exp": str(int(time.time()) + 600),
    }
    if groups is not None:
        claims["cognito:groups"] = groups
    return {
        "rawPath": path,
        "body": json.dumps(body) if body is not None else None,
        "requestContext": {"http": {"method": method}, "authorizer": {"jwt": {"claims": claims}}},
    }


def _run(fake: FakeCognito, event: dict[str, Any]) -> tuple[int, Any]:
    res = handle(event, Identity(fake, POOL.user_pool_id), GatewayClaimsVerifier(POOL))
    return res["statusCode"], (json.loads(res["body"]) if res["body"] else None)


@pytest.mark.parametrize("groups", [None, "[users]", "[administrators]"])
def test_only_the_admin_group_may_call(groups: str | None) -> None:
    fake = FakeCognito()
    status, body = _run(fake, _event("GET", PREFIX, groups))
    assert status == 403 and body["error"]["code"] == "FORBIDDEN"
    assert _run(fake, _event("DELETE", f"{PREFIX}/{ALICE_SUB}", groups))[0] == 403
    assert ALICE_SUB in fake.users


def test_no_claims_is_401() -> None:
    assert _run(FakeCognito(), {"rawPath": PREFIX, "requestContext": {"http": {"method": "GET"}}})[0] == 401


def test_the_admin_lists_people_and_sees_who_is_the_admin() -> None:
    status, body = _run(FakeCognito(), _event("GET", PREFIX, "[admin]"))
    assert status == 200
    by_email = {u["email"]: u for u in body["users"]}
    assert by_email["boss@example.test"]["isAdmin"] is True
    assert by_email["alice@example.test"]["isAdmin"] is False


def test_adding_a_person_checks_the_email_and_refuses_a_duplicate() -> None:
    fake = FakeCognito()
    status, body = _run(fake, _event("POST", PREFIX, "[admin]", {"email": " New@Example.test "}))
    assert status == 201 and body["email"] == "new@example.test" and body["isAdmin"] is False
    assert _run(fake, _event("POST", PREFIX, "[admin]", {"email": "new@example.test"}))[0] == 409
    assert _run(fake, _event("POST", PREFIX, "[admin]", {"email": "not an email"}))[0] == 400
    assert _run(fake, _event("POST", PREFIX, "[admin]", {}))[0] == 400


def test_turn_off_on_and_delete_a_person() -> None:
    fake = FakeCognito()
    assert _run(fake, _event("POST", f"{PREFIX}/{ALICE_SUB}/disable", "[admin]"))[0] == 204
    assert fake.users[ALICE_SUB]["enabled"] is False
    assert _run(fake, _event("POST", f"{PREFIX}/{ALICE_SUB}/enable", "[admin]"))[0] == 204
    assert fake.users[ALICE_SUB]["enabled"] is True
    assert _run(fake, _event("DELETE", f"{PREFIX}/{ALICE_SUB}", "[admin]"))[0] == 204
    assert ALICE_SUB not in fake.users
    assert _run(fake, _event("DELETE", f"{PREFIX}/{ALICE_SUB}", "[admin]"))[0] == 404


def test_the_administrators_own_sign_in_cannot_be_changed() -> None:
    fake = FakeCognito()
    for event in (
        _event("DELETE", f"{PREFIX}/{ADMIN_SUB}", "[admin]"),
        _event("POST", f"{PREFIX}/{ADMIN_SUB}/disable", "[admin]"),
    ):
        status, body = _run(fake, event)
        assert status == 409 and body["error"]["code"] == "CANNOT_CHANGE_ADMIN"
    assert fake.users[ADMIN_SUB]["enabled"] is True


def test_another_member_of_the_admin_group_is_protected_too() -> None:
    # A second admin token deleting the first administrator is refused as well.
    fake = FakeCognito()
    other = "44444444-aaaa-bbbb-cccc-000000000004"
    status, _ = _run(fake, _event("DELETE", f"{PREFIX}/{ADMIN_SUB}", "[admin]", sub=other))
    assert status == 409 and ADMIN_SUB in fake.users


def test_an_invite_cannot_be_resent_to_an_administrator() -> None:
    fake = FakeCognito()
    fake.users[ADMIN_SUB]["status"] = "FORCE_CHANGE_PASSWORD"
    assert _run(fake, _event("POST", f"{PREFIX}/{ADMIN_SUB}/resend", "[admin]"))[0] == 409
    assert fake.calls == []


def test_an_invite_can_be_sent_again_only_until_the_person_signed_in() -> None:
    fake = FakeCognito()
    assert _run(fake, _event("POST", f"{PREFIX}/{ALICE_SUB}/resend", "[admin]"))[0] == 204
    assert "create:alice@example.test" in fake.calls
    fake.users[ALICE_SUB]["status"] = "CONFIRMED"
    assert _run(fake, _event("POST", f"{PREFIX}/{ALICE_SUB}/resend", "[admin]"))[0] == 409


def test_bad_ids_and_unknown_routes_are_refused() -> None:
    fake = FakeCognito()
    assert _run(fake, _event("DELETE", f"{PREFIX}/../x", "[admin]"))[0] in (400, 404)
    assert _run(fake, _event("DELETE", f"{PREFIX}/short", "[admin]"))[0] == 400
    assert _run(fake, _event("PUT", PREFIX, "[admin]"))[0] == 404
