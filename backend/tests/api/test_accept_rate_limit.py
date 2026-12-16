"""Per-user rate limits on ACCEPT BET and DON'T BET.

The limit is checked after sign-in and before the bet execution service, so a refused click
leaves no trace: no bet intent, no audit event, the tip stays where it was.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy import func, select

from apihelpers import ApiEnv, accept, awaiting_tips
from betai.api.auth import TokenClaims
from betai.api.config import CognitoConfig, make_test_config
from betai.api.deps import RateLimits
from betai.api.middleware import RequestLimiter
from betai.core.schemas import ApiError, Recommendation
from betai.db import models as m

Make = Callable[..., ApiEnv]

HIGH = 100_000

COGNITO = make_test_config(stage="dev", auth_mode="cognito", cognito=CognitoConfig("eu-north-1_x", "client"))


class TwoUsers:
    """``token-a`` signs in the seeded user (it owns the DEMO tips), ``token-b`` a second user."""

    def verify(self, token: str) -> TokenClaims:
        if token == "token-a":
            return TokenClaims(sub="local-user", username="alex")
        if token == "token-b":
            return TokenClaims(sub="other-user-sub", username="blair")
        raise ValueError("invalid")


def limits(*, accept_user: int = HIGH, reject_user: int = HIGH, accept_ip: int = HIGH) -> RateLimits:
    return RateLimits(
        global_per_minute=HIGH,
        accept_per_minute=accept_ip,
        accept_per_user_per_minute=accept_user,
        reject_per_user_per_minute=reject_user,
    )


def counts(env: ApiEnv) -> tuple[int, int]:
    with env.session() as s:
        intents = s.scalar(select(func.count()).select_from(m.BetIntent)) or 0
        audits = s.scalar(select(func.count()).select_from(m.AuditEvent)) or 0
    return intents, audits


def rec_status(env: ApiEnv, rec_id: str) -> str:
    with env.session() as s:
        row = s.get(m.Recommendation, rec_id)
        assert row is not None
        return str(row.status)


def accept_as(env: ApiEnv, rec: Recommendation, token: str) -> Any:
    return env.client.post(
        f"/v1/recommendations/{rec.id}/accept",
        headers={"authorization": f"Bearer {token}"},
        json={
            "idempotencyKey": str(uuid.uuid4()),
            "seenOdds": rec.quote.odds,
            "seenStake": {"amount": rec.proposed_stake.amount, "currency": rec.proposed_stake.currency},
        },
    )


def assert_rate_limited(status: int, body: dict[str, Any]) -> None:
    assert status == 429
    err = ApiError.model_validate(body).error
    assert err.code == "RATE_LIMITED"


# ---------------------------------------------------------------------------
# ACCEPT BET
# ---------------------------------------------------------------------------


def test_accept_clicks_under_the_per_user_limit_go_through(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_user=3))
    tips = awaiting_tips(env)
    assert len(tips) >= 3
    for rec in tips[:3]:
        status, body = accept(env, rec)
        assert status == 200, body
        assert body["outcome"] in {"SUBMITTED", "NEEDS_REAPPROVAL", "BLOCKED"}


def test_accept_over_the_per_user_limit_is_429_with_retry_after_and_no_trace(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_user=2))
    tips = awaiting_tips(env)
    assert len(tips) >= 3
    for rec in tips[:2]:
        assert accept(env, rec)[0] == 200
    target = tips[2]
    before = counts(env)
    status_before = rec_status(env, target.id)

    res = env.client.post(
        f"/v1/recommendations/{target.id}/accept",
        json={
            "idempotencyKey": str(uuid.uuid4()),
            "seenOdds": target.quote.odds,
            "seenStake": {"amount": target.proposed_stake.amount, "currency": target.proposed_stake.currency},
        },
    )
    assert_rate_limited(res.status_code, res.json())
    retry_after = int(res.headers["retry-after"])
    assert 1 <= retry_after <= 60
    # Nothing was written: no intent, no audit event, the tip is still waiting for the user.
    assert counts(env) == before
    with env.session() as s:
        assert s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == target.id)).all() == []
    assert rec_status(env, target.id) == status_before


def test_refused_accept_clicks_do_not_extend_the_wait(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_user=1))
    tips = awaiting_tips(env)
    assert accept(env, tips[0])[0] == 200
    for _ in range(5):
        assert accept(env, tips[1])[0] == 429
    # Only the one accepted click counts; refused clicks are not recorded.
    ctx = env.client.app.state.ctx  # type: ignore[attr-defined]
    assert len(ctx.limiter._hits["accept-user:local-user"]) == 1


def test_malformed_accept_requests_do_not_use_up_clicks(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_user=2))
    tips = awaiting_tips(env)
    for _ in range(5):
        res = env.client.post(f"/v1/recommendations/{tips[0].id}/accept", json={"bad": 1})
        assert res.status_code == 400
        assert ApiError.model_validate(res.json()).error.code == "VALIDATION_ERROR"
    assert accept(env, tips[0])[0] == 200
    assert accept(env, tips[1])[0] == 200


def test_malformed_dont_bet_requests_do_not_use_up_its_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(reject_user=1))
    tips = awaiting_tips(env)
    for _ in range(3):
        res = env.client.post(f"/v1/recommendations/{tips[0].id}/reject", json={"reason": 12345})
        assert res.status_code == 400
    assert env.client.post(f"/v1/recommendations/{tips[0].id}/reject", json={}).status_code == 200


def test_each_user_has_their_own_accept_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True, config=COGNITO, verifier=TwoUsers(), rate_limits=limits(accept_user=2))
    tips = _tips_as(env, "token-a")
    assert len(tips) >= 3

    # User B uses up their own clicks (on tips that are not theirs, so 404, but still counted).
    assert [accept_as(env, tips[0], "token-b").status_code for _ in range(3)] == [404, 404, 429]

    # User A is not affected by B's clicks.
    first = accept_as(env, tips[0], "token-a")
    assert first.status_code == 200 and first.json()["outcome"] == "SUBMITTED"
    assert accept_as(env, tips[1], "token-a").status_code == 200
    before = counts(env)
    assert_rate_limited(*_status_body(accept_as(env, tips[2], "token-a")))
    assert counts(env) == before


def test_the_per_address_accept_limit_still_applies(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_ip=1))
    tips = awaiting_tips(env)
    assert accept(env, tips[0])[0] == 200
    res = accept(env, tips[1])
    assert_rate_limited(*res)


def test_a_signed_out_accept_is_401_not_429(env_factory: Make) -> None:
    env = env_factory(seeded=True, config=COGNITO, verifier=TwoUsers(), rate_limits=limits(accept_user=1))
    rec = _tips_as(env, "token-a")[0]
    codes = [accept_as(env, rec, "bad-token").status_code for _ in range(3)]
    assert codes == [401, 401, 401]
    # Signed-out attempts never count against the signed-in user.
    assert accept_as(env, rec, "token-a").status_code == 200


# ---------------------------------------------------------------------------
# DON'T BET has its own bucket
# ---------------------------------------------------------------------------


def test_dont_bet_still_works_when_accept_clicks_are_used_up(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(accept_user=1))
    tips = awaiting_tips(env)
    assert accept(env, tips[0])[0] == 200
    assert accept(env, tips[1])[0] == 429
    assert env.client.post(f"/v1/recommendations/{tips[1].id}/reject", json={}).status_code == 200


def test_dont_bet_over_its_limit_is_429_and_does_not_block_accept(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=limits(reject_user=1))
    tips = awaiting_tips(env)
    assert env.client.post(f"/v1/recommendations/{tips[0].id}/reject", json={}).status_code == 200
    before = counts(env)
    res = env.client.post(f"/v1/recommendations/{tips[1].id}/reject", json={})
    assert_rate_limited(res.status_code, res.json())
    assert int(res.headers["retry-after"]) >= 1
    assert counts(env) == before
    assert rec_status(env, tips[1].id) == "AWAITING_USER"
    # ACCEPT BET has its own bucket.
    assert accept(env, tips[1])[0] == 200


# ---------------------------------------------------------------------------
# The limiter itself
# ---------------------------------------------------------------------------


def test_acquire_records_in_all_buckets_or_in_none() -> None:
    now = [0.0]
    limiter = RequestLimiter(window_seconds=60, clock=lambda: now[0])
    assert limiter.acquire([("a", 1), ("b", 5)]) is None
    # "a" is full, so "b" must not be counted either.
    assert limiter.acquire([("a", 1), ("b", 5)]) is not None
    assert len(limiter._hits["b"]) == 1


def test_acquire_reports_the_seconds_until_there_is_room() -> None:
    now = [0.0]
    limiter = RequestLimiter(window_seconds=60, clock=lambda: now[0])
    assert limiter.acquire([("k", 2)]) is None
    now[0] = 10.0
    assert limiter.acquire([("k", 2)]) is None
    now[0] = 25.0
    assert limiter.acquire([("k", 2)]) == 35.0  # the hit at 0 leaves the window at 60
    now[0] = 60.0
    assert limiter.acquire([("k", 2)]) is None
    now[0] = 61.0
    assert limiter.acquire([("k", 2)]) == 9.0  # now the hit at 10 is the one to wait for


def test_default_per_user_accept_limit_is_stricter_than_the_per_address_one() -> None:
    d = RateLimits()
    assert d.accept_per_user_per_minute < d.accept_per_minute
    assert d.reject_per_user_per_minute >= d.accept_per_user_per_minute


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _tips_as(env: ApiEnv, token: str) -> list[Recommendation]:
    from apihelpers import parse

    res = env.client.get(
        "/v1/recommendations",
        params={"status": "AWAITING_USER"},
        headers={"authorization": f"Bearer {token}"},
    )
    assert res.status_code == 200, res.text
    return [parse(Recommendation, r) for r in res.json()["recommendations"]]


def _status_body(res: Any) -> tuple[int, dict[str, Any]]:
    return res.status_code, res.json()
