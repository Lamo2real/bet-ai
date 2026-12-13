"""M2: the daily loss limit caps the day's worst case, so open bets placed today count as losses."""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable

from sqlalchemy import select, update

from apihelpers import ApiEnv, accept, awaiting_tips
from betai.db import models as m

Make = Callable[..., ApiEnv]

LIMITS = {
    "money": {
        "stake": {"method": "FIXED", "fixedAmount": "10.00"},
        "limits": {
            "maxStakePerBet": "10.00",
            # The per-bet bankroll cap (1% of the wallet by default) would cut 10.00 to 5.10 here.
            "maxStakePercentOfBankroll": "100",
            "maxDailyLoss": "15.00",
            "maxOpenExposure": "100.00",
            "maxBetsPerDay": 20,
        },
    }
}


def _configure(env: ApiEnv) -> None:
    res = env.client.patch("/v1/settings", json=LIMITS)
    assert res.status_code == 200, res.text


def test_open_bets_placed_today_count_against_the_daily_loss_limit(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    _configure(env)
    tips = awaiting_tips(env)
    assert len(tips) >= 4
    outcomes = [accept(env, t, stake="10.00")[1] for t in tips[:4]]
    kinds = [o["outcome"] if o["outcome"] != "BLOCKED" else "BLOCKED:" + o["code"] for o in outcomes]
    # 10 fits under 15. A second 10 could bring the day's worst case to 20, so it is stopped.
    assert kinds[0] == "SUBMITTED"
    assert kinds[1:] == ["BLOCKED:DAILY_LOSS"] * 3, kinds
    assert "not settled yet" in outcomes[1]["reason"]
    assert "EUR 10.00" in outcomes[1]["reason"] and "EUR 15.00" in outcomes[1]["reason"]
    with env.session() as s:
        placed = s.scalars(
            select(m.BetIntent.stake).where(
                m.BetIntent.state == "BOOKMAKER_ACCEPTED",
                m.BetIntent.created_at >= dt.datetime.now(dt.UTC) - dt.timedelta(days=1),
            )
        ).all()
    assert sum(placed) <= 15


def test_an_open_bet_from_before_local_midnight_does_not_count(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    _configure(env)
    tips = awaiting_tips(env)
    status, first = accept(env, tips[0], stake="10.00")
    assert status == 200 and first["outcome"] == "SUBMITTED"
    # Move that bet to two days ago: it is not "placed today" any more.
    with env.session() as s:
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.id == first["betIntent"]["id"])
            .values(created_at=dt.datetime.now(dt.UTC) - dt.timedelta(days=2))
        )
        s.commit()
    _, second = accept(env, tips[1], stake="10.00")
    assert second["outcome"] == "SUBMITTED", second
    # But that one now counts for the next click.
    _, third = accept(env, tips[2], stake="10.00")
    assert third["outcome"] == "BLOCKED" and third["code"] == "DAILY_LOSS"
