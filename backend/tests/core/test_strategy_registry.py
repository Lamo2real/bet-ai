"""Every implemented strategy skill is registered the same way, emits no float and abstains when
the decision time cannot be read.

Skill-specific facts (for example where a skill ranks in SPECIFICITY_ORDER) stay in that skill's
own test file. The default signal of each skill comes from the builder in its test file.
"""

from __future__ import annotations

import dataclasses
import re
from collections.abc import Callable
from types import ModuleType

import pytest
import test_strategies as dta_cases
from strategies import test_advanced_full_back as afb_cases
from strategies import test_expected_minutes_mismatch as emm_cases
from strategies import test_formation_change as fc_cases
from strategies import test_goalkeeper_change as gk_cases
from strategies import test_market_lag as ml_cases
from strategies import test_odds_comparison as oc_cases
from strategies import test_opponent_weakness as ow_cases
from strategies import test_penalty_responsibility as pr_cases
from strategies import test_position_mismatch as pm_cases
from strategies import test_set_piece_responsibility as spr_cases
from strategies import test_substitution_tactical_change as stc_cases
from strategies.skillhelpers import assert_no_float, expect_signal

from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    StrategyAbstain,
    StrategyInput,
    StrategySignalResult,
    StrategySkill,
    default_strategy_toggles,
    get_strategy_meta,
    get_strategy_skill,
    is_in_play_skill,
)
from betai.core.strategies.types import FUTURE_DATA_REASON

#: The input each skill's own tests use for their main signal.
DEFAULT_RUNS: dict[str, Callable[[], StrategyAbstain | StrategySignalResult]] = {
    "position-mismatch": pm_cases.run,
    "defender-to-attacker": dta_cases.run,
    "advanced-full-back": afb_cases.run,
    "formation-change": fc_cases.run,
    "penalty-responsibility": pr_cases.run,
    "set-piece-responsibility": spr_cases.run,
    "expected-minutes-mismatch": lambda: emm_cases.run(emm_cases.build()),
    "substitution-tactical-change": stc_cases.run,
    "opponent-weakness": ow_cases.run,
    "goalkeeper-change": gk_cases.run,
    "market-lag": lambda: ml_cases.run(ml_cases.make()),
    "odds-comparison": lambda: oc_cases.run(oc_cases.generous()),
}

#: The test module whose builder DEFAULT_RUNS uses, per skill.
CASE_MODULES: dict[str, ModuleType] = {
    "position-mismatch": pm_cases,
    "defender-to-attacker": dta_cases,
    "advanced-full-back": afb_cases,
    "formation-change": fc_cases,
    "penalty-responsibility": pr_cases,
    "set-piece-responsibility": spr_cases,
    "expected-minutes-mismatch": emm_cases,
    "substitution-tactical-change": stc_cases,
    "opponent-weakness": ow_cases,
    "goalkeeper-change": gk_cases,
    "market-lag": ml_cases,
    "odds-comparison": oc_cases,
}

SKILLS = sorted(IMPLEMENTED_SKILLS.items())


def test_every_implemented_skill_has_a_default_signal_case() -> None:
    assert set(DEFAULT_RUNS) == set(IMPLEMENTED_SKILLS) == set(CASE_MODULES)


@pytest.mark.parametrize(("key", "skill"), SKILLS, ids=[key for key, _ in SKILLS])
def test_skill_is_registered_consistently(key: str, skill: StrategySkill) -> None:
    meta = get_strategy_meta(key)
    assert meta is not None
    assert meta.status == "IMPLEMENTED"
    assert meta.version == skill.version
    assert meta.relevant_markets == list(skill.relevant_markets)
    assert get_strategy_skill(key) is skill
    # In-play skills start switched off; every other implemented skill starts on.
    assert default_strategy_toggles()[key] is not is_in_play_skill(key)
    assert re.search("[\u2013\u2014]|--", skill.description + skill.plain_description) is None


@pytest.mark.parametrize("key", sorted(DEFAULT_RUNS))
def test_default_signal_contains_no_float(key: str) -> None:
    r = expect_signal(DEFAULT_RUNS[key]())
    assert_no_float(r.model_dump())


@pytest.mark.parametrize("key", sorted(DEFAULT_RUNS))
def test_unreadable_decision_time_counts_as_future_data(key: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """When ``now`` cannot be read, no input time can be proven to be before it, so every skill
    abstains. Skills that check ``now`` first say so; the others fall through to the fail-closed
    future-data check."""
    skill = IMPLEMENTED_SKILLS[key]

    def with_unreadable_now(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
        return skill.evaluate(inp.model_copy(update={"now": "not a time"}))

    module = CASE_MODULES[key]
    names = [name for name, value in vars(module).items() if value is skill]
    assert names, f"{module.__name__} does not hold the {key} skill"
    for name in names:
        monkeypatch.setattr(module, name, dataclasses.replace(skill, evaluate=with_unreadable_now))
    r = DEFAULT_RUNS[key]()
    assert isinstance(r, StrategyAbstain)
    own_check = r.reasons[0].startswith("The decision time is not a valid")
    assert own_check or FUTURE_DATA_REASON in r.reasons, r.reasons
