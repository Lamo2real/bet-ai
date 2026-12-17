from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from betai.db import models as m
from support.db import NOW, Chain, uid


def _snapshot(chain: Chain, odds: Decimal) -> m.OddsSnapshot:
    return m.OddsSnapshot(
        id=uid(),
        market_selection_id=chain.selection_id,
        odds=odds,
        market_status="OPEN",
        captured_at=NOW,
        data_source="DEMO",
    )


@pytest.mark.parametrize(
    "value",
    ["1.00000001", "2.10000000", "1.12345678", "99999999.99999999", "3.33333333", "1.10000000"],
)
def test_odds_round_trip_with_eight_decimals(chain: Chain, session: Session, value: str) -> None:
    snap = _snapshot(chain, Decimal(value))
    session.add(snap)
    session.flush()
    session.expire(snap)
    stored = session.scalar(select(m.OddsSnapshot.odds).where(m.OddsSnapshot.id == snap.id))
    assert isinstance(stored, Decimal)
    assert stored == Decimal(value)
    assert str(stored) == value


def test_money_does_not_drift_like_float(chain: Chain, session: Session) -> None:
    assert 0.1 + 0.2 != 0.3  # the float problem we avoid
    total = Decimal("0.1") + Decimal("0.2")
    intent = chain.add_intent(chain.recommendation_id)
    intent.stake = total
    intent.potential_return = Decimal("12345678901234567890.12345678")
    session.flush()
    session.expire(intent)
    assert intent.stake == Decimal("0.3")
    assert str(intent.stake) == "0.30000000"
    assert intent.potential_return == Decimal("12345678901234567890.12345678")


def test_sum_in_sql_stays_exact(chain: Chain, session: Session) -> None:
    for stake in ("0.1", "0.2"):
        session.add(m.RiskLimit(id=uid(), user_id=chain.user_id, limit_key="k" + stake, value=Decimal(stake)))
    session.flush()
    total = session.scalar(
        select(text("sum(value)")).select_from(m.RiskLimit).where(m.RiskLimit.user_id == chain.user_id)
    )
    assert total == Decimal("0.3")


def test_value_with_more_than_eight_places_is_rounded_by_numeric_not_float(
    chain: Chain, session: Session
) -> None:
    snap = _snapshot(chain, Decimal("2.123456785"))
    session.add(snap)
    session.flush()
    session.expire(snap)
    assert snap.odds == Decimal("2.12345679")  # PostgreSQL rounds half away from zero


def test_probability_bounds_are_exact(chain: Chain, session: Session) -> None:
    rec = session.get_one(m.Recommendation, chain.recommendation_id)
    rec.estimated_probability = Decimal("0.33333333")
    rec.model_probability = Decimal("0.33333333")
    rec.margin_adjusted_probability = None
    session.flush()
    session.expire(rec)
    assert rec.estimated_probability == Decimal("0.33333333")
    assert rec.model_probability == Decimal("0.33333333")
    assert rec.margin_adjusted_probability is None


def test_datetimes_come_back_timezone_aware_in_utc_instant(chain: Chain, session: Session) -> None:
    stockholm = dt.timezone(dt.timedelta(hours=1))
    local = dt.datetime(2026, 11, 30, 13, 0, tzinfo=stockholm)
    fixture = session.get_one(m.Fixture, chain.fixture_id)
    fixture.kickoff_at = local
    session.flush()
    session.expire(fixture)
    assert fixture.kickoff_at.tzinfo is not None
    assert fixture.kickoff_at == local
    assert fixture.kickoff_at.astimezone(dt.UTC).hour == 12


def test_jsonb_round_trip(chain: Chain, session: Session) -> None:
    rec = session.get_one(m.Recommendation, chain.recommendation_id)
    rec.reasons = ["a", "b"]
    rec.match_role = {"role": "STRIKER", "certainty": "INFERRED"}
    session.flush()
    session.expire(rec)
    assert rec.reasons == ["a", "b"]
    assert rec.match_role["role"] == "STRIKER"
