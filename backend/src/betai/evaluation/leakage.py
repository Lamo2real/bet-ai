"""Automated leakage checks. A finding fails the run.

Checks (each returns findings, none raises on its own; ``assert_clean`` raises):

* ``check_inputs_predate_decision``: every input timestamp of a decision record is not
  after the decision time, and the decision is before kickoff. The backtest records one
  timestamp per input field (lineup, role, statistics, formation and formation history, squad,
  availability, set pieces, zones, role instructions, minutes history, prices), so this covers
  every optional field the newer skills read. An in-play input (named ``live.*``) is a finding
  on its own: a pre-match decision never sees in-play data.
* ``check_odds_predate_decision``: the price used was captured before the decision, and
  the closing price (for CLV only) was captured at or after it.
* ``check_feature_allowlist``: feature keys come from the pre-match allowlist, never from
  a post-match name.
* ``check_split_disjoint``: train, validation and test periods are ordered, do not
  overlap and keep the purge gap; every record sits in the period of its split.
* ``label_shuffle_check``: shuffling outcomes (seeded) must make the Brier score worse,
  otherwise the score does not depend on the real outcomes (an information check, reported).
"""

from __future__ import annotations

import random
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal

from betai.core.metrics import brier_score

from .dataset import SettledDecision
from .pit import LeakageError
from .splits import SplitPlan

#: Feature key prefixes that exist before kickoff. Anything else is rejected.
#: ``setpiece.`` holds set-piece taker shares and team set-piece rates from windows that end
#: before the decision time (set-piece-responsibility). ``formation.``, ``opponent.``, ``team.``,
#: ``player.`` and ``market.`` hold lineups, opponent zone rates, team instructions and price
#: snapshots that the pre-match skills read, all observed before the decision time.
#: ``change.`` holds position-mismatch's relative rate changes between the usual and the new
#: position, computed from pre-match history and fixed priors.
#: ``referee.`` holds the assigned referee's penalty rate (penalty-responsibility), from an
#: assignment published and matches played before the decision time.
#: ``live.`` (in-play) is not on the list: a pre-match backtest never sees in-play data.
ALLOWED_FEATURE_PREFIXES = (
    "role.", "lineup.", "history.", "model.", "minutes.", "context.", "setpiece.",
    "formation.", "opponent.", "team.", "player.", "market.", "change.", "referee.",
)  # fmt: skip
#: Input timestamp names with this prefix are in-play data (refused in a pre-match backtest).
IN_PLAY_INPUT_PREFIX = "live"
#: Words that betray post-match data in a feature name.
FORBIDDEN_FEATURE_WORDS = (
    "result", "final", "post_match", "postmatch", "actual", "outcome", "closing", "full_time",
)  # fmt: skip


@dataclass(frozen=True, slots=True)
class LeakageFinding:
    check: str
    detail: str


def check_inputs_predate_decision(decisions: Iterable[SettledDecision]) -> list[LeakageFinding]:
    found: list[LeakageFinding] = []
    for d in decisions:
        r = d.record
        if r.decided_at >= r.kickoff_at:
            found.append(
                LeakageFinding("decision-after-kickoff", f"{r.record_id} decided at kickoff or later.")
            )
        for name, stamp in r.input_timestamps:
            if name.startswith(IN_PLAY_INPUT_PREFIX):
                found.append(
                    LeakageFinding(
                        "in-play-input",
                        f"{r.record_id}: input '{name}' is in-play data, "
                        "which a pre-match decision never sees.",
                    )
                )
            if stamp > r.decided_at:
                found.append(
                    LeakageFinding(
                        "input-after-decision",
                        f"{r.record_id}: input '{name}' at {stamp.isoformat()} is after the "
                        f"decision at {r.decided_at.isoformat()}.",
                    )
                )
    return found


def check_odds_predate_decision(decisions: Iterable[SettledDecision]) -> list[LeakageFinding]:
    found: list[LeakageFinding] = []
    for d in decisions:
        r = d.record
        if r.quote_captured_at is not None and r.quote_captured_at > r.decided_at:
            found.append(
                LeakageFinding(
                    "odds-after-decision",
                    f"{r.record_id}: price captured {r.quote_captured_at.isoformat()} is after the "
                    f"decision {r.decided_at.isoformat()}.",
                )
            )
        if d.closing_captured_at is not None and d.closing_captured_at < r.decided_at:
            found.append(
                LeakageFinding(
                    "closing-before-decision",
                    f"{r.record_id}: the 'closing' price predates the decision, so it is not closing.",
                )
            )
    return found


