"""Time-aware train, validation and test splits with a purge gap.

Never random. Fixtures are ordered by kickoff and cut at kickoff-time boundaries:
train first, then validation, then test. Fixtures inside the purge gap after a
boundary are labelled ``PURGED`` (kept visible, never silently dropped, and not used
for headline numbers), because recent statistics leak across a hard boundary.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from betai.core.decimals import dec

from .records import FixtureRecord

SplitName = Literal["TRAIN", "VALIDATION", "TEST", "PURGED"]


@dataclass(frozen=True, slots=True)
class SplitPlan:
    #: ``assignments[fixture_id]`` is the split of that fixture.
    assignments: dict[str, SplitName]
    train_end: dt.datetime
    validation_start: dt.datetime
    validation_end: dt.datetime
    test_start: dt.datetime
    purge_gap: dt.timedelta

    def split_of(self, fixture_id: str) -> SplitName:
        return self.assignments[fixture_id]

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {"TRAIN": 0, "VALIDATION": 0, "TEST": 0, "PURGED": 0}
        for s in self.assignments.values():
            out[s] += 1
        return out


def make_time_splits(
    fixtures: list[FixtureRecord],
    *,
    train_fraction: str = "0.6",
    validation_fraction: str = "0.2",
    purge_gap: dt.timedelta = dt.timedelta(days=7),
) -> SplitPlan:
    """Cut ordered fixtures at kickoff boundaries, then purge ``purge_gap`` after each cut.

    The boundaries are the kickoff times of the fixtures at the given fractions of the
    time-ordered list. The test split is the remainder, and is the last in time.
    """
    tf, vf = dec(train_fraction, "train fraction"), dec(validation_fraction, "validation fraction")
    if tf <= 0 or vf <= 0 or tf + vf >= Decimal(1):
        raise ValueError("Fractions must be positive and leave room for a test split.")
    if purge_gap < dt.timedelta(0):
        raise ValueError("The purge gap cannot be negative.")
    ordered = sorted(fixtures, key=lambda f: (f.kickoff_at, f.id))
    n = len(ordered)
    if n < 3:
        raise ValueError("Need at least 3 fixtures to split.")
    i_train = max(1, min(n - 2, int(tf * n)))
    i_val = max(i_train + 1, min(n - 1, int((tf + vf) * n)))
    train_end = ordered[i_train - 1].kickoff_at
    val_cut = ordered[i_train].kickoff_at
    val_end = ordered[i_val - 1].kickoff_at
    test_cut = ordered[i_val].kickoff_at
    val_start = max(val_cut, train_end + purge_gap)
    test_start = max(test_cut, val_end + purge_gap)
    assignments: dict[str, SplitName] = {}
    for f in ordered:
        k = f.kickoff_at
        if k <= train_end:
            assignments[f.id] = "TRAIN"
        elif k < val_start:
            assignments[f.id] = "PURGED"
        elif k <= val_end:
            assignments[f.id] = "VALIDATION"
        elif k < test_start:
            assignments[f.id] = "PURGED"
        else:
            assignments[f.id] = "TEST"
    return SplitPlan(assignments, train_end, val_start, val_end, test_start, purge_gap)
