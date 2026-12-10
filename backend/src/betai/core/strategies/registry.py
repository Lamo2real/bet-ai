"""Registry of all strategy skills from the project brief (section 4).

Only IMPLEMENTED skills have code that runs. DESIGNED skills are specified in
docs/STRATEGY_SKILLS.md and will be built in later stages.
"""

from __future__ import annotations

from types import MappingProxyType

from ..schemas import MarketType
from .advanced_full_back import ADVANCED_FULL_BACK
from .defender_to_attacker import DEFENDER_TO_ATTACKER
from .penalty_responsibility import PENALTY_RESPONSIBILITY
from .types import StrategySkill, StrategySkillMeta, StrategyStatus

_ALL_MARKETS: list[MarketType] = [
    "ANYTIME_GOALSCORER",
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_ASSIST",
    "PLAYER_PASSES",
    "PLAYER_TACKLES",
]


def _meta(
    key: str,
    name: str,
    plain: str,
    markets: list[MarketType],
    status: StrategyStatus = "DESIGNED",
    version: str = "0.1.0",
) -> StrategySkillMeta:
    return StrategySkillMeta(
        key=key,
        name=name,
        plain_description=plain,
        status=status,
        version=version,
        relevant_markets=markets,
    )


STRATEGY_REGISTRY: tuple[StrategySkillMeta, ...] = (
    _meta(
        "position-mismatch",
        "Position mismatch",
        "A player is picked to play somewhere different from his usual position, "
        "which can change what he does on the pitch.",
        [
            "PLAYER_SHOTS",
            "PLAYER_SHOTS_ON_TARGET",
            "ANYTIME_GOALSCORER",
            "PLAYER_ASSIST",
            "PLAYER_PASSES",
            "PLAYER_TACKLES",
        ],
    ),
    _meta(
        DEFENDER_TO_ATTACKER.key,
        DEFENDER_TO_ATTACKER.name,
        DEFENDER_TO_ATTACKER.plain_description,
        list(DEFENDER_TO_ATTACKER.relevant_markets),
        status="IMPLEMENTED",
        version=DEFENDER_TO_ATTACKER.version,
    ),
    _meta(
        ADVANCED_FULL_BACK.key,
        ADVANCED_FULL_BACK.name,
        ADVANCED_FULL_BACK.plain_description,
        list(ADVANCED_FULL_BACK.relevant_markets),
        status="IMPLEMENTED",
        version=ADVANCED_FULL_BACK.version,
    ),
    _meta(
        "formation-change",
        "Formation change",
        "The team changes its shape (for example from four defenders to three), "
        "which changes the jobs of several players.",
        ["PLAYER_SHOTS", "PLAYER_PASSES", "PLAYER_TACKLES", "PLAYER_ASSIST"],
    ),
    _meta(
        PENALTY_RESPONSIBILITY.key,
        PENALTY_RESPONSIBILITY.name,
        PENALTY_RESPONSIBILITY.plain_description,
        list(PENALTY_RESPONSIBILITY.relevant_markets),
        status="IMPLEMENTED",
        version=PENALTY_RESPONSIBILITY.version,
    ),
    _meta(
        "set-piece-responsibility",
        "Set-piece responsibility",
        "Someone new takes the corners and free kicks, so he may get more assists and shots.",
        ["PLAYER_ASSIST", "PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET"],
    ),
    _meta(
        "expected-minutes-mismatch",
        "Expected-minutes mismatch",
        "The player will probably play a lot more (or less) than the bookmaker seems to think.",
        [
            "PLAYER_SHOTS",
            "PLAYER_SHOTS_ON_TARGET",
            "PLAYER_PASSES",
            "PLAYER_TACKLES",
            "ANYTIME_GOALSCORER",
        ],
    ),
    _meta(
        "substitution-tactical-change",
        "Substitution or tactical change",
        "During a match, a substitution or tactic switch changes a player's job. "
        "Needs fast live data, so it comes later.",
        ["PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER"],
    ),
    _meta(
        "opponent-weakness",
        "Opponent weakness",
        "The other team is weak exactly where this player is strong, "
        "for example a slow full-back against a fast winger.",
        [
            "PLAYER_SHOTS",
            "PLAYER_SHOTS_ON_TARGET",
            "ANYTIME_GOALSCORER",
            "PLAYER_ASSIST",
            "PLAYER_TACKLES",
        ],
    ),
    _meta(
        "market-lag",
        "Market lag",
        "Important news (like the official lineup) is out, but the bookmaker has not changed the price yet.",
        [
            "ANYTIME_GOALSCORER",
            "PLAYER_SHOTS",
            "PLAYER_SHOTS_ON_TARGET",
            "PLAYER_ASSIST",
            "PLAYER_PASSES",
            "PLAYER_TACKLES",
        ],
    ),
    _meta(
        "odds-comparison",
        "Odds comparison",
        "Finds which connected bookmaker pays the most for the exact same bet.",
        list(_ALL_MARKETS),
    ),
)

#: Runnable skills, keyed by skill key.
IMPLEMENTED_SKILLS: MappingProxyType[str, StrategySkill] = MappingProxyType(
    {
        DEFENDER_TO_ATTACKER.key: DEFENDER_TO_ATTACKER,
        ADVANCED_FULL_BACK.key: ADVANCED_FULL_BACK,
        PENALTY_RESPONSIBILITY.key: PENALTY_RESPONSIBILITY,
    }
)


def get_strategy_skill(key: str) -> StrategySkill | None:
    return IMPLEMENTED_SKILLS.get(key)


def get_strategy_meta(key: str) -> StrategySkillMeta | None:
    for meta in STRATEGY_REGISTRY:
        if meta.key == key:
            return meta
    return None


def default_strategy_toggles() -> dict[str, bool]:
    """Default on/off switch per skill for Settings: implemented skills on, designed ones off."""
    return {s.key: s.status == "IMPLEMENTED" for s in STRATEGY_REGISTRY}
