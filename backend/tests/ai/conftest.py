"""AI tests never reach a model provider: no keys from the environment, and the real SDK clients refuse."""

from __future__ import annotations

import pytest

from betai.ai import clients


@pytest.fixture(autouse=True)
def _no_real_model(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    def refuse(*_a: object, **_k: object) -> None:
        raise AssertionError("a test tried to build a real model client")

    monkeypatch.setattr(clients.AnthropicClient, "__init__", refuse)
    monkeypatch.setattr(clients.OpenAIClient, "__init__", refuse)
