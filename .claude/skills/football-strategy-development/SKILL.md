---
name: football-strategy-development
description: Create or change a bet-ai strategy skill (pure tactical signal module such as defender-to-attacker) in backend/src/betai/core/strategies, with versioning, abstain rules, evidence and tests. Use when adding, editing or reviewing a strategy skill.
---

# Football strategy development (bet-ai)

Strategy skills turn lineup, role, stats and market inputs into signals. They never fetch data and never bet.

## Where things live

- Skills: `backend/src/betai/core/strategies/<snake_case_key>.py`, one file per skill (first one: `defender_to_attacker.py`), registered in `backend/src/betai/core/strategies/registry.py`. Contract types in `strategies/types.py`; helpers in `positions.py` and `poisson.py`.
- Tests: `backend/tests/core/test_strategies.py` (pytest, with DEMO fixtures built in the test module).
- Shared models: `backend/src/betai/core/schemas.py` (`MarketType`, `Position`, `Certainty`, `Evidence`, `StrategyRef`).
- Docs: add or update the skill's section in `docs/STRATEGY_SKILLS.md`.

## Contract (exact current shape in `strategies/types.py`)

```python
@dataclass(frozen=True)
class StrategySkill:
    key: str; version: str; name: str; description: str
    plain_description: str  # one or two sentences a 12-year-old understands
    relevant_markets: tuple[MarketType, ...]
    evaluate: Callable[[StrategyInput], StrategyAbstain | StrategySignalResult]  # pure, no I/O
# StrategyAbstain(kind="ABSTAIN", reasons) or StrategySignalResult(kind="SIGNAL", signals, evidence, features, estimates)
```

## Rules

1. Pure function: no network, DB, clock (pass `now` in the input), randomness or logging.
2. Abstain when required fields are missing or stale (respect freshness thresholds), when the role is `UNCERTAIN` unless the skill is explicitly designed for it, or when the sample is too small. Abstaining is a correct answer.
3. Label every evidence item `FACT` (provider data), `INFERENCE` (our reading), `STATISTIC` or `MARKET`, with `source` and `observedAtUtc`. Never present an inference as a fact.
4. A role change alone is not a bet. The skill outputs signals and probability adjustments; value is decided by the engine against the price.
5. Feature keys must be stable and unique so the combiner counts correlated features once.
6. Use `Decimal` and decimal strings for any probability adjustment. No floats for probabilities passed downstream (`tests/core/test_no_float.py` guards `betai.core`).
7. Bump `version` (semver) on any behaviour change and record it in `docs/STRATEGY_SKILLS.md`.
8. Skills cannot call execution, MCP tools or the API.

## Required tests

- Fires on a clear positive case (for example `CB` usual position, `ST` match role, `CONFIRMED`).
- Abstains on: missing lineup, `UNCERTAIN` role, stale data, too few matches, irrelevant market.
- Evidence kinds and sources are correct.
- Output validates against the pydantic models.
- No leakage: inputs observed after `decisionTimeUtc` are rejected.

Test fixtures use fictional DEMO entities only ("Northbridge FC", "DemoBook Alpha").

## Run

```
npm run test:backend -- tests/core
npm run lint:backend
```

From `backend/`, `uv run mypy --strict src/betai/core` is what CI runs.

Writing style for docs and comments: no em dashes, en dashes or double hyphens as punctuation; ranges with "to".
