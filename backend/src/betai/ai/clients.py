"""The two model providers, through their official Python SDKs.

* Anthropic: ``anthropic`` SDK, Messages API (``client.beta.messages.create`` for the server-side
  refusal fallback). Structured output through ``output_config.format`` (JSON schema), effort
  ``low``, no tools, no thinking settings (current Claude models think adaptively and refuse a
  disabled-thinking setting). ``max_tokens`` includes the thinking, so the cap leaves room for it.
* OpenAI: ``openai`` SDK, Responses API, ``text.format`` strict JSON schema, ``reasoning.effort``
  ``low``, ``max_output_tokens`` cap and ``store=False`` (OpenAI keeps no copy for later use).

Both: one request per job, a fixed timeout and at most one SDK retry (connection errors and 429 or
5xx answers only; the SDKs never retry a request that got a real answer). A timeout counts as
billed (the provider probably ran the request), unlike a connection that never opened. No tools are ever sent,
so a model cannot act, only write. The SDK modules are imported only when a client is built, so
the API and the tests load without them, and tests replace :func:`make_client` with a fake.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from betai.core.ai_models import AiProvider, has_server_fallback

#: Seconds for one HTTP attempt. With one retry the worst case stays below the Lambda timeout (120 s).
TIMEOUT_SECONDS = 50.0
MAX_RETRIES = 1
#: Output cap in tokens (thinking included on Claude). Bounds the cost of one request.
MAX_OUTPUT_TOKENS = 6000
ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01"


@dataclass(frozen=True)
class ModelRequest:
    model_id: str
    system: str
    user: str
    schema: dict[str, Any]
    max_output_tokens: int = MAX_OUTPUT_TOKENS


@dataclass(frozen=True)
class ModelReply:
    text: str
    #: The model that actually answered (a refusal fallback may answer with another Claude model).
    served_by: str
    input_tokens: int
    output_tokens: int


class ModelError(Exception):
    """A request that gave no usable answer. ``code`` is shown to the person in plain words."""

    def __init__(self, code: str, *, billed: bool = False) -> None:
        super().__init__(code)
        self.code = code
        #: True when the provider probably charged for the request (it ran but the answer is unusable).
        self.billed = billed


class ModelClient(Protocol):
    def complete(self, request: ModelRequest) -> ModelReply: ...


class AnthropicClient:
    def __init__(self, api_key: str) -> None:
        import anthropic

        self._sdk = anthropic
        self._client = anthropic.Anthropic(api_key=api_key, timeout=TIMEOUT_SECONDS, max_retries=MAX_RETRIES)

    def complete(self, request: ModelRequest) -> ModelReply:
        a = self._sdk
        extra: dict[str, Any] = {}
        if has_server_fallback(request.model_id):
            # On a policy decline the API retries on its default fallback model inside the same call.
            # Models without a server-side fallback (Haiku 5.5) get neither argument.
            extra = {"betas": [ANTHROPIC_FALLBACK_BETA], "fallbacks": "default"}
        try:
            resp = self._client.beta.messages.create(
                model=request.model_id,
                max_tokens=request.max_output_tokens,
                system=request.system,
                messages=[{"role": "user", "content": request.user}],
                output_config={
                    "effort": "low",
                    "format": {"type": "json_schema", "schema": request.schema},
                },
                **extra,
            )
        except a.APITimeoutError:
            raise ModelError("PROVIDER_TIMEOUT", billed=True) from None
        except (a.AuthenticationError, a.PermissionDeniedError):
            raise ModelError("BAD_KEY") from None
        except a.NotFoundError:
            raise ModelError("MODEL_UNAVAILABLE") from None
        except a.RateLimitError:
            raise ModelError("PROVIDER_BUSY") from None
        except a.BadRequestError:
            raise ModelError("PROVIDER_REJECTED") from None
        except a.APIStatusError:
            raise ModelError("PROVIDER_ERROR") from None
        except a.APIConnectionError:
            raise ModelError("PROVIDER_UNREACHABLE") from None
        usage = resp.usage
        if resp.stop_reason == "refusal":
            raise ModelError("REFUSED", billed=True)
        if resp.stop_reason == "max_tokens":
            raise ModelError("TOO_LONG", billed=True)
        text = "".join(b.text for b in resp.content if getattr(b, "type", None) == "text")
        return ModelReply(
            text=text,
            served_by=str(resp.model),
            input_tokens=int(usage.input_tokens or 0),
            output_tokens=int(usage.output_tokens or 0),
        )


class OpenAIClient:
    def __init__(self, api_key: str) -> None:
        import openai

        self._sdk = openai
        self._client = openai.OpenAI(api_key=api_key, timeout=TIMEOUT_SECONDS, max_retries=MAX_RETRIES)

    def complete(self, request: ModelRequest) -> ModelReply:
        o = self._sdk
        try:
            resp = self._client.responses.create(
                model=request.model_id,
                instructions=request.system,
                input=request.user,
                max_output_tokens=request.max_output_tokens,
                reasoning={"effort": "low"},
                text={
                    "format": {
                        "type": "json_schema",
                        "name": "pick_read",
                        "schema": request.schema,
                        "strict": True,
                    }
                },
                store=False,
            )
        except o.APITimeoutError:
            raise ModelError("PROVIDER_TIMEOUT", billed=True) from None
        except (o.AuthenticationError, o.PermissionDeniedError):
            raise ModelError("BAD_KEY") from None
        except o.NotFoundError:
            raise ModelError("MODEL_UNAVAILABLE") from None
        except o.RateLimitError:
            raise ModelError("PROVIDER_BUSY") from None
        except o.BadRequestError:
            raise ModelError("PROVIDER_REJECTED") from None
        except o.APIStatusError:
            raise ModelError("PROVIDER_ERROR") from None
        except o.APIConnectionError:
            raise ModelError("PROVIDER_UNREACHABLE") from None
        if resp.status == "incomplete":
            reason = getattr(resp.incomplete_details, "reason", None)
            raise ModelError("REFUSED" if reason == "content_filter" else "TOO_LONG", billed=True)
        if resp.status != "completed":
            raise ModelError("PROVIDER_ERROR", billed=True)
        for item in resp.output or []:
            for part in getattr(item, "content", None) or []:
                if getattr(part, "type", None) == "refusal":
                    raise ModelError("REFUSED", billed=True)
        usage = resp.usage
        return ModelReply(
            text=resp.output_text,
            served_by=str(resp.model),
            input_tokens=int(getattr(usage, "input_tokens", 0) or 0),
            output_tokens=int(getattr(usage, "output_tokens", 0) or 0),
        )


ClientFactory = Callable[[AiProvider, str], ModelClient]


def make_client(provider: AiProvider, api_key: str) -> ModelClient:
    if provider == "ANTHROPIC":
        return AnthropicClient(api_key)
    return OpenAIClient(api_key)
