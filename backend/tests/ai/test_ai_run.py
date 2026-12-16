"""One job end to end with fake clients, the analyst Lambda handler, keys and the two SDK clients."""

from __future__ import annotations

import json
import logging
from types import SimpleNamespace
from typing import Any

import pytest

from aifakes import FakeClient
from betai.ai import clients
from betai.ai.clients import AnthropicClient, ModelError, ModelRequest, OpenAIClient
from betai.ai.facts import OUTPUT_SCHEMA, build_fact_sheet
from betai.ai.handler import handle
from betai.ai.jobs import AnalysisJob, AnalysisResult, JobFact
from betai.ai.keys import EnvKeys, MemoryKeys, SecretsManagerKeys
from betai.ai.results import MemoryResults
from betai.ai.run import run_job
from demo import demo_recommendation

QUESTION = "Is the lineup my cousin Anna mentioned confirmed?"


def _job(kind: str = "READ", model: str = "claude-opus-5-5", provider: str = "ANTHROPIC") -> AnalysisJob:
    facts = [
        JobFact(key=f.key, label=f.label, value=f.value) for f in build_fact_sheet(demo_recommendation())
    ]
    return AnalysisJob(
        job_id="job-00000001",
        kind=kind,  # type: ignore[arg-type]
        provider=provider,  # type: ignore[arg-type]
        model_id=model,
        facts=facts,
        question=QUESTION if kind == "QUESTION" else None,
    )


def _keys(*providers: str) -> MemoryKeys:
    k = MemoryKeys()
    for p in providers:
        k.set(p, "test-key-000000000000000000")  # type: ignore[arg-type]
    return k


def test_a_job_with_a_key_returns_a_checked_answer() -> None:
    fake = FakeClient()
    res = run_job(_job(), _keys("ANTHROPIC"), fake.factory)
    assert res.status == "DONE" and res.billed is True
    assert [f.key for f in res.facts] == ["odds", "confidence"]
    assert res.input_tokens == 1200 and res.output_tokens == 300
    req = fake.requests[0]
    assert req.model_id == "claude-opus-5-5" and req.schema == OUTPUT_SCHEMA


def test_no_key_means_no_call() -> None:
    fake = FakeClient()
    res = run_job(_job(), _keys("OPENAI"), fake.factory)
    assert res.status == "NO_KEY" and res.billed is False and fake.requests == []


def test_a_model_id_not_in_the_registry_is_never_sent() -> None:
    fake = FakeClient()
    res = run_job(_job(model="gpt-4"), _keys("ANTHROPIC"), fake.factory)
    assert res.status == "FAILED" and fake.requests == []
    res = run_job(_job(model="gpt-6.3-astra", provider="ANTHROPIC"), _keys("ANTHROPIC"), fake.factory)
    assert res.status == "FAILED" and fake.requests == []


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (ModelError("REFUSED", billed=True), "REFUSED"),
        (ModelError("BAD_KEY"), "FAILED"),
        (RuntimeError(), "FAILED"),
    ],
)
def test_client_errors_become_results(error: Exception, status: str) -> None:
    class Boom(FakeClient):
        def complete(self, request: ModelRequest) -> Any:
            raise error

    res = run_job(_job(), _keys("ANTHROPIC"), Boom().factory)
    assert res.status == status


def test_logs_hold_no_question_no_facts_and_no_key(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    run_job(_job("QUESTION"), _keys("ANTHROPIC"), FakeClient().factory)
    text = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records)
    assert "Anna" not in text and "test-key" not in text
    assert demo_recommendation().player.name not in text


def test_the_handler_never_raises_never_redelivers_and_skips_answered_jobs() -> None:
    fake = FakeClient()
    results = MemoryResults()
    event = {
        "Records": [
            {"messageId": "m1", "body": _job().model_dump_json(by_alias=True)},
            {"messageId": "m2", "body": "{"},
        ]
    }
    assert handle(event, _keys("ANTHROPIC"), results, fake.factory) == {"batchItemFailures": []}
    assert results.get("job-00000001").status == "DONE"  # type: ignore[union-attr]
    handle(event, _keys("ANTHROPIC"), results, fake.factory)
    assert len(fake.requests) == 1  # the second delivery was skipped: no second paid call


