from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from betai.db import models as m
from support.db import NOW, Chain, uid

# ---------------------------------------------------------------------------
# Uniqueness and idempotency
# ---------------------------------------------------------------------------


def test_idempotency_key_is_unique(chain: Chain, session: Session) -> None:
    rec2 = chain.add_recommendation()
    chain.add_intent(chain.recommendation_id, key="same-key")
    with pytest.raises(IntegrityError, match="bet_intents_idempotency_key_uq"):
        chain.add_intent(rec2, key="same-key")


def test_second_active_intent_for_one_recommendation_is_rejected(chain: Chain) -> None:
    chain.add_intent(chain.recommendation_id, state="SUBMISSION_PENDING")
    with pytest.raises(IntegrityError, match="bet_intents_one_active_per_recommendation_uq"):
        chain.add_intent(chain.recommendation_id, state="CREATED")


@pytest.mark.parametrize("dead_state", ["FAILED", "BOOKMAKER_REJECTED"])
def test_new_intent_allowed_after_failed_or_rejected(chain: Chain, dead_state: str) -> None:
    chain.add_intent(chain.recommendation_id, state=dead_state)
    chain.add_intent(chain.recommendation_id, state="CREATED")
    chain.add_intent(chain.recommendation_id, state=dead_state)  # dead ones may repeat


def test_submission_unknown_still_blocks_a_second_intent(chain: Chain) -> None:
    chain.add_intent(chain.recommendation_id, state="SUBMISSION_UNKNOWN")
    with pytest.raises(IntegrityError, match="one_active_per_recommendation"):
        chain.add_intent(chain.recommendation_id, state="CREATED")


def test_one_decision_per_recommendation(chain: Chain, session: Session) -> None:
    def decision() -> m.RecommendationDecision:
        return m.RecommendationDecision(
            id=uid(),
            recommendation_id=chain.recommendation_id,
            user_id=chain.user_id,
            decision="ACCEPT",
            seen_odds=Decimal("2.1"),
            decided_at=NOW,
        )

    session.add(decision())
    session.flush()
    session.add(decision())
    with pytest.raises(IntegrityError, match="recommendation_decisions_recommendation_uq"):
        session.flush()


def test_one_bet_per_intent(chain: Chain, session: Session) -> None:
    intent = chain.add_intent(chain.recommendation_id)

    def bet(ref: str) -> m.Bet:
        return m.Bet(
            id=uid(),
            bet_intent_id=intent.id,
            account_id=chain.account_id,
            mode="PAPER",
            platform_reference=ref,
            accepted_odds=Decimal("2.1"),
            stake=Decimal("10"),
            potential_return=Decimal("21"),
            currency="EUR",
            status="OPEN",
            placed_at=NOW,
        )

    session.add(bet("ref-1"))
    session.flush()
    session.add(bet("ref-2"))
    with pytest.raises(IntegrityError, match="bets_bet_intent_uq"):
        session.flush()


def test_market_identity_unique_even_with_null_player_and_line(chain: Chain, session: Session) -> None:
    def market() -> m.Market:
        return m.Market(
            id=uid(),
            fixture_id=chain.fixture_id,
            player_id=None,
            bookmaker_provider_id=chain.provider_id,
            market_type="MATCH_WINNER",
            line=None,
            settlement_rules="demo",
            data_source="DEMO",
        )

    session.add(market())
    session.flush()
    session.add(market())
    with pytest.raises(IntegrityError, match="markets_identity_uq"):
        session.flush()


def test_selection_unique_per_market(chain: Chain, session: Session) -> None:
    market_id = session.get_one(m.MarketSelection, chain.selection_id).market_id
    session.add(m.MarketSelection(id=uid(), market_id=market_id, selection="OVER", label="again"))
    with pytest.raises(IntegrityError, match="market_selections_market_selection_uq"):
        session.flush()


def test_evidence_position_unique(chain: Chain, session: Session) -> None:
    def evidence() -> m.RecommendationEvidence:
        return m.RecommendationEvidence(
            id=uid(),
            recommendation_id=chain.recommendation_id,
            position=1,
            kind="FACT",
            text="demo",
            source="demo",
            observed_at=NOW,
        )

    session.add(evidence())
    session.flush()
    session.add(evidence())
    with pytest.raises(IntegrityError, match="recommendation_evidence_rec_pos_uq"):
        session.flush()


# ---------------------------------------------------------------------------
# Check constraints and foreign keys
# ---------------------------------------------------------------------------


