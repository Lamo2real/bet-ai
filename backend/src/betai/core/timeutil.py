"""ISO-8601 UTC timestamp helpers (pure, no clock access).

Times are compared as integer milliseconds since the Unix epoch. A string that is not a valid
timestamp parses to ``None``; callers decide what that means for them.
"""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


def parse_ms(value: str) -> int | None:
    """Milliseconds since the Unix epoch, or None if ``value`` is not an ISO timestamp."""
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    delta = parsed - _EPOCH
    return (delta.days * 86_400 + delta.seconds) * 1000 + delta.microseconds // 1000


def epoch_ms(value: str) -> int:
    """:func:`parse_ms`, with an invalid string counted as the epoch (0).

    For sorting and comparing fields the input model has already validated as timestamps, where
    the fallback never runs.
    """
    parsed = parse_ms(value)
    return 0 if parsed is None else parsed


def minutes_between(from_iso: str, to_iso: str) -> Decimal | None:
    """Exact minutes from ``from_iso`` to ``to_iso``; None if either is invalid."""
    start = parse_ms(from_iso)
    end = parse_ms(to_iso)
    if start is None or end is None:
        return None
    return Decimal(end - start) / Decimal(60_000)
