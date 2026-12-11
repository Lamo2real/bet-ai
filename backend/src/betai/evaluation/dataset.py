"""Evaluation dataset: immutable decision records plus how they ended.

A ``DecisionRecord`` is what the system knew and said at decision time. It is frozen
and never edited. What happened afterwards lives in ``SettledDecision``, which wraps
the record. Both backtests and live paper trading produce the same
``EvaluationDataset``, so one report works for both.

Survivorship: the dataset keeps every estimate, including NO_BET ones, losers,
voids and recommendations the (simulated or real) user rejected.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Literal

from .records import DataSource
from .settlement import Result

OutcomeKind = Literal["RECOMMEND", "NO_BET", "INSUFFICIENT_DATA", "NO_PRICE"]
UserAction = Literal["ACCEPT", "REJECT", "NONE"]
Mode = Literal["BACKTEST", "PAPER"]


def _n(value: Decimal | None) -> str:
    """Canonical text of a Decimal (2.10 and 2.10000000 are the same number)."""
    return "None" if value is None else format(value.normalize(), "f")


@dataclass(frozen=True, slots=True)
class DecisionRecord:
    """Immutable prediction record, written at decision time."""

    record_id: str
    fixture_id: str
    player_id: str
    competition: str
    split: str
    strategy_key: str
    strategy_version: str
    model_version: str
    feature_version: str
    inputs_hash: str
    decided_at: dt.datetime
    kickoff_at: dt.datetime
    market: str
    line: Decimal | None
    selection: str
    probability: Decimal | None
    outcome_kind: OutcomeKind
    bookmaker: str | None
    odds: Decimal | None
    quote_captured_at: dt.datetime | None
    #: Baseline probability implied by the market at the same moment (None if unavailable).
    market_probability: Decimal | None
    market_probability_kind: Literal["MARGIN_ADJUSTED", "RAW_IMPLIED", "NONE"]
    #: League base rate for the match position group, from data known at decision time.
    base_rate_probability: Decimal | None
    confidence: int | None
    expected_value: Decimal | None
    #: When each input was observed (lineup, stats, role, quote). All must be <= decided_at.
    input_timestamps: tuple[tuple[str, dt.datetime], ...]
    feature_keys: tuple[str, ...]
    reasons: tuple[str, ...]
    user_action: UserAction
    reject_reason: str | None
    stake: Decimal
    currency: str
    data_source: DataSource

    def latest_input_at(self) -> dt.datetime | None:
        return max((t for _, t in self.input_timestamps), default=None)


@dataclass(frozen=True, slots=True)
class SettledDecision:
    record: DecisionRecord
    result: Result | None
    #: 1 won, 0 lost, None for void or partial results.
    outcome: int | None
    payout: Decimal
    #: Profit of the BET. Zero when no bet was placed (rejected or never offered).
    profit: Decimal
    closing_odds: Decimal | None
    closing_captured_at: dt.datetime | None
    settle_note: str

    @property
    def is_bet(self) -> bool:
        return self.record.user_action == "ACCEPT" and self.record.stake > 0

    @property
    def settled(self) -> bool:
        return self.result is not None


@dataclass(frozen=True, slots=True)
class EvaluationDataset:
    decisions: tuple[SettledDecision, ...]
    data_source: DataSource
    mode: Mode
    currency: str
    n_fixtures: int
    #: Skill evaluations that abstained (no estimate), counted by plain reason.
    abstentions: dict[str, int] = field(default_factory=dict)
    n_abstained: int = 0
    meta: dict[str, str] = field(default_factory=dict)
    #: Per skill key: how often it ran ("evaluated"), gave estimates ("signals") or abstained.
    skill_runs: dict[str, dict[str, int]] = field(default_factory=dict)

    def fingerprint(self) -> str:
        """Stable hash of every record and its outcome (determinism and immutability checks)."""
        h = hashlib.sha256()
        for d in self.decisions:
            r = d.record
            parts = [
                r.record_id,
                r.inputs_hash,
                r.decided_at.isoformat(),
                _n(r.probability),
                _n(r.odds),
                r.user_action,
                _n(r.stake),
                str(d.result),
                _n(d.profit),
            ]
            h.update("|".join(parts).encode())
        h.update(json.dumps(self.abstentions, sort_keys=True).encode())
        return h.hexdigest()
