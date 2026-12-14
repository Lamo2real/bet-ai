"""Bet intent state machine. The transition table matches docs/ARCHITECTURE.md section 6.

Illegal transitions raise :class:`IllegalTransitionError`.
"""

from __future__ import annotations

from types import MappingProxyType

from .schemas import BetIntent, BetIntentHistoryEntry, BetIntentState

#: Allowed next states for each state. Terminal states have none.
BET_INTENT_TRANSITIONS: MappingProxyType[BetIntentState, tuple[BetIntentState, ...]] = MappingProxyType(
    {
        "CREATED": ("AWAITING_USER",),
        "AWAITING_USER": ("ACCEPTED_BY_USER",),
        "ACCEPTED_BY_USER": ("REVALIDATING",),
        "REVALIDATING": ("AWAITING_USER", "FAILED", "SUBMISSION_PENDING"),
        # SUBMISSION_PENDING to FAILED is only for an intent that was never sent: the execution
        # service takes the submit claim and refuses before any adapter call (STOP BETTING, changed
        # terms, a queue message that came too late, a handoff that could not be sent).
        "SUBMISSION_PENDING": (
            "BOOKMAKER_ACCEPTED",
            "BOOKMAKER_REJECTED",
            "SUBMISSION_UNKNOWN",
            "FAILED",
        ),
        "SUBMISSION_UNKNOWN": ("BOOKMAKER_ACCEPTED", "BOOKMAKER_REJECTED", "FAILED"),
        "BOOKMAKER_ACCEPTED": ("SETTLED", "VOIDED"),
        "BOOKMAKER_REJECTED": (),
        "FAILED": (),
        "SETTLED": (),
        "VOIDED": (),
    }
)

#: States from which nothing can follow.
TERMINAL_STATES: tuple[BetIntentState, ...] = ("SETTLED", "VOIDED", "BOOKMAKER_REJECTED", "FAILED")

#: States that block any new submission for the same recommendation.
#: SUBMISSION_UNKNOWN is the important one: a timeout may still have placed the
#: bet, so reconcile first and never retry blindly.
RESUBMISSION_BLOCKING_STATES: tuple[BetIntentState, ...] = (
    "SUBMISSION_PENDING",
    "SUBMISSION_UNKNOWN",
    "BOOKMAKER_ACCEPTED",
    "SETTLED",
)


class IllegalTransitionError(Exception):
    """Raised when a bet intent is asked to make a move that is not in the table."""

    name = "IllegalTransitionError"

    def __init__(self, from_state: BetIntentState, to_state: BetIntentState) -> None:
        super().__init__(f"A bet cannot go from {from_state} to {to_state}.")
        self.from_state = from_state
        self.to_state = to_state


def can_transition(from_state: BetIntentState, to_state: BetIntentState) -> bool:
    return to_state in BET_INTENT_TRANSITIONS[from_state]


def is_terminal(state: BetIntentState) -> bool:
    return state in TERMINAL_STATES


def blocks_resubmission(state: BetIntentState) -> bool:
    return state in RESUBMISSION_BLOCKING_STATES


def initial_history_entry(now_iso: str) -> BetIntentHistoryEntry:
    """The first history entry of every intent: nothing to CREATED."""
    return BetIntentHistoryEntry(from_state=None, to="CREATED", at_utc=now_iso, reason=None)


def transition(intent: BetIntent, to: BetIntentState, reason: str | None, now_iso: str) -> BetIntent:
    """Move an intent to a new state and return a NEW intent (the input is unchanged).

    Sets the state, reason and updated time and appends a history entry.
    Raises :class:`IllegalTransitionError` if the move is not in the table.
    """
    if not can_transition(intent.state, to):
        raise IllegalTransitionError(intent.state, to)
    entry = BetIntentHistoryEntry(from_state=intent.state, to=to, at_utc=now_iso, reason=reason)
    return intent.model_copy(
        update={
            "state": to,
            "state_reason": reason,
            "updated_at_utc": now_iso,
            "history": [*intent.history, entry],
        }
    )
