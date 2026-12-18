from __future__ import annotations

from collections.abc import Callable

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, inspect, text

from betai.db.migrate import alembic_dir, downgrade, migrate
from betai.db.models import IMMUTABLE_TABLES, Base

EXPECTED_TABLES = {
    "users", "user_settings", "risk_limits", "data_providers", "provider_identifier_mappings",
    "competitions", "seasons", "teams", "players", "player_position_history", "fixtures", "lineups",
    "lineup_players", "tactical_observations", "match_events", "player_match_statistics",
    "bookmaker_accounts", "bookmaker_capabilities", "account_balance_snapshots", "markets",
    "market_selections", "odds_snapshots", "strategy_definitions", "strategy_runs", "model_versions",
    "model_predictions", "recommendations", "recommendation_evidence", "recommendation_decisions",
    "bet_intents", "bets", "bet_status_events", "settlements", "bet_closing_lines", "notifications",
    "audit_events", "referees", "ingestion_provenance", "ingestion_feed_health", "ingestion_dead_letters",
    "ai_limits", "ai_usage_daily", "ai_analyses",
}  # fmt: skip

EXPECTED_INDEXES = {
    "bet_intents_one_active_per_recommendation_uq",
    "bets_account_reference_uq",
    "bet_status_events_intent_seq_uq",
    "recommendation_evidence_rec_pos_uq",
    "market_selections_market_selection_uq",
    "pim_provider_entity_external_uq",
    "lineups_fixture_team_status_uq",
    "fixtures_status_kickoff_idx",
    "fixtures_referee_idx",
    "odds_snapshots_selection_time_idx",
    "audit_events_entity_idx",
    "ai_analyses_user_rec_idx",
}


def _head() -> str:
    """The single head revision of the migration scripts (a second head would fail here)."""
    head = ScriptDirectory.from_config(_script_config()).get_current_head()
    assert head is not None
    return head


def _script_config() -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(alembic_dir()))
    return cfg


def test_the_models_declare_exactly_the_expected_tables() -> None:
    assert set(Base.metadata.tables) == EXPECTED_TABLES


def test_migrations_apply_from_empty(make_database: Callable[[], Engine]) -> None:
    eng = make_database()
    migrate(eng)
    insp = inspect(eng)
    assert set(insp.get_table_names()) - {"alembic_version"} == EXPECTED_TABLES


def test_migrations_are_idempotent(make_database: Callable[[], Engine]) -> None:
    eng = make_database()
    migrate(eng)
    migrate(eng)
    with eng.connect() as conn:
        assert conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == _head()


def test_downgrade_then_upgrade(make_database: Callable[[], Engine]) -> None:
    eng = make_database()
    migrate(eng)
    downgrade(eng)
    assert set(inspect(eng).get_table_names()) == {"alembic_version"}
    migrate(eng)
    assert set(inspect(eng).get_table_names()) >= EXPECTED_TABLES


INGESTION_TABLES = ("ingestion_provenance", "ingestion_feed_health", "ingestion_dead_letters")


def test_the_ingestion_revision_keeps_tables_an_older_ingestion_lambda_created(
    make_database: Callable[[], Engine],
) -> None:
    eng = make_database()
    migrate(eng, "0010_user_role_status")
    # Before revision 0011 the ingestion Lambda created these tables itself with create_all.
    Base.metadata.create_all(eng, tables=[Base.metadata.tables[name] for name in INGESTION_TABLES])
    with eng.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO ingestion_feed_health "
                "(feed_key, provider_key, records_last_success, freshness_status, updated_at) "
                "VALUES ('demo-feed:fixtures', 'demo-feed', 0, 'NEVER', now())"
            )
        )
    migrate(eng)
    with eng.connect() as conn:
        assert conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == _head()
        assert conn.execute(text("SELECT count(*) FROM ingestion_feed_health")).scalar_one() == 1
    assert set(inspect(eng).get_table_names()) - {"alembic_version"} == EXPECTED_TABLES


def test_every_table_has_the_model_columns(engine: Engine) -> None:
    insp = inspect(engine)
    for name, table in Base.metadata.tables.items():
        db_columns = {c["name"]: c for c in insp.get_columns(name)}
        assert set(db_columns) == {c.name for c in table.columns}, name
        for col in table.columns:
            assert db_columns[col.name]["nullable"] == col.nullable, f"{name}.{col.name}"


@pytest.mark.parametrize(
    ("table", "column", "precision", "scale"),
    [
        ("odds_snapshots", "odds", 18, 8),
        ("model_predictions", "probability", 18, 8),
        ("recommendations", "estimated_probability", 18, 8),
        ("recommendations", "proposed_stake", 28, 8),
        ("bet_intents", "stake", 28, 8),
        ("bet_intents", "requested_odds", 18, 8),
        ("settlements", "profit", 28, 8),
        ("account_balance_snapshots", "balance", 28, 8),
        ("teams", "attack_index", 10, 4),
        ("markets", "line", 10, 2),
        ("player_match_statistics", "xg", 10, 4),
        ("player_match_statistics", "npxg", 10, 4),
    ],
)
def test_numeric_precision_matches_spec(
    engine: Engine, table: str, column: str, precision: int, scale: int
) -> None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT numeric_precision, numeric_scale, data_type FROM information_schema.columns "
                "WHERE table_name = :t AND column_name = :c"
            ),
            {"t": table, "c": column},
        ).one()
    assert (row.data_type, row.numeric_precision, row.numeric_scale) == ("numeric", precision, scale)


def test_timestamps_are_timestamptz(engine: Engine) -> None:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT table_name, column_name, data_type FROM information_schema.columns "
                "WHERE table_schema = 'public' AND (column_name LIKE '%\\_at' OR column_name = 'at') "
                "AND data_type LIKE 'timestamp%'"
            )
        ).all()
    assert rows
    assert all(r.data_type == "timestamp with time zone" for r in rows)


def test_indexes_exist(engine: Engine) -> None:
    with engine.connect() as conn:
        names = {
            r[0] for r in conn.execute(text("SELECT indexname FROM pg_indexes WHERE schemaname='public'"))
        }
    assert names >= EXPECTED_INDEXES


def test_partial_unique_index_has_predicate(engine: Engine) -> None:
    with engine.connect() as conn:
        definition = conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE indexname = 'bet_intents_one_active_per_recommendation_uq'"
            )
        ).scalar_one()
    assert "UNIQUE" in definition
    assert "FAILED" in definition and "BOOKMAKER_REJECTED" in definition


def test_triggers_exist_for_immutable_tables(engine: Engine) -> None:
    with engine.connect() as conn:
        triggers = {r[0] for r in conn.execute(text("SELECT tgname FROM pg_trigger WHERE NOT tgisinternal"))}
    assert {f"{t}_immutable" for t in IMMUTABLE_TABLES} <= triggers
