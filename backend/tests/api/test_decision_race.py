"""DON'T BET and ACCEPT BET on the same pick record one decision, never both."""

from __future__ import annotations

import datetime as dt
import threading
from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import func, select, update

from apihelpers import (
    ApiEnv,
    Make,
    accept_body,
    accept_request,
    at,
    awaiting_tips,
    intents_for,
    wait_until,
    waiting_on_a_lock,
)
from betai.adapters import AdapterRegistry
from betai.core.schemas import RejectRecommendationRequest
from betai.db import models as m
from betai.services.execution import ExecutionDeps, accept_recommendation, lock_user, reject_recommendation
from betai.services.oddssource import CurrentQuote, DemoOddsSource
from fakes import ScriptedBookmaker

USER = "local-user"


class HookedOdds(DemoOddsSource):
    """Runs ``hook`` once while ACCEPT BET is fetching the current price (after the first checks)."""

    def __init__(self, hook: Callable[[], None]) -> None:
        self.hook = hook

    def current_quote(self, session: Any, market_selection_id: str, now: dt.datetime) -> CurrentQuote:
        self.hook()
        return super().current_quote(session, market_selection_id, now)


def _deps(
    session: Any, odds: DemoOddsSource, adapter: ScriptedBookmaker, minutes: float = 1
) -> ExecutionDeps:
    return ExecutionDeps(session, odds, AdapterRegistry(adapter), lambda: at(1))


def _accept_with_hook(env: ApiEnv, rec_id: str, body: Any, hook: Callable[[], None]) -> Any:
    adapter = ScriptedBookmaker()
    with env.factory() as s:
        out = accept_recommendation(_deps(s, HookedOdds(hook), adapter), USER, rec_id, body)
    assert adapter.submits == (1 if out.outcome == "SUBMITTED" else 0)
    return out


def _decisions(env: ApiEnv, rec_id: str) -> list[str]:
    with env.session() as s:
        return list(
            s.scalars(
                select(m.RecommendationDecision.decision).where(
                    m.RecommendationDecision.recommendation_id == rec_id
                )
            )
        )


def _audit_count(env: ApiEnv, action: str) -> int:
    with env.session() as s:
        return int(
            s.scalars(
                select(func.count()).select_from(m.AuditEvent).where(m.AuditEvent.action == action)
            ).one()
        )


def test_dont_bet_committed_during_accept_stops_the_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    rejected_before = _audit_count(env, "RECOMMENDATION_REJECTED")  # the DEMO seed has some
    created_before = _audit_count(env, "BET_INTENT_CREATED")

    def reject_now() -> None:
        with env.factory() as s:
            reject_recommendation(
                _deps(s, DemoOddsSource(), ScriptedBookmaker()),
                USER,
                rec.id,
                RejectRecommendationRequest(reason=None, note=None),
            )

    out = _accept_with_hook(env, rec.id, accept_request(rec), reject_now)
    assert out.outcome == "BLOCKED" and out.code == "ALREADY_DECIDED"
    assert "Don't bet" in out.reason
    assert intents_for(env, rec.id) == []
    assert _decisions(env, rec.id) == ["REJECT"]
    assert _audit_count(env, "RECOMMENDATION_REJECTED") == rejected_before + 1
    assert _audit_count(env, "BET_INTENT_CREATED") == created_before


def test_a_tip_invalidated_during_accept_stops_the_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]

    def invalidate() -> None:
        with env.factory() as s:
            s.execute(
                update(m.Recommendation).where(m.Recommendation.id == rec.id).values(status="INVALIDATED")
            )
            s.commit()

    out = _accept_with_hook(env, rec.id, accept_request(rec), invalidate)
    assert out.outcome == "BLOCKED" and out.code == "INVALIDATED"
    assert intents_for(env, rec.id) == []
    assert _decisions(env, rec.id) == []


def test_a_tip_that_expires_during_accept_stops_the_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    clock = {"minutes": 1.0}

    def expire() -> None:
        with env.factory() as s:
            s.execute(
                update(m.Recommendation)
                .where(m.Recommendation.id == rec.id)
                .values(expires_at=at(1) + dt.timedelta(seconds=1))
            )
            s.commit()
        clock["minutes"] = 5.0

    adapter = ScriptedBookmaker()
    with env.factory() as s:
        out = accept_recommendation(
            ExecutionDeps(s, HookedOdds(expire), AdapterRegistry(adapter), lambda: at(clock["minutes"])),
            USER,
            rec.id,
            accept_request(rec),
        )
    assert out.outcome == "BLOCKED" and out.code == "EXPIRED"
    assert adapter.submits == 0
    assert intents_for(env, rec.id) == []
    assert _decisions(env, rec.id) == []


def test_dont_bet_waits_for_the_user_lock_and_then_sees_the_bet(env_factory: Make) -> None:
    """While a bet is being created (user lock held) DON'T BET must queue, then be refused."""
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    rejected_before = _audit_count(env, "RECOMMENDATION_REJECTED")
    holder = env.factory()
    lock_user(holder, USER)  # stands in for ACCEPT BET inside its locked transaction
    done = threading.Event()
    result: list[Any] = []

    def reject() -> None:
        try:
            with env.factory() as s:
                result.append(
                    reject_recommendation(
                        _deps(s, DemoOddsSource(), ScriptedBookmaker()),
                        USER,
                        rec.id,
                        RejectRecommendationRequest(reason=None, note=None),
                    )
                )
        except Exception as err:
            result.append(err)
        finally:
            done.set()

    t = threading.Thread(target=reject)
    t.start()
    wait_until(lambda: done.is_set() or waiting_on_a_lock(env))
    assert not done.is_set(), "DON'T BET did not wait for the user lock"
    # The "bet" commits: the tip is accepted.
    holder.execute(update(m.Recommendation).where(m.Recommendation.id == rec.id).values(status="ACCEPTED"))
    holder.commit()
    holder.close()
    t.join(60)
    assert not t.is_alive(), "DON'T BET did not finish"
    assert len(result) == 1 and getattr(result[0], "status_code", None) == 409
    assert _decisions(env, rec.id) == []
    assert _audit_count(env, "RECOMMENDATION_REJECTED") == rejected_before


@pytest.mark.parametrize("order", ["reject_first", "accept_first"])
def test_one_decision_only_through_the_api(env_factory: Make, order: str) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    body = accept_body(rec)
    if order == "reject_first":
        assert env.client.post(f"/v1/recommendations/{rec.id}/reject", json={}).status_code == 200
        out = env.client.post(f"/v1/recommendations/{rec.id}/accept", json=body).json()
        assert out["outcome"] == "BLOCKED" and out["code"] == "ALREADY_DECIDED"
        assert _decisions(env, rec.id) == ["REJECT"]
    else:
        assert (
            env.client.post(f"/v1/recommendations/{rec.id}/accept", json=body).json()["outcome"]
            == "SUBMITTED"
        )
        assert env.client.post(f"/v1/recommendations/{rec.id}/reject", json={}).status_code == 409
        assert _decisions(env, rec.id) == ["ACCEPT"]
