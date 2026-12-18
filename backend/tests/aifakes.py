"""Fakes for the AI analyst tests. No test ever calls a real model provider."""

from __future__ import annotations

import json
from typing import Any

from betai.ai.clients import ModelError, ModelReply, ModelRequest
from betai.ai.keys import MemoryKeys
from betai.ai.runner import InlineRunner
from betai.core.ai_models import AiProvider

GOOD_ANSWER: dict[str, Any] = {
    "facts": [
        {"key": "odds", "text": "The odds are 2.40."},
        {"key": "confidence", "text": "Confidence is 72 of 100."},
    ],
    "inferences": ["This suggests the price may be a little generous, but the lineup is not confirmed."],
    "answer": "A reasonable pick on paper. The main worry is the lineup.",
}


class FakeClient:
    """Records every request and answers with ``reply`` (a dict, a string, or a ModelError to raise)."""

    def __init__(self, reply: Any = None, served_by: str = "") -> None:
        self.reply = GOOD_ANSWER if reply is None else reply
        self.served_by = served_by
        self.requests: list[ModelRequest] = []
        self.providers: list[AiProvider] = []

    def factory(self, provider: AiProvider, api_key: str) -> FakeClient:
        assert api_key, "a client is only built with a key"
        self.providers.append(provider)
        return self

    def complete(self, request: ModelRequest) -> ModelReply:
        self.requests.append(request)
        if isinstance(self.reply, ModelError):
            raise self.reply
        text = self.reply if isinstance(self.reply, str) else json.dumps(self.reply)
        return ModelReply(
            text=text, served_by=self.served_by or request.model_id, input_tokens=1200, output_tokens=300
        )


def inline_runner(fake: FakeClient, *keys: AiProvider) -> tuple[InlineRunner, MemoryKeys]:
    store = MemoryKeys()
    for p in keys:
        store.set(p, f"test-key-{p.lower()}-0000000000000000")
    return InlineRunner(store, fake.factory), store
