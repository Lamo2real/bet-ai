"""Secret providers. Values are returned to the caller and never logged by this module."""

from __future__ import annotations

import importlib
import json
import os
from collections.abc import Mapping
from typing import Any, Protocol


class SecretProvider(Protocol):
    def get(self, name: str) -> str | None: ...


class EnvSecretProvider:
    """Reads secrets from environment variables (local use and Lambda environment)."""

    def __init__(self, env: Mapping[str, str] | None = None) -> None:
        self._env = os.environ if env is None else env

    def get(self, name: str) -> str | None:
        value = self._env.get(name)
        return value or None


class DictSecretProvider:
    def __init__(self, values: Mapping[str, str]) -> None:
        self._values = dict(values)

    def get(self, name: str) -> str | None:
        return self._values.get(name) or None


class AwsSecretsManagerProvider:
    """One Secrets Manager secret holding a JSON object, for example ``{"ODDS_API_KEY": "..."}``.

    boto3 is imported lazily. The secret is fetched once per instance.
    """

    def __init__(self, secret_id: str, client: Any | None = None) -> None:
        self._secret_id = secret_id
        self._client = client
        self._cache: dict[str, str] | None = None

    def get(self, name: str) -> str | None:
        if self._cache is None:
            client = self._client
            if client is None:
                client = importlib.import_module("boto3").client("secretsmanager")
            raw = client.get_secret_value(SecretId=self._secret_id)["SecretString"]
            parsed = json.loads(raw)
            self._cache = {str(k): str(v) for k, v in parsed.items()}
        return self._cache.get(name) or None
