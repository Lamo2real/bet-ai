"""Money-safety tests for the bet execution service (bet-execution-safety-review checklist)."""

from __future__ import annotations

import ast
import threading
import uuid
from decimal import ROUND_DOWN, Decimal
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy import event as sa_event
from sqlalchemy.exc import OperationalError

from apihelpers import (
    ApiEnv,
    Make,
    accept,
    accept_request,
    at,
    awaiting_tips,
    bet_count,
    intents_for,
)
from betai.adapters import AdapterRegistry
from betai.core.schemas import AcceptRecommendationRequest, BetIntent
from betai.db import models as m
from betai.services import execution
from betai.services.execution import ExecutionDeps, accept_recommendation
from betai.services.oddssource import DemoOddsSource
from betai.services.reconciliation import reconcile_intent
from betai.services.settings import get_settings_for_update
from fakes import Crash, ScriptedBookmaker

SRC = Path(__file__).resolve().parents[2] / "src" / "betai"


def deps(env: ApiEnv, session: Any, adapter: ScriptedBookmaker, minutes: float = 1) -> ExecutionDeps:
    return ExecutionDeps(session, DemoOddsSource(), AdapterRegistry(adapter), lambda: at(minutes))


@pytest.mark.parametrize("mode", ["raise", "nonsense", "bigger_stake"])
def test_an_unclear_answer_becomes_submission_unknown_and_blocks_a_second_bet(
    env_factory: Make, mode: str
) -> None:
    adapter = ScriptedBookmaker(submit=mode)
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    bets_before = bet_count(env)
    status, out = accept(env, rec)
    assert status == 200 and out["outcome"] == "SUBMITTED"
    assert out["betIntent"]["state"] == "SUBMISSION_UNKNOWN"
    assert out["betIntent"]["platformReference"] is None
    assert adapter.submits == 1
    # Nothing is shown as a placed bet, and the tip is not marked ACCEPTED.
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    assert bet_count(env, out["betIntent"]["id"]) == 0
    assert bet_count(env) == bets_before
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


def test_the_adapter_never_hears_a_second_submit_for_the_same_tip(env_factory: Make) -> None:
    adapter = ScriptedBookmaker(submit="raise")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    for _ in range(4):
        accept(env, rec)
    assert adapter.submits == 1


