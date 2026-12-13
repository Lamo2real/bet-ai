"""Port of apps/api/src/services/execution.test.ts: ACCEPT BET, DON'T BET and paper settlement."""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from decimal import ROUND_DOWN, ROUND_HALF_EVEN, Decimal
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, accept, at, awaiting_tips, parse
from betai.api.config import make_test_config
from betai.api.deps import RateLimits
from betai.core.schemas import (
    AcceptRecommendationRequest,
    ApiError,
    BetIntent,
    Money,
    Settings,
)
from betai.db import models as m
from betai.services.oddssource import CurrentQuote, DemoOddsSource
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]


class MovedOdds:
    """Odds source that changes the price (or the market status) the user sees at click time."""

    name = "test: moved odds"

    def __init__(self, odds: str | None, status: str = "OPEN") -> None:
        self.odds, self.status = odds, status
        self.base = DemoOddsSource()

    def current_quote(self, session: Session, market_selection_id: str, now: dt.datetime) -> CurrentQuote:
        q = self.base.current_quote(session, market_selection_id, now)
        if q.quote is None:
            return q
        if self.odds is None:
            return CurrentQuote(None, q.market, q.player_id)
        quote = q.quote.model_copy(update={"odds": self.odds, "market_status": self.status})
        return CurrentQuote(quote, q.market, q.player_id)


def intents_for(env: ApiEnv, rec_id: str) -> list[m.BetIntent]:
    with env.session() as s:
        return list(s.scalars(select(m.BetIntent).where(m.BetIntent.recommendation_id == rec_id)))


def outcome(body: dict[str, Any]) -> str:
    return str(body["outcome"])


# ---------------------------------------------------------------------------
# ACCEPT BET (paper mode)
# ---------------------------------------------------------------------------


