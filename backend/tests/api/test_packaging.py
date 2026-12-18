"""Build outputs: the OpenAPI file, the Lambda package and where the migrations are found."""

from __future__ import annotations

import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2]


def test_the_openapi_file_is_current_and_deterministic() -> None:
    script = BACKEND / "scripts" / "export_openapi.py"
    first = subprocess.run(
        [sys.executable, str(script), "--check"], capture_output=True, text=True, timeout=120
    )
    assert first.returncode == 0, first.stderr
    doc = json.loads((BACKEND / "openapi.json").read_text(encoding="utf-8"))
    assert doc["info"]["version"] == "0.1.0"
    assert len(doc["paths"]) == 34  # 22 for people (3 AI analyst paths), 12 admin paths (AI limits, sync)
    assert all(p.startswith("/v1/") for p in doc["paths"])
    assert "\r" not in (BACKEND / "openapi.json").read_text(encoding="utf-8")
    assert "422" not in json.dumps(doc["paths"])


@pytest.mark.slow
def test_the_lambda_package_has_the_handler_the_migrations_and_no_dev_files(tmp_path: Path) -> None:
    out = tmp_path / "api.zip"
    run = subprocess.run(
        [sys.executable, str(BACKEND / "scripts" / "build_lambda.py"), "--skip-install", "--out", str(out)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert run.returncode == 0, run.stderr + run.stdout
    names = zipfile.ZipFile(out).namelist()
    assert "betai/api/lambda_handler.py" in names
    assert "migrations/env.py" in names and any(n.startswith("migrations/versions/") for n in names)
    assert not [n for n in names if "__pycache__" in n or n.endswith(".pyc") or "/tests/" in n]
    assert "betai/execution/lambda_handler.py" in names
    # Same input, same bytes.
    again = tmp_path / "again.zip"
    subprocess.run(
        [sys.executable, str(BACKEND / "scripts" / "build_lambda.py"), "--skip-install", "--out", str(again)],
        check=True,
        capture_output=True,
        timeout=120,
    )
    assert out.read_bytes() == again.read_bytes()


def test_the_packaged_migrations_directory_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    from betai.db import migrate

    monkeypatch.setattr(migrate, "_CHECKOUT_ALEMBIC_DIR", Path("/nowhere"))
    assert migrate.alembic_dir() == migrate._PACKAGED_ALEMBIC_DIR
    monkeypatch.setenv("BETAI_ALEMBIC_DIR", "/custom")
    assert migrate.alembic_dir() == Path("/custom")
