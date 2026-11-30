"""Fixtures: one real embedded PostgreSQL per test session (never SQLite)."""

from __future__ import annotations

import datetime as dt
import shutil
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.db.local import start_local_postgres, stop_local_postgres
from betai.db.migrate import migrate

NOW = dt.datetime(2026, 11, 30, 12, 0, tzinfo=dt.UTC)


def uid() -> str:
    return str(uuid.uuid4())


@pytest.fixture(scope="session")
def server_url(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    data_dir: Path = tmp_path_factory.mktemp("pg") / "postgres"
    url = start_local_postgres(data_dir, database="betai_test")
    yield url
    stop_local_postgres(data_dir)
    shutil.rmtree(data_dir, ignore_errors=True)


@pytest.fixture(scope="session")
def engine(server_url: str) -> Iterator[Engine]:
    eng = create_engine(server_url)
    migrate(eng)
    yield eng
    eng.dispose()


@pytest.fixture
def make_database(server_url: str) -> Iterator[Callable[[], Engine]]:
    """Create empty throwaway databases on the same server (for migration tests)."""
    created: list[tuple[str, Engine]] = []
    admin = make_url(server_url).set(database="postgres", drivername="postgresql")

    def _make() -> Engine:
        name = "t_" + uuid.uuid4().hex[:12]
        with psycopg.connect(admin.render_as_string(hide_password=False), autocommit=True) as conn:
            conn.execute(f'CREATE DATABASE "{name}"')
        eng = create_engine(make_url(server_url).set(database=name))
        created.append((name, eng))
        return eng

    yield _make
    with psycopg.connect(admin.render_as_string(hide_password=False), autocommit=True) as conn:
        for name, eng in created:
            eng.dispose()
            conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture
def session(engine: Engine) -> Iterator[Session]:
    """A session whose work is always rolled back, so tests never see each other's rows."""
    with engine.connect() as conn:
        outer = conn.begin()
        sess = Session(bind=conn, join_transaction_mode="create_savepoint", expire_on_commit=False)
        try:
            yield sess
        finally:
            sess.close()
            outer.rollback()


@dataclass
class Chain:
    """Ids of a minimal, consistent set of rows (all fictional DEMO data)."""

    session: Session
    user_id: str
    provider_id: str
    account_id: str
    fixture_id: str
    player_id: str
    selection_id: str
    odds_snapshot_id: str
    prediction_id: str
    strategy_run_id: str
    recommendation_id: str

    def add_recommendation(self) -> str:
        """Another recommendation on the same price, for tests that need two."""
        rid = uid()
        self.session.add(_recommendation(self, rid))
        self.session.flush()
        return rid

    def add_intent(
        self, recommendation_id: str, *, state: str = "CREATED", key: str | None = None
    ) -> m.BetIntent:
        intent = m.BetIntent(
            id=uid(),
            user_id=self.user_id,
            recommendation_id=recommendation_id,
            idempotency_key=key or uid(),
            mode="PAPER",
            state=state,
            bookmaker_provider_id=self.provider_id,
            account_id=self.account_id,
            requested_odds=Decimal("2.10000000"),
            stake=Decimal("10.00000000"),
            potential_return=Decimal("21.00000000"),
            currency="EUR",
            created_at=NOW,
            updated_at=NOW,
        )
        self.session.add(intent)
        self.session.flush()
        return intent


def _recommendation(c: Chain, rid: str) -> m.Recommendation:
    return m.Recommendation(
        id=rid,
        user_id=c.user_id,
        status="AWAITING_USER",
        mode="PAPER",
        data_source="DEMO",
        fixture_id=c.fixture_id,
        player_id=c.player_id,
        market_selection_id=c.selection_id,
        odds_snapshot_id=c.odds_snapshot_id,
        model_prediction_id=c.prediction_id,
        strategy_run_id=c.strategy_run_id,
        model_version="demo-1",
        match_role={"role": "demo"},
        tactical_headline="Demo headline",
        comparable_prices=[],
        estimated_probability=Decimal("0.55000000"),
        implied_probability=Decimal("0.47619048"),
        expected_value=Decimal("0.15500000"),
        confidence=60,
        confidence_factors={},
        proposed_stake=Decimal("10.00000000"),
        potential_return=Decimal("21.00000000"),
        currency="EUR",
        reasons=[],
        risks=[],
        strategies=[],
        odds_checked_at=NOW,
        created_at=NOW,
        expires_at=NOW + dt.timedelta(hours=1),
        updated_at=NOW,
    )


@pytest.fixture
def chain(session: Session) -> Chain:
    user_id, provider_id, comp_id = uid(), uid(), uid()
    home_id, away_id, fixture_id, player_id = uid(), uid(), uid(), uid()
    market_id, selection_id, snapshot_id = uid(), uid(), uid()
    model_id, run_id, prediction_id, account_id = uid(), uid(), uid(), uid()

    session.add_all(
        [
            m.User(id=user_id, display_name="Demo User", auth_subject=f"sub-{user_id}"),
            m.DataProvider(
                id=provider_id,
                key=f"demo-{provider_id}",
                name="Demo Book",
                kind="BOOKMAKER",
                data_source="DEMO",
            ),
            m.Competition(id=comp_id, name="Demo League", data_source="DEMO"),
            m.Team(id=home_id, name="Demo Home", data_source="DEMO"),
            m.Team(id=away_id, name="Demo Away", data_source="DEMO"),
        ]
    )
    session.flush()
    session.add_all(
        [
            m.Fixture(
                id=fixture_id,
                competition_id=comp_id,
                home_team_id=home_id,
                away_team_id=away_id,
                kickoff_at=NOW,
                status="SCHEDULED",
                data_source="DEMO",
            ),
            m.Player(
                id=player_id, name="Demo Player", team_id=home_id, usual_position="ST", data_source="DEMO"
            ),
            m.BookmakerAccount(
                id=account_id,
                user_id=user_id,
                provider_id=provider_id,
                display_name="Demo account",
                connection="DEMO",
                mode="PAPER",
                currency="EUR",
                data_source="DEMO",
            ),
            m.ModelVersion(id=model_id, version=f"v-{model_id}", description="demo", status="EXPERIMENTAL"),
        ]
    )
    session.flush()
    session.add_all(
        [
            m.Market(
                id=market_id,
                fixture_id=fixture_id,
                player_id=player_id,
                bookmaker_provider_id=provider_id,
                market_type="SHOTS_ON_TARGET",
                line=Decimal("0.50"),
                settlement_rules="demo",
                data_source="DEMO",
            ),
            m.StrategyRun(
                id=run_id,
                user_id=user_id,
                strategy_key="demo",
                strategy_version="1",
                fixture_id=fixture_id,
                player_id=player_id,
                outcome="RECOMMENDED",
                reasons=[],
                features=[],
                ran_at=NOW,
                data_source="DEMO",
            ),
        ]
    )
    session.flush()
    session.add_all(
        [
            m.MarketSelection(id=selection_id, market_id=market_id, selection="OVER", label="Over"),
            m.ModelPrediction(
                id=prediction_id,
                model_version_id=model_id,
                strategy_run_id=run_id,
                fixture_id=fixture_id,
                player_id=player_id,
                market_type="SHOTS_ON_TARGET",
                selection="OVER",
                probability=Decimal("0.55000000"),
                predicted_at=NOW,
                data_source="DEMO",
            ),
        ]
    )
    session.flush()
    session.add(
        m.OddsSnapshot(
            id=snapshot_id,
            market_selection_id=selection_id,
            odds=Decimal("2.10000000"),
            market_status="OPEN",
            captured_at=NOW,
            data_source="DEMO",
        )
    )
    session.flush()
    c = Chain(
        session=session,
        user_id=user_id,
        provider_id=provider_id,
        account_id=account_id,
        fixture_id=fixture_id,
        player_id=player_id,
        selection_id=selection_id,
        odds_snapshot_id=snapshot_id,
        prediction_id=prediction_id,
        strategy_run_id=run_id,
        recommendation_id=uid(),
    )
    session.add(_recommendation(c, c.recommendation_id))
    session.flush()
    return c


def count_rows(session: Session, table: str) -> int:
    return int(session.execute(text(f"SELECT count(*) FROM {table}")).scalar_one())
