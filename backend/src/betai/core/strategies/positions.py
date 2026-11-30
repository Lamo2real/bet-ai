"""Position helpers: map fine positions to groups."""

from __future__ import annotations

from types import MappingProxyType

from ..schemas import Position, PositionGroup
from .types import RoleGroup

_GROUP: MappingProxyType[Position, PositionGroup] = MappingProxyType(
    {
        "GK": "GK",
        "CB": "DEF",
        "LB": "DEF",
        "RB": "DEF",
        "LWB": "DEF",
        "RWB": "DEF",
        "DM": "MID",
        "CM": "MID",
        "AM": "MID",
        "LM": "MID",
        "RM": "MID",
        "LW": "FWD",
        "RW": "FWD",
        "SS": "FWD",
        "CF": "FWD",
        "ST": "FWD",
    }
)


def position_group_of(position: Position) -> PositionGroup:
    """Broad group of a position. Note: AM counts as MID here."""
    return _GROUP[position]


#: Positions treated as attacking roles by the defender-to-attacker skill.
ATTACKING_POSITIONS: tuple[Position, ...] = ("AM", "SS", "CF", "ST", "LW", "RW")


def role_group_of(position: Position) -> RoleGroup:
    """History role group of a position. AM counts as ATTACKING here."""
    if position == "GK":
        return "GOALKEEPER"
    if position in ATTACKING_POSITIONS:
        return "ATTACKING"
    return "DEFENSIVE" if _GROUP[position] == "DEF" else "MIDFIELD"


#: Plain names for the UI.
POSITION_NAMES: MappingProxyType[Position, str] = MappingProxyType(
    {
        "GK": "goalkeeper",
        "CB": "centre-back",
        "LB": "left-back",
        "RB": "right-back",
        "LWB": "left wing-back",
        "RWB": "right wing-back",
        "DM": "defensive midfielder",
        "CM": "central midfielder",
        "AM": "attacking midfielder",
        "LM": "left midfielder",
        "RM": "right midfielder",
        "LW": "left winger",
        "RW": "right winger",
        "SS": "second striker",
        "CF": "centre-forward",
        "ST": "striker",
    }
)
