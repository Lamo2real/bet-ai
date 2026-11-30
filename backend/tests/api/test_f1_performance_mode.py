"""L4: the paper performance dashboard never mixes in LIVE intents, bets or settlements."""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import select

from apihelpers import ApiEnv, at, awaiting_tips
from betai.db import models as m

Make = Callable[..., ApiEnv]


def test_a_live_settled_bet_does_not_change_the_paper_performance(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    before = env.client.get("/v1/performance").json()
    tip = next(t for t in awaiting_tips(env) if any(s.key == "defender-to-attacker" for s in t.strategies))
    now = at(1)
    with env.session() as s:
        template = s.scalars(select(m.BetIntent).where(m.BetIntent.state == "SETTLED")).first()
        assert template is not None
        bet = s.scalars(select(m.Bet).where(m.Bet.bet_intent_id == template.id)).one()
        intent_id, bet_id = str(uuid.uuid4()), str(uuid.uuid4())
        s.add(
            m.BetIntent(
                id=intent_id,
                user_id=template.user_id,
                recommendation_id=tip.id,
                idempotency_key=str(uuid.uuid4()),
                mode="LIVE",
                state="SETTLED",
                bookmaker_provider_id=template.bookmaker_provider_id,
                account_id=template.account_id,
                requested_odds=template.requested_odds,
                accepted_odds=template.accepted_odds,
                stake=Decimal("40.00"),
                potential_return=Decimal("400.00"),
                currency=template.currency,
                created_at=now,
                updated_at=now,
            )
        )
        s.flush()
        s.add(
            m.Bet(
                id=bet_id,
                bet_intent_id=intent_id,
                account_id=bet.account_id,
                mode="LIVE",
                platform_reference="LIVE-" + bet_id,
                accepted_odds=bet.accepted_odds,
                stake=Decimal("40.00"),
                potential_return=Decimal("400.00"),
                currency=bet.currency,
                status="SETTLED",
                placed_at=now,
            )
        )
        s.flush()
        s.add(
            m.Settlement(
                id=str(uuid.uuid4()),
                bet_id=bet_id,
                result="WON",
                payout=Decimal("400.00"),
                profit=Decimal("360.00"),
                currency=bet.currency,
                source="TEST",
                settled_at=now + dt.timedelta(hours=1),
            )
        )
        s.commit()
    after = env.client.get("/v1/performance").json()
    assert after == before
