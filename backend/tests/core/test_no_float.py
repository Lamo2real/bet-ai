"""Money, odds and probabilities must never touch binary floating point.

Two guards:

* a static scan of every module in ``betai.core`` for ``float`` names, ``float()``
  calls and float literals; the only allowed lines carry a ``# float-ok`` marker
  (the JSON-number serialiser for non-money wire fields such as confidence weights);
* runtime checks that public functions reject float inputs.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest
from pydantic import ValidationError

import betai.core
from betai.core.confidence import ConfidenceInputs
from betai.core.decimals import dec, odds_dec, prob_dec
from betai.core.metrics import brier_score, closing_line_value, fair_closing_line_value, roi
from betai.core.odds import (
    bookmaker_margin,
    expected_value,
    implied_probability,
    margin_adjusted_probabilities,
    potential_return,
    relative_odds_change,
)
from betai.core.schemas import Money
from betai.core.stake import kelly_fraction
from betai.core.strategies import poisson_at_least
from demo import eur

CORE_DIR = Path(betai.core.__file__).parent
MARKER = "float-ok"


def _violations(path: Path) -> list[str]:
    source = path.read_text(encoding="utf8")
    lines = source.splitlines()
    found: list[str] = []
    allowed_isinstance_args: set[int] = set()
    tree = ast.parse(source)
    for node in ast.walk(tree):
        # isinstance(x, float) and isinstance(x, bool | float) only reject floats: allowed
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "isinstance":
            for sub in ast.walk(node.args[1]) if len(node.args) > 1 else []:
                allowed_isinstance_args.add(id(sub))
    for node in ast.walk(tree):
        bad = (
            (isinstance(node, ast.Name) and node.id == "float" and id(node) not in allowed_isinstance_args)
            or (isinstance(node, ast.Constant) and isinstance(node.value, float))
            or (isinstance(node, ast.Attribute) and node.attr in {"fromhex"})
        )
        if bad:
            line = lines[node.lineno - 1]
            if MARKER not in line:
                found.append(f"{path.name}:{node.lineno}: {line.strip()}")
    return found


def test_no_float_names_calls_or_literals_in_betai_core() -> None:
    files = sorted(CORE_DIR.rglob("*.py"))
    assert len(files) > 15, "scan found too few files"
    violations = [v for f in files for v in _violations(f)]
    assert violations == [], "float used in betai.core:\n" + "\n".join(violations)


def test_the_scanner_itself_catches_floats(tmp_path: Path) -> None:
    sample = tmp_path / "bad.py"
    sample.write_text("x = float('1.5')\ny = 0.5 * 2\ndef f(a: float) -> None: ...\n", encoding="utf8")
    assert len(_violations(sample)) == 3
    ok = tmp_path / "ok.py"
    ok.write_text("x = float(3)  # float-ok: wire number\n", encoding="utf8")
    assert _violations(ok) == []


def test_float_markers_are_rare() -> None:
    marked = [
        f"{p.name}:{i}"
        for p in CORE_DIR.rglob("*.py")
        for i, line in enumerate(p.read_text(encoding="utf8").splitlines(), 1)
        if MARKER in line
    ]
    # Only the JSON number alias and serialiser for confidence weights and strategy features.
    assert len(marked) <= 2, marked


@pytest.mark.parametrize(
    "call",
    [
        lambda: dec(1.5),  # type: ignore[arg-type]
        lambda: odds_dec(2.0),  # type: ignore[arg-type]
        lambda: prob_dec(0.5),  # type: ignore[arg-type]
        lambda: implied_probability(2.5),  # type: ignore[arg-type]
        lambda: expected_value(0.3, "3.00"),  # type: ignore[arg-type]
        lambda: expected_value("0.3", 3.0),  # type: ignore[arg-type]
        lambda: margin_adjusted_probabilities([1.9, 1.9]),  # type: ignore[list-item]
        lambda: bookmaker_margin([1.9, "1.9"]),  # type: ignore[list-item]
        lambda: potential_return(eur("5.00"), 2.0),  # type: ignore[arg-type]
        lambda: relative_odds_change(2.0, "2.5"),  # type: ignore[arg-type]
        lambda: kelly_fraction(0.3, "3.00"),  # type: ignore[arg-type]
        lambda: brier_score([0.5], [1]),  # type: ignore[list-item]
        lambda: closing_line_value(2.0, "2.5"),  # type: ignore[arg-type]
        lambda: fair_closing_line_value(2.4, ["2.20", "1.70"], 0),  # type: ignore[arg-type]
        lambda: fair_closing_line_value("2.40", [2.2, "1.70"], 0),  # type: ignore[list-item]
        lambda: roi(1.0, "10"),  # type: ignore[arg-type]
        lambda: poisson_at_least(1.5, 1),  # type: ignore[arg-type]
    ],
)
def test_public_functions_reject_float_inputs(call: object) -> None:
    with pytest.raises(TypeError):
        call()  # type: ignore[operator]


def test_money_models_reject_float_amounts() -> None:
    with pytest.raises(ValidationError):
        Money(amount=5.0, currency="EUR")  # type: ignore[arg-type]


def test_plain_number_models_reject_floats() -> None:
    data = {
        "lineupStatus": "CONFIRMED",
        "roleCertainty": "CONFIRMED",
        "oddsAvailable": True,
        "oddsAgeMinutes": 1,
        "lineupAgeMinutes": 10,
        "statsAgeMinutes": 600,
        "statsCompleteness": 1,
        "minutesCertainty": 0.9,
        "sampleSize": 40,
        "modelBrier": None,
        "baselineBrier": None,
        "marketMovement": 0,
        "modelSpread": None,
        "sensitivity": 0,
    }
    with pytest.raises(ValidationError):
        ConfidenceInputs.model_validate(data)
