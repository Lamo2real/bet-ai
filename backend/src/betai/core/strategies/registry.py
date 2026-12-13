"""Registry of all strategy skills from the project brief (section 4).

Only IMPLEMENTED skills have code that runs. DESIGNED skills are specified in
docs/STRATEGY_SKILLS.md and will be built in later stages.
"""

from __future__ import annotations

from types import MappingProxyType

from ..schemas import MarketType
from .advanced_full_back import ADVANCED_FULL_BACK
from .defender_to_attacker import DEFENDER_TO_ATTACKER
from .expected_minutes_mismatch import EXPECTED_MINUTES_MISMATCH
from .formation_change import FORMATION_CHANGE
from .goalkeeper_change import GOALKEEPER_CHANGE
from .market_lag import MARKET_LAG
from .odds_comparison import ODDS_COMPARISON
from .opponent_weakness import OPPONENT_WEAKNESS
from .penalty_responsibility import PENALTY_RESPONSIBILITY
from .position_mismatch import POSITION_MISMATCH
from .set_piece_responsibility import SET_PIECE_RESPONSIBILITY
from .substitution_tactical_change import SUBSTITUTION_TACTICAL_CHANGE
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
    min_expected_value_floor: str = "0",
) -> StrategySkillMeta:
    return StrategySkillMeta(
        key=key,
        name=name,
        plain_description=plain,
        status=status,
        version=version,
        relevant_markets=markets,
        min_expected_value_floor=min_expected_value_floor,
    )


STRATEGY_REGISTRY: tuple[StrategySkillMeta, ...] = (
    _meta(
        POSITION_MISMATCH.key,
        POSITION_MISMATCH.name,
        POSITION_MISMATCH.plain_description,
        list(POSITION_MISMATCH.relevant_markets),
        status="IMPLEMENTED",
        version=POSITION_MISMATCH.version,
        min_expected_value_floor=POSITION_MISMATCH.min_expected_value_floor,
    ),
    _meta(
        DEFENDER_TO_ATTACKER.key,
        DEFENDER_TO_ATTACKER.name,
        DEFENDER_TO_ATTACKER.plain_description,
        list(DEFENDER_TO_ATTACKER.relevant_markets),
        status="IMPLEMENTED",
        version=DEFENDER_TO_ATTACKER.version,
        min_expected_value_floor=DEFENDER_TO_ATTACKER.min_expected_value_floor,
    ),
    _meta(
        ADVANCED_FULL_BACK.key,
        ADVANCED_FULL_BACK.name,
        ADVANCED_FULL_BACK.plain_description,
        list(ADVANCED_FULL_BACK.relevant_markets),
        status="IMPLEMENTED",
        version=ADVANCED_FULL_BACK.version,
        min_expected_value_floor=ADVANCED_FULL_BACK.min_expected_value_floor,
    ),
    _meta(
        FORMATION_CHANGE.key,
        FORMATION_CHANGE.name,
        FORMATION_CHANGE.plain_description,
        list(FORMATION_CHANGE.relevant_markets),
        status="IMPLEMENTED",
        version=FORMATION_CHANGE.version,
        min_expected_value_floor=FORMATION_CHANGE.min_expected_value_floor,
    ),
    _meta(
        PENALTY_RESPONSIBILITY.key,
        PENALTY_RESPONSIBILITY.name,
        PENALTY_RESPONSIBILITY.plain_description,
        list(PENALTY_RESPONSIBILITY.relevant_markets),
        status="IMPLEMENTED",
        version=PENALTY_RESPONSIBILITY.version,
        min_expected_value_floor=PENALTY_RESPONSIBILITY.min_expected_value_floor,
    ),
    _meta(
        SET_PIECE_RESPONSIBILITY.key,
        SET_PIECE_RESPONSIBILITY.name,
        SET_PIECE_RESPONSIBILITY.plain_description,
        list(SET_PIECE_RESPONSIBILITY.relevant_markets),
        status="IMPLEMENTED",
        version=SET_PIECE_RESPONSIBILITY.version,
        min_expected_value_floor=SET_PIECE_RESPONSIBILITY.min_expected_value_floor,
    ),
    _meta(
        EXPECTED_MINUTES_MISMATCH.key,
        EXPECTED_MINUTES_MISMATCH.name,
        EXPECTED_MINUTES_MISMATCH.plain_description,
        list(EXPECTED_MINUTES_MISMATCH.relevant_markets),
        status="IMPLEMENTED",
        version=EXPECTED_MINUTES_MISMATCH.version,
        min_expected_value_floor=EXPECTED_MINUTES_MISMATCH.min_expected_value_floor,
    ),
    _meta(
        SUBSTITUTION_TACTICAL_CHANGE.key,
        SUBSTITUTION_TACTICAL_CHANGE.name,
        SUBSTITUTION_TACTICAL_CHANGE.plain_description,
        list(SUBSTITUTION_TACTICAL_CHANGE.relevant_markets),
        status="IMPLEMENTED",
        version=SUBSTITUTION_TACTICAL_CHANGE.version,
        min_expected_value_floor=SUBSTITUTION_TACTICAL_CHANGE.min_expected_value_floor,
    ),
    _meta(
        OPPONENT_WEAKNESS.key,
        OPPONENT_WEAKNESS.name,
        OPPONENT_WEAKNESS.plain_description,
        list(OPPONENT_WEAKNESS.relevant_markets),
        status="IMPLEMENTED",
        version=OPPONENT_WEAKNESS.version,
        min_expected_value_floor=OPPONENT_WEAKNESS.min_expected_value_floor,
    ),
    _meta(
        GOALKEEPER_CHANGE.key,
        GOALKEEPER_CHANGE.name,
        GOALKEEPER_CHANGE.plain_description,
        list(GOALKEEPER_CHANGE.relevant_markets),
        status="IMPLEMENTED",
        version=GOALKEEPER_CHANGE.version,
    ),
    _meta(
        MARKET_LAG.key,
        MARKET_LAG.name,
        MARKET_LAG.plain_description,
        list(MARKET_LAG.relevant_markets),
        status="IMPLEMENTED",
        version=MARKET_LAG.version,
        min_expected_value_floor=MARKET_LAG.min_expected_value_floor,
    ),
    _meta(
        ODDS_COMPARISON.key,
        ODDS_COMPARISON.name,
        ODDS_COMPARISON.plain_description,
        list(ODDS_COMPARISON.relevant_markets),
        status="IMPLEMENTED",
        version=ODDS_COMPARISON.version,
        min_expected_value_floor=ODDS_COMPARISON.min_expected_value_floor,
    ),
)

