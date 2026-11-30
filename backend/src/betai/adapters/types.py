"""Bookmaker adapter contract. Only the execution service calls adapters.

Real providers are added in Stage 7, and only for officially supported APIs.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from betai.core.schemas import BetIntent, Capability, CapabilityStatus, ExecutionMode


@dataclass(frozen=True)
class SubmitAccepted:
    platform_reference: str
    accepted_odds: str
    accepted_stake: str
    raw: dict[str, Any] = field(default_factory=dict)
    status: Literal["ACCEPTED"] = "ACCEPTED"


@dataclass(frozen=True)
class SubmitRejected:
    reason: str
    raw: dict[str, Any] = field(default_factory=dict)
    status: Literal["REJECTED"] = "REJECTED"


@dataclass(frozen=True)
class SubmitUnknown:
    """Timeout or unclear answer: the bet MAY exist. Never retry blindly; reconcile first."""

    reason: str
    raw: dict[str, Any] = field(default_factory=dict)
    status: Literal["UNKNOWN"] = "UNKNOWN"


SubmitResult = SubmitAccepted | SubmitRejected | SubmitUnknown


@dataclass(frozen=True)
class StatusResult:
    """Answer to a status query. ``status`` is ACCEPTED, REJECTED, NOT_FOUND or UNKNOWN."""

    status: Literal["ACCEPTED", "REJECTED", "NOT_FOUND", "UNKNOWN"]
    accepted_odds: str | None = None
    accepted_stake: str | None = None
    platform_reference: str | None = None
    reason: str | None = None


class BookmakerAdapter(Protocol):
    key: str
    mode: ExecutionMode
    capabilities: dict[Capability, CapabilityStatus]

    def submit(self, intent: BetIntent) -> SubmitResult: ...

    def get_status(self, client_reference: str) -> StatusResult:
        """Look up a bet by the client reference (the idempotency key sent with ``submit``)."""
        ...