def test_odds_must_be_greater_than_one(chain: Chain, session: Session) -> None:
    session.add(
        m.OddsSnapshot(
            id=uid(),
            market_selection_id=chain.selection_id,
            odds=Decimal("1.00000000"),
            market_status="OPEN",
            captured_at=NOW,
            data_source="DEMO",
        )
    )
    with pytest.raises(IntegrityError, match="odds_snapshots_odds_chk"):
        session.flush()


def test_probability_range(chain: Chain, session: Session) -> None:
    session.add(
        m.ModelPrediction(
            id=uid(),
            model_version_id=session.get_one(m.ModelPrediction, chain.prediction_id).model_version_id,
            fixture_id=chain.fixture_id,
            player_id=chain.player_id,
            market_type="X",
            selection="OVER",
            probability=Decimal("1.00000001"),
            predicted_at=NOW,
            data_source="DEMO",
        )
    )
    with pytest.raises(IntegrityError, match="model_predictions_probability_chk"):
        session.flush()


def test_invalid_data_source_and_mode_rejected(chain: Chain, session: Session) -> None:
    session.add(m.Competition(id=uid(), name="x", data_source="REAL"))
    with pytest.raises(IntegrityError, match="competitions_data_source_chk"):
        session.flush()


def test_invalid_intent_state_rejected(chain: Chain) -> None:
    with pytest.raises(IntegrityError, match="bet_intents_state_chk"):
        chain.add_intent(chain.recommendation_id, state="BANANA")


def test_foreign_key_enforced(session: Session) -> None:
    session.add(m.UserSettings(user_id="missing", settings={}))
    with pytest.raises(IntegrityError, match="user_settings_user_id_fkey"):
        session.flush()


# ---------------------------------------------------------------------------
# Immutability triggers
# ---------------------------------------------------------------------------

IMMUTABLE_CASES = [
    ("odds_snapshots", "odds_snapshot_id", "market_status = 'CLOSED'"),
    ("model_predictions", "prediction_id", "selection = 'UNDER'"),
]


@pytest.mark.parametrize(("table", "chain_attr", "assignment"), IMMUTABLE_CASES)
def test_immutable_rows_reject_update_and_delete(
    chain: Chain, session: Session, table: str, chain_attr: str, assignment: str
) -> None:
    row_id = getattr(chain, chain_attr)
    with pytest.raises(DBAPIError, match="append-only"), session.begin_nested():
        session.execute(text(f"UPDATE {table} SET {assignment} WHERE id = :id"), {"id": row_id})
    with pytest.raises(DBAPIError, match="append-only"), session.begin_nested():
        session.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": row_id})
    assert (
        session.execute(text(f"SELECT count(*) FROM {table} WHERE id = :id"), {"id": row_id}).scalar_one()
        == 1
    )


def test_evidence_rejects_update_and_delete(chain: Chain, session: Session) -> None:
    eid = uid()
    session.add(
        m.RecommendationEvidence(
            id=eid,
            recommendation_id=chain.recommendation_id,
            position=1,
            kind="FACT",
            text="demo",
            source="demo",
            observed_at=NOW,
        )
    )
    session.flush()
    with pytest.raises(DBAPIError, match="append-only"), session.begin_nested():
        session.execute(
            text("UPDATE recommendation_evidence SET text = 'changed' WHERE id = :id"), {"id": eid}
        )
    with pytest.raises(DBAPIError, match="append-only"), session.begin_nested():
        session.execute(text("DELETE FROM recommendation_evidence WHERE id = :id"), {"id": eid})


def test_audit_events_reject_update_and_delete(chain: Chain, session: Session) -> None:
    aid = uid()
    session.add(m.AuditEvent(id=aid, user_id=chain.user_id, actor="test", action="DEMO", detail="d", at=NOW))
    session.flush()
    with pytest.raises(DBAPIError, match="audit_events is append-only: UPDATE"), session.begin_nested():
        session.execute(text("UPDATE audit_events SET detail = 'x' WHERE id = :id"), {"id": aid})
    with pytest.raises(DBAPIError, match="audit_events is append-only: DELETE"), session.begin_nested():
        session.execute(text("DELETE FROM audit_events WHERE id = :id"), {"id": aid})


def test_orm_update_of_immutable_row_is_rejected(chain: Chain, session: Session) -> None:
    snap = session.get_one(m.OddsSnapshot, chain.odds_snapshot_id)
    snap.odds = Decimal("9.99999999")
    with pytest.raises(DBAPIError, match="append-only"):
        session.flush()


def test_mutable_tables_can_still_change(chain: Chain, session: Session) -> None:
    intent = chain.add_intent(chain.recommendation_id)
    intent.state = "AWAITING_USER"
    intent.updated_at = NOW + dt.timedelta(minutes=1)
    session.flush()
    session.delete(session.get_one(m.Recommendation, chain.add_recommendation()))
    session.flush()
