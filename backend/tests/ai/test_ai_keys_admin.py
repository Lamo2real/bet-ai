"""The "AI keys" function: only the admin group, write only, never shows a key again."""

from __future__ import annotations

import datetime as dt
import json
import time
from typing import Any

import pytest

from betai.ai.keys_admin import PREFIX, TAG_LAST4, TAG_STATE, KeyAdmin, handle
from betai.api.auth import GatewayClaimsVerifier
from betai.api.config import CognitoConfig

POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
KEY = "sk-test-0123456789abcdefWXYZ"


class _Exceptions:
    class ResourceNotFoundException(Exception):
        pass


class FakeSecrets:
    exceptions = _Exceptions

    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.tags: dict[str, dict[str, str]] = {"bet-ai/dev/ai/anthropic": {}, "bet-ai/dev/ai/openai": {}}
        self.calls: list[str] = []

    def describe_secret(self, SecretId: str) -> dict[str, Any]:  # noqa: N803
        self.calls.append("describe")
        if SecretId not in self.tags:
            raise _Exceptions.ResourceNotFoundException
        tags = [{"Key": k, "Value": v} for k, v in self.tags[SecretId].items()]
        return {"Tags": tags, "LastChangedDate": dt.datetime(2026, 12, 16, 22, 0, tzinfo=dt.UTC)}

    def put_secret_value(self, SecretId: str, SecretString: str) -> None:  # noqa: N803
        self.calls.append("put")
        self.values[SecretId] = SecretString

    def tag_resource(self, SecretId: str, Tags: list[dict[str, str]]) -> None:  # noqa: N803
        self.calls.append("tag")
        self.tags[SecretId].update({t["Key"]: t["Value"] for t in Tags})

    def get_secret_value(self, **_: Any) -> None:
        raise AssertionError("the keys function must never read a key")


def _event(method: str, path: str, groups: str | None, body: Any = None) -> dict[str, Any]:
    claims = {
        "sub": "admin-sub",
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


def _run(fake: FakeSecrets, event: dict[str, Any]) -> tuple[int, Any]:
    res = handle(event, KeyAdmin(fake, "bet-ai/dev/ai/"), GatewayClaimsVerifier(POOL))
    return res["statusCode"], json.loads(res["body"])


@pytest.mark.parametrize("groups", [None, "[users]", "[administrators]"])
def test_only_the_admin_group_may_call(groups: str | None) -> None:
    fake = FakeSecrets()
    assert _run(fake, _event("GET", PREFIX, groups))[0] == 403
    assert _run(fake, _event("POST", f"{PREFIX}/anthropic", groups, {"key": KEY}))[0] == 403
    assert fake.values == {}


def test_no_claims_is_401() -> None:
    res = handle(
        {"rawPath": PREFIX, "requestContext": {"http": {"method": "GET"}}},
        KeyAdmin(FakeSecrets(), "p/"),
        GatewayClaimsVerifier(POOL),
    )
    assert res["statusCode"] == 401


def test_storing_a_key_shows_only_set_and_the_last_four() -> None:
    fake = FakeSecrets()
    status, body = _run(fake, _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": f"  {KEY} "}))
    assert status == 200
    assert body == {
        "provider": "ANTHROPIC",
        "set": True,
        "last4": "WXYZ",
        "updatedAtUtc": "2026-12-16T22:00:00+00:00",
    }
    assert fake.values["bet-ai/dev/ai/anthropic"] == KEY
    assert KEY not in json.dumps(body)
    status, listing = _run(fake, _event("GET", PREFIX, "[admin]"))
    assert status == 200 and [k["set"] for k in listing["keys"]] == [True, False]
    assert KEY not in json.dumps(listing)


def test_clearing_a_key_blanks_it_and_says_not_set() -> None:
    fake = FakeSecrets()
    _run(fake, _event("POST", f"{PREFIX}/openai", "[admin]", {"key": KEY}))
    status, body = _run(fake, _event("DELETE", f"{PREFIX}/openai", "[admin]"))
    assert status == 200 and body["set"] is False and body["last4"] is None
    assert fake.values["bet-ai/dev/ai/openai"].strip() == ""
    assert (
        fake.tags["bet-ai/dev/ai/openai"][TAG_STATE] == "not-set"
        and fake.tags["bet-ai/dev/ai/openai"][TAG_LAST4] == ""
    )


@pytest.mark.parametrize("bad", [None, "", "short", "has spaces in the middle of it", "x" * 401, 12345])
def test_a_bad_key_is_refused_and_nothing_is_saved(bad: Any) -> None:
    fake = FakeSecrets()
    status, body = _run(fake, _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": bad}))
    assert status == 400 and body["error"]["code"] == "VALIDATION_ERROR"
    assert fake.values == {}


def test_unknown_provider_and_path() -> None:
    fake = FakeSecrets()
    assert _run(fake, _event("POST", f"{PREFIX}/mistral", "[admin]", {"key": KEY}))[0] == 404
    assert _run(fake, _event("POST", f"{PREFIX}/anthropic/extra", "[admin]", {"key": KEY}))[0] == 404
    assert _run(fake, _event("PUT", f"{PREFIX}/anthropic", "[admin]", {"key": KEY}))[0] == 404
