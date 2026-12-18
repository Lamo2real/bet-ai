"""Where the analyst gets an API key for a provider.

On AWS the keys live in two Secrets Manager secrets, ``bet-ai/<stage>/ai/anthropic`` and
``bet-ai/<stage>/ai/openai``. Terraform creates them empty; the administrator writes a key through
the "AI keys" screen (``betai.ai.keys_admin``), which can write but never read. Only the analyst
Lambda may read them. A missing secret value or an empty one means "no key": the analyst answers
NO_KEY and the request is not counted against the caps.

Locally (``AI_MODE=inline``) the keys come from the environment (``ANTHROPIC_API_KEY``,
``OPENAI_API_KEY``) or from what the local "AI keys" stand-in was given. Keys are never logged.
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable, Mapping
from typing import Any, Protocol

from betai.core.ai_models import AiProvider

#: Secret name suffix per provider, after the prefix ``bet-ai/<stage>/ai/``.
SECRET_SUFFIX: dict[AiProvider, str] = {"ANTHROPIC": "anthropic", "OPENAI": "openai"}
#: Tag on each key secret: "set" or "not-set". Written by the AI keys function, read by the API.
TAG_STATE = "betai:key-state"
ENV_NAME: dict[AiProvider, str] = {"ANTHROPIC": "ANTHROPIC_API_KEY", "OPENAI": "OPENAI_API_KEY"}
#: How long a key read from Secrets Manager is reused (seconds). A new key takes effect within this time.
CACHE_SECONDS = 300.0


class KeySource(Protocol):
    def get(self, provider: AiProvider) -> str | None: ...


def _usable(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value or None


class EnvKeys:
    def __init__(self, env: Mapping[str, str] | None = None) -> None:
        self._env = os.environ if env is None else env

    def get(self, provider: AiProvider) -> str | None:
        return _usable(self._env.get(ENV_NAME[provider]))


class MemoryKeys:
    """The local "AI keys" stand-in writes here. Thread safe."""

    def __init__(self) -> None:
        self._keys: dict[AiProvider, str] = {}
        self._lock = threading.Lock()

    def set(self, provider: AiProvider, key: str | None) -> None:
        with self._lock:
            if key:
                self._keys[provider] = key
            else:
                self._keys.pop(provider, None)

    def get(self, provider: AiProvider) -> str | None:
        with self._lock:
            return self._keys.get(provider)


class ChainKeys:
    def __init__(self, *sources: KeySource) -> None:
        self._sources = sources

    def get(self, provider: AiProvider) -> str | None:
        for s in self._sources:
            if (key := s.get(provider)) is not None:
                return key
        return None


class SecretsManagerKeys:
    """Reads ``<prefix><anthropic|openai>`` with a short cache. Errors read as "no key", never raise."""

    def __init__(self, prefix: str, client: Any, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._prefix = prefix
        self._client = client
        self._clock = clock
        self._cache: dict[AiProvider, tuple[float, str | None]] = {}

    def get(self, provider: AiProvider) -> str | None:
        hit = self._cache.get(provider)
        if hit is not None and self._clock() - hit[0] < CACHE_SECONDS:
            return hit[1]
        value: str | None
        try:
            res = self._client.get_secret_value(SecretId=self._prefix + SECRET_SUFFIX[provider])
            value = _usable(res.get("SecretString"))
        except Exception as e:  # noqa: BLE001 - any failure means we have no key to use
            code = getattr(e, "response", {}).get("Error", {}).get("Code") if hasattr(e, "response") else None
            if code not in ("ResourceNotFoundException", "InvalidRequestException"):
                # Do not cache surprises (throttling, network): try again on the next job.
                return None
            value = None
        self._cache[provider] = (self._clock(), value)
        return value