#: Runnable skills, keyed by skill key.
IMPLEMENTED_SKILLS: MappingProxyType[str, StrategySkill] = MappingProxyType(
    {
        DEFENDER_TO_ATTACKER.key: DEFENDER_TO_ATTACKER,
        FORMATION_CHANGE.key: FORMATION_CHANGE,
        EXPECTED_MINUTES_MISMATCH.key: EXPECTED_MINUTES_MISMATCH,
        POSITION_MISMATCH.key: POSITION_MISMATCH,
        ADVANCED_FULL_BACK.key: ADVANCED_FULL_BACK,
        PENALTY_RESPONSIBILITY.key: PENALTY_RESPONSIBILITY,
        SUBSTITUTION_TACTICAL_CHANGE.key: SUBSTITUTION_TACTICAL_CHANGE,
        ODDS_COMPARISON.key: ODDS_COMPARISON,
        MARKET_LAG.key: MARKET_LAG,
        OPPONENT_WEAKNESS.key: OPPONENT_WEAKNESS,
        SET_PIECE_RESPONSIBILITY.key: SET_PIECE_RESPONSIBILITY,
        GOALKEEPER_CHANGE.key: GOALKEEPER_CHANGE,
    }
)


#: Implemented skills that only work in play, on a live match feed. The engine and the
#: backtest decide before kickoff and have no in-play price gate (fresh, OPEN, in-play
#: quotes only), so they never run these skills, and Settings keeps them off by default
#: until a live feed and an in-play pricing path exist.
IN_PLAY_SKILL_KEYS: frozenset[str] = frozenset({SUBSTITUTION_TACTICAL_CHANGE.key})


def is_in_play_skill(key: str) -> bool:
    return key in IN_PLAY_SKILL_KEYS


#: Implemented skills whose probability is read from market prices (a sharp bookmaker, an
#: exchange or the consensus of other books), not from our own model of the player. The engine
#: does not blend their estimate with the market again (see :mod:`betai.core.blend`): that would
#: count the market twice.
MARKET_DERIVED_SKILL_KEYS: frozenset[str] = frozenset({ODDS_COMPARISON.key, MARKET_LAG.key})


def is_market_derived_skill(key: str) -> bool:
    return key in MARKET_DERIVED_SKILL_KEYS


#: How specific each skill's trigger is, most specific first (docs/STRATEGY_SKILLS.md, "Combining
#: skills"). When several skills estimate the same bet for the same player, the engine checks the
#: estimate of the most specific one against the price and adds the others' evidence to it.
#: A named duty of this exact player comes first, then a role change of this player, then his
#: playing time, then the team and the opponent, and last readings of the prices alone. Among the
#: opponent skills an official goalkeeper change (a named player on the team sheet) comes before
#: a zone weakness read from statistics.
SPECIFICITY_ORDER: tuple[str, ...] = (
    PENALTY_RESPONSIBILITY.key,
    SET_PIECE_RESPONSIBILITY.key,
    DEFENDER_TO_ATTACKER.key,
    ADVANCED_FULL_BACK.key,
    POSITION_MISMATCH.key,
    SUBSTITUTION_TACTICAL_CHANGE.key,
    EXPECTED_MINUTES_MISMATCH.key,
    FORMATION_CHANGE.key,
    GOALKEEPER_CHANGE.key,
    OPPONENT_WEAKNESS.key,
    MARKET_LAG.key,
    ODDS_COMPARISON.key,
)


def specificity_rank(key: str) -> int:
    """Position in :data:`SPECIFICITY_ORDER` (0 = most specific). Unknown keys go last."""
    try:
        return SPECIFICITY_ORDER.index(key)
    except ValueError:
        return len(SPECIFICITY_ORDER)


def get_strategy_skill(key: str) -> StrategySkill | None:
    return IMPLEMENTED_SKILLS.get(key)


def get_strategy_meta(key: str) -> StrategySkillMeta | None:
    for meta in STRATEGY_REGISTRY:
        if meta.key == key:
            return meta
    return None


def default_strategy_toggles() -> dict[str, bool]:
    """Default on/off switch per skill for Settings.

    Implemented pre-match skills are on. Designed skills and in-play skills are off.
    """
    return {s.key: s.status == "IMPLEMENTED" and not is_in_play_skill(s.key) for s in STRATEGY_REGISTRY}
