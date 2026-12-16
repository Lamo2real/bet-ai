"""The language models a person may choose for the AI analyst, as data (ADR 0020).

This is the ONLY place in the code that names a model id. Adding a model is one line in
:data:`AI_MODELS`; removing one is deleting its line (a stored choice of a removed model reads as
"off" the next time the settings load, see ``PicksSettings.ai_model``).

Every id here was checked against the provider's official model list on 2026-12-16:

* Anthropic: https://platform.claude.com/docs/en/models/overview (and the Fable 5.1 page,
  https://platform.claude.com/docs/en/models/fable-5-1/overview, which marks it legacy).
* OpenAI: https://developers.openai.com/api/docs/models (one page per model, for example
  https://developers.openai.com/api/docs/models/gpt-6.3-astra.md).

The analyst only ever writes words about a pick. Whatever model is chosen, its answer is never a
probability, a stake or an action (ADR 0020 amends ADR 0012). There is no default model: a person
who has not chosen one gets no AI read.

Pure data: no I/O, no network.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class CamelModel(BaseModel):
    """Same wire rules as ``betai.core.schemas.CamelModel`` (kept here so schemas can import this module)."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, strict=True, frozen=True)


AiProvider = Literal["ANTHROPIC", "OPENAI"]
AI_PROVIDER_KEYS: tuple[AiProvider, ...] = ("ANTHROPIC", "OPENAI")


class AiProviderInfo(CamelModel):
    key: AiProvider
    #: The company, as people know it.
    name: str


class AiModelInfo(CamelModel):
    provider: AiProvider
    #: The exact API model id sent to the provider.
    id: str
    display_name: str
    #: One short plain sentence: what it is good at and how costly it is.
    description: str
    #: True for an older model the provider still serves but has replaced.
    legacy: bool = False


AI_PROVIDERS: tuple[AiProviderInfo, ...] = (
    AiProviderInfo(key="ANTHROPIC", name="Anthropic (Claude)"),
    AiProviderInfo(key="OPENAI", name="OpenAI (GPT)"),
)


# One line per model. Most capable first within each provider.
def _m(provider: AiProvider, model_id: str, name: str, about: str, legacy: bool = False) -> AiModelInfo:
    return AiModelInfo(provider=provider, id=model_id, display_name=name, description=about, legacy=legacy)


_A: AiProvider = "ANTHROPIC"
_O: AiProvider = "OPENAI"


AI_MODELS: tuple[AiModelInfo, ...] = (
    _m(
        _A,
        "claude-fable-5-2",
        "Claude Fable 5.2",
        "Anthropic's most capable model. Slowest and most expensive.",
    ),
    _m(
        _A,
        "claude-fable-5-1",
        "Claude Fable 5.1",
        "An older Fable. Still works, costs more than 5.2.",
        True,
    ),
    _m(_A, "claude-opus-5-5", "Claude Opus 5.5", "Very capable, costs less than Fable."),
    _m(_A, "claude-sonnet-5-5", "Claude Sonnet 5.5", "Fast and capable. A good everyday choice."),
    _m(_A, "claude-haiku-5-5", "Claude Haiku 5.5", "The quickest and cheapest Claude. Shorter reads."),
    _m(_O, "gpt-6.3-astra", "GPT-6.3 Astra", "OpenAI's most capable model. Slowest and most expensive."),
    _m(_O, "gpt-6.2-sol", "GPT-6.2 Sol", "Fast and capable. A good everyday choice."),
    _m(_O, "gpt-6.1-terra", "GPT-6.1 Terra", "Cheaper, for short and simple reads."),
    _m(_O, "gpt-6-luna", "GPT-6 Luna", "The quickest and cheapest GPT. Shorter reads."),
)

_BY_ID: dict[str, AiModelInfo] = {m.id: m for m in AI_MODELS}


#: Claude models with NO server-side refusal fallback: the fallback arguments are not sent for them.
_NO_SERVER_FALLBACK: frozenset[str] = frozenset({"claude-haiku-5-5"})


def has_server_fallback(model_id: str) -> bool:
    """True for a Claude model the API can retry on a fallback model after a policy decline."""
    model = _BY_ID.get(model_id)
    return model is not None and model.provider == "ANTHROPIC" and model_id not in _NO_SERVER_FALLBACK


def find_ai_model(model_id: str | None) -> AiModelInfo | None:
    """The registry entry for ``model_id``, or None when it is not (or no longer) offered."""
    if model_id is None:
        return None
    return _BY_ID.get(model_id)


def is_known_ai_model(model_id: str) -> bool:
    return model_id in _BY_ID
