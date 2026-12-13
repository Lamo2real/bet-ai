"""Seeded bootstrap intervals (95% percentile) and a Decimal mean.

Pure and deterministic: the seed is a parameter and resampling uses integer indices from a
private ``random.Random(seed)``, so the same inputs and seed always give the same interval. No
floats: the interval cut points use integer arithmetic. Used by the offline evaluation
(``betai.evaluation``) and by the live Results page (``betai.core.evidence``).
"""

from __future__ import annotations

import random
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from decimal import Decimal

from betai.core.decimals import CTX, fmt4

DEFAULT_BOOTSTRAP_RESAMPLES = 1000
DEFAULT_SEED = 1


@dataclass(frozen=True, slots=True)
class Interval:
    lower: Decimal
    upper: Decimal
    resamples: int
    seed: int

    def as_strings(self) -> dict[str, str]:
        return {"lower": fmt4(self.lower), "upper": fmt4(self.upper)}

    def contains_zero(self) -> bool:
        return self.lower <= 0 <= self.upper


def mean(values: Sequence[Decimal]) -> Decimal:
    if not values:
        raise ValueError("Mean of an empty list.")
    return CTX.divide(CTX.add(Decimal(0), sum(values, Decimal(0))), Decimal(len(values)))


def bootstrap_interval(
    n: int,
    statistic: Callable[[list[int]], Decimal | None],
    *,
    seed: int = DEFAULT_SEED,
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
) -> Interval | None:
    """95% percentile bootstrap interval of ``statistic`` over resampled row indices.

    ``statistic`` receives a list of ``n`` indices drawn with replacement and returns a
    number (or None when undefined for that resample, which is skipped). Deterministic for
    a given ``seed``. Returns None when ``n < 2`` or nothing could be computed.
    """
    if n < 2:
        return None
    rng = random.Random(seed)  # noqa: S311 - statistics, not security
    draws: list[Decimal] = []
    for _ in range(resamples):
        idx = [rng.randrange(n) for _ in range(n)]
        value = statistic(idx)
        if value is not None:
            draws.append(value)
    if len(draws) < 2:
        return None
    draws.sort()
    cut = len(draws) * 25 // 1000
    return Interval(draws[cut], draws[len(draws) - 1 - cut], resamples, seed)


def yield_interval(
    stakes: Sequence[Decimal],
    profits: Sequence[Decimal],
    *,
    seed: int = DEFAULT_SEED,
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
) -> Interval | None:
    """Bootstrap interval of yield (sum profit / sum stake) over bets."""

    def stat(idx: list[int]) -> Decimal | None:
        staked = sum((stakes[i] for i in idx), Decimal(0))
        if staked <= 0:
            return None
        return CTX.divide(sum((profits[i] for i in idx), Decimal(0)), staked)

    return bootstrap_interval(len(stakes), stat, seed=seed, resamples=resamples)


def mean_interval(
    values: Sequence[Decimal],
    *,
    seed: int = DEFAULT_SEED,
    resamples: int = DEFAULT_BOOTSTRAP_RESAMPLES,
) -> Interval | None:
    """Bootstrap interval of the mean of ``values`` (also used for paired differences)."""

    def stat(idx: list[int]) -> Decimal | None:
        return CTX.divide(sum((values[i] for i in idx), Decimal(0)), Decimal(len(idx)))

    return bootstrap_interval(len(values), stat, seed=seed, resamples=resamples)
