"""Statistics helpers for the evaluation package.

The seeded bootstrap lives in ``betai.core.bootstrap`` (pure, shared with the live Results page);
this module re-exports it so evaluation code keeps one import path.
"""

from __future__ import annotations

from betai.core.bootstrap import (
    DEFAULT_BOOTSTRAP_RESAMPLES,
    DEFAULT_SEED,
    Interval,
    bootstrap_interval,
    mean,
    mean_interval,
    yield_interval,
)

__all__ = [
    "DEFAULT_BOOTSTRAP_RESAMPLES",
    "DEFAULT_SEED",
    "Interval",
    "bootstrap_interval",
    "mean",
    "mean_interval",
    "yield_interval",
]
