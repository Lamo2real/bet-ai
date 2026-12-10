"""Scheduled reconciliation job (betai.services.reconcile_job): status queries only, never a submit."""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.adapters import AdapterRegistry
from betai.adapters.paper import PaperAdapter
from betai.adapters.types import StatusResult, SubmitResult
from betai.core.schemas import (
    AcceptRecommendationRequest,
    BetIntent,
    ExecutionMode,
    Money,
    Recommendation,
)
from betai.db import models as m
from betai.services import execution
from betai.services.execution import (
    ExecutionDeps,
    SubmitForbiddenError,
    accept_recommendation,
    reconcile_job_deps,
)
from betai.services.oddssource import DemoOddsSource
from betai.services.reconcile_job import ReconcileRunError, batch_limit, handler, run_once

Make = Callable[..., ApiEnv]


class Crash(BaseException):
    """Simulates the process dying (not an Exception, so nothing can catch it by accident)."""


class FakeBookmaker:
    """Test double. ``submit`` behaviour and the status answer are scripted; every call is counted."""

    key = "fake"
    mode: ExecutionMode = "PAPER"

    def __init__(self, submit: str = "raise", status: str = "NOT_FOUND", status_delay: float = 0) -> None:
        self.capabilities: dict[Any, Any] = {"STATUS_RECONCILIATION": "SUPPORTED"}
        self.submit_mode, self.status_mode, self.status_delay = submit, status, status_delay
        self.submits = 0
        self.status_calls = 0
        self.paper = PaperAdapter()
        self.probe: Callable[[BetIntent], None] | None = None

    def submit(self, intent: BetIntent) -> SubmitResult:
        self.submits += 1
        if self.probe:
            self.probe(intent)
        if self.submit_mode == "place_then_raise":
            self.paper.submit(intent)
            raise TimeoutError("response lost")
        if self.submit_mode == "raise":
            raise TimeoutError("socket timed out")
        if self.submit_mode == "crash":
            raise Crash
        return self.paper.submit(intent)

    def get_status(self, client_reference: str) -> StatusResult:
        self.status_calls += 1
        if self.status_delay:
            time.sleep(self.status_delay)
        if self.status_mode == "placed":
            return self.paper.get_status(client_reference)
        if self.status_mode == "rejected":
            return StatusResult(status="REJECTED", reason="Not taken.")
        if self.status_mode == "unknown":
            return StatusResult(status="UNKNOWN")
        return StatusResult(status="NOT_FOUND")


def request(rec: Recommendation) -> AcceptRecommendationRequest:
    return AcceptRecommendationRequest(
        idempotency_key=str(uuid.uuid4()),
        seen_odds=rec.quote.odds,
        seen_stake=Money(amount=rec.proposed_stake.amount, currency=rec.proposed_stake.currency),
    )


def scope(env: ApiEnv) -> Callable[[], AbstractContextManager[Session]]:
    return env.session


def unknown_intent(env_factory: Make, bookmaker: FakeBookmaker) -> tuple[ApiEnv, str, str]:
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["betIntent"]["state"] == "SUBMISSION_UNKNOWN"
    return env, rec.id, out["betIntent"]["id"]


def state_of(env: ApiEnv, intent_id: str) -> str:
    with env.session() as s:
        return s.scalars(select(m.BetIntent.state).where(m.BetIntent.id == intent_id)).one()


def bets_for(env: ApiEnv, intent_id: str) -> int:
    with env.session() as s:
        return s.scalars(
            select(func.count()).select_from(m.Bet).where(m.Bet.bet_intent_id == intent_id)
        ).one()


def test_the_job_resolves_an_unknown_bet_the_bookmaker_really_placed(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="place_then_raise", status="placed")
    env, rec_id, intent_id = unknown_intent(env_factory, bookmaker)
    out = handler(
        {"job": "reconcile"},
        None,
        session_scope=scope(env),
        adapters=AdapterRegistry(bookmaker),
        now=lambda: at(10),
        env={},
    )
    assert out["ok"] is True and out["lookedAt"] == 1 and out["accepted"] == 1
    assert state_of(env, intent_id) == "BOOKMAKER_ACCEPTED"
    assert bets_for(env, intent_id) == 1
    assert env.client.get(f"/v1/recommendations/{rec_id}").json()["status"] == "ACCEPTED"
    assert bookmaker.submits == 1 and bookmaker.status_calls == 1
    # A second run is a no-op: nothing is left to look at, nothing is asked, nothing is created.
    again = handler(
        {}, None, session_scope=scope(env), adapters=AdapterRegistry(bookmaker), now=lambda: at(20), env={}
    )
    assert again["lookedAt"] == 0
    assert bookmaker.status_calls == 1 and bookmaker.submits == 1 and bets_for(env, intent_id) == 1


