"""The model registry and the AI model setting (ADR 0020)."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from betai.core.ai_models import AI_MODELS, AI_PROVIDER_KEYS, AI_PROVIDERS, find_ai_model
from betai.core.schemas import Settings
from betai.core.settings import default_settings, merge_settings


def test_ids_are_unique_and_every_provider_is_known() -> None:
    ids = [m.id for m in AI_MODELS]
    assert len(ids) == len(set(ids))
    assert {m.provider for m in AI_MODELS} == set(AI_PROVIDER_KEYS)
    assert [p.key for p in AI_PROVIDERS] == list(AI_PROVIDER_KEYS)


def test_the_models_the_owner_named_are_listed_with_their_official_ids() -> None:
    # Confirmed in the official model lists on 2026-12-16 (see betai.core.ai_models).
    for model_id in ("gpt-6.3-astra", "claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5"):
        assert find_ai_model(model_id) is not None, model_id
    assert find_ai_model("claude-fable-5-1").legacy is True  # type: ignore[union-attr]


def test_no_model_is_chosen_by_default() -> None:
    assert default_settings().picks.ai_model is None


def test_a_known_model_can_be_chosen_and_switched_off_again() -> None:
    s = merge_settings(default_settings(), {"picks": {"aiModel": "gpt-6.3-astra"}})
    assert s.picks.ai_model == "gpt-6.3-astra"
    assert merge_settings(s, {"picks": {"aiModel": None}}).picks.ai_model is None


@pytest.mark.parametrize("bad", ["gpt-4", "claude-opus-5-5-20260401", "", "astra 6.3"])
def test_a_new_choice_of_an_unknown_model_is_refused(bad: str) -> None:
    with pytest.raises(ValidationError):
        merge_settings(default_settings(), {"picks": {"aiModel": bad}})


def test_a_stored_model_that_left_the_registry_reads_as_off() -> None:
    wire = default_settings().model_dump(by_alias=True, mode="json")
    wire["picks"]["aiModel"] = "a-model-that-was-retired"
    assert Settings.model_validate(wire).picks.ai_model is None


def test_settings_stored_before_the_field_existed_still_load() -> None:
    wire = default_settings().model_dump(by_alias=True, mode="json")
    del wire["picks"]["aiModel"]
    assert Settings.model_validate(wire).picks.ai_model is None
