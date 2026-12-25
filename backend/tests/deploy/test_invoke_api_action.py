"""The deploy script that runs migrations and the DEMO seed (.github/scripts/invoke-api-action.sh).

A stand-in ``aws`` on the PATH plays back one answer per call. The last answer repeats.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / ".github" / "scripts" / "invoke-api-action.sh"

pytestmark = pytest.mark.skipif(
    shutil.which("bash") is None or shutil.which("jq") is None, reason="needs bash and jq"
)

OK = {"ok": True, "action": "migrate"}
WAKING = {"errorType": "DatabaseWakingError", "errorMessage": "The database did not accept a connection."}
BROKEN = {"errorType": "ProgrammingError", "errorMessage": "syntax error"}
REFUSED = {"ok": False, "error": "refused"}

FAKE_AWS = """#!/usr/bin/env bash
n=$(( $(cat "$FAKE_DIR/calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_DIR/calls"
[ -f "$FAKE_DIR/$n.json" ] || n=last
cp "$FAKE_DIR/$n.json" "${@: -1}"
if grep -q errorType "$FAKE_DIR/$n.json"; then
  echo '{"StatusCode": 200, "FunctionError": "Unhandled"}'
else
  echo '{"StatusCode": 200}'
fi
"""


def run(tmp_path: Path, *answers: dict[str, object], budget: int = 300) -> tuple[int, int, str]:
    """Exit code, number of calls and output."""
    for i, answer in enumerate(answers, start=1):
        (tmp_path / f"{i}.json").write_text(json.dumps(answer))
    (tmp_path / "last.json").write_text(json.dumps(answers[-1]))
    aws = tmp_path / "aws"
    aws.write_text(FAKE_AWS)
    aws.chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
        "FAKE_DIR": str(tmp_path),
        "WAKE_BUDGET_SECONDS": str(budget),
        "RETRY_DELAY_SECONDS": "0",
    }
    done = subprocess.run(
        ["bash", str(SCRIPT), "some-function", '{"betaiAction":"migrate"}', "migrate"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return done.returncode, int((tmp_path / "calls").read_text()), done.stdout


def test_succeeds_on_the_first_call(tmp_path: Path) -> None:
    code, calls, _ = run(tmp_path, OK)
    assert (code, calls) == (0, 1)


def test_keeps_waiting_while_the_database_wakes_up(tmp_path: Path) -> None:
    code, calls, output = run(tmp_path, WAKING, WAKING, WAKING, WAKING, OK)
    assert (code, calls) == (0, 5)
    assert "::error::" not in output


def test_gives_up_when_the_database_never_wakes_up(tmp_path: Path) -> None:
    code, calls, output = run(tmp_path, WAKING, budget=0)
    assert (code, calls) == (1, 1)
    assert "did not wake up" in output


@pytest.mark.parametrize("answer", [BROKEN, REFUSED])
def test_any_other_failure_is_retried_only_once(tmp_path: Path, answer: dict[str, object]) -> None:
    code, calls, output = run(tmp_path, answer)
    assert (code, calls) == (1, 2)
    assert "failed twice" in output


def test_a_real_failure_after_waking_up_still_stops_the_deploy(tmp_path: Path) -> None:
    code, calls, _ = run(tmp_path, WAKING, WAKING, WAKING, BROKEN)
    assert (code, calls) == (1, 5)
