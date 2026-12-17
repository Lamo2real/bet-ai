"""Paper settlement: exact payout and profit, the intent and bet states, the wallet, and idempotence.

One accepted paper pick is given a known stake and price (5.00 at 2.40), its fixture finishes and
the player's statistics decide the result. All data is fictional DEMO data.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.db import models as m
from betai.services.bets import latest_wallet_state, recompute_wallet
from betai.services.settlement import settle_paper_bets
from betai.util import new_id

Make = Callable[..., ApiEnv]

STAKE = Decimal("5.00")
ODDS = Decimal("2.40")


@dataclass(frozen=True)
class Case:
    #: How the player's match goes: "WON" or "LOST" for the pick, "DNP" (0 minutes) or "NO_STATS".
    match: str
    result: str
    payout: Decimal
    profit: Decimal
    state: str
    reason: str


CASES = [
    Case("WON", "WON", Decimal("12.00"), Decimal("7.00"), "SETTLED", "Won. Paid {currency} 12.00."),
    Case("LOST", "LOST", Decimal("0.00"), Decimal("-5.00"), "SETTLED", "Lost. The stake is gone."),
    Case(
        "DNP",
        "VOID",
        Decimal("5.00"),
        Decimal("0.00"),
        "VOIDED",
        "Void: the player did not play, so the stake came back.",
    ),
    Case(
        "NO_STATS",
        "VOID",
        Decimal("5.00"),
        Decimal("0.00"),
        "VOIDED",
        "Void: the player did not play, so the stake came back.",
    ),
]


def _count_for(selection: str, wins: bool) -> int:
    """A count that makes ``selection`` win (or lose) on every DEMO line (all below 10)."""
    happens = selection in ("OVER", "YES")
    return 10 if happens == wins else 0


@pytest.mark.parametrize("case", CASES, ids=[c.match for c in CASES])
def test_settles_one_paper_pick_exactly_once(env_factory: Make, case: Case) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    status, body = accept(env, rec)
    assert status == 200, body
    intent_id = body["betIntent"]["id"]
    now = at(200)

    with env.session() as s:
        intent = s.get(m.BetIntent, intent_id)
        assert intent is not None and intent.state == "BOOKMAKER_ACCEPTED"
        bet = s.scalars(select(m.Bet).where(m.Bet.bet_intent_id == intent_id)).one()
        # A known stake and price, so the arithmetic below is exact.
        s.execute(
            update(m.BetIntent).where(m.BetIntent.id == intent_id).values(stake=STAKE, accepted_odds=ODDS)
        )
        s.execute(
            update(m.Bet)
            .where(m.Bet.id == bet.id)
            .values(stake=STAKE, accepted_odds=ODDS, potential_return=STAKE * ODDS)
        )
        before = recompute_wallet(s, bet.account_id, at(199), "RECALCULATED")

        row = s.get(m.Recommendation, rec.id)
        assert row is not None
        selection = s.get(m.MarketSelection, row.market_selection_id)
        player = s.get(m.Player, row.player_id)
        assert selection is not None and player is not None and player.team_id is not None
        s.execute(update(m.Fixture).where(m.Fixture.id == row.fixture_id).values(status="FINISHED"))
        if case.match != "NO_STATS":
            count = 0 if case.match == "DNP" else _count_for(selection.selection, case.match == "WON")
            s.add(
                m.PlayerMatchStatistic(
                    id=new_id(),
                    fixture_id=row.fixture_id,
                    player_id=row.player_id,
                    team_id=player.team_id,
                    position_played=player.usual_position,
                    minutes=0 if case.match == "DNP" else 90,
                    shots=count,
                    shots_on_target=count,
                    goals=count,
                    assists=count,
                    passes=count,
                    tackles=count,
                    recorded_at=now,
                    data_source="DEMO",
                )
            )
        s.flush()

        summary = settle_paper_bets(s, row.user_id, now)
        assert summary.settled == 1
        assert (summary.won, summary.lost, summary.voided) == (
            int(case.result == "WON"),
            int(case.result == "LOST"),
            int(case.result == "VOID"),
        )

        settlement = s.scalars(select(m.Settlement).where(m.Settlement.bet_id == bet.id)).one()
        assert settlement.result == case.result
        assert settlement.payout == case.payout
        assert settlement.profit == case.profit
        assert settlement.currency == bet.currency

        s.refresh(intent)
        s.refresh(bet)
        assert intent.state == case.state
        assert bet.status == case.state
        last = s.scalars(
            select(m.BetStatusEvent)
            .where(m.BetStatusEvent.bet_intent_id == intent_id)
            .order_by(m.BetStatusEvent.seq.desc())
            .limit(1)
        ).one()
        assert (last.from_state, last.to_state) == ("BOOKMAKER_ACCEPTED", case.state)
        assert last.actor == "paper-settlement"
        assert last.reason == case.reason.format(currency=bet.currency)

        after = latest_wallet_state(s, bet.account_id)
        assert after is not None
        assert Decimal(after.balance) == Decimal(before.balance) + case.profit
        assert Decimal(after.open_exposure) == Decimal(before.open_exposure) - STAKE
        again = recompute_wallet(s, bet.account_id, now, "RECALCULATED")
        assert (again.balance, again.available, again.open_exposure) == (
            after.balance,
            after.available,
            after.open_exposure,
        )

        # A second run finds nothing left to settle and changes nothing.
        second = settle_paper_bets(s, row.user_id, now)
        assert second.settled == 0
        assert len(s.scalars(select(m.Settlement).where(m.Settlement.bet_id == bet.id)).all()) == 1
        s.rollback()