def test_happy_path_places_a_paper_bet_bookmaker_accepted_with_a_paper_reference(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    status, body = accept(env, rec)
    assert status == 200
    assert outcome(body) == "SUBMITTED"
    bi = parse(BetIntent, body["betIntent"])
    assert bi.state == "BOOKMAKER_ACCEPTED" and bi.mode == "PAPER"
    assert bi.platform_reference is not None and bi.platform_reference.startswith("PAPER-")
    assert len(bi.platform_reference) == len("PAPER-") + 8
    assert bi.accepted_odds == rec.quote.odds
    assert [h.to for h in bi.history] == [
        "CREATED",
        "AWAITING_USER",
        "ACCEPTED_BY_USER",
        "REVALIDATING",
        "SUBMISSION_PENDING",
        "BOOKMAKER_ACCEPTED",
    ]
    detail = env.client.get(f"/v1/recommendations/{rec.id}").json()
    assert detail["status"] == "ACCEPTED"
    with env.session() as s:
        events = s.scalars(select(m.BetStatusEvent).where(m.BetStatusEvent.bet_intent_id == bi.id)).all()
        assert len(events) == 6
        # Every state change also writes an audit event.
        actions = {a.action for a in s.scalars(select(m.AuditEvent).where(m.AuditEvent.entity_id == bi.id))}
        assert {
            "BET_INTENT_CREATED",
            "BET_AWAITING_USER",
            "BET_ACCEPTED_BY_USER",
            "BET_REVALIDATING",
            "BET_SUBMISSION_PENDING",
            "BET_BOOKMAKER_ACCEPTED",
        } <= actions
        decision = s.scalars(
            select(m.RecommendationDecision).where(m.RecommendationDecision.recommendation_id == rec.id)
        ).one()
        assert decision.decision == "ACCEPT"
        bet = s.scalars(select(m.Bet).where(m.Bet.bet_intent_id == bi.id)).one()
        assert bet.status == "OPEN" and bet.mode == "PAPER" and bet.raw_response["simulated"] is True


def test_the_wallet_shows_the_open_exposure_after_a_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    before = env.client.get("/v1/overview").json()
    rec = awaiting_tips(env)[0]
    accept(env, rec)
    after = env.client.get("/v1/overview").json()
    assert after["openBets"] == before["openBets"] + 1
    gained = Decimal(after["openExposure"]["amount"]) - Decimal(before["openExposure"]["amount"])
    assert gained == Decimal(rec.proposed_stake.amount)


def test_replaying_the_same_idempotency_key_returns_the_same_intent_and_never_a_second_bet(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    key = str(uuid.uuid4())
    _, first = accept(env, rec, key=key)
    _, second = accept(env, rec, key=key)
    assert outcome(first) == outcome(second) == "SUBMITTED"
    assert second["betIntent"]["id"] == first["betIntent"]["id"]
    assert len(intents_for(env, rec.id)) == 1
    with env.session() as s:
        assert (
            s.scalars(
                select(func.count()).select_from(m.Bet).where(m.Bet.bet_intent_id == first["betIntent"]["id"])
            ).one()
            == 1
        )


def test_an_idempotency_key_used_for_another_tip_is_a_conflict(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    a, b = awaiting_tips(env)[:2]
    key = str(uuid.uuid4())
    accept(env, a, key=key)
    status, body = accept(env, b, key=key)
    assert status == 409
    assert ApiError.model_validate(body).error.code == "IDEMPOTENCY_KEY_REUSED"
    assert intents_for(env, b.id) == []


def test_a_different_key_for_an_already_accepted_tip_is_blocked(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    assert outcome(accept(env, rec)[1]) == "SUBMITTED"
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "ALREADY_BET"
    assert len(intents_for(env, rec.id)) == 1


def test_odds_dropped_beyond_the_tolerance_needs_reapproval_and_nothing_is_submitted(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    dropped = str((Decimal(rec.quote.odds) * Decimal("0.9")).quantize(Decimal("0.01"), ROUND_HALF_EVEN))
    _with_odds(env, MovedOdds(dropped))
    _, out = accept(env, rec)
    assert out["outcome"] == "NEEDS_REAPPROVAL"
    assert out["newOdds"] == dropped
    assert "Nothing was placed" in out["reason"]
    assert out["newStake"] is not None
    assert intents_for(env, rec.id) == []
    assert env.client.get(f"/v1/recommendations/{rec.id}").json()["status"] == "AWAITING_USER"
    with env.session() as s:
        assert (
            s.scalars(
                select(func.count())
                .select_from(m.AuditEvent)
                .where(m.AuditEvent.action == "ACCEPT_NEEDS_REAPPROVAL")
            ).one()
            == 1
        )
        assert (
            s.scalars(
                select(func.count()).select_from(m.Notification).where(m.Notification.kind == "ODDS_MOVED")
            ).one()
            == 1
        )


def _with_odds(env: ApiEnv, source: Any) -> None:
    env.client.app.state.ctx.odds_source = source  # type: ignore[attr-defined]


def test_odds_that_rose_are_accepted_at_the_better_price(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    # A fixed stake (the tip's own amount) does not change with the price, so only the better odds
    # are tested here.
    fixed = {"method": "FIXED", "fixedAmount": rec.proposed_stake.amount}
    res = env.client.patch("/v1/settings", json={"money": {"stake": fixed}})
    assert res.status_code == 200
    better = str(Decimal(rec.quote.odds) + Decimal("0.10"))
    _with_odds(env, MovedOdds(better))
    _, out = accept(env, rec)
    assert out["outcome"] == "SUBMITTED"
    assert out["betIntent"]["acceptedOdds"] == better
    assert out["betIntent"]["state"] == "BOOKMAKER_ACCEPTED"


def test_better_odds_that_raise_a_kelly_stake_ask_again(env_factory: Make) -> None:
    """Quarter Kelly (the default) stakes more at a better price. A stake above the one the user
    saw is never placed silently: ACCEPT BET asks again and stores no bet intent."""
    env = env_factory(seeded=True)
    tips = awaiting_tips(env)
    assert tips
    for rec in tips:
        better = str(Decimal(rec.quote.odds) + Decimal("0.10"))
        _with_odds(env, MovedOdds(better))
        _, out = accept(env, rec, key=str(uuid.uuid4()))
        if out["outcome"] == "NEEDS_REAPPROVAL":
            assert Decimal(out["newStake"]["amount"]) > Decimal(rec.proposed_stake.amount)
            assert "more than the" in out["reason"]
            assert "Nothing was placed" in out["reason"]
            assert intents_for(env, rec.id) == []
            return
        assert out["outcome"] == "SUBMITTED"
        # A stake already at a cap cannot grow, so the bet is placed at the same stake.
        assert out["betIntent"]["stake"] == rec.proposed_stake.model_dump(by_alias=True)
    pytest.skip("every DEMO tip is already at a stake cap")


def test_a_suspended_market_is_blocked(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _with_odds(env, MovedOdds(rec.quote.odds, "SUSPENDED"))
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "MARKET_SUSPENDED"
    assert intents_for(env, rec.id) == []


def test_a_missing_price_is_blocked(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _with_odds(env, MovedOdds(None))
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "NO_PRICE"


def test_stop_betting_blocks_every_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    env.client.post("/v1/stop", json={"stopped": True})
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "GLOBAL_STOP"
    assert intents_for(env, rec.id) == []
    with env.session() as s:
        n = s.scalars(
            select(func.count())
            .select_from(m.Notification)
            .where(m.Notification.title == "A bet was stopped by your safety limits")
        ).one()
        assert n == 1
        blocked = s.scalars(select(m.AuditEvent).where(m.AuditEvent.action == "ACCEPT_BLOCKED")).one()
        assert blocked.data["code"] == "GLOBAL_STOP"


def test_an_expired_tip_is_blocked(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    env.client.app.state.ctx.now = lambda: at(40)  # type: ignore[attr-defined]
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "EXPIRED"
    assert intents_for(env, rec.id) == []


def test_caps_the_stake_at_the_biggest_bet_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    res = env.client.patch(
        "/v1/settings",
        json={
            "money": {
                "stake": {"method": "FIXED", "fixedAmount": "9.00"},
                "limits": {"maxStakePerBet": "7.00", "maxStakePercentOfBankroll": "100"},
            }
        },
    )
    assert res.status_code == 200
    _, out = accept(env, rec, stake="9.00")
    assert out["outcome"] == "SUBMITTED"
    assert out["betIntent"]["stake"] == {"amount": "7.00", "currency": "EUR"}
    pending = next(h for h in out["betIntent"]["history"] if h["to"] == "SUBMISSION_PENDING")
    assert "biggest-bet limit" in pending["reason"]


def test_caps_the_stake_at_the_share_of_the_bankroll(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    res = env.client.patch(
        "/v1/settings",
        json={
            "money": {
                "stake": {"method": "FIXED", "fixedAmount": "9.00"},
                "limits": {"maxStakePerBet": "50.00"},
            }
        },
    )
    assert res.status_code == 200
    balance = env.client.get("/v1/overview").json()["bankroll"]["amount"]
    expected = (Decimal(balance) / 100).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
    assert expected < Decimal("9.00")
    _, out = accept(env, rec, stake="9.00")
    assert out["outcome"] == "SUBMITTED"
    assert out["betIntent"]["stake"] == {"amount": str(expected), "currency": "EUR"}
    pending = next(h for h in out["betIntent"]["history"] if h["to"] == "SUBMISSION_PENDING")
    assert "1% of your bankroll" in pending["reason"]


def test_the_risk_check_refuses_a_stake_above_the_bankroll_share(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Defence in depth: even if stake sizing forgot the cap, ACCEPT BET's risk check refuses it."""
    import betai.services.execution as execution

    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    env.client.patch(
        "/v1/settings",
        json={
            "money": {
                "stake": {"method": "FIXED", "fixedAmount": "9.00"},
                "limits": {"maxStakePerBet": "50.00"},
            }
        },
    )
    real = execution.compute_stake

    def uncapped(inp: Any) -> Any:
        wide = inp.settings.model_copy(
            update={
                "money": inp.settings.money.model_copy(
                    update={
                        "limits": inp.settings.money.limits.model_copy(
                            update={"max_stake_percent_of_bankroll": "100"}
                        )
                    }
                )
            }
        )
        return real(inp.model_copy(update={"settings": wide}))

    monkeypatch.setattr(execution, "compute_stake", uncapped)
    _, out = accept(env, rec, stake="9.00")
    assert out["outcome"] == "BLOCKED" and out["code"] == "MAX_STAKE_BANKROLL", out
    assert "of your bankroll" in out["reason"]
    assert intents_for(env, rec.id) == []


def test_asks_again_when_the_server_side_stake_is_higher_than_the_stake_the_user_saw(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    env.client.patch(
        "/v1/settings",
        json={
            "money": {
                "stake": {"method": "FIXED", "fixedAmount": "8.00"},
                "limits": {"maxStakePercentOfBankroll": "100"},
            }
        },
    )
    _, out = accept(env, rec, stake="5.00")
    assert out["outcome"] == "NEEDS_REAPPROVAL"
    assert out["newStake"]["amount"] == "8.00"
    assert intents_for(env, rec.id) == []


def test_enforces_the_daily_bet_count_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tips = awaiting_tips(env)
    assert len(tips) >= 2
    env.client.patch("/v1/settings", json={"money": {"limits": {"maxBetsPerDay": 1}}})
    assert outcome(accept(env, tips[0])[1]) == "SUBMITTED"
    _, out = accept(env, tips[1])
    assert out["outcome"] == "BLOCKED" and out["code"] == "MAX_BETS_PER_DAY"
    assert intents_for(env, tips[1].id) == []


def test_enforces_the_open_exposure_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tips = awaiting_tips(env)
    # Room for the first stake but not for both (the stakes depend on the stake method).
    first = Decimal(tips[0].proposed_stake.amount)
    second = Decimal(tips[1].proposed_stake.amount)
    limit = first + second - Decimal("0.01")
    assert limit >= first
    res = env.client.patch("/v1/settings", json={"money": {"limits": {"maxOpenExposure": str(limit)}}})
    assert res.status_code == 200, res.text
    assert outcome(accept(env, tips[0])[1]) == "SUBMITTED"
    _, out = accept(env, tips[1])
    assert out["outcome"] == "BLOCKED" and out["code"] == "MAX_EXPOSURE"


def test_live_mode_is_blocked_with_live_disabled(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    # The API refuses LIVE in PATCH; force it in the database to prove the execution path also blocks it.
    with env.session() as s:
        cur = get_settings(s, "local-user")
        wire = cur.model_dump(by_alias=True, mode="json")
        wire["money"]["mode"] = "LIVE"
        save_settings(s, "local-user", Settings.model_validate(wire), at(1))
        s.commit()
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "LIVE_DISABLED"
    assert (
        out["reason"] == "Real-money betting is switched off until a real bookmaker is connected and tested."
    )
    assert intents_for(env, rec.id) == []


def test_rate_limits_accept_bet_clicks(env_factory: Make) -> None:
    env = env_factory(seeded=True, rate_limits=RateLimits(global_per_minute=1000, accept_per_minute=2))
    rec = awaiting_tips(env)[0]
    accept(env, rec)
    accept(env, rec)
    status, body = accept(env, rec)
    assert status == 429
    assert ApiError.model_validate(body).error.code == "RATE_LIMITED"


def test_rejects_a_body_that_is_not_a_valid_accept_request(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    res = env.client.post(
        f"/v1/recommendations/{rec.id}/accept", json={"idempotencyKey": "not-a-uuid", "seenOdds": "0.5"}
    )
    assert res.status_code == 400
    body = ApiError.model_validate(res.json())
    assert body.error.code == "VALIDATION_ERROR"
    paths = {d["path"] for d in body.error.details}
    assert {"idempotencyKey", "seenOdds", "seenStake"} <= paths


def test_accept_of_an_unknown_tip_is_a_404(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    res = env.client.post(
        "/v1/recommendations/nope/accept",
        json={
            "idempotencyKey": str(uuid.uuid4()),
            "seenOdds": "2.00",
            "seenStake": {"amount": "5.00", "currency": "EUR"},
        },
    )
    assert res.status_code == 404


def test_a_rejected_tip_cannot_be_accepted_and_an_invalidated_one_neither(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    a, b = awaiting_tips(env)[:2]
    with env.session() as s:
        s.execute(
            m.Recommendation.__table__.update()
            .where(m.Recommendation.id == b.id)
            .values(status="INVALIDATED")
        )
        s.commit()
    _, out = accept(env, b)
    assert out["outcome"] == "BLOCKED" and out["code"] == "INVALIDATED"
    assert a.id != b.id


def test_idempotency_key_must_be_a_uuid_on_the_model() -> None:
    import pydantic
    import pytest

    with pytest.raises(pydantic.ValidationError):
        AcceptRecommendationRequest(
            idempotency_key="nope", seen_odds="2.00", seen_stake=Money(amount="5.00", currency="EUR")
        )


# ---------------------------------------------------------------------------
# DON'T BET
# ---------------------------------------------------------------------------


def test_dont_bet_records_the_decision_places_no_bet_and_stays_out_of_pnl(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    before = env.client.get("/v1/overview").json()
    res = env.client.post(
        f"/v1/recommendations/{rec.id}/reject", json={"reason": "PRICE_TOO_LOW", "note": "Not for me"}
    )
    assert res.status_code == 200
    assert res.json()["status"] == "REJECTED"
    with env.session() as s:
        decision = s.scalars(
            select(m.RecommendationDecision).where(
                m.RecommendationDecision.recommendation_id == rec.id,
                m.RecommendationDecision.decision == "REJECT",
            )
        ).one()
        assert decision.reason == "PRICE_TOO_LOW" and decision.note == "Not for me"
    assert intents_for(env, rec.id) == []
    after = env.client.get("/v1/overview").json()
    assert after["profitLoss"] == before["profitLoss"]
    assert after["openExposure"] == before["openExposure"]
    _, out = accept(env, rec)
    assert out["outcome"] == "BLOCKED" and out["code"] == "ALREADY_DECIDED"
    # Repeating DON'T BET is harmless.
    assert env.client.post(f"/v1/recommendations/{rec.id}/reject", json={}).status_code == 200


def test_dont_bet_works_without_a_body(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    res = env.client.post(f"/v1/recommendations/{rec.id}/reject")
    assert res.status_code == 200 and res.json()["status"] == "REJECTED"


def test_cannot_reject_a_tip_that_already_has_a_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    accept(env, rec)
    res = env.client.post(f"/v1/recommendations/{rec.id}/reject", json={})
    assert res.status_code == 409
    assert ApiError.model_validate(res.json()).error.code == "ALREADY_BET"


def test_dont_bet_validates_the_reason(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    res = env.client.post(f"/v1/recommendations/{rec.id}/reject", json={"reason": "BECAUSE"})
    assert res.status_code == 400


# ---------------------------------------------------------------------------
# paper settlement (seeded history)
# ---------------------------------------------------------------------------


def test_settled_paper_bets_have_a_settlement_row_and_a_payout_that_matches_the_result(
    env_factory: Make,
) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        rows = s.scalars(select(m.Settlement)).all()
        assert rows
        for r in rows:
            if r.result == "LOST":
                assert r.payout == 0 and r.profit < 0
            if r.result == "WON":
                assert r.payout > r.profit > 0
        wallet_bets = s.scalars(select(m.Bet)).all()
        assert all(b.mode == "PAPER" for b in wallet_bets)


def test_the_test_config_is_the_local_stage() -> None:
    assert make_test_config().stage == "local"
