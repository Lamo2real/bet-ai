"""Assertions shared by the strategy skill tests.

Each test file keeps only its own input builder (usually ``run(...)``) and checks the result with
these helpers. ``prob`` and ``feature`` fail unless exactly one item matches, so a duplicate key
or a missing estimate is caught instead of silently taking the first.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Any

from betai.core.strategies import StrategyAbstain, StrategySignalResult


def expect_signal(result: StrategyAbstain | StrategySignalResult) -> StrategySignalResult:
    assert isinstance(result, StrategySignalResult), f"expected SIGNAL, got {result}"
    return result


def expect_abstain(result: StrategyAbstain | StrategySignalResult) -> StrategyAbstain:
    assert isinstance(result, StrategyAbstain), f"expected ABSTAIN, got {result}"
    return result


def abstain_text(result: StrategyAbstain | StrategySignalResult) -> str:
    """Every abstain reason in one string, for substring checks."""
    return " ".join(expect_abstain(result).reasons)


def has_reason(result: StrategyAbstain | StrategySignalResult, fragment: str) -> bool:
    """True when one single abstain reason contains ``fragment``."""
    return any(fragment in reason for reason in expect_abstain(result).reasons)


def prob(
    r: StrategySignalResult, market: str, line: str | None = None, selection: str | None = None
) -> Decimal:
    """The one estimate for ``market`` and ``line`` (and ``selection`` when given)."""
    found = [
        e
        for e in r.estimates
        if e.market == market and e.line == line and (selection is None or e.selection == selection)
    ]
    assert len(found) == 1, f"expected one estimate for {market} {line} {selection}, got {found}"
    return Decimal(found[0].probability)


def feature(r: StrategySignalResult, key: str) -> Any:
    """The value of the one feature called ``key``."""
    found = [f.value for f in r.features if f.key == key]
    assert len(found) == 1, f"expected one feature {key}, got {len(found)}"
    return found[0]


def has_feature(r: StrategySignalResult, key: str) -> bool:
    return any(f.key == key for f in r.features)


def assert_no_float(value: Any) -> None:
    """Walk a dumped result (dicts, lists, scalars) and fail on any float."""
    assert not isinstance(value, float), f"float in the output: {value!r}"
    if isinstance(value, dict):
        for v in value.values():
            assert_no_float(v)
    elif isinstance(value, list | tuple):
        for v in value:
            assert_no_float(v)
