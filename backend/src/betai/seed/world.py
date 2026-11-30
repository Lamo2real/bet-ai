"""The fictional DEMO world. Every club, player, competition and bookmaker here is MADE UP.

None of it is a real team, person or price. Mirrors apps/api/src/seed/world.ts.
"""

from __future__ import annotations

from dataclasses import dataclass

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

DEMO_BOOKMAKERS = (("demobook-alpha", "DemoBook Alpha"), ("demobook-beta", "DemoBook Beta"))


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


#: "Priced like a defender": the made-up bookmakers still price the player as if he were defending.
#: DemoBook Beta only prices the YES side of the assist market (an incomplete market).
PRICES_DEFENDER_STYLE: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.55", "2.35"), ("1.50", "2.45")),
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("2.90", "1.38"), ("3.00", "1.35")),
    PriceLine("PLAYER_SHOTS", "2.5", ("OVER", "UNDER"), ("5.50", "1.12"), ("5.00", "1.14")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("2.60", "1.45"), ("2.50", "1.50")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("7.00", "1.08"), ("6.50", "1.10")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("7.50", "1.08"), ("8.00", "1.07")),
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("9.00", "1.05"), ("8.50", None)),
)

#: "Partly adjusted": the made-up market has already reacted to the role change a bit.
PRICES_PARTLY_ADJUSTED: tuple[PriceLine, ...] = (
    PriceLine("PLAYER_SHOTS", "0.5", ("OVER", "UNDER"), ("1.30", "3.40"), ("1.28", "3.50")),
    PriceLine("PLAYER_SHOTS", "1.5", ("OVER", "UNDER"), ("1.95", "1.80"), ("1.90", "1.85")),
    PriceLine("PLAYER_SHOTS", "2.5", ("OVER", "UNDER"), ("3.10", "1.33"), ("3.00", "1.36")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "0.5", ("OVER", "UNDER"), ("1.95", "1.80"), ("1.90", "1.85")),
    PriceLine("PLAYER_SHOTS_ON_TARGET", "1.5", ("OVER", "UNDER"), ("5.00", "1.15"), ("4.80", "1.16")),
    PriceLine("ANYTIME_GOALSCORER", None, ("YES", "NO"), ("4.75", "1.17"), ("4.60", "1.18")),
    PriceLine("PLAYER_ASSIST", None, ("YES", "NO"), ("11.00", "1.03"), ("10.00", None)),
)
