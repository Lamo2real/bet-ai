"""Paper adapter: simulates a bookmaker. It never contacts anyone and never moves money.

It accepts every bet at the requested odds and returns a reference like ``PAPER-1a2b3c4d``.
It is the only adapter the registry hands out for submission; LIVE mode has no adapter.
"""

from __future__ import annotations

from dataclasses import dataclass

from betai.adapters.types import StatusResult, SubmitAccepted, SubmitResult
from betai.core.schemas import BetIntent, Capability, CapabilityStatus, ExecutionMode


@dataclass(frozen=True)
class _Placed:
    reference: str
    odds: str
    stake: str


class PaperAdapter:
    key: str = "paper"
    mode: ExecutionMode = "PAPER"

    def __init__(self) -> None:
        self.capabilities: dict[Capability, CapabilityStatus] = {
            "BET_PLACEMENT": "SUPPORTED",
            "BALANCE": "SUPPORTED",
            "BET_HISTORY": "SUPPORTED",
            "STATUS_RECONCILIATION": "SUPPORTED",
        }
        self._placed: dict[str, _Placed] = {}

    def submit(self, intent: BetIntent) -> SubmitResult:
        reference = f"PAPER-{intent.id.replace('-', '')[:8]}"
        self._placed[intent.idempotency_key] = _Placed(reference, intent.requested_odds, intent.stake.amount)
        return SubmitAccepted(
            platform_reference=reference,
            accepted_odds=intent.requested_odds,
            accepted_stake=intent.stake.amount,
            raw={"simulated": True, "note": "Paper bet. Nothing was sent to a bookmaker."},
        )

    def get_status(self, client_reference: str) -> StatusResult:
        placed = self._placed.get(client_reference)
        if placed is None:
            return StatusResult(status="NOT_FOUND")
        return StatusResult(
            status="ACCEPTED",
            accepted_odds=placed.odds,
            accepted_stake=placed.stake,
            platform_reference=placed.reference,
        )
