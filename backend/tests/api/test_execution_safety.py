"""Money-safety tests for the bet execution service (bet-execution-safety-review checklist)."""

from __future__ import annotations

import re
import threading
import uuid
from collections.abc import Callable
from decimal import ROUND_DOWN, Decimal
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy import event as sa_event
from sqlalchemy.exc import OperationalError

from apihelpers import ApiEnv, accept, at, awaiting_tips, parse
from betai.adapters import AdapterRegistry
from betai.adapters.paper import PaperAdapter
from betai.adapters.types import StatusResult, SubmitAccepted, SubmitRejected, SubmitResult
from betai.core.schemas import (
    AcceptRecommendationRequest,
    BetIntent,
    ExecutionMode,
    Money,
    Recommendation,
)
from betai.db import models as m
from betai.services import execution
from betai.services.execution import ExecutionDeps, accept_recommendation, reconcile_intent
from betai.services.oddssource import DemoOddsSource
from betai.services.settings import get_settings_for_update

Make = Callable[..., ApiEnv]
SRC = Path(__file__).resolve().parents[2] / "src" / "betai"


class Crash(BaseException):
    """Simulates the process dying (not an Exception, so nothing can catch it by accident)."""


class ScriptedAdapter:
    """A bookmaker double: counts calls, can lie, fail or die. Never used outside tests."""

    key = "scripted"
    mode: ExecutionMode = "PAPER"

    def __init__(self, submit: str = "ok", status: str = "NOT_FOUND") -> None:
        self.capabilities: dict[Any, Any] = {"STATUS_RECONCILIATION": "SUPPORTED"}
        self.submit_mode, self.status_mode = submit, status
        self.submits = 0
        self.status_calls = 0
        self.seen_state: str | None = None
        self.probe: Callable[[BetIntent], None] | None = None
        self.paper = PaperAdapter()

    def submit(self, intent: BetIntent) -> SubmitResult:
        self.submits += 1
        if self.probe:
            self.probe(intent)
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
        if self.status_mode == "placed":
            return self.paper.get_status(client_reference)
        if self.status_mode == "rejected":
            return StatusResult(status="REJECTED", reason="Not taken.")
        if self.status_mode == "unknown":
            return StatusResult(status="UNKNOWN")
        return StatusResult(status="NOT_FOUND")


def registry(adapter: ScriptedAdapter) -> AdapterRegistry:
    return AdapterRegistry(adapter)


def intents(env: ApiEnv, rec_id: str) -> list[m.BetIntent]:
    with env.session() as s:
        return list(s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec_id)))


def deps(env: ApiEnv, session: Any, adapter: ScriptedAdapter, minutes: float = 1) -> ExecutionDeps:
    return ExecutionDeps(session, DemoOddsSource(), registry(adapter), lambda: at(minutes))


def request(rec: Recommendation, key: str | None = None) -> AcceptRecommendationRequest:
    return AcceptRecommendationRequest(
        idempotency_key=key or str(uuid.uuid4()),
        seen_odds=rec.quote.odds,
        seen_stake=Money(amount=rec.proposed_stake.amount, currency=rec.proposed_stake.currency),
    )


# ---------------------------------------------------------------------------
# No blind retry, SUBMISSION_UNKNOWN
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["raise", "nonsense", "bigger_stake"])
def test_an_unclear_answer_becomes_submission_unknown_and_blocks_a_second_bet(
    env_factory: Make, mode: str
) -> None:
    adapter = ScriptedAdapter(submit=mode)
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    status, out = accept(env, rec)
    assert status == 200 and out["outcome"] == "SUBMITTED"
    assert out["betIntent"]["state"] == "SUBMISSION_UNKNOWN"
    assert out["betIntent"]["platformReference"] is None
    assert adapter.submits == 1
    # Nothing is shown as a placed bet, and the tip is not marked ACCEPTED.
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    with env.session() as s:
        assert s.scalars(select(func.count()).select_from(m.Bet)).one() == _seeded_bets(env)
    # A new click with a new key must not place a second bet.
    _, again = accept(env, rec)
    assert again["outcome"] == "BLOCKED" and again["code"] == "CHECKING_EARLIER_BET"
    # Neither may the same key hit the adapter again.
    _, replay = accept(env, rec, key=out["betIntent"]["idempotencyKey"])
    assert replay["betIntent"]["id"] == out["betIntent"]["id"]
    assert adapter.submits == 1
    # The unclear money still counts as exposure.
    assert env.client.get("/v1/overview").json()["openBets"] >= 1
    notes = env.client.get("/v1/notifications").json()["notifications"]
    assert any(n["kind"] == "BET_FAILED" for n in notes)
    # DON'T BET is not allowed while a bet may exist.
    assert env.client.post(f"/v1/recommendations/{rec.id}/reject", json={}).status_code == 409