@pytest.mark.parametrize(
    ("status", "final", "count"),
    [("rejected", "BOOKMAKER_REJECTED", "rejected"), ("NOT_FOUND", "FAILED", "failed")],
)
def test_the_job_applies_a_clear_no(env_factory: Make, status: str, final: str, count: str) -> None:
    bookmaker = FakeBookmaker(submit="raise", status=status)
    env, _, intent_id = unknown_intent(env_factory, bookmaker)
    with env.session() as s:
        out = run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))
    assert out[count] == 1 and out["lookedAt"] == 1
    assert state_of(env, intent_id) == final
    assert bets_for(env, intent_id) == 0
    assert bookmaker.submits == 1


def test_a_still_unclear_answer_stays_unknown_and_keeps_blocking(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, rec_id, intent_id = unknown_intent(env_factory, bookmaker)
    for minute in (10, 20, 30):
        with env.session() as s:
            out = run_once(s, now=lambda t=minute: at(t), adapters=AdapterRegistry(bookmaker))
        assert out["stillUnknown"] == 1 and out["accepted"] == out["failed"] == 0
    assert state_of(env, intent_id) == "SUBMISSION_UNKNOWN"
    assert bookmaker.submits == 1 and bookmaker.status_calls == 3
    rec = next(r for r in awaiting_tips(env) if r.id == rec_id)
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    assert bookmaker.submits == 1


def test_a_fresh_pending_intent_waits_and_a_stale_one_is_checked(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="crash", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    rec = awaiting_tips(env)[0]
    # The process dies during the submit: the intent is left in SUBMISSION_PENDING.
    with env.session() as s, pytest.raises(Crash):
        deps = ExecutionDeps(s, DemoOddsSource(), AdapterRegistry(bookmaker), lambda: at(1))
        accept_recommendation(deps, "local-user", rec.id, request(rec))
    with env.session() as s:
        intent_id = s.scalars(select(m.BetIntent.id).where(m.BetIntent.recommendation_id == rec.id)).one()
    assert state_of(env, intent_id) == "SUBMISSION_PENDING"
    with env.session() as s:
        out1 = run_once(s, now=lambda: at(2), adapters=AdapterRegistry(bookmaker))
    assert out1["waiting"] == 1 and bookmaker.status_calls == 0
    assert state_of(env, intent_id) == "SUBMISSION_PENDING"
    with env.session() as s:
        out2 = run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))
    assert out2["failed"] == 1 and bookmaker.status_calls == 1
    assert state_of(env, intent_id) == "FAILED"
    assert bookmaker.submits == 1


