"""Test fixtures. All names are FICTIONAL and every record is DEMO data."""

from __future__ import annotations

from typing import Any

from betai.core.schemas import BetIntent, Money, OddsQuote, Recommendation
from betai.core.strategies import StrategyInput

NOW = "2026-11-29T18:00:00Z"


def eur(amount: str) -> Money:
    return Money(amount=amount, currency="EUR")


def demo_quote(**over: Any) -> OddsQuote:
    data: dict[str, Any] = {
        "bookmaker": "DemoBook Alpha",
        "odds": "5.00",
        "capturedAtUtc": "2026-11-29T17:58:00Z",
        "marketStatus": "OPEN",
        "dataSource": "DEMO",
    }
    data.update(_camel(over))
    return OddsQuote.model_validate(data)


def _camel(over: dict[str, Any]) -> dict[str, Any]:
    """Accept snake_case keyword overrides and turn them into wire (camelCase) keys."""
    out: dict[str, Any] = {}
    for key, value in over.items():
        head, *tail = key.split("_")
        out[head + "".join(p.title() for p in tail)] = value
    return out


def demo_recommendation(**over: Any) -> Recommendation:
    data: dict[str, Any] = {
        "id": "rec-demo-1",
        "status": "AWAITING_USER",
        "mode": "PAPER",
        "dataSource": "DEMO",
        "createdAtUtc": "2026-11-29T17:50:00Z",
        "expiresAtUtc": "2026-11-29T18:20:00Z",
        "fixture": {
            "id": "fx-demo-1",
            "competition": "Demo Premier League",
            "homeTeam": "Northbridge FC",
            "awayTeam": "Eastvale Rovers",
            "kickoffUtc": "2026-11-29T19:00:00Z",
            "status": "SCHEDULED",
        },
        "player": {
            "id": "pl-demo-1",
            "name": "Tom Ashby",
            "team": "Northbridge FC",
            "usualPosition": "CB",
        },
        "matchRole": {
            "position": "ST",
            "roleDescription": "Lone striker",
            "certainty": "CONFIRMED",
            "source": "DEMO lineup feed",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
        "tacticalChange": {"headline": "Centre-back starts as striker", "evidence": []},
        "market": {
            "type": "PLAYER_SHOTS_ON_TARGET",
            "line": "0.5",
            "selection": "OVER",
            "label": "Over 0.5 shots on target",
            "settlementRules": "Player must start. Extra time not included.",
        },
        "quote": demo_quote().model_dump(by_alias=True, mode="json"),
        "comparablePrices": [],
        "estimatedProbability": "0.2800",
        "impliedProbability": "0.2000",
        "marginAdjustedProbability": None,
        "devigMethod": None,
        "expectedValue": "0.4000",
        "confidence": 72,
        "confidenceFactors": [],
        "proposedStake": {"amount": "5.00", "currency": "EUR"},
        "potentialReturn": {"amount": "25.00", "currency": "EUR"},
        "reasons": [],
        "risks": [],
        "strategies": [{"key": "defender-to-attacker", "version": "1.0.0"}],
        "freshness": {
            "lineupAtUtc": "2026-11-29T17:45:00Z",
            "statsAtUtc": "2026-11-28T06:00:00Z",
            "oddsCheckedAtUtc": "2026-11-29T17:58:00Z",
        },
        "modelVersion": "demo-0.1.0",
    }
    data.update(_camel(over))
    return Recommendation.model_validate(data)


def demo_intent(**over: Any) -> BetIntent:
    data: dict[str, Any] = {
        "id": "bi-demo-1",
        "recommendationId": "rec-demo-1",
        "idempotencyKey": "7f1c2a4e-1111-4222-8333-444455556666",
        "mode": "PAPER",
        "state": "CREATED",
        "bookmaker": "DemoBook Alpha",
        "requestedOdds": "5.00",
        "acceptedOdds": None,
        "stake": {"amount": "5.00", "currency": "EUR"},
        "potentialReturn": {"amount": "25.00", "currency": "EUR"},
        "platformReference": None,
        "result": None,
        "payout": None,
        "stateReason": None,
        "createdAtUtc": NOW,
        "updatedAtUtc": NOW,
        "history": [{"from": None, "to": "CREATED", "atUtc": NOW, "reason": None}],
    }
    data.update(_camel(over))
    return BetIntent.model_validate(data)


DEF_HISTORY = {
    "appearances": 60,
    "minutes": 5200,
    "shots": 52,
    "shotsOnTarget": 18,
    "goals": 6,
    "assists": 2,
}
ATT_HISTORY = {
    "appearances": 4,
    "minutes": 270,
    "shots": 7,
    "shotsOnTarget": 3,
    "goals": 1,
    "assists": 0,
}


def demo_strategy_input_data() -> dict[str, Any]:
    return {
        "fixture": demo_recommendation().fixture.model_dump(by_alias=True, mode="json"),
        "player": {
            "id": "pl-demo-1",
            "name": "Tom Ashby",
            "team": "Northbridge FC",
            "usualPosition": "CB",
        },
        "matchRole": {
            "position": "ST",
            "roleDescription": "Lone striker",
            "certainty": "CONFIRMED",
            "source": "DEMO lineup feed",
            "observedAtUtc": "2026-11-29T17:45:00Z",
        },
        "lineupStatus": "CONFIRMED",
        "history": {"DEFENSIVE": dict(DEF_HISTORY), "ATTACKING": dict(ATT_HISTORY)},
        "expectedMinutes": {"minutes": 80, "certainty": "0.8"},
        "team": {"name": "Northbridge FC", "attackIndex": 1},
        "opponent": {"name": "Eastvale Rovers", "defenceWeaknessIndex": 1},
        "timestamps": {
            "lineupAtUtc": "2026-11-29T17:45:00Z",
            "statsAtUtc": "2026-11-28T06:00:00Z",
        },
        "now": NOW,
    }


def demo_strategy_input(**over: Any) -> StrategyInput:
    data = demo_strategy_input_data()
    data.update(_camel(over))
    return StrategyInput.model_validate(data)