def test_the_handler_survives_a_broken_result_store() -> None:
    class Broken(MemoryResults):
        def put(self, job_id: str, result: AnalysisResult) -> None:
            raise OSError("s3 down")

    event = {"Records": [{"messageId": "m1", "body": _job().model_dump_json(by_alias=True)}]}
    assert handle(event, _keys("ANTHROPIC"), Broken(), FakeClient().factory) == {"batchItemFailures": []}


# ---------- keys ----------


class _NotFound(Exception):
    response = {"Error": {"Code": "ResourceNotFoundException"}}


class FakeSecrets:
    def __init__(self, values: dict[str, Any]) -> None:
        self.values = values
        self.calls = 0

    def get_secret_value(self, SecretId: str) -> dict[str, Any]:  # noqa: N803
        self.calls += 1
        v = self.values.get(SecretId)
        if v is None:
            raise _NotFound()
        return {"SecretString": v}


def test_secrets_manager_keys_cache_and_treat_blank_or_missing_as_no_key() -> None:
    sm = FakeSecrets({"bet-ai/dev/ai/anthropic": "sk-test-anthropic-key", "bet-ai/dev/ai/openai": " "})
    now = [0.0]
    keys = SecretsManagerKeys("bet-ai/dev/ai/", sm, clock=lambda: now[0])
    assert keys.get("ANTHROPIC") == "sk-test-anthropic-key"
    assert keys.get("ANTHROPIC") == "sk-test-anthropic-key" and sm.calls == 1
    assert keys.get("OPENAI") is None
    now[0] = 1000.0
    keys.get("ANTHROPIC")
    assert sm.calls == 3
    assert SecretsManagerKeys("bet-ai/dev/ai/", FakeSecrets({})).get("OPENAI") is None


def test_env_keys_ignore_blank_values() -> None:
    assert EnvKeys({"ANTHROPIC_API_KEY": "  "}).get("ANTHROPIC") is None
    assert EnvKeys({"OPENAI_API_KEY": "k"}).get("OPENAI") == "k"


# ---------- the two SDK clients, with the SDK replaced ----------


class _Errors:
    class APIStatusError(Exception):
        pass

    class AuthenticationError(APIStatusError):
        pass

    class PermissionDeniedError(APIStatusError):
        pass

    class NotFoundError(APIStatusError):
        pass

    class RateLimitError(APIStatusError):
        pass

    class BadRequestError(APIStatusError):
        pass

    class APIConnectionError(Exception):
        pass


def _request() -> ModelRequest:
    return ModelRequest(model_id="claude-opus-5-5", system="sys", user="usr", schema=OUTPUT_SCHEMA)


def _anthropic(resp: Any = None, error: Exception | None = None) -> tuple[AnthropicClient, dict[str, Any]]:
    seen: dict[str, Any] = {}

    def create(**kw: Any) -> Any:
        seen.update(kw)
        if error:
            raise error
        return resp

    c = AnthropicClient.__new__(AnthropicClient)
    c._sdk = _Errors  # type: ignore[assignment]
    c._client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))  # type: ignore[assignment]
    return c, seen


def test_anthropic_request_shape_no_tools_structured_output_and_fallback() -> None:
    resp = SimpleNamespace(
        stop_reason="end_turn",
        model="claude-opus-5-5",
        usage=SimpleNamespace(input_tokens=10, output_tokens=5),
        content=[SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text='{"a":1}')],
    )
    c, seen = _anthropic(resp)
    reply = c.complete(_request())
    assert reply.text == '{"a":1}' and reply.served_by == "claude-opus-5-5"
    assert "tools" not in seen and "thinking" not in seen and "temperature" not in seen
    assert seen["output_config"]["format"]["type"] == "json_schema"
    assert seen["output_config"]["effort"] == "low"
    assert seen["fallbacks"] == "default" and seen["betas"] == [clients.ANTHROPIC_FALLBACK_BETA]
    assert seen["max_tokens"] == clients.MAX_OUTPUT_TOKENS


