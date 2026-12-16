"""Execution queue handoff (paper mode): API to SQS to the execution worker Lambda.

No network: the API gets a fake queue that only records message bodies, and the worker is called
with SQS-shaped events built here. The bet-execution-safety-review checklist items covered: the
message carries the intent id only, the worker reloads everything from the database, a duplicate
or late message never submits twice, an unclear answer becomes SUBMISSION_UNKNOWN, STOP BETTING and
LIVE are refused for queued messages, and the reconciliation job closes a bet that was never sent.
"""

from __future__ import annotations

import json
import logging
import threading
import uuid
from contextlib import AbstractContextManager
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, Make, accept, at, awaiting_tips, parse, session_scope
from betai.adapters import AdapterRegistry
from betai.api.config import ConfigError, load_config
from betai.core.schemas import BetIntent, Recommendation, Settings
from betai.db import models as m
from betai.execution import lambda_handler
from betai.execution.queue import SqsIntentHandoff, build_message, parse_message
from betai.services.execution import (
    PaperOnlyRegistry,
    execute_queued_intent,
    log_failure,
    queue_worker_deps,
    reconcile_job_deps,
)
from betai.services.reconciliation import reconcile_unresolved
from betai.services.settings import get_settings, save_settings
from fakes import Crash, ScriptedBookmaker, counting_paper


class FakeQueue:
    """Stands in for SQS: records every body it is asked to send. Can be told to fail."""

    def __init__(self, fail: bool = False) -> None:
        self.bodies: list[str] = []
        self.fail = fail

    def send_message(self, **kw: Any) -> dict[str, str]:
        if self.fail:
            raise TimeoutError("queue endpoint timed out")
        assert kw["QueueUrl"] == QUEUE_URL
        self.bodies.append(kw["MessageBody"])
        return {"MessageId": str(uuid.uuid4())}


QUEUE_URL = "https://sqs.eu-north-1.amazonaws.com/123456789012/bet-ai-test-execution"


def queue_env(env_factory: Make, *, fail: bool = False) -> tuple[ApiEnv, FakeQueue]:
    q = FakeQueue(fail=fail)
    env = env_factory(seeded=True, handoff=SqsIntentHandoff(QUEUE_URL, client=q))
    return env, q


def sqs_event(*bodies: str) -> dict[str, Any]:
    return {
        "Records": [
            {"messageId": f"m-{i}", "body": b, "eventSource": "aws:sqs"} for i, b in enumerate(bodies)
        ]
    }


def run_worker(
    env: ApiEnv, *bodies: str, adapter: ScriptedBookmaker | None = None, minutes: float = 1.2
) -> dict[str, Any]:
    return lambda_handler.handler(
        sqs_event(*bodies),
        None,
        session_scope=session_scope(env),
        adapters=AdapterRegistry(adapter) if adapter else None,
        now=lambda: at(minutes),
    )


def intent_row(env: ApiEnv, intent_id: str) -> m.BetIntent:
    with env.session() as s:
        return s.scalars(select(m.BetIntent).where(m.BetIntent.id == intent_id)).one()


def bets_for(env: ApiEnv, intent_id: str) -> list[m.Bet]:
    with env.session() as s:
        return list(s.scalars(select(m.Bet).where(m.Bet.bet_intent_id == intent_id)))


def accept_queued(env: ApiEnv, rec: Recommendation) -> BetIntent:
    status, body = accept(env, rec)
    assert status == 200 and body["outcome"] == "SUBMITTED", body
    return parse(BetIntent, body["betIntent"])


def set_money(env: ApiEnv, **money: Any) -> None:
    with env.session() as s:
        wire = get_settings(s, "local-user").model_dump(by_alias=True, mode="json")
        wire["money"].update(money)
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()


def ignored_codes(env: ApiEnv, intent_id: str) -> list[str]:
    with env.session() as s:
        rows = s.scalars(
            select(m.AuditEvent).where(
                m.AuditEvent.entity_id == intent_id, m.AuditEvent.action == "BET_QUEUE_MESSAGE_IGNORED"
            )
        ).all()
        return [r.data["code"] for r in rows]


