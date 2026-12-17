"""Test doubles for the bet execution tests. Never used outside tests.

``ScriptedBookmaker`` stands in for a bookmaker adapter: it counts every call, can answer
clearly, lie, fail or die, and can be held at a gate so a test decides exactly when the
call returns (no sleeps).
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any, Literal

from betai.adapters.paper import PaperAdapter
from betai.adapters.types import StatusResult, SubmitAccepted, SubmitRejected, SubmitResult
from betai.core.schemas import BetIntent, ExecutionMode

#: How ``submit`` answers.
#: ok: the paper adapter places the bet. raise: a timeout, nothing placed. place_then_raise: placed,
#: but the answer is lost. crash: the process dies (``Crash``). reject: a clear no.
#: nonsense: an "accepted" answer that cannot be trusted. bigger_stake: accepted for more than asked.
SubmitMode = Literal["ok", "raise", "place_then_raise", "crash", "reject", "nonsense", "bigger_stake"]

#: How ``get_status`` answers. placed: whatever the inner paper adapter knows (ACCEPTED for a bet it
#: placed, NOT_FOUND otherwise). rejected, unknown, NOT_FOUND: that answer, always.
StatusMode = Literal["placed", "rejected", "unknown", "NOT_FOUND"]

GATE_TIMEOUT = 10


class Crash(BaseException):
    """Simulates the process dying (not an Exception, so nothing can catch it by accident)."""


class ScriptedBookmaker:
    """A bookmaker double that counts calls, can lie, fail or die. Mode PAPER.

    ``not_found_is_definitive`` declares its NOT_FOUND as proof (like a real bookmaker with a
    durable bet history); the status-only registry of the reconciliation job trusts it only then.
    ``gate``: when set, ``submit`` and ``get_status`` wait for it after ``entered`` is set, so a
    test can hold the call open while it lines other work up.
    """

    mode: ExecutionMode = "PAPER"

    def __init__(
        self,
        submit: SubmitMode = "ok",
        status: StatusMode = "NOT_FOUND",
        *,
        key: str = "scripted",
        not_found_is_definitive: bool = False,
        capabilities: dict[Any, Any] | None = None,
        gate: threading.Event | None = None,
    ) -> None:
        self.key = key
        self.capabilities: dict[Any, Any] = capabilities or {"STATUS_RECONCILIATION": "SUPPORTED"}
        self.submit_mode: SubmitMode = submit
        self.status_mode: StatusMode = status
        self.not_found_is_definitive = not_found_is_definitive
        self.gate = gate
        self.entered = threading.Event()
        self.submits = 0
        self.status_calls = 0
        self.seen: list[BetIntent] = []
        self.asked: list[str] = []
        self.probe: Callable[[BetIntent], None] | None = None
        self.paper = PaperAdapter()

    def _wait_at_gate(self) -> None:
        self.entered.set()
        if self.gate is not None and not self.gate.wait(GATE_TIMEOUT):
            raise TimeoutError("the test never opened the gate")

    def submit(self, intent: BetIntent) -> SubmitResult:
        self.submits += 1
        self.seen.append(intent)
        if self.probe:
            self.probe(intent)
        self._wait_at_gate()
        if self.submit_mode == "raise":
            raise TimeoutError("socket timed out")
        if self.submit_mode == "place_then_raise":
            self.paper.submit(intent)
            raise TimeoutError("response lost")
        if self.submit_mode == "crash":
            raise Crash
        if self.submit_mode == "reject":
            return SubmitRejected(reason="Market closed.", raw={"code": 7})
        if self.submit_mode == "nonsense":
            return SubmitAccepted(platform_reference="X-1", accepted_odds="0.40", accepted_stake="5.00")
        if self.submit_mode == "bigger_stake":
            return SubmitAccepted(
                platform_reference="X-2", accepted_odds=intent.requested_odds, accepted_stake="500.00"
            )
        return self.paper.submit(intent)

    def get_status(self, client_reference: str) -> StatusResult:
        self.status_calls += 1
        self.asked.append(client_reference)
        self._wait_at_gate()
        if self.status_mode == "placed":
            return self.paper.get_status(client_reference)
        if self.status_mode == "rejected":
            return StatusResult(status="REJECTED", reason="Not taken.")
        if self.status_mode == "unknown":
            return StatusResult(status="UNKNOWN")
        return StatusResult(status="NOT_FOUND")


def counting_paper(submit: SubmitMode = "ok", *, gate: threading.Event | None = None) -> ScriptedBookmaker:
    """A double that looks exactly like the paper adapter (key, capabilities) and answers like it."""
    return ScriptedBookmaker(
        submit,
        "placed",
        key="paper",
        capabilities=dict(PaperAdapter().capabilities),
        gate=gate,
    )