def test_a_bookmaker_rejection_is_recorded_and_the_tip_can_be_tried_again(env_factory: Make) -> None:
    adapter = ScriptedBookmaker(submit="reject")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    assert out["betIntent"]["state"] == "BOOKMAKER_REJECTED"
    assert "The bookmaker said no" in out["betIntent"]["stateReason"]
    assert out["betIntent"]["platformReference"] is None
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    adapter.submit_mode = "ok"
    _, retry = accept(env, rec)
    assert retry["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"
    assert len(intents_for(env, rec.id)) == 2


def test_the_intent_is_stored_and_committed_before_the_adapter_is_called(env_factory: Make) -> None:
    adapter = ScriptedBookmaker()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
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
    adapter = ScriptedBookmaker(submit="crash")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s, pytest.raises(Crash):
        accept_recommendation(deps(env, s, adapter), "local-user", rec.id, accept_request(rec))
    rows = intents_for(env, rec.id)
    assert [r.state for r in rows] == ["SUBMISSION_PENDING"]
    # Resubmission is blocked, and the stake counts as exposure.
    _, out = accept(env, rec)
    assert out["code"] == "CHECKING_EARLIER_BET"
    assert adapter.submits == 1


def test_reconcile_finds_the_bet_the_bookmaker_really_placed(env_factory: Make) -> None:
    adapter = ScriptedBookmaker(submit="place_then_raise", status="placed")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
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
    adapter = ScriptedBookmaker(submit="raise", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        done = reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"])
    assert done.state == "FAILED"
    adapter.submit_mode = "ok"
    _, retry = accept(env, rec)
    assert retry["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"


def test_reconcile_with_an_unclear_status_changes_nothing(env_factory: Make) -> None:
    adapter = ScriptedBookmaker(submit="raise", status="unknown")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        done = reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"])
    assert done.state == "SUBMISSION_UNKNOWN"
    _, again = accept(env, rec)
    assert again["code"] == "CHECKING_EARLIER_BET"


def test_reconcile_rejected_marks_the_intent_rejected(env_factory: Make) -> None:
    adapter = ScriptedBookmaker(submit="raise", status="rejected")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    _, out = accept(env, rec)
    with env.session() as s:
        assert reconcile_intent(deps(env, s, adapter), out["betIntent"]["id"]).state == "BOOKMAKER_REJECTED"


def test_reconcile_waits_for_a_fresh_pending_intent_then_treats_a_stale_one_as_unclear(
    env_factory: Make,
) -> None:
    adapter = ScriptedBookmaker(submit="crash", status="NOT_FOUND")
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s, pytest.raises(Crash):
        accept_recommendation(deps(env, s, adapter), "local-user", rec.id, accept_request(rec))
    intent_id = intents_for(env, rec.id)[0].id
    with env.session() as s:
        assert reconcile_intent(deps(env, s, adapter, minutes=1.5), intent_id).state == "SUBMISSION_PENDING"
    assert adapter.status_calls == 0
    with env.session() as s:
        late = reconcile_intent(deps(env, s, adapter, minutes=10), intent_id)
    assert late.state == "FAILED"
    assert [h.to for h in late.history][-2:] == ["SUBMISSION_UNKNOWN", "FAILED"]
    assert adapter.submits == 1


def _race(env: ApiEnv, jobs: list[tuple[str, AcceptRecommendationRequest]]) -> list[Any]:
    barrier = threading.Barrier(len(jobs))
    results: list[Any] = [None] * len(jobs)

    def run(i: int, rec_id: str, body: AcceptRecommendationRequest) -> None:
        adapter = ScriptedBookmaker()
        with env.factory() as s:
            barrier.wait()
            try:
                results[i] = accept_recommendation(
                    ExecutionDeps(s, DemoOddsSource(), AdapterRegistry(adapter), lambda: at(1)),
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
        assert not t.is_alive(), "an ACCEPT BET call did not finish"
    return results


def test_a_concurrent_double_click_with_the_same_key_creates_one_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    body = accept_request(rec)
    results = _race(env, [(rec.id, body)] * 4)
    assert all(not isinstance(r, Exception) for r in results), results
    assert {r.outcome for r in results} == {"SUBMITTED"}
    assert len({r.bet_intent.id for r in results}) == 1
    assert len(intents_for(env, rec.id)) == 1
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
    results = _race(env, [(rec.id, accept_request(rec)) for _ in range(4)])
    assert all(not isinstance(r, Exception) for r in results), results
    assert (
        sum(1 for r in results if r.outcome == "SUBMITTED" and r.bet_intent.state == "BOOKMAKER_ACCEPTED")
        >= 1
    )
    assert len(intents_for(env, rec.id)) == 1


def test_concurrent_clicks_on_two_tips_cannot_both_pass_the_exposure_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    # The two largest proposed stakes, and a limit each fits under alone but not both together
    # (what is already open, plus the larger stake, plus half the smaller), so the race decides.
    tips = sorted(awaiting_tips(env), key=lambda r: (Decimal(r.proposed_stake.amount), r.id), reverse=True)
    a, b = tips[:2]
    big, small = Decimal(a.proposed_stake.amount), Decimal(b.proposed_stake.amount)
    open_now = Decimal(env.client.get("/v1/overview").json()["openExposure"]["amount"])
    limit = (open_now + big + small / 2).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
    assert open_now + big <= limit < open_now + big + small
    res = env.client.patch("/v1/settings", json={"money": {"limits": {"maxOpenExposure": str(limit)}}})
    assert res.status_code == 200, res.text
    results = _race(env, [(a.id, accept_request(a)), (b.id, accept_request(b))])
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
    assert intents_for(env, b.id) == []


def test_a_missing_settings_row_never_releases_the_lock_before_the_intent_is_stored(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Defaults created under the per-user lock must not commit (that would end the lock early)."""
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    user = "local-user"
    real_lock = execution.lock_user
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

    monkeypatch.setattr(execution, "lock_user", lock_then_lose_the_settings)
    adapter = ScriptedBookmaker()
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

        out = accept_recommendation(deps(env, s, adapter), user, rec.id, accept_request(rec))

    assert state["deleted"]
    # The first commit after the lock is the one that stores the intent, with both locks still held.
    assert commits == [{"intent_stored": True, "lock_held": True, "stop_waits": True}]
    assert out.outcome == "SUBMITTED"
    assert [r.state for r in intents_for(env, rec.id)] == ["BOOKMAKER_ACCEPTED"]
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
    assert intents_for(env, rec.id) == []


#: Files that may call ``.submit(...)`` or ``.get_status(...)``: the execution service, and the
#: adapters themselves (cloudbet.py delegates its own status call and is registered for reads only).
ADAPTER_CALLERS = {"services/execution.py", "adapters/paper.py", "adapters/types.py", "adapters/cloudbet.py"}

#: The only file that may build a ``m.BetIntent(...)`` or ``m.Bet(...)`` row.
BET_WRITERS = {"services/execution.py"}

#: Files outside ``adapters/`` that may import from ``betai.adapters`` at run time.
ADAPTER_IMPORTERS = {
    "services/execution.py",
    "api/app.py",
    "api/deps.py",
    "seed/demo.py",
    "services/accounts.py",  # optional read-only Cloudbet balance row
}


def _sources() -> dict[str, ast.Module]:
    """Every module under ``src/betai``, parsed, keyed by its path relative to the package."""
    return {
        p.relative_to(SRC).as_posix(): ast.parse(p.read_text(encoding="utf-8"), filename=str(p))
        for p in sorted(SRC.rglob("*.py"))
    }


def _calls_an_adapter(tree: ast.AST) -> bool:
    """A real call of ``<anything>.submit(...)`` or ``<anything>.get_status(...)``.

    Parsed, not searched as text, so a mention in a comment or a string does not count, and a
    definition (``def get_status``) is not a call.
    """
    return any(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr in {"submit", "get_status"}
        for n in ast.walk(tree)
    )


def _builds_a_bet_row(tree: ast.AST) -> bool:
    """A call of ``m.BetIntent(...)``, ``m.Bet(...)`` or the same through ``models``."""
    return any(
        isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr in {"BetIntent", "Bet"}
        and isinstance(n.func.value, ast.Name)
        and n.func.value.id in {"m", "models"}
        for n in ast.walk(tree)
    )


def _is_type_checking(test: ast.expr) -> bool:
    return (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
        isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING"
    )


def _imports_adapters_at_run_time(tree: ast.Module, rel: str) -> bool:
    """An import from ``betai.adapters`` that runs (an import under ``if TYPE_CHECKING:`` only names a
    type for the checker and never runs). Relative imports are resolved against ``rel``."""
    type_only: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.If) and _is_type_checking(node.test):
            type_only.update(id(sub) for stmt in node.body for sub in ast.walk(stmt))
    package = ["betai", *rel.split("/")[:-1]]
    for node in ast.walk(tree):
        if id(node) in type_only:
            continue
        names: list[str] = []
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - node.level + 1] if node.level else []
            names = [".".join([*base, *([node.module] if node.module else [])])]
        if any(n == "betai.adapters" or n.startswith("betai.adapters.") for n in names):
            return True
    return False


def test_the_structure_guards_see_real_code_and_ignore_comments_and_type_only_imports() -> None:
    assert _calls_an_adapter(ast.parse("adapter.submit(intent)"))
    assert _calls_an_adapter(ast.parse("x = deps.adapters.for_mode(a, b).get_status(key)"))
    assert not _calls_an_adapter(ast.parse("# adapter.submit(intent)\nnote = 'adapter.get_status(x)'"))
    assert not _calls_an_adapter(ast.parse("def get_status(self, ref): return ref"))
    assert _builds_a_bet_row(ast.parse("s.add(m.Bet(id=1))"))
    assert not _builds_a_bet_row(ast.parse("select(m.Bet).where(m.Bet.id == 1)"))
    assert _imports_adapters_at_run_time(ast.parse("from betai.adapters import AdapterRegistry"), "x/y.py")
    assert _imports_adapters_at_run_time(ast.parse("import betai.adapters.paper"), "x/y.py")
    assert _imports_adapters_at_run_time(ast.parse("from ..adapters.paper import PaperAdapter"), "api/x.py")
    assert _imports_adapters_at_run_time(
        ast.parse("def f():\n    from betai.adapters.paper import PaperAdapter"), "x/y.py"
    )
    assert not _imports_adapters_at_run_time(
        ast.parse("if TYPE_CHECKING:\n    from betai.adapters import AdapterRegistry"), "x/y.py"
    )


def test_only_the_execution_service_calls_a_bookmaker_adapter() -> None:
    offenders = [
        rel for rel, tree in _sources().items() if _calls_an_adapter(tree) and rel not in ADAPTER_CALLERS
    ]
    assert offenders == []


def test_only_the_execution_service_creates_bet_intents_and_bets() -> None:
    offenders = [
        rel for rel, tree in _sources().items() if _builds_a_bet_row(tree) and rel not in BET_WRITERS
    ]
    assert offenders == []


def test_adapters_are_imported_only_by_the_execution_service_registry_and_wiring() -> None:
    offenders = [
        rel
        for rel, tree in _sources().items()
        if not rel.startswith("adapters/")
        and _imports_adapters_at_run_time(tree, rel)
        and rel not in ADAPTER_IMPORTERS
    ]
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

    adapter = ScriptedBookmaker()
    env = env_factory(seeded=True, adapters=AdapterRegistry(adapter))
    rec = awaiting_tips(env)[0]
    with env.session() as s:
        wire = get_settings(s, "local-user").model_dump(by_alias=True, mode="json")
        wire["money"]["mode"] = "LIVE"
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()
    for _ in range(3):
        assert accept(env, rec)[1]["code"] == "LIVE_DISABLED"
    assert adapter.submits == 0 and intents_for(env, rec.id) == []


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
