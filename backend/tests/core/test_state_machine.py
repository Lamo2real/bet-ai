"""Bet intent state machine: allowed transitions, history, terminal and resubmission-blocking states."""

from __future__ import annotations

import pytest
from pydantic import TypeAdapter

from betai.core.schemas import BET_INTENT_STATES, BetIntent, BetIntentState
from betai.core.state_machine import (
    BET_INTENT_TRANSITIONS,
    IllegalTransitionError,
    blocks_resubmission,
    can_transition,
    is_terminal,
    transition,
)
from demo import NOW, demo_intent

LEGAL: list[tuple[BetIntentState, BetIntentState]] = [
    ("CREATED", "AWAITING_USER"),
    ("AWAITING_USER", "ACCEPTED_BY_USER"),
    ("ACCEPTED_BY_USER", "REVALIDATING"),
    ("REVALIDATING", "AWAITING_USER"),
    ("REVALIDATING", "FAILED"),
    ("REVALIDATING", "SUBMISSION_PENDING"),
    ("SUBMISSION_PENDING", "BOOKMAKER_ACCEPTED"),
    ("SUBMISSION_PENDING", "BOOKMAKER_REJECTED"),
    ("SUBMISSION_PENDING", "SUBMISSION_UNKNOWN"),
    # Never sent: the execution service refused before any adapter call (it holds the submit claim).
    ("SUBMISSION_PENDING", "FAILED"),
    ("SUBMISSION_UNKNOWN", "BOOKMAKER_ACCEPTED"),
    ("SUBMISSION_UNKNOWN", "BOOKMAKER_REJECTED"),
    ("SUBMISSION_UNKNOWN", "FAILED"),
    ("BOOKMAKER_ACCEPTED", "SETTLED"),
    ("BOOKMAKER_ACCEPTED", "VOIDED"),
]

ILLEGAL: list[tuple[BetIntentState, BetIntentState]] = [
    ("CREATED", "SUBMISSION_PENDING"),
    ("AWAITING_USER", "SUBMISSION_PENDING"),
    ("ACCEPTED_BY_USER", "SUBMISSION_PENDING"),
    ("SUBMISSION_PENDING", "SUBMISSION_PENDING"),
    ("SUBMISSION_UNKNOWN", "SUBMISSION_PENDING"),
    ("BOOKMAKER_REJECTED", "SUBMISSION_PENDING"),
    ("FAILED", "AWAITING_USER"),
    ("SETTLED", "VOIDED"),
    ("VOIDED", "SETTLED"),
    ("SUBMISSION_PENDING", "SETTLED"),
    ("SUBMISSION_UNKNOWN", "SETTLED"),
]


def test_table_matches_architecture_section_6_exactly() -> None:
    from_table = sorted(f"{a}>{b}" for a, tos in BET_INTENT_TRANSITIONS.items() for b in tos)
    assert from_table == sorted(f"{a}>{b}" for a, b in LEGAL)
    assert sorted(BET_INTENT_TRANSITIONS) == sorted(BET_INTENT_STATES)


def test_state_list_matches_the_schema_literal() -> None:
    schema_states = TypeAdapter(BetIntentState).json_schema()["enum"]
    assert sorted(schema_states) == sorted(BET_INTENT_STATES)


@pytest.mark.parametrize(("src", "dst"), LEGAL)
def test_allows(src: BetIntentState, dst: BetIntentState) -> None:
    assert can_transition(src, dst) is True
    nxt = transition(demo_intent(state=src), dst, "because", "2026-11-29T18:05:00Z")
    assert nxt.state == dst
    assert nxt.state_reason == "because"
    assert nxt.updated_at_utc == "2026-11-29T18:05:00Z"
    last = nxt.history[-1]
    assert (last.from_state, last.to, last.at_utc, last.reason) == (
        src,
        dst,
        "2026-11-29T18:05:00Z",
        "because",
    )
    BetIntent.model_validate(nxt.model_dump(by_alias=True))


@pytest.mark.parametrize(("src", "dst"), ILLEGAL)
def test_rejects(src: BetIntentState, dst: BetIntentState) -> None:
    assert can_transition(src, dst) is False
    with pytest.raises(IllegalTransitionError):
        transition(demo_intent(state=src), dst, None, NOW)


def test_does_not_mutate_the_input_intent() -> None:
    intent = demo_intent()
    before = intent.model_dump(by_alias=True)
    nxt = transition(intent, "AWAITING_USER", None, NOW)
    assert intent.model_dump(by_alias=True) == before
    assert nxt is not intent
    assert len(nxt.history) == 2


def test_records_the_full_history_of_a_happy_path() -> None:
    i = demo_intent()
    path: list[BetIntentState] = [
        "AWAITING_USER",
        "ACCEPTED_BY_USER",
        "REVALIDATING",
        "SUBMISSION_PENDING",
        "BOOKMAKER_ACCEPTED",
        "SETTLED",
    ]
    for s in path:
        i = transition(i, s, None, NOW)
    assert [h.to for h in i.history] == ["CREATED", *path]


def test_knows_terminal_and_resubmission_blocking_states() -> None:
    assert sorted(s for s in BET_INTENT_STATES if is_terminal(s)) == [
        "BOOKMAKER_REJECTED",
        "FAILED",
        "SETTLED",
        "VOIDED",
    ]
    assert sorted(s for s in BET_INTENT_STATES if blocks_resubmission(s)) == [
        "BOOKMAKER_ACCEPTED",
        "SETTLED",
        "SUBMISSION_PENDING",
        "SUBMISSION_UNKNOWN",
    ]
    for s in BET_INTENT_STATES:
        if is_terminal(s):
            assert len(BET_INTENT_TRANSITIONS[s]) == 0


def test_error_carries_from_and_to() -> None:
    with pytest.raises(IllegalTransitionError) as caught:
        transition(demo_intent(state="SETTLED"), "VOIDED", None, NOW)
    assert caught.value.from_state == "SETTLED"
    assert caught.value.to_state == "VOIDED"
    assert str(caught.value) == "A bet cannot go from SETTLED to VOIDED."
