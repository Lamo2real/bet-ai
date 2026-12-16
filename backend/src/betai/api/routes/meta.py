"""Read-only app constants for the web app: ``GET /v1/meta``.

The React app no longer imports backend domain code, so everything it needs at runtime that is
not per-user data comes from here: the safe default settings, the strategy registry, the market
and position lists, the "are you sure?" rules for risky settings and the AI models on offer. It
reads no database and changes nothing.

The "are you sure?" rules in :data:`betai.core.settings.SAFE_LIMIT_WARNINGS` are Python callables,
so this module describes the same rules as data (a comparison, a threshold and a message
template). ``tests/api/test_meta.py`` proves, for every rule, that the data and the core callable
give the same answer and the same message.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter

from betai.core.ai_models import AI_MODELS, AI_PROVIDERS, AiModelInfo, AiProviderInfo
from betai.core.schemas import (
    MARKET_TYPES,
    POSITIONS,
    CamelModel,
    MarketType,
    Position,
    PositionGroup,
    Settings,
)
from betai.core.settings import (
    SETTINGS_SECTIONS,
    SettingsSection,
    default_settings,
)
from betai.core.strategies.positions import position_group_of
from betai.core.strategies.registry import STRATEGY_REGISTRY
from betai.core.strategies.types import StrategySkillMeta

router = APIRouter()


class RuleCondition(CamelModel):
    """The rule only applies while the setting at ``path`` equals ``equals``."""

    path: str
    equals: str


class SafeLimitRule(CamelModel):
    """One "are you sure?" rule, as data.

    ``kind`` says how the setting at ``path`` is compared with ``threshold``:
    ``greaterThan`` and ``lessThan`` compare numbers (the threshold is a decimal string),
    ``equals`` compares text, and a boolean is compared as ``"true"`` or ``"false"``.
    ``message`` may contain ``{value}`` (the new value) and ``{currency}`` (the money currency).
    """

    path: str
    rule: str
    kind: Literal["greaterThan", "lessThan", "equals"]
    threshold: str
    only_when: RuleCondition | None = None
    message: str


class PositionInfo(CamelModel):
    key: Position
    group: PositionGroup


class MetaResponse(CamelModel):
    default_settings: Settings
    settings_sections: list[SettingsSection]
    markets: list[MarketType]
    positions: list[PositionInfo]
    strategies: list[StrategySkillMeta]
    safe_limit_rules: list[SafeLimitRule]
    #: Language models a person may choose for the optional AI analyst (``betai.core.ai_models``).
    ai_models: list[AiModelInfo]
    ai_providers: list[AiProviderInfo]


_PERCENT = RuleCondition(path="money.stake.method", equals="PERCENT_OF_BANKROLL")
_KELLY = RuleCondition(path="money.stake.method", equals="FRACTIONAL_KELLY")

#: Same order and same wording as ``SAFE_LIMIT_WARNINGS`` in ``betai.core.settings``.
SAFE_LIMIT_RULES: tuple[SafeLimitRule, ...] = (
    SafeLimitRule(
        path="money.mode",
        rule="mode is LIVE",
        kind="equals",
        threshold="LIVE",
        message="LIVE mode uses real money. Bets you accept will really be placed. Are you sure?",
    ),
    SafeLimitRule(
        path="money.limits.maxStakePerBet",
        rule="above 50",
        kind="greaterThan",
        threshold="50",
        message="Your biggest single bet would be {currency} {value}. That is a lot. Are you sure?",
    ),
    SafeLimitRule(
        path="money.limits.maxStakePercentOfBankroll",
        rule="above 5 (percent)",
        kind="greaterThan",
        threshold="5",
        message=(
            "One bet could use up to {value}% of your money. A few losses in a row would hurt. Are you sure?"
        ),
    ),
    SafeLimitRule(
        path="money.limits.maxOpenExposure",
        rule="above 250",
        kind="greaterThan",
        threshold="250",
        message="Up to {currency} {value} could be riding on open bets at once. Are you sure?",
    ),
    SafeLimitRule(
        path="money.limits.maxDailyLoss",
        rule="above 100",
        kind="greaterThan",
        threshold="100",
        message="You could lose up to {currency} {value} in one day. Are you sure?",
    ),
    SafeLimitRule(
        path="money.limits.maxBetsPerDay",
        rule="above 20",
        kind="greaterThan",
        threshold="20",
        message="{value} bets a day is a lot. Are you sure?",
    ),
    SafeLimitRule(
        path="money.stake.percentOfBankroll",
        rule="above 5 (percent)",
        kind="greaterThan",
        threshold="5",
        only_when=_PERCENT,
        message=(
            "Each bet would use {value}% of your money. A few losses in a row would hurt. Are you sure?"
        ),
    ),
    SafeLimitRule(
        path="money.stake.kellyFraction",
        rule="above 0.5",
        kind="greaterThan",
        threshold="0.5",
        only_when=_KELLY,
        message=(
            "More than half Kelly makes your bets big and swingy if our estimates are a bit off. "
            "Are you sure?"
        ),
    ),
    SafeLimitRule(
        path="money.globalStop",
        rule="switching the STOP BETTING switch off",
        kind="equals",
        threshold="false",
        message="Betting will be allowed again. Are you sure?",
    ),
    SafeLimitRule(
        path="picks.minConfidence",
        rule="below 40",
        kind="lessThan",
        threshold="40",
        message="You would see tips we only trust {value} out of 100. Are you sure?",
    ),
    SafeLimitRule(
        path="picks.minExpectedValue",
        rule="below 0.02",
        kind="lessThan",
        threshold="0.02",
        message="Tips with a tiny edge can easily be wrong. Are you sure?",
    ),
    SafeLimitRule(
        path="picks.maxOddsMovement",
        rule="above 0.10",
        kind="greaterThan",
        threshold="0.10",
        message="Bets would go through even if the odds drop by more than 10%. Are you sure?",
    ),
    SafeLimitRule(
        path="picks.minEdgeOverFair",
        rule="below 0.01",
        kind="lessThan",
        threshold="0.01",
        message="Tips that only just beat the fair price could easily be no better than fair. Are you sure?",
    ),
)


def build_meta() -> MetaResponse:
    return MetaResponse(
        default_settings=default_settings(),
        settings_sections=list(SETTINGS_SECTIONS),
        markets=list(MARKET_TYPES),
        positions=[PositionInfo(key=p, group=position_group_of(p)) for p in POSITIONS],
        strategies=list(STRATEGY_REGISTRY),
        safe_limit_rules=list(SAFE_LIMIT_RULES),
        ai_models=list(AI_MODELS),
        ai_providers=list(AI_PROVIDERS),
    )


@router.get(
    "/v1/meta",
    response_model=MetaResponse,
    summary="App constants: safe defaults, strategies, markets, positions, risky-setting rules",
    description=(
        "Static, read-only and the same for everybody. It reads no database. The web app loads it "
        "once at start-up instead of copying these lists into its own code."
    ),
)
def meta() -> MetaResponse:
    return build_meta()
