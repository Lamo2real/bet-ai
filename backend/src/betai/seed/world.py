"""The fictional DEMO world. Every club, player, competition and bookmaker here is MADE UP.

None of it is a real team, person or price. Mirrors apps/api/src/seed/world.ts.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from betai.core.schemas import MarketType, Position, Selection

DEMO_TAG = "DEMO"


@dataclass(frozen=True)
class DemoTeam:
    key: str
    name: str
    short_name: str
    #: 1.0 = league average.
    attack_index: str
    #: 1.0 = league average, above 1 concedes more.
    defence_weakness_index: str
    players: tuple[tuple[str, Position], ...]


#: Six fictional clubs, 11 fictional players each (66 players).
DEMO_TEAMS: tuple[DemoTeam, ...] = (
    DemoTeam(
        "NBR",
        "Northbridge FC",
        "Northbridge",
        "1.1500",
        "0.9500",
        (
            ("Sam Kettering", "GK"),
            ("Leo Brannigan", "RB"),
            ("Callum Reade", "CB"),
            ("Ade Fashola", "CB"),
            ("Mikey Thorne", "LB"),
            ("Ruben Asante", "DM"),
            ("Joel Marsden", "CM"),
            ("Theo Varga", "AM"),
            ("Kieran Doyle", "RW"),
            ("Marco Bellini", "ST"),
            ("Isaac Penrose", "LW"),
        ),
    ),
    DemoTeam(
        "EVR",
        "Eastvale Rovers",
        "Eastvale",
        "1.0500",
        "1.0500",
        (
            ("Piotr Lasek", "GK"),
            ("Nathan Ebo", "RB"),
            ("Harvey Quill", "CB"),
            ("Tomas Ruiz", "CB"),
            ("Jonah Whitlock", "LB"),
            ("Dev Mistry", "DM"),
            ("Aaron Collis", "CM"),
            ("Finn Oakley", "CM"),
            ("Yusuf Demir", "RW"),
            ("Lewis Garnet", "ST"),
            ("Ciaran Holt", "LW"),
        ),
    ),
    DemoTeam(
        "HCA",
        "Harbour City Athletic",
        "Harbour City",
        "0.9500",
        "1.1500",
        (
            ("Erik Solberg", "GK"),
            ("Marcus Lyle", "RB"),
            ("Bram de Wit", "CB"),
            ("Kofi Mensah", "CB"),
            ("Gary Pell", "LB"),
            ("Hugo Ferrant", "DM"),
            ("Ollie Strand", "CM"),
            ("Pavel Novak", "AM"),
            ("Ricky Shaw", "RW"),
            ("Dario Conti", "ST"),
            ("Ben Ashcroft", "LW"),
        ),
    ),
    DemoTeam(
        "MBU",
        "Millbrook United",
        "Millbrook",
        "1.0000",
        "1.0000",
        (
            ("Jack Ferris", "GK"),
            ("Andre Lucas", "RB"),
            ("Owen Hartley", "CB"),
            ("Seb Kowal", "CB"),
            ("Rory Dunne", "LB"),
            ("Matt Greaves", "DM"),
            ("Luis Prado", "CM"),
            ("Zak Hollis", "AM"),
            ("Eli Brook", "RW"),
            ("Nico Strauss", "ST"),
            ("Tyrone Wells", "LW"),
        ),
    ),
    DemoTeam(
        "RCT",
        "Redcliff Town",
        "Redcliff",
        "0.9000",
        "1.1000",
        (
            ("Connor Blake", "GK"),
            ("Ivo Petrov", "RB"),
            ("Dan Mercer", "CB"),
            ("Yannick Roux", "CB"),
            ("Felix Marsh", "LB"),
            ("Gavin Toms", "DM"),
            ("Sami Haddad", "CM"),
            ("Will Archer", "CM"),
            ("Jamal Reid", "RW"),
            ("Ash Kerr", "ST"),
            ("Noah Fenwick", "LW"),
        ),
    ),
    DemoTeam(
        "SGW",
        "Stonegate Wanderers",
        "Stonegate",
        "0.9500",
        "1.0500",
        (
            ("Alfie Dunmore", "GK"),
            ("Danny Pryce", "RB"),
            ("Hal Jansen", "CB"),
            ("Omar Sheikh", "CB"),
            ("Reece Tully", "LB"),
            ("Craig Lomas", "DM"),
            ("Stefan Ilic", "CM"),
            ("Joe Barnaby", "AM"),
            ("Kai Fletcher", "RW"),
            ("Ross McAvoy", "ST"),
            ("Dean Calloway", "LW"),
        ),
    ),
)

DEMO_COMPETITIONS = {
    "league": ("Demo Premier Division", "Demo Land"),
    "cup": ("Demo Cup", "Demo Land"),
}

DEMO_BOOKMAKERS = (
    ("demobook-alpha", "DemoBook Alpha"),
    ("demobook-beta", "DemoBook Beta"),
    # Two more made-up bookmakers. They only price the odds-comparison scenario, so its consensus
    # has the 3 other bookmakers it needs besides the generous one.
    ("demobook-gamma", "DemoBook Gamma"),
    ("demobook-delta", "DemoBook Delta"),
)


#: Per-90 rates used to generate the made-up match statistics (not money; plain numbers).
POSITION_RATES: dict[Position, tuple[float, float, float, float, float]] = {  # float-ok: DEMO statistics
    "GK": (0, 0, 0.01, 30, 0.1),
    "CB": (0.6, 0.3, 0.03, 55, 1.5),
    "LB": (0.5, 0.3, 0.1, 45, 2),
    "RB": (0.5, 0.3, 0.1, 45, 2),
    "LWB": (0.6, 0.3, 0.12, 42, 1.8),
    "RWB": (0.6, 0.3, 0.12, 42, 1.8),
    "DM": (0.6, 0.3, 0.06, 60, 2.5),
    "CM": (1, 0.35, 0.12, 50, 1.8),
    "LM": (1.2, 0.35, 0.15, 38, 1.5),
    "RM": (1.2, 0.35, 0.15, 38, 1.5),
    "AM": (1.7, 0.36, 0.2, 40, 1),
    "LW": (1.9, 0.34, 0.17, 30, 0.8),
    "RW": (1.9, 0.34, 0.17, 30, 0.8),
    "SS": (2.1, 0.36, 0.15, 28, 0.6),
    "CF": (2.5, 0.36, 0.11, 22, 0.5),
    "ST": (2.6, 0.37, 0.1, 20, 0.5),
}


@dataclass(frozen=True)
class PriceLine:
    market: MarketType
    line: str | None
    #: First selection and second selection, e.g. OVER and UNDER, or YES and NO.
    selections: tuple[Selection, Selection]
    #: Odds for each selection at each bookmaker; None = this bookmaker does not offer that side.
    alpha: tuple[str, str | None]
    beta: tuple[str, str | None] | None
    #: DemoBook Gamma and DemoBook Delta, only where a scenario needs more bookmakers.
    gamma: tuple[str, str | None] | None = None
    delta: tuple[str, str | None] | None = None


#: "Priced like a defender": the made-up bookmakers still price the player as if he were defending.
#: DemoBook Beta only prices the YES side of the assist market (an incomplete market).
PRICES_DEFENDER_STYLE: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.78", "1.97"), ("1.72", "2.05")),
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("4.93", "1.17"), ("5.10", "1.14")),
    PriceLine("PLAYER_SHOTS", "2.5", ("OVER", "UNDER"), ("5.50", "1.12"), ("5.00", "1.14")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("2.60", "1.45"), ("2.50", "1.50")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("7.00", "1.08"), ("6.50", "1.10")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("7.50", "1.08"), ("8.00", "1.07")),
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("9.00", "1.05"), ("8.50", None)),
)

#: "Partly adjusted": the made-up market has already reacted to the role change a bit.
PRICES_PARTLY_ADJUSTED: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.30", "3.40"), ("1.28", "3.50")),
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("1.99", "1.77"), ("1.94", "1.82")),
    PriceLine("PLAYER_SHOTS", "2.5", ("OVER", "UNDER"), ("4.55", "1.17"), ("4.40", "1.20")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("1.95", "1.80"), ("1.90", "1.85")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("5.00", "1.15"), ("4.80", "1.16")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("4.75", "1.17"), ("4.60", "1.18")),
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("11.00", "1.03"), ("10.00", None)),
)

#: Price tables for the other strategy scenarios. Each one is made up so that the scenario's
#: strategy finds a price worth showing; every other line is priced close to our estimate.

#: Rhys Calder (expected-minutes-mismatch): priced as if he would only play about an hour.
PRICES_BENCH_PLAYER_STARTS: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.38", "2.90"), ("1.36", "2.95")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("2.24", "1.65"), ("2.21", "1.68")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("6.65", "1.14"), ("6.51", "1.15")),
)

#: Pavel Novak (penalty-responsibility): priced as if he were not on penalties.
PRICES_STAND_IN_PENALTY_TAKER: tuple[PriceLine, ...] = (
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("8.50", "1.06"), ("8.00", "1.07")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("7.35", "1.12"), ("7.03", "1.14")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("26.00", "1.01"), ("25.00", "1.01")),
)

#: Hugo Ferrant (position-mismatch): tackles priced as if he still played in midfield.
PRICES_MIDFIELDER_AT_CENTRE_BACK: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_TACKLES", "0.5", ("OVER", "UNDER"), ("1.30", "3.40"), ("1.28", "3.50")),
    PriceLine("PLAYER_TACKLES", "1.5", ("OVER", "UNDER"), ("1.77", "2.01"), ("1.73", "2.06")),
    PriceLine("PLAYER_TACKLES", "2.5", ("OVER", "UNDER"), ("2.77", "1.42"), ("2.70", "1.43")),
)

#: Ricky Shaw (odds-comparison): DemoBook Alpha is far more generous on over 1.5 shots than the
#: other three bookmakers, whose prices agree with each other (the consensus outlier rule).
PRICES_ONE_GENEROUS_BOOKMAKER: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.36", "2.95"), ("1.35", "3.00")),
    PriceLine(
        "PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("2.70", "1.47"), ("2.10", "1.70"),
        gamma=("2.15", "1.68"), delta=("2.05", "1.72"),
    ),
)  # fmt: skip

#: Andre Lucas (advanced-full-back): priced like a full-back who stays back.
PRICES_FULL_BACK_IN_MIDFIELD: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("9.00", "1.04"), ("8.50", "1.05")),
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("2.70", "1.44"), ("2.64", "1.47")),
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("5.50", "1.14"), ("5.25", "1.15")),
    PriceLine("PLAYER_PASSES", "29.5", ("OVER", "UNDER"), ("1.80", "1.95"), ("1.78", "1.98")),
)

#: Felix Marsh (formation-change): priced for the usual back four, not the new back three.
PRICES_NEW_SHAPE: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_PASSES", "39.5", ("OVER", "UNDER"), ("1.88", "1.86"), ("1.84", "1.90")),
    PriceLine("PLAYER_TACKLES", "1.5", ("OVER", "UNDER"), ("3.70", "1.26"), ("3.62", "1.28")),
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.45", "2.65"), ("1.44", "2.70")),
)

#: Eli Brook (opponent-weakness): priced against an average defence.
PRICES_WEAK_SIDE: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("1.53", "2.47"), ("1.52", "2.55")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("2.25", "1.62"), ("2.20", "1.66")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("7.15", "1.10"), ("6.97", "1.11")),
)

#: Marco Bellini (goalkeeper-change): his goalscorer price assumes Harbour City's usual keeper.
#: Long enough (fictional numbers) that the blend with the fair market price still clears the gates.
PRICES_STAND_IN_KEEPER: tuple[PriceLine, ...] = (
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("8.25", "1.12"), ("8.00", "1.13")),
)

#: Danny Pryce: only DemoBook Alpha prices him, so odds-comparison has nothing to compare and abstains.
PRICES_ONE_BOOKMAKER_ONLY: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.50", "2.50"), None),
)

#: Stefan Ilic (set-piece-responsibility): priced as if he did not take the corners and free kicks.
PRICES_STAND_IN_SET_PIECE_TAKER: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("8.55", "1.10"), ("8.23", "1.11")),
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("2.11", "1.67"), ("2.07", "1.71")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("4.80", "1.17"), ("4.60", "1.18")),
)

#: Market lag: both made-up bookmakers price this before the official lineup. After it, DemoBook Beta
#: moves to LAG_AFTER_NEWS while DemoBook Alpha keeps its old price.
LAG_PRICES = PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("2.40", "1.55"), None)
LAG_AFTER_NEWS: tuple[str, str] = ("2.05", "1.75")


# ---------------------------------------------------------------------------
# Squad depth, shapes and set-piece duties (all made up)
# ---------------------------------------------------------------------------

#: One squad player per club who usually starts on the bench.
DEMO_BENCH: dict[str, tuple[str, Position]] = {
    "NBR": ("Rhys Calder", "CM"),
    "EVR": ("Milo Tanner", "ST"),
    "HCA": ("Lewin Okafor", "ST"),
    "MBU": ("Gus Pemberton", "CM"),
    "RCT": ("Abe Sorrell", "LW"),
    "SGW": ("Vince Harrow", "AM"),
}

#: A stand-in goalkeeper per club that has one. He sits on the bench as an unused substitute and
#: never plays in the past matches, so the original statistics stay the same.
DEMO_RESERVE_KEEPERS: dict[str, str] = {"HCA": "Ansel Brightwater"}

#: Fictional referees (made-up people). The first one gives many penalties, the others few.
DEMO_REFEREES: tuple[str, ...] = (
    "Corin Ashdale",
    "Mirela Tovey",
    "Bastian Quell",
    "Elodie Varne",
    "Rufus Penhallow",
)
#: A referee is assigned this many days before kickoff.
REFEREE_LEAD_DAYS = 3

#: The shape each club usually starts in.
USUAL_FORMATIONS: dict[str, str] = {
    "NBR": "4-4-2",
    "EVR": "3-4-3",
    "HCA": "4-3-3",
    "MBU": "4-2-3-1",
    "RCT": "4-3-3",
    "SGW": "4-3-3",
}

SetPieceDuty = Literal["PENALTY", "CORNER", "FREE_KICK"]

#: First and second choice taker per set-piece kind.
SET_PIECE_TAKERS: dict[str, dict[SetPieceDuty, tuple[str, str]]] = {
    "NBR": {
        "PENALTY": ("Marco Bellini", "Theo Varga"),
        "CORNER": ("Kieran Doyle", "Isaac Penrose"),
        "FREE_KICK": ("Theo Varga", "Kieran Doyle"),
    },
    "EVR": {
        "PENALTY": ("Lewis Garnet", "Finn Oakley"),
        "CORNER": ("Yusuf Demir", "Aaron Collis"),
        "FREE_KICK": ("Finn Oakley", "Ciaran Holt"),
    },
    "HCA": {
        "PENALTY": ("Dario Conti", "Pavel Novak"),
        "CORNER": ("Ben Ashcroft", "Ollie Strand"),
        "FREE_KICK": ("Ollie Strand", "Ben Ashcroft"),
    },
    "MBU": {
        "PENALTY": ("Nico Strauss", "Zak Hollis"),
        "CORNER": ("Luis Prado", "Tyrone Wells"),
        "FREE_KICK": ("Zak Hollis", "Luis Prado"),
    },
    "RCT": {
        "PENALTY": ("Ash Kerr", "Sami Haddad"),
        "CORNER": ("Will Archer", "Jamal Reid"),
        "FREE_KICK": ("Sami Haddad", "Noah Fenwick"),
    },
    "SGW": {
        "PENALTY": ("Ross McAvoy", "Kai Fletcher"),
        "CORNER": ("Joe Barnaby", "Stefan Ilic"),
        "FREE_KICK": ("Joe Barnaby", "Stefan Ilic"),
    },
}

#: Past rounds (0 = oldest) with a penalty for every club, and which choice took it (0 first, 1 second).
PENALTY_ROUNDS: dict[int, int] = {1: 0, 4: 0, 6: 1, 8: 0}

#: Per-90 crosses and key passes used to invent DEMO statistics (plain numbers, not money).
CROSS_RATES: dict[Position, tuple[float, float]] = {  # float-ok: DEMO statistics
    "GK": (0, 0),
    "CB": (0.1, 0.2),
    "LB": (3.5, 0.8),
    "RB": (3.5, 0.8),
    "LWB": (4.5, 1.0),
    "RWB": (4.5, 1.0),
    "DM": (0.4, 0.6),
    "CM": (1.0, 1.2),
    "LM": (3.5, 1.2),
    "RM": (3.5, 1.2),
    "AM": (1.5, 2.0),
    "LW": (3.0, 1.5),
    "RW": (3.0, 1.5),
    "SS": (0.8, 1.2),
    "CF": (0.5, 0.9),
    "ST": (0.5, 0.8),
}

#: Average non-penalty expected goals per shot by position played, used to invent DEMO xG.
#: Decimal strings (fictional values): forwards shoot from better places than defenders.
NPXG_PER_SHOT: dict[Position, str] = {
    "GK": "0.02",
    "CB": "0.08",
    "LB": "0.05",
    "RB": "0.05",
    "LWB": "0.06",
    "RWB": "0.06",
    "DM": "0.05",
    "CM": "0.07",
    "LM": "0.08",
    "RM": "0.08",
    "AM": "0.09",
    "LW": "0.10",
    "RW": "0.10",
    "SS": "0.12",
    "CF": "0.13",
    "ST": "0.14",
}
#: Expected goals of one penalty kick (fictional DEMO value).
PENALTY_XG = "0.76"

#: Pitch zones from the attacking player's point of view, in the database's order.
ZONES: tuple[str, ...] = ("LEFT_WING", "LEFT_HALF_SPACE", "CENTRE", "RIGHT_HALF_SPACE", "RIGHT_WING")

#: Where a player's shots come from (weights per zone, same order as ZONES), by side of the pitch.
SHOT_ZONE_WEIGHTS: dict[str, tuple[int, int, int, int, int]] = {
    "LEFT": (75, 15, 10, 0, 0),
    "RIGHT": (0, 0, 10, 15, 75),
    "CENTRAL": (0, 20, 60, 20, 0),
}

#: The club whose left side is leaky: half of the opponents' shots against it come down their right wing.
LEAKY_LEFT_SIDE_TEAM = "RCT"