def test_accept_stores_the_intent_sends_only_its_id_and_answers_pending(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    assert bi.state == "SUBMISSION_PENDING" and bi.mode == "PAPER"
    assert bi.platform_reference is None and bi.accepted_odds is None
    # The message is the intent id and nothing else: no stake, odds, user or market.
    assert [json.loads(b) for b in q.bodies] == [{"intentId": bi.id}]
    row = intent_row(env, bi.id)
    assert row.submit_claimed_at is None  # no adapter was asked yet
    assert bets_for(env, bi.id) == []
    # The tip is not marked as bet yet, and a second click is refused while the first is pending.
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    assert len(q.bodies) == 1


def test_the_worker_places_the_queued_paper_bet_through_the_same_state_machine(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    paper = counting_paper()
    assert run_worker(env, *q.bodies, adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 1
    # The adapter got the stored intent: stake and odds from the database.
    assert paper.seen[0].id == bi.id
    assert paper.seen[0].stake == bi.stake and paper.seen[0].requested_odds == bi.requested_odds
    view = env.client.get(f"/v1/bets/{bi.id}").json()
    assert view["state"] == "BOOKMAKER_ACCEPTED"
    assert view["platformReference"].startswith("PAPER-")
    assert [h["to"] for h in view["history"]] == [
        "CREATED",
        "AWAITING_USER",
        "ACCEPTED_BY_USER",
        "REVALIDATING",
        "SUBMISSION_PENDING",
        "BOOKMAKER_ACCEPTED",
    ]
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "ACCEPTED"
    assert len(bets_for(env, bi.id)) == 1
    assert intent_row(env, bi.id).submit_claimed_at is not None
    with env.session() as s:
        actions = {a.action for a in s.scalars(select(m.AuditEvent).where(m.AuditEvent.entity_id == bi.id))}
    assert {"BET_INTENT_CREATED", "BET_SUBMISSION_PENDING", "BET_BOOKMAKER_ACCEPTED"} <= actions


def test_the_default_worker_uses_the_paper_adapter(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    assert run_worker(env, *q.bodies) == {"batchItemFailures": []}
    assert intent_row(env, bi.id).state == "BOOKMAKER_ACCEPTED"
    assert bets_for(env, bi.id)[0].raw_response["simulated"] is True


def test_the_in_process_path_takes_the_claim_with_the_pending_state(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    _, body = accept(env, awaiting_tips(env)[0])
    bi = parse(BetIntent, body["betIntent"])
    assert bi.state == "BOOKMAKER_ACCEPTED"
    assert intent_row(env, bi.id).submit_claimed_at is not None


def test_a_duplicate_delivery_never_submits_twice(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    paper = counting_paper()
    body = q.bodies[0]
    # Twice in one batch and once more later.
    assert run_worker(env, body, body, adapter=paper) == {"batchItemFailures": []}
    assert run_worker(env, body, adapter=paper, minutes=1.5) == {"batchItemFailures": []}
    assert paper.submits == 1
    assert len(bets_for(env, bi.id)) == 1
    assert ignored_codes(env, bi.id) == ["NOT_PENDING", "NOT_PENDING"]


def test_concurrent_workers_on_the_same_message_submit_once(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    gate = threading.Event()
    paper = counting_paper(gate=gate)
    start = threading.Barrier(3)
    finished = threading.Semaphore(0)
    results: list[str] = []
    errors: list[BaseException] = []

    def work() -> None:
        try:
            start.wait(30)
            with env.factory() as s:
                results.append(
                    execute_queued_intent(
                        queue_worker_deps(s, lambda: at(1.2), AdapterRegistry(paper)), bi.id
                    ).code
                )
        except BaseException as err:  # pragma: no cover - surfaced by the assert below
            errors.append(err)
        finally:
            finished.release()

    threads = [threading.Thread(target=work) for _ in range(3)]
    for t in threads:
        t.start()
    # One worker holds the claim and waits inside submit. The other two must get their answer
    # while it is there, so the gate opens only after both have finished.
    assert paper.entered.wait(30), "no worker reached the submit"
    assert finished.acquire(timeout=30) and finished.acquire(timeout=30), "the other workers hung"
    gate.set()
    for t in threads:
        t.join(timeout=30)
        assert not t.is_alive(), "a worker did not finish"
    assert errors == []
    assert len(results) == 3
    assert paper.submits == 1
    assert sorted(results).count("SUBMITTED") == 1
    assert set(results) <= {"SUBMITTED", "ALREADY_CLAIMED", "NOT_PENDING"}
    assert intent_row(env, bi.id).state == "BOOKMAKER_ACCEPTED"


def test_a_message_after_a_crash_mid_submit_is_ignored_and_reconciliation_marks_it_unclear(
    env_factory: Make,
) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    dying = counting_paper("crash")
    with pytest.raises(Crash), env.factory() as s:
        execute_queued_intent(queue_worker_deps(s, lambda: at(1.2), AdapterRegistry(dying)), bi.id)
    row = intent_row(env, bi.id)
    assert row.state == "SUBMISSION_PENDING" and row.submit_claimed_at is not None
    # The claim was committed before the adapter call: a redelivery never submits again.
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper, minutes=1.5) == {"batchItemFailures": []}
    assert paper.submits == 0
    assert ignored_codes(env, bi.id) == ["ALREADY_CLAIMED"]
    # The bet MAY exist, so reconciliation makes it SUBMISSION_UNKNOWN (never FAILED).
    with env.factory() as s:
        reconcile_unresolved(reconcile_job_deps(s, lambda: at(5)))
    assert intent_row(env, bi.id).state == "SUBMISSION_UNKNOWN"


def test_an_unknown_intent_id_goes_to_the_dead_letter_queue_and_changes_nothing(env_factory: Make) -> None:
    env, _ = queue_env(env_factory)
    paper = counting_paper()
    with env.session() as s:
        before = s.scalars(select(m.AuditEvent.id)).all()
    out = run_worker(env, build_message(str(uuid.uuid4())), adapter=paper)
    assert out == {"batchItemFailures": [{"itemIdentifier": "m-0"}]}
    assert paper.submits == 0
    with env.session() as s:
        assert s.scalars(select(m.AuditEvent.id)).all() == before


@pytest.mark.parametrize(
    "body",
    [
        "not json",
        "[]",
        "{}",
        json.dumps({"intentId": 42}),
        json.dumps({"intentId": ""}),
        json.dumps({"intentId": "x" * 65}),
        json.dumps({"intentId": "'; drop table bet_intents; --"}),
        json.dumps({"id": "abc"}),
    ],
)
def test_a_malformed_message_goes_to_the_dead_letter_queue(env_factory: Make, body: str) -> None:
    env, _ = queue_env(env_factory)
    paper = counting_paper()
    assert run_worker(env, body, adapter=paper) == {"batchItemFailures": [{"itemIdentifier": "m-0"}]}
    assert paper.submits == 0


def test_a_message_for_an_intent_in_the_wrong_state_is_ignored(env_factory: Make) -> None:
    # Placed in process (BOOKMAKER_ACCEPTED): a message naming it must not do anything.
    env = env_factory(seeded=True)
    _, body = accept(env, awaiting_tips(env)[0])
    bi = parse(BetIntent, body["betIntent"])
    paper = counting_paper()
    assert run_worker(env, build_message(bi.id), adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    assert intent_row(env, bi.id).state == "BOOKMAKER_ACCEPTED"
    assert ignored_codes(env, bi.id) == ["NOT_PENDING"]


def test_extra_fields_in_a_message_are_ignored(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    forged = json.dumps(
        {
            "intentId": bi.id,
            "stake": {"amount": "999.00", "currency": "EUR"},
            "odds": "50.00",
            "userId": "someone-else",
            "mode": "LIVE",
        }
    )
    paper = counting_paper()
    assert run_worker(env, forged, adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 1
    placed = paper.seen[0]
    assert placed.stake == bi.stake and placed.requested_odds == bi.requested_odds and placed.mode == "PAPER"
    bet = bets_for(env, bi.id)[0]
    assert bet.stake == Decimal(bi.stake.amount) and bet.mode == "PAPER"
    assert parse_message(forged) == bi.id


def test_an_adapter_timeout_becomes_submission_unknown_and_blocks_a_second_bet(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    slow = counting_paper("raise")
    assert run_worker(env, q.bodies[0], adapter=slow) == {"batchItemFailures": []}
    assert slow.submits == 1
    view = env.client.get(f"/v1/bets/{bi.id}").json()
    assert view["state"] == "SUBMISSION_UNKNOWN"
    assert bets_for(env, bi.id) == []
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    # No blind retry: a redelivery of the message does not submit again.
    assert run_worker(env, q.bodies[0], adapter=slow, minutes=1.5) == {"batchItemFailures": []}
    assert slow.submits == 1


def test_live_settings_refuse_a_queued_message_before_any_adapter_call(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    set_money(env, mode="LIVE")
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    row = intent_row(env, bi.id)
    assert row.state == "FAILED" and "Real-money betting is switched off" in (row.state_reason or "")


def test_a_live_intent_is_refused_and_never_reaches_an_adapter(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    with env.session() as s:
        s.execute(update(m.BetIntent).where(m.BetIntent.id == bi.id).values(mode="LIVE"))
        s.commit()
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    assert intent_row(env, bi.id).state == "FAILED"
    assert bets_for(env, bi.id) == []


def test_the_worker_registry_offers_paper_only() -> None:
    live_looking = counting_paper()
    live_looking.mode = "LIVE"

    assert PaperOnlyRegistry(AdapterRegistry(counting_paper())).for_mode("LIVE", "DemoBook Alpha") is None
    assert PaperOnlyRegistry(AdapterRegistry(live_looking)).for_mode("PAPER", "DemoBook Alpha") is None
    assert PaperOnlyRegistry(AdapterRegistry()).for_read("cloudbet", "ODDS_FEED") is None


def test_stop_betting_fails_a_queued_message_and_the_tip_can_be_tried_again_later(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    assert env.client.post("/v1/stop", json={"stopped": True}).status_code == 200
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    row = intent_row(env, bi.id)
    assert row.state == "FAILED" and row.state_reason == "Stopped by STOP BETTING. Nothing was placed."
    # Nothing was placed, so the stake is free again and the tip may be accepted once betting resumes.
    assert env.client.post("/v1/stop", json={"stopped": False}).status_code == 200
    again = accept_queued(env, rec)
    assert again.id != bi.id and again.state == "SUBMISSION_PENDING"


def test_a_queued_bet_of_a_turned_off_account_is_not_placed(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    with env.session() as s:
        s.execute(update(m.User).where(m.User.id == "local-user").values(status="DISABLED"))
        s.commit()
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    row = intent_row(env, bi.id)
    assert row.state == "FAILED" and row.state_reason == "This account was turned off. Nothing was placed."


def test_a_message_that_arrives_too_late_is_not_placed(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper, minutes=4) == {"batchItemFailures": []}
    assert paper.submits == 0
    row = intent_row(env, bi.id)
    assert row.state == "FAILED" and "waited too long" in (row.state_reason or "")


def test_changed_market_terms_after_the_click_are_not_placed(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    with env.session() as s:
        market_id = s.scalars(
            select(m.MarketSelection.market_id)
            .join(m.Recommendation, m.Recommendation.market_selection_id == m.MarketSelection.id)
            .where(m.Recommendation.id == rec.id)
        ).one()
        s.execute(
            update(m.Market)
            .where(m.Market.id == market_id)
            .values(settlement_rules=m.Market.settlement_rules + " Extra rule.")
        )
        s.commit()
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    assert intent_row(env, bi.id).state == "FAILED"
    with env.session() as s:
        failed = s.scalars(
            select(m.AuditEvent).where(m.AuditEvent.entity_id == bi.id, m.AuditEvent.action == "BET_FAILED")
        ).one()
    assert failed.data["code"] == "TERMS_CHANGED" and failed.data["sent"] is False


def test_a_changed_stake_in_the_database_is_caught_by_the_terms_hash(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])
    with env.session() as s:
        s.execute(update(m.BetIntent).where(m.BetIntent.id == bi.id).values(stake=Decimal("400.00")))
        s.commit()
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    assert intent_row(env, bi.id).state == "FAILED"


def test_a_failed_send_closes_the_intent_as_not_placed(env_factory: Make) -> None:
    env, q = queue_env(env_factory, fail=True)
    rec = awaiting_tips(env)[0]
    status, body = accept(env, rec)
    assert status == 200 and body["outcome"] == "SUBMITTED"
    bi = parse(BetIntent, body["betIntent"])
    assert bi.state == "FAILED" and "could not pass this paper bet on" in (bi.state_reason or "")
    assert intent_row(env, bi.id).submit_claimed_at is not None
    # If the message did get through after all, the worker ignores it.
    paper = counting_paper()
    assert run_worker(env, build_message(bi.id), adapter=paper) == {"batchItemFailures": []}
    assert paper.submits == 0
    # Nothing was placed, so a new click (new key) may try again.
    q.fail = False
    assert accept_queued(env, rec).state == "SUBMISSION_PENDING"


def test_reconciliation_closes_a_queued_bet_that_was_never_sent(env_factory: Make) -> None:
    env, q = queue_env(env_factory)
    rec = awaiting_tips(env)[0]
    bi = accept_queued(env, rec)
    with env.factory() as s:
        summary = reconcile_unresolved(reconcile_job_deps(s, lambda: at(1.5)))
    assert summary.waiting == 1  # still fresh: the message may be on its way
    with env.factory() as s:
        summary = reconcile_unresolved(reconcile_job_deps(s, lambda: at(5)))
    assert summary.failed == 1
    row = intent_row(env, bi.id)
    assert row.state == "FAILED" and "never sent" in (row.state_reason or "")
    # A late delivery (for example a DLQ redrive) is ignored.
    paper = counting_paper()
    assert run_worker(env, q.bodies[0], adapter=paper, minutes=6) == {"batchItemFailures": []}
    assert paper.submits == 0


def test_a_worker_error_leaves_the_intent_unclaimed_and_goes_to_the_dlq(
    env_factory: Make,
) -> None:
    env, q = queue_env(env_factory)
    bi = accept_queued(env, awaiting_tips(env)[0])

    def broken() -> AbstractContextManager[Session]:
        raise ConnectionError("database unreachable")

    out = lambda_handler.handler(sqs_event(q.bodies[0]), None, session_scope=broken, now=lambda: at(1.2))
    assert out == {"batchItemFailures": [{"itemIdentifier": "m-0"}]}
    row = intent_row(env, bi.id)
    assert row.state == "SUBMISSION_PENDING" and row.submit_claimed_at is None


def test_the_handoff_is_in_process_unless_configured() -> None:
    cfg = load_config({"STAGE": "local"})
    assert cfg.execution_handoff == "in-process" and cfg.execution_queue_url is None


def test_the_queue_handoff_needs_a_queue_url() -> None:
    base = {"STAGE": "local", "EXECUTION_HANDOFF": "queue"}
    with pytest.raises(ConfigError, match="EXECUTION_QUEUE_URL"):
        load_config(base)
    with pytest.raises(ConfigError, match="EXECUTION_QUEUE_URL"):
        load_config({**base, "EXECUTION_QUEUE_URL": "http://example.test/queue"})
    with pytest.raises(ConfigError, match="EXECUTION_HANDOFF"):
        load_config({"STAGE": "local", "EXECUTION_HANDOFF": "sometimes"})
    cfg = load_config({**base, "EXECUTION_QUEUE_URL": QUEUE_URL})
    assert cfg.execution_handoff == "queue" and cfg.execution_queue_url == QUEUE_URL


def test_the_create_app_default_picks_the_queue_sender_from_the_config() -> None:
    from betai.api.app import _default_handoff

    assert _default_handoff(load_config({"STAGE": "local"})) is None
    sender = _default_handoff(
        load_config({"STAGE": "local", "EXECUTION_HANDOFF": "queue", "EXECUTION_QUEUE_URL": QUEUE_URL})
    )
    assert isinstance(sender, SqsIntentHandoff) and sender.queue_url == QUEUE_URL


def test_the_message_body_is_the_intent_id_only() -> None:
    q = FakeQueue()
    SqsIntentHandoff(QUEUE_URL, client=q).send("0b9c2f1e-1111-4222-8333-444455556666")
    assert q.bodies == ['{"intentId":"0b9c2f1e-1111-4222-8333-444455556666"}']
    with pytest.raises(ValueError):
        build_message("not an id!")


def test_a_failure_is_logged_with_its_type_and_frames_but_never_its_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Database errors print their bound parameters (ids, keys, stakes); none of that may reach a log.
    values = {"key": "idem-123", "stake": "25.00"}

    def fail() -> None:
        raise ValueError(f"parameters {values}")  # the source line in the frames names no value

    logger = logging.getLogger("betai.execution.test")
    try:
        fail()
    except ValueError as err:
        with caplog.at_level(logging.WARNING, logger="betai.execution.test"):
            log_failure(logger, "it failed", err, extra={"code": "ERROR_ValueError"})
    (record,) = caplog.records
    text = record.getMessage()
    assert text.startswith("it failed (ValueError)")
    assert "in fail" in text
    assert "idem-123" not in text and "25.00" not in text
    assert record.exc_info is None and record.levelno == logging.WARNING
    assert record.__dict__["code"] == "ERROR_ValueError"


@pytest.mark.parametrize(
    ("raw", "level"),
    [(None, logging.INFO), ("debug", logging.DEBUG), ("trace", logging.DEBUG), ("warn", logging.WARNING),
     ("silent", logging.CRITICAL + 10), ("nonsense", logging.INFO)],
)  # fmt: skip
def test_the_worker_reads_log_level_like_the_api(raw: str | None, level: int) -> None:
    assert lambda_handler._log_level(raw) == level
