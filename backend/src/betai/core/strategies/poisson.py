"""Poisson helpers, computed with Decimal so probabilities never pass through floats."""

from __future__ import annotations

from decimal import ROUND_FLOOR, Decimal

from ..decimals import DecimalInput, RangeError, core_context, dec


@core_context
def poisson_pmf(lam: DecimalInput, k: int) -> Decimal:
    """P(X = k) for a Poisson with mean ``lam``."""
    rate = dec(lam, "rate")
    if rate < 0:
        raise RangeError("A Poisson rate cannot be negative.")
    if k < 0:
        return Decimal(0)
    term = (-rate).exp()
    for i in range(1, k + 1):
        term = term * rate / i
    return term


@core_context
def poisson_at_least(lam: DecimalInput, k: int) -> Decimal:
    """P(X >= k) for a Poisson with mean ``lam``."""
    if k <= 0:
        return Decimal(1)
    below = Decimal(0)
    for i in range(k):
        below += poisson_pmf(lam, i)
    p = Decimal(1) - below
    return Decimal(0) if p < 0 else p


@core_context
def over_line_threshold(line: DecimalInput) -> int:
    """Smallest count that wins an OVER bet on this line: floor(line) + 1."""
    return int(dec(line, "line").to_integral_value(rounding=ROUND_FLOOR)) + 1
