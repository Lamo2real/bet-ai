"""How long a starter is expected to play. Pure: ``now`` is a parameter."""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from .strategies import ExpectedMinutes, MatchMinutes, expected_start_minutes

#: Certainty used when the provider gives no minutes certainty of its own.
DEFAULT_MINUTES_CERTAINTY = Decimal("0.6")


def expected_minutes(
    provider_minutes: int | None,
    provider_certainty: Decimal | None,
    history: Sequence[MatchMinutes],
    now: str,
) -> ExpectedMinutes:
    """Expected minutes for a starter.

    The provider's number when it gives one. Otherwise the average of his recent starts (no
    invented default). With neither, minutes and certainty are 0, so the minutes based skills
    abstain ("too unsure how long he will play") instead of pricing a guess.
    """
    certainty = DEFAULT_MINUTES_CERTAINTY if provider_certainty is None else provider_certainty
    if provider_minutes is not None:
        return ExpectedMinutes(minutes=Decimal(provider_minutes), certainty=certainty)
    derived = expected_start_minutes(history, now)
    if derived is None:
        return ExpectedMinutes(minutes=Decimal(0), certainty=Decimal(0))
    return ExpectedMinutes(minutes=derived, certainty=certainty)
