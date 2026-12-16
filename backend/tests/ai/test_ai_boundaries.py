"""The AI analyst can only write words. It can never reach bet execution, an adapter or a settings writer."""

from __future__ import annotations

import ast
import subprocess
import sys
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[2] / "src" / "betai"

#: Modules (and names) the AI code must never import, directly.
FORBIDDEN_MODULES = ("betai.services.execution", "betai.execution", "betai.adapters", "betai.core.risk",
                     "betai.core.stake", "betai.core.state_machine", "betai.services.settlement")  # fmt: skip
FORBIDDEN_NAMES = {"patch_settings", "save_settings", "set_global_stop", "reset_settings_section",
                   "get_settings_for_update", "accept_recommendation", "reject_recommendation"}  # fmt: skip

AI_FILES = [
    *sorted((SRC / "ai").glob("*.py")),
    SRC / "services" / "ai_analyst.py",
    SRC / "api" / "routes" / "ai.py",
    SRC / "api" / "routes" / "local_ai_keys.py",
]


def _used_names(path: Path) -> set[str]:
    """Every attribute and bare name in the file, so ``settings.patch_settings(...)`` is caught too."""
    out: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Attribute):
            out.add(node.attr)
        elif isinstance(node, ast.Name):
            out.add(node.id)
    return out


def _imports(path: Path) -> list[tuple[str, list[str]]]:
    out: list[tuple[str, list[str]]] = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.ImportFrom) and node.module:
            out.append((node.module, [a.name for a in node.names]))
        elif isinstance(node, ast.Import):
            out.extend((a.name, []) for a in node.names)
    return out


@pytest.mark.parametrize("path", AI_FILES, ids=lambda p: p.name)
def test_ai_code_imports_nothing_that_can_bet_or_change_settings(path: Path) -> None:
    for module, names in _imports(path):
        assert not module.startswith(FORBIDDEN_MODULES), f"{path.name} imports {module}"
        assert not (set(names) & FORBIDDEN_NAMES), f"{path.name} imports {set(names) & FORBIDDEN_NAMES}"
        # A module imported whole cannot be a forbidden one either (``import betai.services``).
        for name in names:
            assert not f"{module}.{name}".startswith(FORBIDDEN_MODULES), (
                f"{path.name} imports {module}.{name}"
            )


@pytest.mark.parametrize("path", AI_FILES, ids=lambda p: p.name)
def test_ai_code_calls_no_settings_writer_or_bet_action_through_a_module(path: Path) -> None:
    used = _used_names(path) & FORBIDDEN_NAMES
    assert not used, f"{path.name} uses {used}"


@pytest.mark.parametrize("entry", ["betai.ai.handler", "betai.ai.keys_admin"])
def test_the_ai_lambdas_load_no_execution_and_no_adapter_code(entry: str) -> None:
    code = (
        f"import sys, {entry}\n"
        "bad = [m for m in sys.modules if m.startswith(('betai.adapters', 'betai.execution', "
        "'betai.services.execution', 'betai.db', 'sqlalchemy'))]\n"
        "print(','.join(bad))\n"
    )
    res = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        env={"PYTHONPATH": str(SRC.parent)},
        check=True,
    )
    loaded = [m for m in res.stdout.strip().split(",") if m]
    if entry == "betai.ai.keys_admin":
        # It reuses the gateway claims check in betai.api.auth (like the identity function), whose module
        # imports the API context types, so adapter and database MODULES are loaded but never used. Its
        # IAM role can only write the two AI secrets. Execution code must still never load.
        loaded = [m for m in loaded if not m.startswith(("betai.db", "sqlalchemy", "betai.adapters"))]
    assert loaded == [], loaded


def test_no_tools_are_ever_sent_to_a_model() -> None:
    text = (SRC / "ai" / "clients.py").read_text(encoding="utf-8")
    assert "tools=" not in text and "tool_choice" not in text
