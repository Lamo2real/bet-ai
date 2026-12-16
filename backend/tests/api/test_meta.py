"""GET /v1/meta: the constants the web app loads instead of importing backend code."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient

from betai.api.app import create_app
from betai.api.config import make_test_config
from betai.api.routes.meta import SAFE_LIMIT_RULES, MetaResponse, SafeLimitRule
from betai.core.ai_models import AI_MODELS, AI_PROVIDERS
from betai.core.schemas import MARKET_TYPES, POSITIONS, Settings
from betai.core.settings import (
    SAFE_LIMIT_WARNINGS,
    SETTINGS_SECTIONS,
    default_settings,
    merge_settings,
)
from betai.core.strategies.registry import STRATEGY_REGISTRY


def _no_database() -> Any:
    raise AssertionError("GET /v1/meta must not touch the database")


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(create_app(make_test_config(), session_factory=_no_database))


def test_meta_matches_core(client: TestClient) -> None:
    res = client.get("/v1/meta")
    assert res.status_code == 200, res.text
    body = MetaResponse.model_validate_json(res.text)
    assert body.default_settings == default_settings()
    assert body.settings_sections == list(SETTINGS_SECTIONS)
    assert body.markets == list(MARKET_TYPES)
    assert [p.key for p in body.positions] == list(POSITIONS)
    assert body.strategies == list(STRATEGY_REGISTRY)
    assert len(body.safe_limit_rules) == len(SAFE_LIMIT_WARNINGS)
    assert body.ai_models == list(AI_MODELS)
    assert body.ai_providers == list(AI_PROVIDERS)


def test_meta_wire_shape_is_camel_case_with_decimal_strings(client: TestClient) -> None:
    data = client.get("/v1/meta").json()
    assert data["defaultSettings"]["money"]["mode"] == "PAPER"
    assert data["defaultSettings"]["money"]["limits"]["maxStakePerBet"] == "10.00"
    assert {p["key"]: p["group"] for p in data["positions"]}["CB"] == "DEF"
    live = [s for s in data["strategies"] if s["status"] == "IMPLEMENTED"]
    assert live and all("plainDescription" in s for s in live)


def test_meta_is_public_and_listed_in_openapi(client: TestClient) -> None:
    assert "/v1/meta" in client.get("/openapi.json").json()["paths"]


def _patch(path: str, value: object, currency: str, method: str) -> dict[str, Any]:
    nested: Any = value
    for key in reversed(path.split(".")):
        nested = {key: nested}
    money = nested.get("money", {})
    stake = {**money.get("stake", {}), "method": method}
    return {**nested, "money": {**money, "currency": currency, "stake": stake}}


def _wire_get(settings: Settings, path: str) -> Any:
    acc: Any = settings.model_dump(by_alias=True, mode="json")
    for key in path.split("."):
        acc = acc[key]
    return acc


def _evaluate(rule: SafeLimitRule, settings: Settings) -> bool:
    """The same algorithm the web app runs on the rule data."""
    if rule.only_when is not None and str(_wire_get(settings, rule.only_when.path)) != rule.only_when.equals:
        return False
    value = _wire_get(settings, rule.path)
    if rule.kind == "equals":
        text = str(value).lower() if isinstance(value, bool) else str(value)
        return text == rule.threshold
    if rule.kind == "greaterThan":
        return Decimal(str(value)) > Decimal(rule.threshold)
    return Decimal(str(value)) < Decimal(rule.threshold)


def _render(rule: SafeLimitRule, settings: Settings) -> str:
    return rule.message.replace("{value}", str(_wire_get(settings, rule.path))).replace(
        "{currency}", settings.money.currency
    )


#: Values on both sides of every threshold, in the type the field uses on the wire.
CANDIDATES: dict[str, list[object]] = {
    "money.mode": ["PAPER", "LIVE"],
    "money.limits.maxStakePerBet": ["10.00", "50", "50.00", "50.01", "75.50"],
    "money.limits.maxStakePercentOfBankroll": ["1.00", "5", "5.00", "5.01", "20"],
    "money.limits.maxOpenExposure": ["50.00", "250.00", "250.01", "900"],
    "money.limits.maxDailyLoss": ["25.00", "100.00", "100.01", "300"],
    "money.limits.maxBetsPerDay": [5, 20, 21, 40],
    "money.stake.percentOfBankroll": ["1.00", "5.00", "5.01", "9"],
    "money.stake.kellyFraction": ["0.25", "0.50", "0.51", "0.9"],
    "money.globalStop": [True, False],
    "picks.minConfidence": [60, 40, 39, 10],
    "picks.minExpectedValue": ["0.05", "0.02", "0.0199", "0.0"],
    "picks.maxOddsMovement": ["0.03", "0.10", "0.11", "0.5"],
    "picks.minEdgeOverFair": ["0.02", "0.01", "0.0099", "0"],
}
METHODS = ["FIXED", "PERCENT_OF_BANKROLL", "FRACTIONAL_KELLY"]


def test_rule_paths_and_order_match_core() -> None:
    assert [r.path for r in SAFE_LIMIT_RULES] == [w.path for w in SAFE_LIMIT_WARNINGS]
    assert [r.rule for r in SAFE_LIMIT_RULES] == [w.rule for w in SAFE_LIMIT_WARNINGS]
    assert set(CANDIDATES) == {r.path for r in SAFE_LIMIT_RULES}


@pytest.mark.parametrize("index", range(len(SAFE_LIMIT_WARNINGS)))
@pytest.mark.parametrize("currency", ["EUR", "GBP"])
def test_rule_data_agrees_with_core_callable(index: int, currency: str) -> None:
    warning = SAFE_LIMIT_WARNINGS[index]
    rule = SAFE_LIMIT_RULES[index]
    base = default_settings()
    risky_seen = 0
    for method in METHODS:
        for value in CANDIDATES[rule.path]:
            patch = _patch(rule.path, value, currency, method)
            try:
                nxt = merge_settings(base, patch)
            except ValueError:
                continue  # the value is not a valid setting, so it can never reach the UI
            assert _evaluate(rule, nxt) == warning.is_risky(nxt), (rule.path, method, value)
            if warning.is_risky(nxt):
                risky_seen += 1
                assert _render(rule, nxt) == warning.message(nxt)
    assert risky_seen > 0, f"no candidate made {rule.path} risky, so the test proves nothing"
