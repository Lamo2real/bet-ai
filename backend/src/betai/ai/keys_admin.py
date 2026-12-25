"""Lambda behind ``/v1/admin/ai-keys``: the administrator adds, replaces or clears a provider's API key.

Same shape as the identity function (``betai.admin_identity``): it runs outside the private network,
has no database access, and checks again that the caller is in the Cognito group ``admin`` (API
Gateway has already verified the token). Its role may only call ``PutSecretValue``,
``DescribeSecret``, ``TagResource`` and ``UpdateSecretVersionStage`` on exactly the two AI key
secrets. It can NOT read a key:
there is no ``GetSecretValue`` in its policy, so a key is never shown again, not even to the
administrator. The screen shows only "set" or "not set" and the last 4 characters, which are kept
as a tag on the secret when the key is written. It also writes ``status/<provider>.json``
(``{"set": true}`` or ``{"set": false}``, nothing else) to the AI results bucket, so the API can
tell people in Settings whether a provider is ready without any Secrets Manager right.

Routes (all need the ``admin`` group):

* ``GET    /v1/admin/ai-keys``             status of both keys
* ``POST   /v1/admin/ai-keys/{provider}``  body ``{"key": "..."}``: store a new key
* ``DELETE /v1/admin/ai-keys/{provider}``  clear the key (the secret is kept, its value made blank)

After every write the old value loses its ``AWSPREVIOUS`` label, so the analyst (which reads only
the current value) can no longer reach a replaced or cleared key by label. Secrets Manager still
keeps unlabelled old versions for a while, so a key that must be gone is revoked at the provider
(docs/SECURITY.md).

``provider`` is ``anthropic`` or ``openai``. The key is never logged.
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import re
from typing import Any

from betai.ai.keys import SECRET_SUFFIX, TAG_STATE
from betai.ai.results import write_key_state
from betai.api.auth import ADMIN_GROUP, GatewayClaimsVerifier
from betai.api.config import CognitoConfig
from betai.core.ai_models import AI_PROVIDER_KEYS, AiProvider

log = logging.getLogger("betai.ai.keys_admin")

PREFIX = "/v1/admin/ai-keys"
TAG_LAST4 = "betai:key-last4"
#: What a cleared key is set to. Blank values read as "no key" (``betai.ai.keys``).
BLANK = " "
_KEY = re.compile(r"^[A-Za-z0-9_\-.:+/=]{20,400}$")
_BY_SLUG: dict[str, AiProvider] = {v: k for k, v in SECRET_SUFFIX.items()}


class Refused(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def provider_from_slug(slug: str) -> AiProvider:
    provider = _BY_SLUG.get(slug.lower())
    if provider is None:
        raise Refused(404, "NOT_FOUND", "Unknown provider. Use anthropic or openai.")
    return provider


def check_key(raw: Any) -> str:
    key = raw.strip() if isinstance(raw, str) else ""
    if not _KEY.match(key):
        raise Refused(
            400,
            "VALIDATION_ERROR",
            "That does not look like an API key. Paste the whole key, with no spaces. Nothing was saved.",
        )
    return key


def key_view(provider: AiProvider, is_set: bool, last4: str | None, updated: str | None) -> dict[str, Any]:
    return {
        "provider": provider,
        "set": is_set,
        "last4": last4 if is_set else None,
        "updatedAtUtc": updated,
    }


class KeyAdmin:
    """The four Secrets Manager calls, on the two AI secrets only."""

    def __init__(self, client: Any, prefix: str, *, s3: Any = None, bucket: str | None = None) -> None:
        self.c = client
        self.prefix = prefix
        self.s3 = s3
        self.bucket = bucket

    def _publish_state(self, provider: AiProvider, is_set: bool) -> None:
        """Tell the API whether the key is set. A failure here never undoes the key change."""
        if self.s3 is None or not self.bucket:
            return
        try:
            write_key_state(self.s3, self.bucket, SECRET_SUFFIX[provider], is_set)
        except Exception:  # noqa: BLE001
            log.warning("ai key state could not be published for %s", provider)

    def _id(self, provider: AiProvider) -> str:
        return self.prefix + SECRET_SUFFIX[provider]

    def status(self, provider: AiProvider) -> dict[str, Any]:
        try:
            res = self.c.describe_secret(SecretId=self._id(provider))
        except self.c.exceptions.ResourceNotFoundException:
            raise Refused(
                500,
                "NOT_CONFIGURED",
                "The key store for this provider is missing. Ask for the setup to be fixed.",
            ) from None
        tags = {t.get("Key"): t.get("Value") for t in res.get("Tags") or []}
        changed = res.get("LastChangedDate")
        updated = changed.astimezone(dt.UTC).isoformat() if hasattr(changed, "astimezone") else None
        return key_view(provider, tags.get(TAG_STATE) == "set", tags.get(TAG_LAST4) or None, updated)

    def _drop_previous(self, provider: AiProvider) -> None:
        """Remove the AWSPREVIOUS label from the value that was just replaced."""
        res = self.c.describe_secret(SecretId=self._id(provider))
        for version_id, stages in (res.get("VersionIdsToStages") or {}).items():
            if "AWSPREVIOUS" in stages:
                self.c.update_secret_version_stage(
                    SecretId=self._id(provider), VersionStage="AWSPREVIOUS", RemoveFromVersionId=version_id
                )

    def put(self, provider: AiProvider, key: str) -> dict[str, Any]:
        self.c.put_secret_value(SecretId=self._id(provider), SecretString=key)
        return self._finish(provider, True, key[-4:], "saved")

    def clear(self, provider: AiProvider) -> dict[str, Any]:
        self.c.put_secret_value(SecretId=self._id(provider), SecretString=BLANK)
        return self._finish(provider, False, "", "removed")

    def _finish(self, provider: AiProvider, is_set: bool, last4: str, done: str) -> dict[str, Any]:
        """The steps after the value was written. A failure here must not claim nothing changed."""
        try:
            self._drop_previous(provider)
            self.c.tag_resource(
                SecretId=self._id(provider),
                Tags=[
                    {"Key": TAG_STATE, "Value": "set" if is_set else "not-set"},
                    {"Key": TAG_LAST4, "Value": last4},
                ],
            )
            self._publish_state(provider, is_set)
            return self.status(provider)
        except Exception as e:  # noqa: BLE001
            # Only the error type: an error text could repeat what was sent.
            log.error("ai key %s for %s, but its status failed: %s", done, provider, type(e).__name__)
            raise Refused(
                500,
                "INTERNAL",
                f"The key was {done}, but we could not update its status. Press the button again.",
            ) from None


def _reply(status: int, body: Any) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": json.dumps(body),
    }


def _error(e: Refused) -> dict[str, Any]:
    return _reply(e.status, {"error": {"code": e.code, "message": e.message}})


def handle(event: dict[str, Any], admin: KeyAdmin, verifier: GatewayClaimsVerifier) -> dict[str, Any]:
    """Pure request handling (the Secrets Manager client is injected, so tests need no AWS)."""
    try:
        claims = verifier.verify_event(event)
    except Exception:  # noqa: BLE001
        return _error(Refused(401, "UNAUTHORIZED", "Please sign in first."))
    if ADMIN_GROUP not in claims.groups:
        return _error(Refused(403, "FORBIDDEN", "Only the administrator can do this."))

    method = str(event.get("requestContext", {}).get("http", {}).get("method", "")).upper()
    path = str(event.get("rawPath", "")).rstrip("/")
    try:
        if path == PREFIX and method == "GET":
            return _reply(200, {"keys": [admin.status(p) for p in AI_PROVIDER_KEYS]})
        if path.startswith(PREFIX + "/") and "/" not in path[len(PREFIX) + 1 :]:
            provider = provider_from_slug(path[len(PREFIX) + 1 :])
            if method == "POST":
                body = json.loads(event.get("body") or "{}")
                key = check_key(body.get("key") if isinstance(body, dict) else None)
                view = admin.put(provider, key)
                log.info("admin %s stored a new %s key", claims.sub, provider)
                return _reply(200, view)
            if method == "DELETE":
                view = admin.clear(provider)
                log.info("admin %s cleared the %s key", claims.sub, provider)
                return _reply(200, view)
        return _error(Refused(404, "NOT_FOUND", "Not found."))
    except Refused as e:
        return _error(e)
    except (ValueError, TypeError):
        return _error(Refused(400, "VALIDATION_ERROR", "The request is not valid. Nothing was changed."))
    except Exception:  # noqa: BLE001
        log.exception("ai key call failed")
        return _error(Refused(500, "INTERNAL", "Something went wrong on our side. Nothing was changed."))


_state: dict[str, Any] = {}


def handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    """Lambda entry point. Built once per container."""
    if not _state:
        import boto3

        cfg = CognitoConfig(os.environ["COGNITO_USER_POOL_ID"], os.environ["COGNITO_CLIENT_ID"])
        _state["admin"] = KeyAdmin(
            boto3.client("secretsmanager"),
            os.environ["AI_SECRET_PREFIX"],
            s3=boto3.client("s3"),
            bucket=os.environ.get("AI_RESULTS_BUCKET"),
        )
        _state["verifier"] = GatewayClaimsVerifier(cfg)
    return handle(event, _state["admin"], _state["verifier"])
