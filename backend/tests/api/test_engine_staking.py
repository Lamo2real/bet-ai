"""The engine sizes stakes from the practice wallet and says how (staking update).

* Every new tip stores a short line on how its stake was sized and which cap cut it, and the API
  returns both.
* With no practice wallet the bankroll is unknown: the engine falls back to the fixed amount with a
  plain reason, never sizing a share or Kelly from an invented bankroll.

All data is fictional DEMO data in paper mode.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from apihelpers import ApiEnv, at, awaiting_tips
from betai.core.settings import merge_settings
from betai.db import models as m
from betai.services import engine
from betai.services.bets import latest_wallet_state, paper_wallet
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
        assert r.stake_explanation is not None and r.stake_explanation.startswith("Quarter Kelly: ")
        assert Decimal(r.proposed_stake) <= cap
        if r.stake_capped_by == "BANKROLL_PERCENT":
            assert r.stake_explanation.endswith("cut to the 1% cap")
    # The API returns both fields.
    by_id = {t.id: t for t in awaiting_tips(env)}
    shown = [by_id[r.id] for r in recs if r.id in by_id]
    assert shown
    for t in shown:
        assert t.stake_explanation is not None and t.stake_explanation.startswith("Quarter Kelly")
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
        assert r.stake_explanation == "Fixed EUR 4.00 (no practice wallet yet to size from)"
        assert r.stake_capped_by is None
        assert any("There is no practice wallet yet" in reason for reason in r.reasons)