def test_the_default_paper_adapter_path_never_submits(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    """No adapters injected: the job builds its own paper adapter, wrapped status-only."""
    bookmaker = FakeBookmaker(submit="place_then_raise")
    env, _, intent_id = unknown_intent(env_factory, bookmaker)
    calls: list[str] = []
    original = PaperAdapter.submit

    def spy(self: PaperAdapter, intent: BetIntent) -> SubmitResult:
        calls.append(intent.id)
        return original(self, intent)

    with pytest.MonkeyPatch.context() as mp, caplog.at_level(logging.INFO, logger="betai"):
        mp.setattr(PaperAdapter, "submit", spy)
        out = handler(
            None, None, session_scope=scope(env), now=lambda: at(10), env={"RECONCILE_BATCH_LIMIT": "50"}
        )
    assert calls == []
    # A fresh paper adapter has no memory of the simulated bet: NOT_FOUND, so nothing was placed.
    assert out["failed"] == 1 and out["ok"] is True
    assert state_of(env, intent_id) == "FAILED" and bets_for(env, intent_id) == 0
    # Logs carry counts only, never the intent id or the idempotency key.
    text = caplog.text
    assert "reconciliation run finished" in text
    assert intent_id not in text
    with env.session() as s:
        key = s.scalars(select(m.BetIntent.idempotency_key).where(m.BetIntent.id == intent_id)).one()
    assert key not in text


def test_the_job_registry_cannot_submit_and_offers_no_read_access(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="ok")
    env = env_factory(seeded=True)
    with env.session() as s:
        deps = reconcile_job_deps(s, lambda: at(1), AdapterRegistry(bookmaker))
        adapter = deps.adapters.for_mode("PAPER", "DemoBook Alpha")
        assert adapter is not None
        with pytest.raises(SubmitForbiddenError):
            adapter.submit(None)  # type: ignore[arg-type]
        assert bookmaker.submits == 0
        assert deps.adapters.for_mode("LIVE", "DemoBook Alpha") is None
        assert deps.adapters.for_read("cloudbet", "STATUS_RECONCILIATION") is None


def test_two_runs_at_the_same_time_resolve_once(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="place_then_raise", status="placed", status_delay=0.5)
    env, _, intent_id = unknown_intent(env_factory, bookmaker)
    results: list[dict[str, int]] = []
    errors: list[BaseException] = []

    def run() -> None:
        try:
            with env.session() as s:
                results.append(run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker)))
        except BaseException as err:  # pragma: no cover - surfaced by the assert below
            errors.append(err)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert errors == []
    assert len(results) == 2
    assert bookmaker.status_calls == 1, "the second run must see the first run's answer under the lock"
    assert bets_for(env, intent_id) == 1
    assert state_of(env, intent_id) == "BOOKMAKER_ACCEPTED"
    assert bookmaker.submits == 1
    with env.session() as s:
        events = s.scalars(
            select(func.count())
            .select_from(m.BetStatusEvent)
            .where(
                m.BetStatusEvent.bet_intent_id == intent_id, m.BetStatusEvent.to_state == "BOOKMAKER_ACCEPTED"
            )
        ).one()
    assert events == 1


def test_one_failing_intent_does_not_stop_the_others(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    tips = awaiting_tips(env)[:2]
    ids = [accept(env, rec)[1]["betIntent"]["id"] for rec in tips]
    real = execution.reconcile_intent
    broken = ids[0]

    def flaky(deps: Any, intent_id: str) -> BetIntent:
        if intent_id == broken:
            raise RuntimeError("database hiccup with secret detail")
        return real(deps, intent_id)

    monkeypatch.setattr(execution, "reconcile_intent", flaky)
    with pytest.raises(ReconcileRunError) as caught, caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(10),
            env={},
        )
    assert caught.value.errors == 1
    assert "secret detail" not in caplog.text and broken not in caplog.text
    assert "1 unclear" not in caplog.text and "0 unclear, 1 errors" in caplog.text
    assert state_of(env, broken) == "SUBMISSION_UNKNOWN"
    assert state_of(env, ids[1]) == "FAILED"


def test_a_late_submit_answer_after_the_job_started_is_handled_under_the_lock(env_factory: Make) -> None:
    """The job moves a slow submission to UNKNOWN; the late ACCEPTED answer then resolves it."""
    bookmaker = FakeBookmaker(submit="ok", status="unknown")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    rec = awaiting_tips(env)[0]

    def job_runs_during_submit(intent: BetIntent) -> None:
        with env.session() as s:
            run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))

    bookmaker.probe = job_runs_during_submit
    _, out = accept(env, rec)
    assert out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    assert [h["to"] for h in out["betIntent"]["history"]][-2:] == ["SUBMISSION_UNKNOWN", "BOOKMAKER_ACCEPTED"]
    assert bets_for(env, out["betIntent"]["id"]) == 1
    assert bookmaker.submits == 1


def test_a_late_answer_never_overrides_a_final_reconciliation(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="ok", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    rec = awaiting_tips(env)[0]

    def job_runs_during_submit(intent: BetIntent) -> None:
        with env.session() as s:
            run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))

    bookmaker.probe = job_runs_during_submit
    _, out = accept(env, rec)
    intent_id = out["betIntent"]["id"]
    assert out["betIntent"]["state"] == "FAILED"
    assert bets_for(env, intent_id) == 0
    with env.session() as s:
        late = s.scalars(
            select(func.count())
            .select_from(m.AuditEvent)
            .where(m.AuditEvent.entity_id == intent_id, m.AuditEvent.action == "BET_LATE_ANSWER")
        ).one()
    assert late == 1


@pytest.mark.parametrize(("raw", "expected"), [("", 200), ("25", 25), ("0", 200), ("-3", 200), ("lots", 200)])
def test_batch_limit_falls_back_to_the_default(raw: str, expected: int) -> None:
    assert batch_limit({"RECONCILE_BATCH_LIMIT": raw}) == expected
