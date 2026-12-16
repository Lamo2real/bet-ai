"""Scheduled reconciliation job (betai.services.reconcile_job): status queries only, never a submit."""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import AbstractContextManager
from typing import Any

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.adapters import AdapterRegistry
from betai.adapters.paper import PaperAdapter
from betai.adapters.types import StatusResult, SubmitResult
from betai.api.logs import _STANDARD, JsonFormatter
from betai.core.schemas import (
    AcceptRecommendationRequest,
    BetIntent,
    ExecutionMode,
    Money,
    Recommendation,
)
from betai.db import models as m
from betai.services import execution, reconcile_job
from betai.services.execution import (
    ExecutionDeps,
    StatusOnlyRegistry,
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

    def __init__(
        self,
        submit: str = "raise",
        status: str = "NOT_FOUND",
        status_delay: float = 0,
        *,
        definitive: bool = True,
    ) -> None:
        self.capabilities: dict[Any, Any] = {"STATUS_RECONCILIATION": "SUPPORTED"}
        self.submit_mode, self.status_mode, self.status_delay = submit, status, status_delay
        # Declares that its NOT_FOUND is proof (like a real bookmaker with a durable bet history).
        self.not_found_is_definitive = definitive
        self.submits = 0
        self.status_calls = 0
        self.asked: list[str] = []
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
        self.asked.append(client_reference)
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


def test_the_default_paper_adapter_path_never_submits_and_never_trusts_its_not_found(
    env_factory: Make, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No adapters injected: the job builds its own paper adapter, wrapped status-only.

    The fresh paper adapter has no memory of the simulated bet (another process placed it), so its
    NOT_FOUND is not proof. The intent must stay SUBMISSION_UNKNOWN and keep blocking the tip.
    """
    bookmaker = FakeBookmaker(submit="place_then_raise")
    env, rec_id, intent_id = unknown_intent(env_factory, bookmaker)
    submits: list[str] = []
    statuses: list[str] = []
    real_submit, real_status = PaperAdapter.submit, PaperAdapter.get_status

    def spy_submit(self: PaperAdapter, intent: BetIntent) -> SubmitResult:
        submits.append(intent.id)
        return real_submit(self, intent)

    def spy_status(self: PaperAdapter, client_reference: str) -> StatusResult:
        statuses.append(client_reference)
        return real_status(self, client_reference)

    captured: list[ExecutionDeps] = []
    real_deps = reconcile_job.reconcile_job_deps

    def capture(*args: Any, **kwargs: Any) -> ExecutionDeps:
        deps = real_deps(*args, **kwargs)
        captured.append(deps)
        return deps

    monkeypatch.setattr(PaperAdapter, "submit", spy_submit)
    monkeypatch.setattr(PaperAdapter, "get_status", spy_status)
    monkeypatch.setattr(reconcile_job, "reconcile_job_deps", capture)
    with caplog.at_level(logging.INFO, logger="betai"):
        out = handler(
            None, None, session_scope=scope(env), now=lambda: at(10), env={"RECONCILE_BATCH_LIMIT": "50"}
        )
    # The job really went through the wrapped default registry and the real paper adapter.
    assert len(captured) == 1 and isinstance(captured[0].adapters, StatusOnlyRegistry)
    assert len(statuses) == 1, "the paper adapter was asked for the status once"
    paper = captured[0].adapters.for_mode("PAPER", "DemoBook Alpha")
    assert paper is not None
    with pytest.raises(SubmitForbiddenError):
        paper.submit(None)  # type: ignore[arg-type]
    assert submits == []
    # NOT_FOUND from a memoryless adapter is not proof: nothing is decided, the tip stays blocked.
    assert out["stillUnknown"] == 1 and out["failed"] == 0 and out["ok"] is True
    assert state_of(env, intent_id) == "SUBMISSION_UNKNOWN" and bets_for(env, intent_id) == 0
    rec = next(r for r in awaiting_tips(env) if r.id == rec_id)
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    assert bookmaker.submits == 1
    # Logs carry counts only, never the intent id or the idempotency key.
    text = caplog.text
    assert "reconciliation run finished" in text
    assert intent_id not in text
    with env.session() as s:
        key = s.scalars(select(m.BetIntent.idempotency_key).where(m.BetIntent.id == intent_id)).one()
    assert key not in text


def test_a_not_found_that_is_not_proof_keeps_the_intent_unknown(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="NOT_FOUND", definitive=False)
    env, rec_id, intent_id = unknown_intent(env_factory, bookmaker)
    with env.session() as s:
        out = run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))
    assert out["stillUnknown"] == 1 and out["failed"] == 0
    assert state_of(env, intent_id) == "SUBMISSION_UNKNOWN"
    rec = next(r for r in awaiting_tips(env) if r.id == rec_id)
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    assert bookmaker.submits == 1


def test_intents_that_stay_unclear_move_to_the_back_of_the_queue(env_factory: Make) -> None:
    """A batch full of permanently unclear intents must not starve newer ones."""
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    tips = awaiting_tips(env)[:3]
    assert len(tips) == 3
    ids = [accept(env, rec)[1]["betIntent"]["id"] for rec in tips]
    with env.session() as s:
        keys = {
            i: k
            for i, k in s.execute(
                select(m.BetIntent.id, m.BetIntent.idempotency_key).where(m.BetIntent.id.in_(ids))
            ).all()
        }
    with env.session() as s:
        first = run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker), limit=2)
    assert first["lookedAt"] == 2 and first["stillUnknown"] == 2
    checked_first = set(bookmaker.asked)
    never_checked = {keys[i] for i in ids} - checked_first
    assert len(never_checked) == 1
    with env.session() as s:
        second = run_once(s, now=lambda: at(20), adapters=AdapterRegistry(bookmaker), limit=2)
    assert second["lookedAt"] == 2 and second["stillUnknown"] == 2
    # The intent the first run could not reach comes first now: it was not starved.
    assert never_checked <= set(bookmaker.asked[2:])
    assert set(bookmaker.asked) == {keys[i] for i in ids}
    assert all(state_of(env, i) == "SUBMISSION_UNKNOWN" for i in ids)
    assert bookmaker.submits == 3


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


def test_a_late_accept_after_a_final_no_is_escalated_and_blocks_the_tip(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    """The state cannot leave FAILED, but the late "we took it" is never dropped quietly."""
    bookmaker = FakeBookmaker(submit="ok", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    rec = awaiting_tips(env)[0]

    def job_runs_during_submit(intent: BetIntent) -> None:
        with env.session() as s:
            run_once(s, now=lambda: at(10), adapters=AdapterRegistry(bookmaker))

    bookmaker.probe = job_runs_during_submit
    with caplog.at_level(logging.INFO, logger="betai"):
        _, out = accept(env, rec)
    intent_id = out["betIntent"]["id"]
    assert out["betIntent"]["state"] == "FAILED"
    assert bets_for(env, intent_id) == 0

    def audits(action: str) -> int:
        with env.session() as s:
            return s.scalars(
                select(func.count())
                .select_from(m.AuditEvent)
                .where(m.AuditEvent.entity_id == intent_id, m.AuditEvent.action == action)
            ).one()

    assert audits("BET_LATE_ACCEPT_CONFLICT") == 1 and audits("BET_LATE_ANSWER") == 0
    # An error line for the alarm, with no id or key in it.
    errors = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert len(errors) == 1 and "manual review" in errors[0].getMessage()
    assert intent_id not in caplog.text
    # The user is told.
    with env.session() as s:
        titles = list(
            s.scalars(
                select(m.Notification.title).where(
                    m.Notification.link == "/bets", m.Notification.kind == "BET_FAILED"
                )
            )
        )
    assert "Please check this bet" in titles
    # The tip stays blocked: the bookmaker may hold this bet, so a second one is never placed.
    bookmaker.probe = None
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    assert bookmaker.submits == 1


@pytest.mark.parametrize(("raw", "expected"), [("", 200), ("25", 25), ("0", 200), ("-3", 200), ("lots", 200)])
def test_batch_limit_falls_back_to_the_default(raw: str, expected: int) -> None:
    assert batch_limit({"RECONCILE_BATCH_LIMIT": raw}) == expected


# ---------- Stuck bet metric (UnknownIntents and OldestUnknownMinutes for the CloudWatch alarm) ----------


def stuck_records(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if getattr(r, "betaiMetric", None) == reconcile_job.STUCK_BETS_METRIC]


def set_created_at(env: ApiEnv, intent_id: str, minutes_after_seed: float) -> None:
    with env.session() as s:
        s.execute(
            update(m.BetIntent).where(m.BetIntent.id == intent_id).values(created_at=at(minutes_after_seed))
        )
        s.commit()


def test_the_job_logs_how_many_bets_are_still_unclear_and_how_old_the_oldest_is(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    tips = awaiting_tips(env)[:2]
    ids = [accept(env, rec)[1]["betIntent"]["id"] for rec in tips]
    set_created_at(env, ids[0], -20)  # the older one: asked for 20 minutes before the seed time
    with caplog.at_level(logging.INFO, logger="betai"):
        out = handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(45.5),
            env={},
        )
    assert out["stillUnknown"] == 2
    assert out["unknownIntents"] == 2 and out["oldestUnknownMinutes"] == 65  # 45.5 + 20, rounded down
    records = stuck_records(caplog)
    assert len(records) == 1
    rec = records[0]
    assert rec.levelno == logging.INFO
    assert rec.__dict__["unknownIntents"] == 2 and rec.__dict__["oldestUnknownMinutes"] == 65
    # Plain whole numbers, so the CloudWatch metric filter can read them as metric values.
    assert type(rec.__dict__["unknownIntents"]) is int and type(rec.__dict__["oldestUnknownMinutes"]) is int
    # The JSON line has the fields at the top level (as Lambda's JSON log format writes them).
    line = json.loads(JsonFormatter().format(rec))
    assert line["betaiMetric"] == "stuck_bets"
    assert line["unknownIntents"] == 2 and line["oldestUnknownMinutes"] == 65
    assert "2 bet(s) still unclear, oldest 65 minute(s)" in line["message"]


def test_the_metric_counts_every_unclear_bet_not_only_this_batch(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env = env_factory(seeded=True, adapters=AdapterRegistry(bookmaker))
    for rec in awaiting_tips(env)[:3]:
        accept(env, rec)
    with caplog.at_level(logging.INFO, logger="betai"):
        out = handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(31),
            env={"RECONCILE_BATCH_LIMIT": "1"},
        )
    assert out["lookedAt"] == 1
    assert out["unknownIntents"] == 3 and out["oldestUnknownMinutes"] == 30
    assert stuck_records(caplog)[0].__dict__["unknownIntents"] == 3


def test_the_metric_is_zero_when_nothing_is_stuck_so_the_alarm_clears(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    # One bet that the reconciliation resolves in this run, so nothing is unclear afterwards.
    bookmaker = FakeBookmaker(submit="place_then_raise", status="placed")
    env, _, intent_id = unknown_intent(env_factory, bookmaker)
    with caplog.at_level(logging.INFO, logger="betai"):
        out = handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(90),
            env={},
        )
        empty = handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(95),
            env={},
        )
    assert state_of(env, intent_id) == "BOOKMAKER_ACCEPTED"
    assert out["unknownIntents"] == 0 and out["oldestUnknownMinutes"] == 0
    assert empty["lookedAt"] == 0 and empty["unknownIntents"] == 0 and empty["oldestUnknownMinutes"] == 0
    records = stuck_records(caplog)
    assert len(records) == 2, "the line is written on every run, also when nothing is stuck"
    assert all(r.__dict__["unknownIntents"] == 0 and r.__dict__["oldestUnknownMinutes"] == 0 for r in records)


def test_the_metric_is_still_written_when_the_run_has_errors(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, _, _ = unknown_intent(env_factory, bookmaker)

    def broken(deps: Any, intent_id: str) -> BetIntent:
        raise RuntimeError("database hiccup")

    monkeypatch.setattr(execution, "reconcile_intent", broken)
    with pytest.raises(ReconcileRunError), caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(40),
            env={},
        )
    records = stuck_records(caplog)
    assert len(records) == 1
    assert records[0].__dict__["unknownIntents"] == 1 and records[0].__dict__["oldestUnknownMinutes"] == 39


class DatabaseDown(Exception):
    """Simulates an unreachable database or a failing session setup."""


def test_the_metric_is_still_written_when_the_whole_run_raises(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Not a per intent error: the run itself blows up (first select fails, a bug, session trouble).
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, _, intent_id = unknown_intent(env_factory, bookmaker)

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise DatabaseDown("connection reset")

    monkeypatch.setattr(reconcile_job, "reconcile_unresolved", broken)
    with pytest.raises(DatabaseDown), caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(45),
            env={},
        )
    records = stuck_records(caplog)
    assert len(records) == 1, "an alarm that is firing must not clear because the run failed"
    assert records[0].__dict__["unknownIntents"] == 1 and records[0].__dict__["oldestUnknownMinutes"] == 44
    assert state_of(env, intent_id) == "SUBMISSION_UNKNOWN"


def test_the_metric_is_still_written_when_the_first_session_cannot_be_opened(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, _, _ = unknown_intent(env_factory, bookmaker)
    calls = {"n": 0}

    def flaky_scope() -> AbstractContextManager[Session]:
        calls["n"] += 1
        if calls["n"] == 1:
            raise DatabaseDown("could not get a connection")
        return env.session()

    with pytest.raises(DatabaseDown), caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=flaky_scope,
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(45),
            env={},
        )
    records = stuck_records(caplog)
    assert len(records) == 1 and records[0].__dict__["oldestUnknownMinutes"] == 44


def test_no_made_up_zero_when_the_unclear_bets_cannot_be_counted(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    # The database is gone for the whole run: there is no honest number, so no line at all (a 0
    # would clear the alarm). Terraform treats the missing data as missing, so the alarm keeps its state.
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    unknown_intent(env_factory, bookmaker)

    def dead_scope() -> AbstractContextManager[Session]:
        raise DatabaseDown("could not get a connection")

    with pytest.raises(DatabaseDown), caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=dead_scope,
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(45),
            env={},
        )
    assert stuck_records(caplog) == []
    assert any(
        "stuck bet check skipped" in r.getMessage() and r.levelno == logging.WARNING for r in caplog.records
    )


def test_a_run_that_cannot_count_the_unclear_bets_fails_so_the_errors_alarm_fires(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, _, _ = unknown_intent(env_factory, bookmaker)

    def broken(session: Session, now: Any) -> Any:
        raise DatabaseDown("count failed")

    monkeypatch.setattr(reconcile_job, "unknown_intents_snapshot", broken)
    with pytest.raises(reconcile_job.StuckBetCheckError), caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(45),
            env={},
        )
    assert stuck_records(caplog) == []
    assert any("reconciliation run finished" in r.getMessage() for r in caplog.records)


def test_the_stuck_bet_line_carries_no_ids_users_keys_or_stakes(
    env_factory: Make, caplog: pytest.LogCaptureFixture
) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, rec_id, intent_id = unknown_intent(env_factory, bookmaker)
    with caplog.at_level(logging.INFO, logger="betai"):
        handler(
            {},
            None,
            session_scope=scope(env),
            adapters=AdapterRegistry(bookmaker),
            now=lambda: at(10),
            env={},
        )
    with env.session() as s:
        row = s.scalars(select(m.BetIntent).where(m.BetIntent.id == intent_id)).one()
        secrets = {
            row.id,
            row.user_id,
            row.idempotency_key,
            row.recommendation_id,
            row.account_id,
            str(row.stake),
            str(row.potential_return),
        }
        if row.platform_reference:
            secrets.add(row.platform_reference)
    records = stuck_records(caplog)
    assert len(records) == 1
    line = JsonFormatter().format(records[0])
    extras = set(records[0].__dict__) - _STANDARD
    assert extras == {"betaiMetric", "unknownIntents", "oldestUnknownMinutes"}
    for value in secrets:
        assert value not in line, "the stuck bet line must carry counts only"
    assert rec_id not in caplog.text and intent_id not in caplog.text


def test_unknown_intents_snapshot_rounds_down_and_never_goes_negative(env_factory: Make) -> None:
    bookmaker = FakeBookmaker(submit="raise", status="unknown")
    env, _, _ = unknown_intent(env_factory, bookmaker)  # created at at(1)
    with env.session() as s:
        assert execution.unknown_intents_snapshot(s, at(1)) == execution.UnknownIntentsSnapshot(1, 0)
        assert execution.unknown_intents_snapshot(s, at(31.99)) == execution.UnknownIntentsSnapshot(1, 30)
        # A clock that runs behind the stored time (skew) gives 0, never a negative age.
        assert execution.unknown_intents_snapshot(s, at(-5)) == execution.UnknownIntentsSnapshot(1, 0)
