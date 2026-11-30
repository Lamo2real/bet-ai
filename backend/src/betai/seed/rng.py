"""Small deterministic random generator so the DEMO world looks the same every time.

Port of mulberry32 from apps/api/src/seed/random.ts. Only used to invent DEMO match statistics;
never for money (and these plain numbers are not money, so floats are fine here).
"""

from __future__ import annotations

import math
from collections.abc import Callable

Rng = Callable[[], float]
_MASK = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    return (a * b) & _MASK


def make_rng(seed: int) -> Rng:
    state = seed & _MASK

    def rng() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _MASK
        t = state
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & _MASK
        return ((t ^ (t >> 14)) & _MASK) / 4294967296

    return rng


def poisson(rng: Rng, lam: float) -> int:
    if lam <= 0:
        return 0
    limit = math.exp(-lam)
    k = 0
    p = 1.0
    while True:
        k += 1
        p *= rng()
        if p <= limit:
            break
    return k - 1


def binomial(rng: Rng, n: int, p: float) -> int:
    return sum(1 for _ in range(n) if rng() < p)


def int_between(rng: Rng, lo: int, hi: int) -> int:
    return lo + math.floor(rng() * (hi - lo + 1))