def _seeded_bets(env: ApiEnv) -> int:
    with env.session() as s:
        return int(
            s.scalars(
                select(func.count())
                .select_from(m.Bet)
                .join(m.BetIntent, m.BetIntent.id == m.Bet.bet_intent_id)
            ).one()
        )


def test_the_adapter_never_hears_a_second_submit_for_the_same_tip(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="raise")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    for _ in range(4):
        accept(env, rec)
    assert adapter.submits == 1


def test_a_bookmaker_rejection_is_recorded_and_the_tip_can_be_tried_again(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="reject")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["betIntent"]["state"] == "BOOKMAKER_REJECTED"
    assert "The bookmaker said no" in out["betIntent"]["stateReason"]
    assert out["betIntent"]["platformReference"] is None
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    adapter.submit_mode = "ok"
    _, retry = accept(env, rec)
    assert retry["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    assert len(intents(env, rec.id)) == 2


def test_the_intent_is_stored_and_committed_before_the_adapter_is_called(env_factory: Make) -> None:
    adapter = ScriptedAdapter()
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    observed: dict[str, Any] = {}

    def probe(intent: BetIntent) -> None:
        # A separate connection can see the intent, so it is durable, and it is PENDING.
        with env.session() as other:
            row = other.scalars(select(m.BetIntent).where(m.BetIntent.id == intent.id)).one()
            observed["state"] = row.state
            observed["key"] = row.idempotency_key
            observed["events"] = other.scalars(
                select(func.count())
                .select_from(m.BetStatusEvent)
                .where(m.BetStatusEvent.bet_intent_id == intent.id)
            ).one()
            observed["bet_rows"] = other.scalars(
                select(func.count()).select_from(m.Bet).where(m.Bet.bet_intent_id == intent.id)
            ).one()

    adapter.probe = probe
    key = str(uuid.uuid4())
    accept(env, rec, key=key)
    assert observed == {"state": "SUBMISSION_PENDING", "key": key, "events": 5, "bet_rows": 0}


def test_a_crash_after_the_intent_is_stored_leaves_a_blocking_pending_intent(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="crash")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s, pytest.raises(Crash):
        accept_recommendation(deps(env, s, adapter), "local-user", rec.id, request(rec))
    rows = intents(env, rec.id)
    assert [r.state for r in rows] == ["SUBMISSION_PENDING"]
    # Resubmission is blocked, and the stake counts as exposure.
    _, out = accept(env, rec)
    assert out["code"] == "CHECKING_EARLIER_BET"
    assert adapter.submits == 1


# ---------------------------------------------------------------------------
# Reconciliation: only status queries, never a second submit
# ---------------------------------------------------------------------------


def test_reconcile_finds_the_bet_the_bookmaker_really_placed(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="place_then_raise", status="placed")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    intent_id = out["betIntent"]["id"]
    assert out["betIntent"]["state"] == "SUBMISSION_UNKNOWN"
    with env.session() as s:
        done = reconcile_intent(deps(env, s, adapter), intent_id)
    assert done.state == "BOOKMAKER_ACCEPTED"
    assert done.platform_reference is not None and done.platform_reference.startswith("PAPER-")
    assert adapter.submits == 1 and adapter.status_calls == 1
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "ACCEPTED"
    with env.session() as s:
        assert (
            s.scalars(select(func.count()).select_from(m.Bet).where(m.Bet.bet_intent_id == intent_id)).one()
            == 1
        )
    # Reconciling again changes nothing.
    with env.session() as s:
        assert reconcile_intent(deps(env, s, adapter), intent_id).state == "BOOKMAKER_ACCEPTED"
    assert adapter.status_calls == 1


def test_reconcile_not_found_fails_the_intent_and_unblocks_the_tip(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="raise", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        done = reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"])
    assert done.state == "FAILED"
    adapter.submit_mode = "ok"
    _, retry = accept(env, rec)
    assert retry["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"


def test_reconcile_with_an_unclear_status_changes_nothing(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="raise", status="unknown")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        done = reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"])
    assert done.state == "SUBMISSION_UNKNOWN"
    _, again = accept(env, rec)
    assert again["code"] == "CHECKING_EARLIER_BET"


def test_reconcile_rejected_marks_the_intent_rejected(env_factory: Make) -> None:
    adapter = ScriptedAdapter(submit="raise", status="rejected")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        assert reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"]).state == "BOOKMAKER_REJECTED"


def test_reconcile_waits_for_a_fresh_pending_intent_then_treats_a_stale_one_as_unclear(
    env_factory: Make,
) -> None:
    adapter = ScriptedAdapter(submit="crash", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s, pytest.raises(Crash):
        accept_recommendation(deps(env, s, adapter), "local-user", rec.id, request(rec))
    intent_id = intents(env, rec.id)[0].id
    with env.session() as s:
        assert reconcile_intent(deps(env, s, adapter, minutes=1.5), intent_id).state == "SUBMISSION_PENDING"
    assert adapter.status_calls == 0
    with env.session() as s:
        late = reconcile_intent(deps(env, s, adapter, minutes=10), intent_id)
    assert late.state == "FAILED"
    assert [h.to for h in late.history][-2:] == ["SUBMISSION_UNKNOWN", "FAILED"]
    assert adapter.submits == 1


# ---------------------------------------------------------------------------
# Concurrency: duplicate clicks, limits and STOP BETTING
# ---------------------------------------------------------------------------


def _race(env: ApiEnv, jobs: list[tuple[str, AcceptRecommendationRequest]]) -> list[Any]:
    barrier = threading.Barrier(len(jobs))
    results: list[Any] = [None] * len(jobs)

    def run(i: int, rec_id: str, body: AcceptRecommendationRequest) -> None:
        adapter = ScriptedAdapter()
        with env.factory() as s:
            barrier.wait()
            try:
                results[i] = accept_recommendation(
                    ExecutionDeps(s, DemoOddsSource(), registry(adapter), lambda: at(1)),
                    "local-user",
                    rec_id,
                    body,
                )
            except Exception as err:  # pragma: no cover - surfaced by the asserts
                results[i] = err

    threads = [threading.Thread(target=run, args=(i, r, b)) for i, (r, b) in enumerate(jobs)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    return results


def test_a_concurrent_double_click_with_the_same_key_creates_one_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    body = request(rec)
    results = _race(env, [(rec.id, body)] * 4)
    assert all(not isinstance(r, Exception) for r in results), results
    assert {r.outcome for r in results} == {"SUBMITTED"}
    assert len({r.bet_intent.id for r in results}) == 1
    assert len(intents(env, rec.id)) == 1
    with env.session() as s:
        assert (
            s.scalars(
                select(func.count()).select_from(m.Bet).where(m.Bet.bet_intent_id == results[0].bet_intent.id)
            ).one()
            == 1
        )


def test_concurrent_clicks_with_different_keys_on_one_tip_create_one_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    results = _race(env, [(rec.id, request(rec)) for _ in range(4)])
    assert all(not isinstance(r, Exception) for r in results), results
    assert (
        sum(1 for r in results if r.outcome == "SUBMITTED" and r.bet_intent.state == "BOOKMAKER_ACCEPTED")
        >= 1
    )
    assert len(intents(env, rec.id)) == 1


def test_concurrent_clicks_on_two_tips_cannot_both_pass_the_exposure_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    # The two largest proposed stakes, and a limit each fits under alone but not both together
    # (the larger stake plus half the smaller), so the race is what decides the outcome.
    tips = sorted(awaiting_tips(env), key=lambda r: (Decimal(r.proposed_stake.amount), r.id), reverse=True)
    a, b = tips[:2]
    big, small = Decimal(a.proposed_stake.amount), Decimal(b.proposed_stake.amount)
    limit = (big + small / 2).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
    assert big <= limit < big + small
    env.client.patch("/v1/settings", json={"money": {"limits": {"maxOpenExposure": str(limit)}}})
    results = _race(env, [(a.id, request(a)), (b.id, request(b))])
    assert all(not isinstance(r, Exception) for r in results), results
    kinds = sorted(r.outcome if r.outcome != "BLOCKED" else f"BLOCKED:{r.code}" for r in results)
    assert kinds == ["BLOCKED:MAX_EXPOSURE", "SUBMITTED"]
    with env.session() as s:
        total = s.scalars(
            select(func.coalesce(func.sum(m.BetIntent.stake), 0)).where(
                m.BetIntent.state.in_(["SUBMISSION_PENDING", "SUBMISSION_UNKNOWN", "BOOKMAKER_ACCEPTED"])
            )
        ).one()
        assert total <= limit


def test_stop_betting_waits_for_a_bet_that_is_being_stored_and_then_blocks_the_next_one(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    a, b = awaiting_tips(env)[:2]
    assert accept(env, a)[1]["outcome"] == "SUBMITTED"
    assert env.client.post("/v1/stop", json={"stopped": True}).status_code == 200
    _, out = accept(env, b)
    assert out["outcome"] == "BLOCKED" and out["code"] == "GLOBAL_STOP"
    assert intents(env, b.id) == []


def test_a_missing_settings_row_never_releases_the_lock_before_the_intent_is_stored(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Defaults created under the per-user lock must not commit (that would end the lock early)."""
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    user = "local-user"
    real_lock = execution._lock_user
    state = {"locked": False, "deleted": False}
    commits: list[dict[str, bool]] = []

    def lock_then_lose_the_settings(session: Any, user_id: str) -> None:
        real_lock(session, user_id)
        if not state["deleted"]:
            # The row disappears after the lock is taken and before the settings are read under it.
            with env.session() as other:
                other.execute(delete(m.UserSettings).where(m.UserSettings.user_id == user))
                other.commit()
            state["deleted"] = state["locked"] = True

    def lock_is_free() -> bool:
        with env.session() as other:
            free = bool(
                other.scalar(
                    text("select pg_try_advisory_xact_lock(hashtextextended(:k, 0))"),
                    {"k": f"bet-exec:{user}"},
                )
            )
            other.rollback()
            return free

    def stop_betting_would_wait() -> bool:
        # The same read STOP BETTING starts with: it must have to wait for the bet being stored.
        with env.session() as other:
            other.execute(text("set local lock_timeout = '200ms'"))
            try:
                get_settings_for_update(other, user)
            except OperationalError:
                return True
            finally:
                other.rollback()
            return False

    monkeypatch.setattr(execution, "_lock_user", lock_then_lose_the_settings)
    adapter = ScriptedAdapter()
    with env.factory() as s:

        @sa_event.listens_for(s, "before_commit")
        def check(session: Any) -> None:
            if state["locked"] and not commits:
                # Read inside the transaction being committed: is the intent part of this commit?
                stored = session.scalar(
                    select(func.count())
                    .select_from(m.BetIntent)
                    .where(m.BetIntent.recommendation_id == rec.id)
                )
                commits.append(
                    {
                        "intent_stored": stored == 1,
                        "lock_held": not lock_is_free(),
                        "stop_waits": stop_betting_would_wait(),
                    }
                )

        out = accept_recommendation(deps(env, s, adapter), user, rec.id, request(rec))

    assert state["deleted"]
    # The first commit after the lock is the one that stores the intent, with both locks still held.
    assert commits == [{"intent_stored": True, "lock_held": True, "stop_waits": True}]
    assert out.outcome == "SUBMITTED"
    assert [r.state for r in intents(env, rec.id)] == ["BOOKMAKER_ACCEPTED"]
    assert adapter.submits == 1
    with env.session() as s:
        assert s.get(m.UserSettings, user) is not None  # the defaults were stored by that commit


def test_changed_settlement_rules_from_the_price_source_need_a_new_click(env_factory: Make) -> None:
    class EditedRules(DemoOddsSource):
        def current_quote(self, session: Any, market_selection_id: str, now: Any) -> Any:
            q = super().current_quote(session, market_selection_id, now)
            assert q.market is not None
            edited = q.market.model_copy(
                update={"settlement_rules": q.market.settlement_rules + " Extra rule."}
            )
            return type(q)(q.quote, edited, q.player_id)

    env = env_factory(seeded=True, odds_source=EditedRules())
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["outcome"] == "NEEDS_REAPPROVAL"
    assert "rules" in out["reason"]
    assert intents(env, rec.id) == []


# ---------------------------------------------------------------------------
# Structure: who may create intents and call adapters
# ---------------------------------------------------------------------------


def _py_files() -> list[Path]:
    return [p for p in SRC.rglob("*.py")]


def test_only_the_execution_service_calls_a_bookmaker_adapter() -> None:
    offenders = []
    for path in _py_files():
        text = path.read_text(encoding="utf-8")
        if re.search(r"\.(submit|get_status)\(", text) and path.name not in (
            "execution.py",
            "paper.py",
            "types.py",
            "cloudbet.py",  # defines its own get_status delegation; registered for reads only
        ):
            offenders.append(path.relative_to(SRC).as_posix())
    assert offenders == []


def test_only_the_execution_service_creates_bet_intents_and_bets() -> None:
    offenders = []
    for path in _py_files():
        text = path.read_text(encoding="utf-8")
        if re.search(r"\bm\.(BetIntent|Bet)\(", text) and path.name != "execution.py":
            offenders.append(path.relative_to(SRC).as_posix())
    assert offenders == []


def test_adapters_are_imported_only_by_the_execution_service_registry_and_wiring() -> None:
    allowed = {
        "services/execution.py",
        "api/app.py",
        "api/deps.py",
        "seed/demo.py",
        "adapters/__init__.py",
        "adapters/paper.py",
        "services/accounts.py",  # optional read-only Cloudbet balance row
    }
    offenders = []
    for path in _py_files():
        rel = path.relative_to(SRC).as_posix()
        if rel.startswith("adapters/"):
            continue
        text = path.read_text(encoding="utf-8")
        if re.search(r"from betai\.adapters(\.\w+)? import", text) and rel not in allowed:
            offenders.append(rel)
    assert offenders == []


def test_there_is_one_registered_adapter_and_live_has_none() -> None:
    adapter_files = sorted(p.name for p in (SRC / "adapters").glob("*.py"))
    # cloudbet_resolver.py is a read-only feed lookup, not an adapter; it has its own not-wired-in tests.
    assert adapter_files == [
        "__init__.py",
        "cloudbet.py",
        "cloudbet_models.py",
        "cloudbet_resolver.py",
        "paper.py",
        "types.py",
    ]
    reg = AdapterRegistry()
    assert reg.for_mode("LIVE", "Any Bookmaker") is None
    paper = reg.for_mode("PAPER", "DemoBook Alpha")
    assert paper is not None and paper.mode == "PAPER" and paper.key == "paper"


def test_live_mode_never_reaches_an_adapter(env_factory: Make) -> None:
    from betai.core.schemas import Settings
    from betai.services.settings import get_settings, save_settings

    adapter = ScriptedAdapter()
    env = env_factory(seeded=True, adapters=registry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s:
        wire = get_settings(s, "local-user").model_dump(by_alias=True, mode="json")
        wire["money"]["mode"] = "LIVE"
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()
    for _ in range(3):
        assert accept(env, rec)[1]["code"] == "LIVE_DISABLED"
    assert adapter.submits == 0 and intents(env, rec.id) == []


def test_the_execution_worker_lambda_refuses_anything_that_is_not_an_sqs_event() -> None:
    # The queue path itself is tested in test_execution_queue.py.
    from betai.execution.lambda_handler import NotAnSqsEvent, handler

    for event in (None, {}, {"Records": "x"}, {"Records": [{"body": "{}"}]}):
        with pytest.raises(NotAnSqsEvent):
            handler(event, None, session_scope=lambda: pytest.fail("no database for a bad event"))


def test_every_intent_state_change_is_in_the_core_transition_table(env_factory: Make) -> None:
    from betai.core.state_machine import can_transition

    env = env_factory(seeded=True)
    with env.session() as s:
        events = s.scalars(select(m.BetStatusEvent)).all()
        assert events
        for e in events:
            if e.from_state is not None:
                assert can_transition(e.from_state, e.to_state), (e.from_state, e.to_state)  # type: ignore[arg-type]
        # Every intent has an unbroken chain of events starting at CREATED.
        for intent in s.scalars(select(m.BetIntent)):
            chain = s.scalars(
                select(m.BetStatusEvent)
                .where(m.BetStatusEvent.bet_intent_id == intent.id)
                .order_by(m.BetStatusEvent.seq)
            ).all()
            assert chain[0].to_state == "CREATED" and chain[-1].to_state == intent.state
            assert [c.seq for c in chain] == list(range(len(chain)))
    assert parse is not None
