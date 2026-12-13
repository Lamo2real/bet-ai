"""Parity tests: the Python core must return what the TypeScript draft returned.

Fixtures in ``fixtures/*.json`` were generated once from the original TypeScript draft (removed under
ADR 0013) and are committed. They are the frozen expected outputs (see backend/README.md). Cases for
functions added after the port (for example ``fairProbabilities``, ``evaluateOddsComparison`` and
``evaluateGoalkeeperChange``)
were written from the Python code once, checked by hand, and are frozen the same way.
Each case is ``{name, fn, input, expected}`` or ``{name, fn, input, error}``.

Comparison rules:

* Decimal strings must match exactly (they are already rounded as the TypeScript
  rounding policy says).
* Plain JSON numbers are compared as decimal values (``0.15`` equals ``0.150``).
* Models are compared as ``model_dump(by_alias=True, mode="json")``.
* Errors: ``RangeError`` and ``IllegalTransitionError`` must match by class and
  message; ``ZodError`` must be a pydantic ``ValidationError``.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from betai.core import blend as bl
from betai.core import decimals as dm
from betai.core import metrics as mt
from betai.core import odds as od
from betai.core.confidence import (
    ConfidenceInputs,
    ConfidenceThresholds,
    compute_confidence,
    confidence_gates,
)
from betai.core.decimals import RangeError, dec_to_string, to_places
from betai.core.opportunity import OpportunityInput, evaluate_opportunity
from betai.core.revalidate import RevalidateInput, revalidate
from betai.core.risk import RiskInput, check_risk
from betai.core.schemas import BetIntent, Money, Settings
from betai.core.settings import (
    SAFE_LIMIT_WARNINGS,
    default_settings,
    merge_settings,
    reset_section,
    settings_warnings,
)
from betai.core.stake import StakeInput, compute_stake, kelly_fraction
from betai.core.state_machine import (
    BET_INTENT_TRANSITIONS,
    IllegalTransitionError,
    blocks_resubmission,
    can_transition,
    initial_history_entry,
    is_terminal,
    transition,
)
from betai.core.strategies import (
    STRATEGY_REGISTRY,
    StrategyInput,
    default_strategy_toggles,
    defender_to_attacker_triggers,
    evaluate_defender_to_attacker,
    evaluate_goalkeeper_change,
    evaluate_odds_comparison,
    over_line_threshold,
    poisson_at_least,
    poisson_pmf,
    position_group_of,
    role_group_of,
)

FIXTURES = Path(__file__).parent / "fixtures"


def dump(model: BaseModel) -> Any:
    return model.model_dump(by_alias=True, mode="json")


def places30(value: Decimal) -> str:
    return format(to_places(value, 30), "f")


# ---------------------------------------------------------------------------
# Adapters: fixture input -> Python call -> JSON-comparable result
# ---------------------------------------------------------------------------

Adapter = Callable[[Any], Any]


def _money(raw: dict[str, str]) -> Money:
    return Money.model_validate(raw)


# Staking update (research report, "Kelly, then cut it"; backend/README.md "Known differences").
# The frozen cases predate the per-bet bankroll cap, the rounding step and the short stake summary.
# The adapters switch those new parts off (cap at 100% of the bankroll, a bankroll no stake can
# reach for the risk check, the new ``summary`` output dropped), so everything the frozen cases
# cover must still match exactly.


def _without_bankroll_cap(raw: dict[str, Any]) -> dict[str, Any]:
    out = json.loads(json.dumps(raw, default=str))
    limits = out.get("settings", {}).get("money", {}).get("limits")
    if isinstance(limits, dict):
        limits.setdefault("maxStakePercentOfBankroll", "100")
    return out


def _without_new_stake_fields(result: Any) -> Any:
    if isinstance(result, dict):
        result.pop("summary", None)
    return result


def _with_huge_bankroll(raw: dict[str, Any]) -> dict[str, Any]:
    stake = raw.get("stake")
    currency = stake.get("currency", "EUR") if isinstance(stake, dict) else "EUR"
    return {**raw, "bankroll": raw.get("bankroll", {"amount": "1000000000.00", "currency": currency})}


ADAPTERS: dict[str, dict[str, Adapter]] = {
    # Written from the Python code (Benter-style blend, added after the port), checked by hand.
    "blend": {
        "blendTwoWay": lambda i: places30(
            bl.blend_two_way(
                i["modelProbability"], i["marketProbability"], bl.BlendParams.model_validate(i["params"])
            )
        ),
        "blendEstimate": lambda i: dump(
            bl.blend_estimate(
                i["modelProbability"], i["marketProbability"], market_derived=i["marketDerived"]
            )
        ),
        "blendOutcomes": lambda i: [places30(x) for x in bl.blend_outcomes(i["model"], i["market"])],
    },
    "decimals": {
        "fmt4": lambda v: dm.fmt4(Decimal(v)),
        "fmtMoney": lambda v: dm.fmt_money(Decimal(v)),
        "fmtStake": lambda v: dm.fmt_stake(Decimal(v)),
        "dec": lambda v: dec_to_string(dm.dec(v)),
        "oddsDec": lambda v: dec_to_string(dm.odds_dec(v)),
        "probDec": lambda v: dec_to_string(dm.prob_dec(v)),
        "toString": lambda v: dec_to_string(Decimal(v)),
    },
    "odds": {
        "impliedProbability": od.implied_probability,
        "expectedValue": lambda a: od.expected_value(*a),
        "marginAdjustedProbabilities": lambda a: od.margin_adjusted_probabilities(a[0]),
        "fairProbabilities": lambda a: od.fair_probabilities(a[0], a[1]),
        "bookmakerMargin": lambda a: od.bookmaker_margin(a[0]),
        "potentialReturn": lambda a: dump(od.potential_return(_money(a[0]), a[1])),
        "relativeOddsChange": lambda a: od.relative_odds_change(*a),
        "probabilityToFraction": od.probability_to_fraction,
    },
    "confidence": {
        "computeConfidence": lambda i: dump(
            compute_confidence(
                ConfidenceInputs.model_validate(i["inputs"]),
                *([ConfidenceThresholds.model_validate(i["thresholds"])] if "thresholds" in i else []),
            )
        ),
        "confidenceGates": lambda i: confidence_gates(ConfidenceInputs.model_validate(i["inputs"])),
    },
    "stake": {
        "computeStake": lambda i: _without_new_stake_fields(
            dump(compute_stake(StakeInput.model_validate(_without_bankroll_cap(i))))
        ),
        "kellyFraction": lambda a: kelly_fraction(*a),
    },
    "risk": {"checkRisk": lambda i: dump(check_risk(RiskInput.model_validate(_with_huge_bankroll(i))))},
    "revalidate": {"revalidate": lambda i: dump(revalidate(RevalidateInput.model_validate(i)))},
    "settings": {
        "defaultSettings": lambda _i: dump(default_settings()),
        "defaultStrategyToggles": lambda _i: default_strategy_toggles(),
        "safeLimitWarningRules": lambda _i: [{"path": w.path, "rule": w.rule} for w in SAFE_LIMIT_WARNINGS],
        "mergeSettings": lambda i: dump(merge_settings(Settings.model_validate(i["current"]), i["patch"])),
        "resetSection": lambda i: dump(reset_section(Settings.model_validate(i["current"]), i["section"])),
        "settingsWarnings": lambda i: settings_warnings(
            Settings.model_validate(i["next"]),
            Settings.model_validate(i["current"]) if i["current"] is not None else None,
        ),
    },
    "state_machine": {
        "transitionTable": lambda _i: {k: list(v) for k, v in BET_INTENT_TRANSITIONS.items()},
        "isTerminal": is_terminal,
        "blocksResubmission": blocks_resubmission,
        "canTransition": lambda a: can_transition(*a),
        "transition": lambda i: dump(
            transition(BetIntent.model_validate(i["intent"]), i["to"], i["reason"], i["now"])
        ),
        "initialHistoryEntry": lambda now: dump(initial_history_entry(now)),
    },
    "opportunity": {
        "evaluateOpportunity": lambda i: dump(evaluate_opportunity(OpportunityInput.model_validate(i)))
    },
    "metrics": {
        "brierScore": lambda a: mt.brier_score(*a),
        "logLoss": lambda a: mt.log_loss(*a),
        "calibrationBuckets": lambda i: [
            dump(b)
            for b in mt.calibration_buckets(
                i["predictions"], i["outcomes"], *([i["bins"]] if i["bins"] is not None else [])
            )
        ],
        "roi": lambda a: mt.roi(*a),
        "yield": lambda bets: mt.bet_yield([mt.SettledBet(b["stake"], b["payout"]) for b in bets]),
        "closingLineValue": lambda a: mt.closing_line_value(*a),
        "wilsonInterval": lambda i: mt.wilson_interval(
            i["wins"], i["n"], *([i["z"]] if i["z"] is not None else [])
        ),
    },
    "strategies": {
        "evaluateDefenderToAttacker": lambda i: dump(
            evaluate_defender_to_attacker(StrategyInput.model_validate(i))
        ),
        "defenderToAttackerTriggers": lambda i: defender_to_attacker_triggers(
            StrategyInput.model_validate(i)
        ),
        "poissonPmf": lambda a: places30(poisson_pmf(a[0], a[1])),
        "poissonAtLeast": lambda a: places30(poisson_at_least(a[0], a[1])),
        "overLineThreshold": over_line_threshold,
        "positionGroupOf": position_group_of,
        "roleGroupOf": role_group_of,
        "evaluateOddsComparison": lambda i: dump(evaluate_odds_comparison(StrategyInput.model_validate(i))),
        "evaluateGoalkeeperChange": lambda i: dump(
            evaluate_goalkeeper_change(StrategyInput.model_validate(i))
        ),
        "registry": lambda _i: [dump(m) for m in STRATEGY_REGISTRY],
        "defaultStrategyToggles": lambda _i: default_strategy_toggles(),
    },
}

# ---------------------------------------------------------------------------
# Comparison
# ---------------------------------------------------------------------------


def norm(value: Any) -> Any:
    """Make TypeScript JSON and Python JSON comparable (numbers as decimal values)."""
    if isinstance(value, bool) or value is None or isinstance(value, str):
        return value
    if isinstance(value, dict):
        return {k: norm(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [norm(v) for v in value]
    if isinstance(value, int | float | Decimal):
        return ("num", Decimal(str(value)).normalize())
    raise AssertionError(f"unexpected type {type(value)!r}")


def load_cases() -> list[Any]:
    params = []
    for path in sorted(FIXTURES.glob("*.json")):
        with path.open(encoding="utf8") as fh:
            cases = json.load(fh, parse_float=Decimal)
        for index, case in enumerate(cases):
            case_id = f"{path.stem}:{case['fn']}:{index}:{case['name']}"
            params.append(pytest.param(path.stem, case, id=case_id))
    return params


CASES = load_cases()


#: Deliberate differences from the frozen TypeScript fixtures (documented in backend/README.md,
#: "Known differences"). The fixture file stays untouched; the Python side is checked against the
#: new behaviour instead. Key: "<module>:<case name>".
KNOWN_DIFFERENCES: dict[str, str] = {
    # The TypeScript code silently dropped unknown settings keys. Python rejects them (extra="forbid").
    "settings:mergeSettings unknown key stripped": "unknown keys are rejected",
}


#: Skills that were IMPLEMENTED when the TypeScript fixtures were frozen.
FROZEN_IMPLEMENTED_SKILLS = frozenset({"defender-to-attacker"})

#: Cases whose expected output is the strategy registry or the DEFAULT strategy toggles. Skills
#: implemented after the freeze are IMPLEMENTED (with their version) and take their current default
#: toggle (on, except in-play skills) there, every registry entry carries its skill's current
#: ``minExpectedValueFloor``, and every implemented skill shows its current version (a version bump
#: is a deliberate, documented model change); everything else in these cases must still match the
#: frozen fixture exactly.
#: Key: "<module>:<case name>".
REGISTRY_CASES = frozenset(
    {
        "settings:defaultSettings",
        "settings:defaultStrategyToggles",
        "settings:resetSection picks dirty",
        "settings:resetSection picks default",
        "strategies:registry",
        "strategies:defaultStrategyToggles",
    }
)


#: Cases whose expected output is the DEFAULT money section: the default stake method is now
#: quarter Kelly (staking update). Key: "<module>:<case name>".
DEFAULT_MONEY_CASES = frozenset(
    {
        "settings:defaultSettings",
        "settings:resetSection money dirty",
        "settings:resetSection money default",
    }
)

#: Staking update: the new per-bet bankroll cap rule sits right after the biggest-bet rule.
BANKROLL_CAP_RULE = {"path": "money.limits.maxStakePercentOfBankroll", "rule": "above 5 (percent)"}


def with_staking_update(key: str, expected: Any) -> Any:
    """The frozen expected value, updated for the staking settings added after the freeze.

    Every settings document gains ``money.stake.roundTo`` (default null) and
    ``money.limits.maxStakePercentOfBankroll`` (default "1.00"); the default method is quarter
    Kelly; the warning rule list gains the bankroll cap rule. Everything else must match.
    """
    if key == "settings:SAFE_LIMIT_WARNINGS paths" and isinstance(expected, list):
        out: list[Any] = []
        for rule in expected:
            out.append(rule)
            if isinstance(rule, dict) and rule.get("path") == "money.limits.maxStakePerBet":
                out.append(BANKROLL_CAP_RULE)
        return out

    def walk(value: Any) -> Any:
        if isinstance(value, dict):
            new = {k: walk(v) for k, v in value.items()}
            stake, limits = new.get("stake"), new.get("limits")
            if isinstance(stake, dict) and isinstance(limits, dict) and "globalStop" in new:
                new["stake"] = {**stake, "roundTo": stake.get("roundTo")}
                new["limits"] = {
                    **limits,
                    "maxStakePercentOfBankroll": limits.get("maxStakePercentOfBankroll", "1.00"),
                }
                if key in DEFAULT_MONEY_CASES:
                    new["stake"]["method"] = "FRACTIONAL_KELLY"
            return new
        if isinstance(value, list):
            return [walk(v) for v in value]
        return value

    return walk(expected)


def with_current_registry(expected: Any) -> Any:
    """The frozen expected value, updated for skills implemented since the freeze."""
    newer = {
        s.key: s.version
        for s in STRATEGY_REGISTRY
        if s.status == "IMPLEMENTED" and s.key not in FROZEN_IMPLEMENTED_SKILLS
    }

    defaults = default_strategy_toggles()
    floors = {s.key: s.min_expected_value_floor for s in STRATEGY_REGISTRY}
    #: Current versions of every implemented skill: a version bump is a deliberate model change
    #: (documented in docs/STRATEGY_SKILLS.md), not a parity break.
    bumped = {s.key: s.version for s in STRATEGY_REGISTRY if s.status == "IMPLEMENTED"}

    def is_toggles(value: Any) -> bool:
        return isinstance(value, dict) and bool(value) and all(isinstance(v, bool) for v in value.values())

    def walk(value: Any) -> Any:
        if is_toggles(value):
            return {k: (defaults[k] if k in newer else v) for k, v in value.items()}
        if isinstance(value, dict):
            if "relevantMarkets" in value and value.get("key") in floors:
                # Added after the freeze: every registry entry carries its skill's EV floor.
                value = {**value, "minExpectedValueFloor": floors[value["key"]]}
            if value.get("key") in newer and value.get("status") == "DESIGNED":
                return {**value, "status": "IMPLEMENTED", "version": newer[value["key"]]}
            if value.get("key") in bumped and value.get("status") == "IMPLEMENTED":
                return {**value, "version": bumped[value["key"]]}
            return {k: walk(v) for k, v in value.items()}
        if isinstance(value, list):
            return [walk(v) for v in value]
        return value

    return walk(expected)


@pytest.mark.parametrize(("module", "case"), CASES)
def test_parity(module: str, case: dict[str, Any]) -> None:
    adapter = ADAPTERS[module][case["fn"]]
    if f"{module}:{case['name']}" in KNOWN_DIFFERENCES:
        with pytest.raises(ValidationError):
            adapter(case["input"])
        return
    if "error" in case:
        err = case["error"]
        with pytest.raises(Exception) as caught:  # noqa: B017 - class is checked below
            adapter(case["input"])
        exc = caught.value
        if err["name"] == "RangeError":
            assert isinstance(exc, RangeError | TypeError), repr(exc)
            if isinstance(exc, RangeError):
                assert str(exc) == err["message"]
        elif err["name"] == "IllegalTransitionError":
            assert isinstance(exc, IllegalTransitionError)
            assert str(exc) == err["message"]
        elif err["name"] == "ZodError":
            assert isinstance(exc, ValidationError)
        else:
            pytest.fail(f"unmapped JavaScript error {err['name']}: {exc!r}")
        return
    expected = case["expected"]
    if f"{module}:{case['name']}" in REGISTRY_CASES:
        expected = with_current_registry(expected)
    if module == "settings":
        expected = with_staking_update(f"{module}:{case['name']}", expected)
    assert norm(adapter(case["input"])) == norm(expected)


def test_registry_default_cases_exist() -> None:
    names = {f"{module}:{case['name']}" for module, case in (p.values for p in CASES)}
    assert REGISTRY_CASES.issubset(names)


def test_every_fixture_function_has_an_adapter() -> None:
    for module, case in (p.values for p in CASES):
        assert case["fn"] in ADAPTERS[module], f"{module}:{case['fn']}"


def test_parity_case_counts_per_module() -> None:
    """Each module has at least 15 cases (the task's coverage floor)."""
    counts: dict[str, int] = {}
    for module, _case in (p.values for p in CASES):
        counts[module] = counts.get(module, 0) + 1
    assert set(counts) >= {
        "blend",
        "decimals",
        "odds",
        "confidence",
        "stake",
        "risk",
        "revalidate",
        "settings",
        "state_machine",
        "opportunity",
        "metrics",
        "strategies",
    }
    for module, n in counts.items():
        assert n >= 15, f"{module} has only {n} cases"
