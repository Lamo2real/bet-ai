"""The engine sizes stakes from the practice wallet and says how (staking update).

* Every new tip stores a short line on how its stake was sized and which cap cut it, and the API
  returns both.
* With no practice wallet the bankroll is unknown: the engine falls back to the fixed amount with a
  plain reason, never sizing a share or Kelly from an invented bankroll.

All data is fictional DEMO data in paper mode.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from apihelpers import ApiEnv, at, awaiting_tips
from betai.core.settings import merge_settings
from betai.db import models as m
from betai.services import engine
from betai.services.bets import WalletState, latest_wallet_state, paper_wallet
from betai.services.engine import EngineOptions, run_engine
from betai.services.settings import get_settings, save_settings

Make = Callable[..., ApiEnv]


def _run(env: ApiEnv, money: dict[str, Any]) -> tuple[list[m.Recommendation], Decimal | None]:
    with env.session() as s:
        user_id = s.scalars(select(m.User.id)).first()
        assert user_id is not None
        settings = merge_settings(get_settings(s, user_id), {"money": money})
        save_settings(s, user_id, settings, at(0))
        s.commit()
        wallet = paper_wallet(s, user_id)
        state = latest_wallet_state(s, wallet.id) if wallet else None
        balance = Decimal(state.balance) if state else None
        fixture_ids = list(s.scalars(select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED")).all())
        before = set(s.scalars(select(m.Recommendation.id)).all())
        run_engine(s, EngineOptions(user_id, at(5), fixture_ids, "DEMO"))
        s.commit()
        recs = [r for r in s.scalars(select(m.Recommendation)).all() if r.id not in before]
        s.expunge_all()
    return recs, balance


def test_new_tips_say_how_the_stake_was_sized(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    recs, balance = _run(
        env,
        {
            "stake": {"method": "FRACTIONAL_KELLY", "kellyFraction": "0.25"},
            "limits": {"maxStakePerBet": "50.00"},
        },
    )
    assert recs, "the DEMO seed should give at least one new tip"
    assert balance is not None
    cap = (balance / 100).quantize(Decimal("0.01"))
    for r in recs:
        assert r.stake_explanation is not None and r.stake_explanation.startswith(("Sized to ", "Capped at "))
        assert Decimal(r.proposed_stake) <= cap
        if r.stake_capped_by == "BANKROLL_PERCENT":
            assert r.stake_explanation == "Capped at your 1% limit"
    # The API returns both fields.
    by_id = {t.id: t for t in awaiting_tips(env)}
    shown = [by_id[r.id] for r in recs if r.id in by_id]
    assert shown
    for t in shown:
        assert t.stake_explanation is not None and t.stake_explanation.startswith(("Sized to ", "Capped at "))
        assert t.stake_capped_by in (None, "MAX_STAKE_PER_BET", "BANKROLL_PERCENT", "AVAILABLE_BALANCE")


@pytest.mark.parametrize(
    "stake",
    [
        {"method": "FRACTIONAL_KELLY", "kellyFraction": "0.25", "fixedAmount": "4.00"},
        {"method": "PERCENT_OF_BANKROLL", "percentOfBankroll": "50", "fixedAmount": "4.00"},
    ],
)
def test_without_a_practice_wallet_the_fixed_amount_is_used(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, stake: dict[str, str]
) -> None:
    env = env_factory(seeded=True)
    # Before the fix the engine sized from a made-up bankroll equal to the fixed amount
    # (half of EUR 4.00 = EUR 2.00 for the share method, a few cents for Kelly).
    monkeypatch.setattr(engine, "paper_wallet", lambda _s, _u: None)
    recs, _ = _run(env, {"stake": stake})
    assert recs
    for r in recs:
        assert Decimal(r.proposed_stake) == Decimal("4.00")
        assert r.stake_explanation == "Fixed EUR 4.00 (no practice wallet balance in EUR to size from)"
        assert r.stake_capped_by is None
        assert any("could not find a practice wallet balance in EUR" in reason for reason in r.reasons)


def _no_bet_reasons(env: ApiEnv) -> list[list[str]]:
    with env.session() as s:
        runs = s.scalars(select(m.StrategyRun).where(m.StrategyRun.outcome == "NO_BET")).all()
        return [list(r.reasons) for r in runs]


def test_a_rounding_step_above_the_cap_gives_no_bet_not_a_zero_stake_tip(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    # The DEMO wallet is far below EUR 1000, so the 1% cap is under one EUR 10.00 step.
    recs, balance = _run(env, {"stake": {"method": "FRACTIONAL_KELLY", "roundTo": "10.00"}})
    assert balance is not None and balance / 100 < Decimal("10.00")
    assert recs == []
    assert all(Decimal(t.proposed_stake.amount) > 0 for t in awaiting_tips(env))
    reasons = _no_bet_reasons(env)
    assert any(any("so there is no stake" in reason for reason in rs) for rs in reasons)


def test_an_empty_practice_wallet_gives_no_bet(env_factory: Make, monkeypatch: pytest.MonkeyPatch) -> None:
    env = env_factory(seeded=True)
    real = engine.latest_wallet_state

    def empty(session: Any, wallet_id: str) -> WalletState | None:
        state = real(session, wallet_id)
        return None if state is None else replace(state, balance="0.00", available="0.00")

    monkeypatch.setattr(engine, "latest_wallet_state", empty)
    recs, _ = _run(env, {"stake": {"method": "FRACTIONAL_KELLY"}})
    assert recs == []
    reasons = _no_bet_reasons(env)
    assert any(any("Your practice wallet is empty" in reason for reason in rs) for rs in reasons)