def check_feature_allowlist(
    feature_keys: Iterable[str],
    *,
    allowed_prefixes: Sequence[str] = ALLOWED_FEATURE_PREFIXES,
) -> list[LeakageFinding]:
    found: list[LeakageFinding] = []
    for key in sorted(set(feature_keys)):
        lowered = key.lower()
        if any(w in lowered for w in FORBIDDEN_FEATURE_WORDS):
            found.append(LeakageFinding("post-match-feature", f"Feature '{key}' looks like post-match data."))
        elif not lowered.startswith(tuple(allowed_prefixes)):
            found.append(
                LeakageFinding(
                    "feature-not-allowlisted", f"Feature '{key}' is not on the pre-match allowlist."
                )
            )
    return found


def check_split_disjoint(plan: SplitPlan, decisions: Iterable[SettledDecision] = ()) -> list[LeakageFinding]:
    found: list[LeakageFinding] = []
    if not plan.train_end < plan.validation_start:
        found.append(LeakageFinding("split-overlap", "Train ends after validation starts."))
    if not plan.validation_end < plan.test_start:
        found.append(LeakageFinding("split-overlap", "Validation ends after test starts."))
    if plan.validation_start - plan.train_end < plan.purge_gap:
        found.append(
            LeakageFinding("purge-gap", "Gap between train and validation is smaller than the purge gap.")
        )
    if plan.test_start - plan.validation_end < plan.purge_gap:
        found.append(
            LeakageFinding("purge-gap", "Gap between validation and test is smaller than the purge gap.")
        )
    for d in decisions:
        r = d.record
        k = r.kickoff_at
        ok = {
            "TRAIN": k <= plan.train_end,
            "VALIDATION": plan.validation_start <= k <= plan.validation_end,
            "TEST": k >= plan.test_start,
            "PURGED": True,
        }.get(r.split, False)
        if not ok:
            found.append(
                LeakageFinding(
                    "split-membership",
                    f"{r.record_id} is labelled {r.split} but kicks off outside that period.",
                )
            )
    return found


@dataclass(frozen=True, slots=True)
class ShuffleResult:
    n: int
    real_brier: Decimal
    shuffled_brier: Decimal

    @property
    def informative(self) -> bool:
        """True when the real labels score better than shuffled ones (the predictions carry
        information about the outcomes). A pipeline whose score does NOT drop when labels
        are shuffled is not using the labels at all and its numbers mean nothing."""
        return self.real_brier < self.shuffled_brier


def label_shuffle_check(
    decisions: Iterable[SettledDecision], *, seed: int = 1, trials: int = 20
) -> ShuffleResult | None:
    """Label-shuffle test: Brier with real labels versus the mean over seeded shuffles."""
    rows = [
        (d.record.probability, d.outcome)
        for d in decisions
        if d.record.probability is not None and d.outcome is not None
    ]
    if len(rows) < 30:
        return None
    probs = [p for p, _ in rows if p is not None]
    labels = [o for _, o in rows if o is not None]
    real = Decimal(brier_score(probs, labels))
    rng = random.Random(seed)  # noqa: S311
    total = Decimal(0)
    for _ in range(trials):
        shuffled = labels[:]
        rng.shuffle(shuffled)
        total += Decimal(brier_score(probs, shuffled))
    return ShuffleResult(len(rows), real, total / trials)


def run_all(
    decisions: Sequence[SettledDecision],
    plan: SplitPlan | None,
    feature_keys: Iterable[str],
) -> list[LeakageFinding]:
    findings = [
        *check_inputs_predate_decision(decisions),
        *check_odds_predate_decision(decisions),
        *check_feature_allowlist(feature_keys),
    ]
    if plan is not None:
        findings.extend(check_split_disjoint(plan, decisions))
    return findings


def assert_clean(findings: Sequence[LeakageFinding]) -> None:
    if findings:
        lines = "; ".join(f"[{f.check}] {f.detail}" for f in findings[:5])
        more = f" (+{len(findings) - 5} more)" if len(findings) > 5 else ""
        raise LeakageError(f"{len(findings)} leakage finding(s): {lines}{more}")
