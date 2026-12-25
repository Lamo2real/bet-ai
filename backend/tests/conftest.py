"""Shared fixtures: one real embedded PostgreSQL per test session (never SQLite).

Database tests and API tests share the server. API tests clone a migrated (and optionally seeded)
template database for every test, so tests never see each other's rows and every commit is real.
The database fixtures (``engine``, ``session``, ``chain``, ``make_database``) live in
``support/db.py`` and reach every package through ``pytest_plugins``.

Tests that start or use the database are marked ``slow`` automatically, so
``pytest -m "not slow"`` is a quick loop.
"""

from __future__ import annotations

import os
import shutil
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from sqlalchemy import create_engine
from sqlalchemy.engine import URL, make_url

# The API reads these when it is created: dev sign-in is only allowed on the local stage.
os.environ.setdefault("STAGE", "local")
# support.db is also a fixture plugin (pytest_plugins below). Importing it here first would skip
# pytest's assert rewriting for it, so register it before the import.
pytest.register_assert_rewrite("support.db")

from apihelpers import SEED_NOW, ApiEnv, make_env  # noqa: E402
from betai.db.local import start_local_postgres, stop_local_postgres  # noqa: E402
from betai.db.migrate import migrate  # noqa: E402
from support.db import ThrowawayDatabases  # noqa: E402

pytest_plugins = ("support.db",)

#: Fixtures that need the PostgreSQL server; a test that uses any of them is marked slow.
_DATABASE_FIXTURES = frozenset({"server_url", "env_factory", "engine", "session", "make_database"})


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if _DATABASE_FIXTURES.intersection(getattr(item, "fixturenames", ())):
            item.add_marker(pytest.mark.slow)


@pytest.fixture(scope="session")
def server_url(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    data_dir: Path = tmp_path_factory.mktemp("pg") / "postgres"
    url = start_local_postgres(data_dir, database="betai_test")
    # A stuck query fails and names itself instead of hanging the run. libpq reads PGOPTIONS for every
    # connection to the test server. (Not in the URL: SQLAlchemy writes its spaces as "+", which the
    # plain libpq DSN of _admin_dsn would not decode.)
    with pytest.MonkeyPatch.context() as env:
        env.setenv("PGOPTIONS", "-c statement_timeout=120000 -c lock_timeout=60000")
        yield url
    stop_local_postgres(data_dir)
    shutil.rmtree(data_dir, ignore_errors=True)


def _admin_dsn(server_url: str) -> str:
    return (
        make_url(server_url)
        .set(database="postgres", drivername="postgresql")
        .render_as_string(hide_password=False)
    )


def _url_for(server_url: str, database: str) -> URL:
    return make_url(server_url).set(database=database)


@pytest.fixture(scope="session")
def empty_template(server_url: str) -> str:
    """Name of a migrated, empty template database."""
    name = "tpl_empty_" + uuid.uuid4().hex[:8]
    with psycopg.connect(_admin_dsn(server_url), autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    engine = create_engine(_url_for(server_url, name))
    migrate(engine)
    engine.dispose()
    return name


@pytest.fixture(scope="session")
def seeded_template(server_url: str, empty_template: str) -> str:
    """Name of a template database with the DEMO world seeded at SEED_NOW."""
    from sqlalchemy.orm import sessionmaker

    from betai.seed.demo import seed_demo

    name = "tpl_seeded_" + uuid.uuid4().hex[:8]
    with psycopg.connect(_admin_dsn(server_url), autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}" TEMPLATE "{empty_template}"')
    engine = create_engine(_url_for(server_url, name))
    with sessionmaker(engine, expire_on_commit=False)() as session:
        seed_demo(session, SEED_NOW)
    engine.dispose()
    return name


@pytest.fixture
def clone_database(server_url: str) -> Iterator[Callable[[str], str]]:
    """Returns ``clone(template_name) -> SQLAlchemy URL string`` of a fresh copy; dropped afterwards."""
    databases = ThrowawayDatabases(server_url)
    yield lambda template: databases.create(template).render_as_string(hide_password=False)
    databases.close()


@pytest.fixture
def env_factory(
    clone_database: Callable[[str], str], empty_template: str, request: pytest.FixtureRequest
) -> Iterator[Callable[..., ApiEnv]]:
    """``make(seeded=False, **overrides)`` builds an API test environment on a fresh database copy."""
    envs: list[ApiEnv] = []

    def _make(*, seeded: bool = False, **over: Any) -> ApiEnv:
        template = request.getfixturevalue("seeded_template") if seeded else empty_template
        env = make_env(clone_database(template), **over)
        envs.append(env)
        return env

    yield _make
    for env in envs:
        env.close()
