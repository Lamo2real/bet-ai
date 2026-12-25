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
        #: version id -> stages, per secret (models AWSCURRENT and AWSPREVIOUS).
        self.versions: dict[str, dict[str, list[str]]] = {k: {} for k in self.tags}

    def describe_secret(self, SecretId: str) -> dict[str, Any]:  # noqa: N803
        self.calls.append("describe")
        if SecretId not in self.tags:
            raise _Exceptions.ResourceNotFoundException
        tags = [{"Key": k, "Value": v} for k, v in self.tags[SecretId].items()]
        return {
            "Tags": tags,
            "LastChangedDate": dt.datetime(2026, 12, 16, 22, 0, tzinfo=dt.UTC),
            "VersionIdsToStages": {v: list(s) for v, s in self.versions[SecretId].items()},
        }

    def put_secret_value(self, SecretId: str, SecretString: str) -> None:  # noqa: N803
        self.calls.append("put")
        self.values[SecretId] = SecretString
        versions = self.versions[SecretId]
        for stages in versions.values():
            if "AWSPREVIOUS" in stages:
                stages.remove("AWSPREVIOUS")
            if "AWSCURRENT" in stages:
                stages.remove("AWSCURRENT")
                stages.append("AWSPREVIOUS")
        versions[f"v{len(versions) + 1}"] = ["AWSCURRENT"]

    def update_secret_version_stage(self, SecretId: str, VersionStage: str, RemoveFromVersionId: str) -> None:  # noqa: N803
        self.calls.append("unlabel")
        self.versions[SecretId][RemoveFromVersionId].remove(VersionStage)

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


def test_a_replaced_or_cleared_key_loses_its_previous_label() -> None:
    fake = FakeSecrets()
    _run(fake, _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": KEY}))
    _run(fake, _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": KEY[::-1]}))
    _run(fake, _event("DELETE", f"{PREFIX}/anthropic", "[admin]"))
    stages = [s for v in fake.versions["bet-ai/dev/ai/anthropic"].values() for s in v]
    assert stages == ["AWSCURRENT"]
    assert "unlabel" in fake.calls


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


class FakeS3:
    """Just enough S3 for the key state files."""

    class _Missing(Exception):
        response = {"Error": {"Code": "NoSuchKey"}}

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.gets = 0

    def put_object(self, Bucket: str, Key: str, Body: bytes, ContentType: str) -> None:  # noqa: N803
        self.objects[Key] = Body

    def get_object(self, Bucket: str, Key: str) -> dict[str, Any]:  # noqa: N803
        self.gets += 1
        if Key not in self.objects:
            raise self._Missing
        body = self.objects[Key]
        return {"Body": type("B", (), {"read": lambda self: body})()}


def test_the_key_state_file_says_only_set_or_not_and_the_api_reads_it() -> None:
    from betai.ai.runner import QueueRunner

    fake, s3 = FakeSecrets(), FakeS3()
    admin = KeyAdmin(fake, "bet-ai/dev/ai/", s3=s3, bucket="bucket")
    handle(_event("POST", f"{PREFIX}/openai", "[admin]", {"key": KEY}), admin, GatewayClaimsVerifier(POOL))
    assert json.loads(s3.objects["status/openai.json"]) == {"set": True}
    assert KEY[-4:] not in s3.objects["status/openai.json"].decode()

    clock = [0.0]
    runner = QueueRunner("https://sqs.test/q", "bucket", sqs=object(), s3=s3, clock=lambda: clock[0])
    assert runner.key_ready("OPENAI") is True and runner.key_ready("ANTHROPIC") is False
    handle(_event("DELETE", f"{PREFIX}/openai", "[admin]"), admin, GatewayClaimsVerifier(POOL))
    assert runner.key_ready("OPENAI") is True  # cached for a minute
    clock[0] = 61.0
    assert runner.key_ready("OPENAI") is False


def test_a_broken_state_file_never_blocks_saving_a_key() -> None:
    class BrokenS3(FakeS3):
        def put_object(self, **_: Any) -> None:
            raise OSError("s3 down")

    fake = FakeSecrets()
    admin = KeyAdmin(fake, "bet-ai/dev/ai/", s3=BrokenS3(), bucket="bucket")
    res = handle(
        _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": KEY}), admin, GatewayClaimsVerifier(POOL)
    )
    assert res["statusCode"] == 200 and json.loads(res["body"])["set"] is True


@pytest.mark.parametrize("step", ["update_secret_version_stage", "tag_resource", "describe_secret"])
@pytest.mark.parametrize(("method", "done"), [("POST", "saved"), ("DELETE", "removed")])
def test_a_failure_after_the_write_says_the_key_changed(
    step: str, method: str, done: str, caplog: pytest.LogCaptureFixture
) -> None:
    fake = FakeSecrets()
    _run(fake, _event("POST", f"{PREFIX}/anthropic", "[admin]", {"key": KEY[::-1]}))

    def broken(*_: Any, **__: Any) -> None:
        raise RuntimeError(f"down {KEY}")

    setattr(fake, step, broken)
    status, body = _run(fake, _event(method, f"{PREFIX}/anthropic", "[admin]", {"key": KEY}))
    assert status == 500
    assert body["error"]["message"] == (
        f"The key was {done}, but we could not update its status. Press the button again."
    )
    assert fake.values["bet-ai/dev/ai/anthropic"].strip() == (KEY if method == "POST" else "")
    assert KEY not in json.dumps(body) and KEY not in caplog.text
