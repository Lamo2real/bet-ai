from __future__ import annotations

import logging
import subprocess
import sys
import types
from typing import Any
from unittest.mock import MagicMock

import pytest
from sqlalchemy.pool import NullPool

from betai.db import session as db_session
from betai.db.session import (
    IamSettings,
    create_iam_engine,
    generate_iam_token,
    get_engine,
    iam_settings_from_env,
    reset_engine_cache,
)

TOKEN = "SECRET-IAM-TOKEN-0123456789"
SETTINGS = IamSettings(host="db.example.internal", name="betai", user="betai_app", region="eu-north-1")
ENV = {
    "DB_HOST": "db.example.internal",
    "DB_NAME": "betai",
    "DB_USER": "betai_app",
    "DB_REGION": "eu-north-1",
}


@pytest.fixture
def fake_boto3(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    client = MagicMock()
    client.generate_db_auth_token.return_value = TOKEN
    module = types.ModuleType("boto3")
    module.client = MagicMock(return_value=client)  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "boto3", module)
    return client


@pytest.fixture(autouse=True)
def _clean_cache() -> Any:
    reset_engine_cache()
    yield
    reset_engine_cache()


def test_iam_settings_from_env() -> None:
    assert iam_settings_from_env({}) is None
    assert iam_settings_from_env(ENV) == SETTINGS
    assert iam_settings_from_env({**ENV, "DB_PORT": "6543"}) == IamSettings(
        "db.example.internal", "betai", "betai_app", "eu-north-1", 6543
    )
    with pytest.raises(RuntimeError, match="DB_REGION"):
        iam_settings_from_env({"DB_HOST": "h", "DB_NAME": "n", "DB_USER": "u"})


def test_generate_token_uses_boto3_rds_client(fake_boto3: MagicMock) -> None:
    assert generate_iam_token(SETTINGS) == TOKEN
    fake_boto3.generate_db_auth_token.assert_called_once_with(
        DBHostname="db.example.internal", Port=5432, DBUsername="betai_app", Region="eu-north-1"
    )
    boto3 = sys.modules["boto3"]
    boto3.client.assert_called_once_with("rds", region_name="eu-north-1")  # type: ignore[attr-defined]


def test_iam_engine_requires_ssl_uses_nullpool_and_keeps_token_out_of_url(fake_boto3: MagicMock) -> None:
    engine = create_iam_engine(SETTINGS)
    assert isinstance(engine.pool, NullPool)
    assert engine.url.query["sslmode"] == "require"
    assert engine.url.password is None
    assert engine.url.host == "db.example.internal"
    assert TOKEN not in repr(engine.url) and TOKEN not in str(engine.url)
    fake_boto3.generate_db_auth_token.assert_not_called()  # token only on connect


def test_iam_token_and_timeout_are_set_per_connection_attempt_and_never_logged(
    fake_boto3: MagicMock,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    engine = create_iam_engine(SETTINGS)
    assert len(engine.dialect.dispatch.do_connect) == 1  # the retrying connect hook is registered
    prepare = db_session.iam_connect_params(SETTINGS)
    for timeout in (5, 3):
        params: dict[str, Any] = {"host": "x"}
        prepare(params, timeout)
        assert params["password"] == TOKEN
        assert params["connect_timeout"] == timeout
    assert fake_boto3.generate_db_auth_token.call_count == 2  # fresh token each attempt
    out = capsys.readouterr()
    assert TOKEN not in caplog.text and TOKEN not in out.out and TOKEN not in out.err


def test_iam_engine_retries_a_resuming_cluster_with_a_fresh_token_each_attempt(
    fake_boto3: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    import psycopg

    from betai.db.waking import ConnectRetryPolicy, DatabaseWakingError

    engine = create_iam_engine(
        SETTINGS, policy=ConnectRetryPolicy(budget_seconds=2.3, first_delay_seconds=0.05)
    )
    seen: list[dict[str, Any]] = []

    def connect(*cargs: Any, **cparams: Any) -> Any:
        seen.append(cparams)
        raise psycopg.OperationalError("connection timeout expired")

    monkeypatch.setattr(engine.dialect, "connect", connect)
    with pytest.raises(DatabaseWakingError):
        engine.connect()
    assert len(seen) >= 2
    assert all(p["password"] == TOKEN and p["connect_timeout"] >= 2 for p in seen)
    assert fake_boto3.generate_db_auth_token.call_count == len(seen)


def test_importing_session_does_not_import_boto3() -> None:
    code = "import sys, betai.db.session, betai.db.migrate; assert 'boto3' not in sys.modules"
    subprocess.run([sys.executable, "-c", code], check=True)


def test_get_engine_prefers_database_url(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in ENV:
        monkeypatch.delenv(key, raising=False)
    engine = get_engine(env={"DATABASE_URL": "postgresql+psycopg://u:p@localhost:5432/x", **ENV})
    assert engine.url.host == "localhost"
    assert not isinstance(engine.pool, NullPool)


def test_get_engine_uses_iam_when_db_host_set(fake_boto3: MagicMock) -> None:
    engine = get_engine(env=ENV)
    assert isinstance(engine.pool, NullPool)
    assert engine.url.host == "db.example.internal"


def test_get_engine_local_stage_starts_local_postgres(
    monkeypatch: pytest.MonkeyPatch, server_url: str
) -> None:
    monkeypatch.setattr("betai.db.local.start_local_postgres", lambda *a, **k: server_url)
    engine = get_engine(env={"STAGE": "local"})
    with engine.connect() as conn:
        assert conn.exec_driver_sql("select 1").scalar_one() == 1
    assert db_session._engine is engine  # cached for the process


def test_get_engine_without_configuration_fails_clearly() -> None:
    with pytest.raises(RuntimeError, match="No database configured"):
        get_engine(env={})