@pytest.mark.parametrize(("stop", "code"), [("refusal", "REFUSED"), ("max_tokens", "TOO_LONG")])
def test_anthropic_stop_reasons(stop: str, code: str) -> None:
    resp = SimpleNamespace(
        stop_reason=stop, model="m", usage=SimpleNamespace(input_tokens=1, output_tokens=1), content=[]
    )
    c, _ = _anthropic(resp)
    with pytest.raises(ModelError) as e:
        c.complete(_request())
    assert e.value.code == code and e.value.billed is True


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (_Errors.AuthenticationError(), "BAD_KEY"),
        (_Errors.NotFoundError(), "MODEL_UNAVAILABLE"),
        (_Errors.RateLimitError(), "PROVIDER_BUSY"),
        (_Errors.APIStatusError(), "PROVIDER_ERROR"),
        (_Errors.APIConnectionError(), "PROVIDER_UNREACHABLE"),
    ],
)
def test_anthropic_errors_map_to_plain_codes(error: Exception, code: str) -> None:
    c, _ = _anthropic(error=error)
    with pytest.raises(ModelError) as e:
        c.complete(_request())
    assert e.value.code == code and e.value.billed is False


def _openai(resp: Any) -> tuple[OpenAIClient, dict[str, Any]]:
    seen: dict[str, Any] = {}

    def create(**kw: Any) -> Any:
        seen.update(kw)
        return resp

    c = OpenAIClient.__new__(OpenAIClient)
    c._sdk = _Errors  # type: ignore[assignment]
    c._client = SimpleNamespace(responses=SimpleNamespace(create=create))  # type: ignore[assignment]
    return c, seen


def test_openai_request_shape_strict_schema_store_false_no_tools() -> None:
    resp = SimpleNamespace(
        status="completed",
        model="gpt-6.2-sol",
        output=[SimpleNamespace(type="message", content=[SimpleNamespace(type="output_text", text="{}")])],
        output_text='{"b":2}',
        usage=SimpleNamespace(input_tokens=7, output_tokens=3),
        incomplete_details=None,
    )
    c, seen = _openai(resp)
    reply = c.complete(_request())
    assert reply.text == '{"b":2}' and reply.output_tokens == 3
    assert seen["store"] is False and "tools" not in seen
    assert seen["text"]["format"]["strict"] is True and seen["text"]["format"]["type"] == "json_schema"
    assert seen["reasoning"] == {"effort": "low"} and seen["max_output_tokens"] == clients.MAX_OUTPUT_TOKENS


def test_openai_refusal_and_incomplete() -> None:
    refused = SimpleNamespace(
        status="completed",
        model="m",
        output=[SimpleNamespace(type="message", content=[SimpleNamespace(type="refusal", refusal="no")])],
        output_text="",
        usage=None,
        incomplete_details=None,
    )
    with pytest.raises(ModelError) as e:
        _openai(refused)[0].complete(_request())
    assert e.value.code == "REFUSED"
    cut = SimpleNamespace(status="incomplete", incomplete_details=SimpleNamespace(reason="max_output_tokens"))
    with pytest.raises(ModelError) as e:
        _openai(cut)[0].complete(_request())
    assert e.value.code == "TOO_LONG"


def test_real_clients_cannot_be_built_in_tests() -> None:
    with pytest.raises(AssertionError):
        clients.make_client("ANTHROPIC", "k")
    assert json.loads(json.dumps(OUTPUT_SCHEMA))["required"] == ["facts", "inferences", "answer"]
