"""The local PostgreSQL data directory can be redirected with BETAI_LOCAL_PG_DIR (used by the e2e suite)."""

from __future__ import annotations

from pathlib import Path

import pytest

from betai.db.local import DATA_DIR_ENV, DEFAULT_DATA_DIR, resolve_data_dir


def test_default_is_unchanged_without_the_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(DATA_DIR_ENV, raising=False)
    assert resolve_data_dir() == DEFAULT_DATA_DIR


def test_blank_variable_falls_back_to_the_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DATA_DIR_ENV, "   ")
    assert resolve_data_dir() == DEFAULT_DATA_DIR


def test_variable_redirects_the_data_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(DATA_DIR_ENV, str(tmp_path / "pg"))
    assert resolve_data_dir() == tmp_path / "pg"


def test_explicit_argument_wins_over_the_variable(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(DATA_DIR_ENV, str(tmp_path / "env"))
    assert resolve_data_dir(tmp_path / "arg") == tmp_path / "arg"
