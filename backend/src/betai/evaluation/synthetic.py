"""Seeded generator of a FICTIONAL football league, so the whole pipeline can run end to end.

EVERYTHING here is DEMO data: made-up clubs, made-up players, made-up bookmakers,
made-up prices. It exists to exercise the code, not to measure an edge. Results on it
are never evidence of anything, and every report built from it says so.

Hidden truth: each player has a skill multiplier and each position has base rates;
shots, goals and assists are drawn from Poisson and binomial processes with those rates.
Bookmakers price from the same process with a lag (some defenders deployed as attackers
are still priced as defenders), a small per-bookmaker noise and a built-in margin, and
their prices drift toward the truth as kickoff approaches (so closing lines are sharper).

Scenarios for every pre-match strategy skill (each one also has cases where it abstains):

* defender-to-attacker: a defender is deployed up front (the book often still prices him
  as a defender);
* position-mismatch: the holding midfielder is named at centre-back;
* advanced-full-back: the right-back is told to push high and wide (sometimes listed in
  right midfield), or told to stay back;
* formation-change: the team switches from its usual 4-3-3 to another shape;
* expected-minutes-mismatch: a usual substitute starts (the book may still price him for
  substitute minutes);
* penalty-responsibility: the usual penalty taker (the striker) is out injured, so the
  right winger, who took some penalties before, is next in line;
* set-piece-responsibility: the usual corner and free-kick taker is suspended;
* opponent-weakness: some teams concede many shots down one wing (hidden truth that
  shapes the shots and their zones);
* market-lag: in some matches the official lineup comes out 45 minutes before kickoff,
  one bookmaker reacts within a minute and the other keeps its old price;
* odds-comparison: in most matches both bookmakers have a fresh price just before the
  decision, and two more bookmakers price those matches too (a consensus needs 3 others);
* goalkeeper-change: the usual goalkeeper is sometimes out injured and the club's stand-in
  keeper starts. Shots on target against the stand-in go in more often (hidden truth), and a
  bookmaker that has not caught up prices the attackers for the usual keeper;
* referees (penalty-responsibility): every match has a fictional referee, assigned three days
  before kickoff. Some referees give more penalties than others (hidden truth).

The goalkeeper and referee scenarios draw from their own seeded streams (see ``_side_rng``), so
adding them did not change the draws of the main generator.

Match events (shots with a pitch zone, penalties, corners and free kicks with the taker) and
tactical observations (availability news, role instructions) are recorded with the time they
became known, so the backtest can read them point in time like the live engine does.

Determinism: one ``random.Random(seed)`` and integer draws only. No floats are used for
probabilities or prices: Poisson sampling uses Decimal inverse transform.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import random
from dataclasses import dataclass, field
from decimal import ROUND_HALF_EVEN, Decimal

from betai.core.decimals import CTX
from betai.core.schemas import Position
from betai.core.strategies.poisson import poisson_at_least, poisson_pmf

from .pit import InMemoryHistoryStore
from .records import (
    FixtureRecord,
    LineupEntry,
    LineupRecord,
    MatchEventRecord,
    ObservationRecord,
    OddsRecord,
    PlayerRecord,
    StatRecord,
    TeamRecord,
)

DEMO_BANNER = "DEMO DATA, NOT EVIDENCE OF AN EDGE"
COMPETITION = "Demo Premier Division (fictional)"
BOOKMAKERS = ("Demo Book Alpha", "Demo Book Beta")
#: Two more made-up bookmakers that price only the fresh-price matches, so odds-comparison has the
#: 3 other bookmakers it needs for a leave-one-out consensus. They draw from their own seeded
#: stream (see ``_extra_rng``), so adding them does not change any other generated value.
EXTRA_BOOKMAKERS = ("Demo Book Gamma", "Demo Book Delta")

_CLUBS = (
    "Brindle Hollow", "Quillfern United", "Marrowgate", "Tolliver Park", "Skerrin Wanderers",
    "Dunmere Athletic", "Wexcombe Town", "Pellwick Rangers", "Harrowmoor City", "Lindenfell",
    "Corvane Albion", "Strathmoor", "Ebbfleet Vale", "Yarrowby", "Gildermere", "Kestrel Cross",
)  # fmt: skip
_FIRST = (
    "Tavio",
    "Marek",
    "Jolen",
    "Brisk",
    "Oskel",
    "Dario",
    "Fenn",
    "Halvor",
    "Ilmar",
    "Joran",
    "Kasimo",
    "Lorik",
    "Meriq",
    "Nevan",
    "Orlo",
    "Pavlo",
    "Quent",
    "Rafen",
    "Soren",
    "Tobin",
)
_LAST = (
    "Brennick",
    "Calloway",
    "Draxler",
    "Ellerby",
    "Fosk",
    "Garrity",
    "Hollin",
    "Iverbrook",
    "Jarrow",
    "Kellmer",
    "Lundqvist-Demo",
    "Morrow",
    "Nettleby",
    "Ostrander",
    "Pryce",
    "Quillon",
    "Rudd",
    "Stannard",
    "Tarrant",
    "Ulvik",
)


_SQUAD: tuple[Position, ...] = (
    "GK", "CB", "CB", "LB", "RB", "DM", "CM", "CM", "LW", "RW", "ST",  # starting XI
    "CB", "CM", "ST",  # substitutes
)  # fmt: skip
# Squad slots (index into _SQUAD).
_CB2, _RB, _DM, _CM_SP, _LW, _RW, _ST = 2, 4, 5, 6, 8, 9, 10
_SPARE_CB, _SPARE_CM, _SPARE_ST = 11, 12, 13
_ATTACK_ROLES: tuple[Position, ...] = ("SS", "AM", "LW", "RW", "CF", "ST")
_SHOTS90 = {
    "GK": "0.02", "CB": "0.55", "LB": "0.7", "RB": "0.7", "LWB": "0.8", "RWB": "0.8", "DM": "0.8",
    "CM": "1.1", "LM": "1.4", "RM": "1.4", "AM": "1.9", "LW": "2.0", "RW": "2.0", "SS": "2.2",
    "CF": "2.6", "ST": "2.8",
}  # fmt: skip
_ASSISTS90 = {"GK": "0.01", "CB": "0.05", "LB": "0.1", "RB": "0.1", "LWB": "0.14", "RWB": "0.14",
              "DM": "0.08", "CM": "0.15", "LM": "0.18", "RM": "0.18", "AM": "0.22", "LW": "0.2",
              "RW": "0.2", "SS": "0.2", "CF": "0.15", "ST": "0.14"}  # fmt: skip
#: Per 90 rates of the optional statistics (passes, tackles, crosses, key passes).
_PASSES90 = {"GK": 25, "CB": 55, "LB": 45, "RB": 45, "LWB": 40, "RWB": 40, "DM": 60, "CM": 55,
             "LM": 35, "RM": 35, "AM": 45, "LW": 30, "RW": 30, "SS": 28, "CF": 22, "ST": 20}  # fmt: skip
_TACKLES90 = {"GK": "0.1", "CB": "1.6", "LB": "2.0", "RB": "2.0", "LWB": "1.8", "RWB": "1.8",
              "DM": "2.6", "CM": "2.0", "LM": "1.4", "RM": "1.4", "AM": "1.0", "LW": "0.8",
              "RW": "0.8", "SS": "0.6", "CF": "0.5", "ST": "0.4"}  # fmt: skip
_CROSSES90 = {"GK": "0", "CB": "0.1", "LB": "1.8", "RB": "1.8", "LWB": "3.0", "RWB": "3.0",
              "DM": "0.3", "CM": "0.6", "LM": "2.6", "RM": "2.6", "AM": "0.8", "LW": "2.4",
              "RW": "2.4", "SS": "0.6", "CF": "0.3", "ST": "0.3"}  # fmt: skip
_KEY_PASSES90 = {"GK": "0.02", "CB": "0.2", "LB": "0.7", "RB": "0.7", "LWB": "1.1", "RWB": "1.1",
                 "DM": "0.6", "CM": "1.0", "LM": "1.3", "RM": "1.3", "AM": "2.0", "LW": "1.6",
                 "RW": "1.6", "SS": "1.4", "CF": "0.9", "ST": "0.9"}  # fmt: skip
#: Where each position shoots from, in percent per zone (attacker's point of view).
_ZONES = ("LEFT_WING", "LEFT_HALF_SPACE", "CENTRE", "RIGHT_HALF_SPACE", "RIGHT_WING")
_LEFT = (50, 20, 30, 0, 0)
_RIGHT = (0, 0, 30, 20, 50)
_ZONE_USAGE: dict[str, tuple[int, ...]] = {
    "GK": (0, 0, 100, 0, 0), "CB": (0, 10, 80, 10, 0), "LB": _LEFT, "LWB": _LEFT, "LM": _LEFT,
    "RB": _RIGHT, "RWB": _RIGHT, "RM": _RIGHT, "DM": (0, 25, 50, 25, 0), "CM": (0, 25, 50, 25, 0),
    "AM": (0, 25, 50, 25, 0), "LW": (55, 25, 20, 0, 0), "RW": (0, 0, 20, 25, 55),
    "SS": (0, 20, 60, 20, 0), "CF": (0, 20, 60, 20, 0), "ST": (0, 20, 60, 20, 0),
}  # fmt: skip
#: Shots from an opponent's weak wing are this many times as likely (hidden truth).
_WEAK_ZONE_FACTOR = Decimal("1.8")
_SOT_SHARE = Decimal("0.36")
_GOAL_PER_SOT = Decimal("0.30")
#: Shots on target against a stand-in goalkeeper go in this many times as often (hidden truth).
_BACKUP_KEEPER_GOAL_FACTOR = Decimal("1.25")
#: Fictional referees and how much each one scales the chance of a penalty (hidden truth).
REFEREES: tuple[tuple[str, str], ...] = (
    ("Orrin Vale (DEMO referee)", "0.60"),
    ("Edda Marsh (DEMO referee)", "0.80"),
    ("Tamsin Roe (DEMO referee)", "1.00"),
    ("Bram Quiller (DEMO referee)", "1.00"),
    ("Ilse Dunmore (DEMO referee)", "1.40"),
    ("Corrick Hale (DEMO referee)", "1.80"),
)
#: A referee is assigned this long before kickoff.
_REFEREE_LEAD = dt.timedelta(days=3)
#: Converted defenders in the hidden truth are somewhat less sharp than natural attackers.
_CONVERT_FACTOR = Decimal("0.8")
#: A full-back told to push high and wide shoots and creates more (hidden truth).
_OVERLAP_FACTOR = Decimal("1.3")
#: Minutes a bookmaker that has not caught up assumes for a usual substitute.
_SUB_MINUTES = Decimal(25)
_PENALTY_SCORED_PER_100 = 78
_CORNER_ASSIST_PER_100 = 3
_OFFSETS_MIN = (1440, 180, 60, 34, 10, 0)
_DRIFT = {1440: "0.15", 180: "0.30", 60: "0.45", 34: "0.55", 31: "0.55", 10: "0.70", 0: "0.85"}
#: A fresh price just before the decision (30 minutes before kickoff by default).
_FRESH_OFFSET_MIN = 31
#: Market-lag matches: the official lineup (the news) this long before kickoff.
_NEWS_LEAD_MIN = 45
#: Market-lag matches: one snapshot a minute from this long before kickoff until the decision.
_SERIES_FROM_MIN, _SERIES_TO_MIN = 48, 30
SETTLEMENT_RULES = (
    "DEMO rules: settled on the official match statistics. Void if the player does not take part."
)
USUAL_FORMATION = "4-3-3"
_OTHER_FORMATIONS = ("4-2-3-1", "3-5-2", "3-4-3", "4-4-2")
_MARKETS: tuple[tuple[str, str | None, str, str], ...] = (
    ("PLAYER_SHOTS", "0.5", "OVER", "UNDER"),
    ("PLAYER_SHOTS", "1.5", "OVER", "UNDER"),
    ("PLAYER_SHOTS", "2.5", "OVER", "UNDER"),
    ("PLAYER_SHOTS_ON_TARGET", "0.5", "OVER", "UNDER"),
    ("PLAYER_SHOTS_ON_TARGET", "1.5", "OVER", "UNDER"),
    ("ANYTIME_GOALSCORER", None, "YES", "NO"),
    ("PLAYER_ASSIST", None, "YES", "NO"),
)  # fmt: skip


@dataclass(frozen=True)
class SyntheticConfig:
    seed: int = 1
    n_teams: int = 12
    n_seasons: int = 2
    #: Chance per team and match that a defender is deployed as an attacker.
    role_change_prob: str = "0.18"
    postpone_prob: str = "0.02"
    #: Built-in bookmaker margin on two-way markets.
    margin: str = "0.07"
    #: Chance the book already prices a role change correctly (no lag).
    book_knows_prob: str = "0.30"
    #: Chance the confirmed lineup is published too late for the decision (stays "expected").
    late_lineup_prob: str = "0.05"
    #: Chance per team and match of each scenario below.
    formation_change_prob: str = "0.12"
    striker_injured_prob: str = "0.12"
    set_piece_taker_suspended_prob: str = "0.10"
    midfielder_at_back_prob: str = "0.06"
    full_back_instruction_prob: str = "0.15"
    #: Chance per match that the official lineup comes late and one bookmaker lags behind it.
    market_lag_prob: str = "0.15"
    #: Chance per match that both bookmakers have a fresh price just before the decision.
    fresh_price_prob: str = "0.60"
    #: Chance a substitute comes on.
    substitute_appearance_prob: str = "0.65"
    #: Chance per team and match of a penalty (scaled by the referee, hidden truth).
    penalty_prob: str = "0.30"
    #: Chance per team and match that the usual goalkeeper is out injured and the stand-in starts.
    keeper_injured_prob: str = "0.10"
    start: dt.datetime = dt.datetime(2025, 8, 9, 15, 0, tzinfo=dt.UTC)


class _Rng:
    def __init__(self, seed: int) -> None:
        self.r = random.Random(seed)  # noqa: S311

    def below(self, n: int) -> int:
        return self.r.randrange(n)

    def chance(self, p: str) -> bool:
        return Decimal(self.r.randrange(10**6)) / Decimal(10**6) < Decimal(p)

    def unit(self) -> Decimal:
        return Decimal(self.r.randrange(10**9)) / Decimal(10**9)

    def pick[T](self, items: tuple[T, ...] | list[T]) -> T:
        return items[self.below(len(items))]

    def weighted(self, weights: tuple[int, ...] | list[int]) -> int:
        x = self.below(sum(weights))
        for i, w in enumerate(weights):
            if x < w:
                return i
            x -= w
        return len(weights) - 1  # pragma: no cover


def _poisson_sample(rng: _Rng, lam: Decimal) -> int:
    u = rng.unit()
    cum = Decimal(0)
    for k in range(0, 40):
        cum += poisson_pmf(lam, k)
        if u <= cum:
            return k
    return 40


def _binomial_sample(rng: _Rng, n: int, p: Decimal) -> int:
    return sum(1 for _ in range(n) if rng.unit() < p)


def _round_robin(n: int) -> list[list[tuple[int, int]]]:
    teams = list(range(n))
    rounds: list[list[tuple[int, int]]] = []
    for r in range(n - 1):
        pairs = [(teams[i], teams[n - 1 - i]) for i in range(n // 2)]
        rounds.append([(a, b) if (i + r) % 2 == 0 else (b, a) for i, (a, b) in enumerate(pairs)])
        teams = [teams[0], teams[-1], *teams[1:-1]]
    return rounds


def _prob_from_lambda(
    market: str,
    line: str | None,
    selection: str,
    lam_shots: Decimal,
    lam_assist: Decimal,
    goal_factor: Decimal = Decimal(1),
) -> Decimal:
    lam_sot = lam_shots * _SOT_SHARE
    if market == "PLAYER_SHOTS":
        assert line is not None
        p = poisson_at_least(lam_shots, int(Decimal(line)) + 1)
    elif market == "PLAYER_SHOTS_ON_TARGET":
        assert line is not None
        p = poisson_at_least(lam_sot, int(Decimal(line)) + 1)
    elif market == "ANYTIME_GOALSCORER":
        p = poisson_at_least(lam_sot * _GOAL_PER_SOT * goal_factor, 1)
    else:
        p = poisson_at_least(lam_assist, 1)
    return p if selection in ("OVER", "YES") else Decimal(1) - p


def _zone_factor(pos: Position, weak_zone: str | None) -> Decimal:
    """How much a weak wing of the opponent lifts this position's shots (1 = no effect)."""
    if weak_zone is None:
        return Decimal(1)
    usage = _ZONE_USAGE[pos]
    share = Decimal(usage[_ZONES.index(weak_zone)]) / 100
    return 1 + share * (_WEAK_ZONE_FACTOR - 1)


@dataclass
class _Side:
    """One team's matchday squad and what is special about it (hidden truth and scenarios)."""

    squad: list[PlayerRecord]
    xi: list[tuple[PlayerRecord, Position]]
    bench: list[PlayerRecord]
    formation: str
    #: Defenders deployed in attack (priced with a lag).
    converted: set[str] = field(default_factory=set)
    #: Full-backs told to push high and wide.
    overlapping: set[str] = field(default_factory=set)
    #: Usual substitutes who start.
    starting_subs: set[str] = field(default_factory=set)
    #: Players we publish prices for.
    featured: set[str] = field(default_factory=set)
    #: True when the stand-in goalkeeper starts instead of the usual one.
    backup_keeper: bool = False


@dataclass
class _World:
    """Everything the generator writes."""

    lineups: list[LineupRecord] = field(default_factory=list)
    stats: list[StatRecord] = field(default_factory=list)
    odds: list[OddsRecord] = field(default_factory=list)
    events: list[MatchEventRecord] = field(default_factory=list)
    observations: list[ObservationRecord] = field(default_factory=list)


def generate(config: SyntheticConfig | None = None) -> InMemoryHistoryStore:  # noqa: C901
    cfg = config or SyntheticConfig()
    if not 4 <= cfg.n_teams <= len(_CLUBS) or cfg.n_teams % 2:
        raise ValueError(f"n_teams must be even and between 4 and {len(_CLUBS)}.")
    rng = _Rng(cfg.seed)
    margin = Decimal(cfg.margin)

    clubs = list(_CLUBS[: cfg.n_teams])
    players: list[PlayerRecord] = []
    squads: list[list[PlayerRecord]] = []
    skill: dict[str, Decimal] = {}
    for ti, club in enumerate(clubs):
        squad: list[PlayerRecord] = []
        for pi, pos in enumerate(_SQUAD):
            pid = f"demo-p-{ti:02d}-{pi:02d}"
            name = f"{rng.pick(_FIRST)} {rng.pick(_LAST)} (DEMO {ti:02d}.{pi:02d})"
            squad.append(PlayerRecord(id=pid, name=name, team=club, usual_position=pos))
            skill[pid] = Decimal(80 + rng.below(41)) / 100
        squads.append(squad)
        players.extend(squad)
    # One stand-in goalkeeper per club. Built without the main generator, so no earlier draw changes.
    backups: list[PlayerRecord] = []
    for ti, club in enumerate(clubs):
        name_rng = _side_rng("backup-keeper-name", club)
        pid = f"demo-p-{ti:02d}-gk2"
        name = f"{name_rng.pick(_FIRST)} {name_rng.pick(_LAST)} (DEMO {ti:02d}.GK2)"
        backups.append(PlayerRecord(id=pid, name=name, team=club, usual_position="GK"))
        skill[pid] = Decimal(1)
    players.extend(backups)

    # Hidden team strengths, exposed as dated indices (known from the start of each season).
    attack = [Decimal(80 + rng.below(46)) / 100 for _ in clubs]
    weak = [Decimal(80 + rng.below(46)) / 100 for _ in clubs]
    # Hidden: some teams leave one wing open (zone named from the attacker's point of view).
    weak_zone: list[str | None] = [rng.pick((None, None, "LEFT_WING", "RIGHT_WING")) for _ in clubs]
    teams: list[TeamRecord] = []
    fixtures: list[FixtureRecord] = []
    world = _World()

    rounds = _round_robin(cfg.n_teams)
    all_rounds = rounds + [[(b, a) for a, b in r] for r in rounds]
    fx_n = 0
    date = cfg.start
    for _season in range(cfg.n_seasons):
        season_start = date - dt.timedelta(days=1)
        for ti, club in enumerate(clubs):
            teams.append(
                TeamRecord(
                    club,
                    attack[ti].quantize(Decimal("0.01")),
                    weak[ti].quantize(Decimal("0.01")),
                    season_start,
                )
            )
        for rd in all_rounds:
            for slot, (hi, ai) in enumerate(rd):
                kickoff = date + dt.timedelta(hours=2 * (slot % 2))
                fx_n += 1
                fid = f"demo-fx-{fx_n:04d}"
                postponed = rng.chance(cfg.postpone_prob)
                ref_i = _side_rng("referee", str(cfg.seed), fid).below(len(REFEREES))
                ref_name, ref_mult = REFEREES[ref_i]
                fixtures.append(
                    FixtureRecord(
                        fid,
                        COMPETITION,
                        clubs[hi],
                        clubs[ai],
                        kickoff,
                        "POSTPONED" if postponed else "FINISHED",
                        "DEMO",
                        f"demo-ref-{ref_i:02d}",
                        ref_name,
                        kickoff - _REFEREE_LEAD,
                    )
                )
                lag_match = rng.chance(cfg.market_lag_prob)
                fresh = rng.chance(cfg.fresh_price_prob)
                side = {
                    ti: _build_side(
                        rng, cfg, fid, kickoff, clubs[ti], squads[ti], world, lag_match, backups[ti]
                    )
                    for ti in (hi, ai)
                }
                for ti, opp in ((hi, ai), (ai, hi)):
                    sd = side[ti]
                    ctx = attack[ti] * weak[opp]
                    keeper_factor = _BACKUP_KEEPER_GOAL_FACTOR if side[opp].backup_keeper else Decimal(1)
                    if not postponed:
                        _play(
                            rng, cfg, fid, kickoff, clubs[ti], sd, skill, ctx, weak_zone[opp], world,
                            keeper_factor=keeper_factor, penalty_scale=Decimal(ref_mult),
                        )  # fmt: skip
                    for pl, pos in sd.xi:
                        if pl.id not in sd.featured:
                            continue
                        lam_true = _lambdas(
                            pos, skill[pl.id], ctx, pl.id in sd.converted, Decimal(85),
                            overlap=pl.id in sd.overlapping, zone=_zone_factor(pos, weak_zone[opp]),
                        )  # fmt: skip
                        # What a lagging book assumes: the player in his usual role, his usual
                        # minutes, and no knowledge of the opponent's weak wing.
                        lag_minutes = _SUB_MINUTES if pl.id in sd.starting_subs else Decimal(85)
                        lam_lag = _lambdas(pl.usual_position, skill[pl.id], ctx, False, lag_minutes)
                        knows = lam_true == lam_lag or rng.chance(cfg.book_knows_prob)
                        # A stand-in keeper: the book may still price the goals for the usual one.
                        book_rng = _side_rng("keeper-book", str(cfg.seed), fid, pl.id)
                        knows_keeper = keeper_factor == 1 or book_rng.chance(cfg.book_knows_prob)
                        book_factor = keeper_factor if knows_keeper else Decimal(1)
                        _odds_for(
                            rng, margin, fid, kickoff, pl.id, (*lam_true, keeper_factor),
                            (*(lam_true if knows else lam_lag), book_factor),
                            world.odds, lag_match=lag_match, fresh=fresh,
                        )  # fmt: skip
            date += dt.timedelta(days=7)
        date += dt.timedelta(days=60)
    return InMemoryHistoryStore(
        fixtures=fixtures,
        players=players,
        teams=teams,
        lineups=world.lineups,
        stats=world.stats,
        odds=world.odds,
        events=world.events,
        observations=world.observations,
        data_source="DEMO",
    )


def _lambdas(
    pos: Position,
    sk: Decimal,
    ctx: Decimal,
    converted: bool,
    minutes: Decimal,
    *,
    overlap: bool = False,
    zone: Decimal = Decimal(1),
) -> tuple[Decimal, Decimal]:
    base_s = Decimal(_SHOTS90[pos]) * (_CONVERT_FACTOR if converted else Decimal(1))
    base_a = Decimal(_ASSISTS90[pos]) * (_CONVERT_FACTOR if converted else Decimal(1))
    if overlap:
        base_s, base_a = base_s * _OVERLAP_FACTOR, base_a * _OVERLAP_FACTOR
    exposure = minutes / 90 * ctx * sk
    return base_s * exposure * zone, base_a * exposure


def _observe(
    world: _World,
    fid: str,
    team: str,
    player: PlayerRecord,
    kind: str,
    text: str,
    certainty: str,
    source: str,
    at: dt.datetime,
) -> None:
    world.observations.append(
        ObservationRecord(fid, team, player.id, kind, f"{text} DEMO data, made up.", certainty, source, at)
    )


def _build_side(  # noqa: C901
    rng: _Rng,
    cfg: SyntheticConfig,
    fid: str,
    kickoff: dt.datetime,
    clubname: str,
    squad: list[PlayerRecord],
    world: _World,
    lag_match: bool,
    backup: PlayerRecord,
) -> _Side:
    xi: list[tuple[PlayerRecord, Position]] = [(p, p.usual_position) for p in squad[:11]]
    absent: set[str] = set()
    # The usual goalkeeper is out injured and the stand-in starts (its own stream, see _side_rng).
    backup_keeper = _side_rng("keeper", str(cfg.seed), fid, clubname).chance(cfg.keeper_injured_prob)
    if backup_keeper:
        keeper = squad[0]
        xi[0] = (backup, "GK")
        absent.add(keeper.id)
        _observe(world, fid, clubname, keeper, "AVAILABILITY_INJURED", f"{keeper.name} is out injured.",
                 "CONFIRMED", "DEMO club news", kickoff - dt.timedelta(hours=5))  # fmt: skip

    def in_xi(p: PlayerRecord) -> bool:
        return any(p.id == q.id for q, _ in xi)

    def slot_of(p: PlayerRecord) -> int | None:
        return next((i for i, (q, _) in enumerate(xi) if q.id == p.id), None)

    # Small rotation: a starter is replaced by the substitute of the same group.
    spare = {"CB": squad[_SPARE_CB], "CM": squad[_SPARE_CM], "ST": squad[_SPARE_ST]}
    for i, (_p, pos) in enumerate(xi):
        sp = spare.get(pos)
        if sp is not None and pos != "GK" and rng.below(100) < 8 and not in_xi(sp):
            xi[i] = (sp, pos)
    news_at = kickoff - dt.timedelta(hours=5)
    # The striker (usual penalty taker) is injured: the substitute striker starts.
    if rng.chance(cfg.striker_injured_prob):
        st, at = squad[_ST], slot_of(squad[_ST])
        if at is not None and not in_xi(squad[_SPARE_ST]):
            xi[at] = (squad[_SPARE_ST], "ST")
            absent.add(st.id)
            _observe(world, fid, clubname, st, "AVAILABILITY_INJURED", f"{st.name} is out injured.",
                     "CONFIRMED", "DEMO club news", news_at)  # fmt: skip
    # The usual corner and free-kick taker is suspended: the substitute midfielder starts.
    if rng.chance(cfg.set_piece_taker_suspended_prob):
        cm, at = squad[_CM_SP], slot_of(squad[_CM_SP])
        if at is not None and not in_xi(squad[_SPARE_CM]):
            xi[at] = (squad[_SPARE_CM], "CM")
            absent.add(cm.id)
            _observe(world, fid, clubname, cm, "AVAILABILITY_SUSPENDED", f"{cm.name} is suspended.",
                     "CONFIRMED", "DEMO competition notice", news_at)  # fmt: skip
    converted: set[str] = set()
    if rng.chance(cfg.role_change_prob):
        defenders = [i for i, (p, pos) in enumerate(xi) if pos in ("CB", "LB", "RB")]
        attackers = [i for i, (p, pos) in enumerate(xi) if pos in ("LW", "RW", "ST")]
        cover = squad[_SPARE_CB]  # spare centre-back takes the defender's place
        if defenders and attackers and not in_xi(cover):
            di = rng.pick(defenders)
            ai = rng.pick(attackers)
            dpl, _dpos = xi[di]
            # The attacker is dropped, the defender plays up front, the spare covers at the back.
            xi[ai] = (dpl, rng.pick(_ATTACK_ROLES))
            xi[di] = (cover, "CB")
            converted.add(dpl.id)
    featured: set[str] = set(converted)
    # The holding midfielder is named at centre-back; the substitute midfielder plays in front of him.
    if rng.chance(cfg.midfielder_at_back_prob):
        dm_i, cb_i = slot_of(squad[_DM]), slot_of(squad[_CB2])
        if dm_i is not None and cb_i is not None and not in_xi(squad[_SPARE_CM]):
            xi[cb_i] = (squad[_DM], "CB")
            xi[dm_i] = (squad[_SPARE_CM], "DM")
            featured.add(squad[_DM].id)
    published = kickoff - dt.timedelta(minutes=_NEWS_LEAD_MIN if lag_match else 75)
    late = rng.chance(cfg.late_lineup_prob)
    if late:
        published = kickoff - dt.timedelta(minutes=20)
    # The right-back gets a tactical instruction with the official lineup.
    overlapping: set[str] = set()
    if rng.chance(cfg.full_back_instruction_prob):
        rb, at = squad[_RB], slot_of(squad[_RB])
        if at is not None and rb.id not in converted:
            roll = rng.below(100)
            if roll < 70:
                certainty = "CONFIRMED" if roll < 50 else "INFERRED"
                if rng.below(100) < 30:
                    xi[at] = (rb, "RM")
                overlapping.add(rb.id)
                featured.add(rb.id)
                _observe(world, fid, clubname, rb, "INSTRUCTION_OVERLAPPING",
                         f"{rb.name} is told to push high and wide on the right.",
                         certainty, "DEMO team sheet notes", published)  # fmt: skip
            else:
                _observe(world, fid, clubname, rb, "INSTRUCTION_STAYS_BACK",
                         f"{rb.name} is told to hold his position.", "CONFIRMED",
                         "DEMO team sheet notes", published)  # fmt: skip
    formation = USUAL_FORMATION
    if rng.chance(cfg.formation_change_prob):
        formation = rng.pick(_OTHER_FORMATIONS)
        # Full-backs and the midfield are the jobs that change most with the shape.
        for idx in (3, _RB, _DM):
            p = squad[idx]
            if in_xi(p):
                featured.add(p.id)
    starting_subs = {squad[i].id for i in (_SPARE_CB, _SPARE_CM, _SPARE_ST) if in_xi(squad[i])}
    featured |= starting_subs
    # Stand-ins for the set pieces and penalties, and the striker as a plain reference.
    for idx in (_LW, _RW, _ST):
        if in_xi(squad[idx]) and squad[idx].id not in converted:
            featured.add(squad[idx].id)
    bench = [p for p in squad if not in_xi(p) and p.id not in absent]
    # The stand-in keeper sits on the bench when he does not start. He never comes on, so he is
    # listed in the lineups but not in ``bench`` (which decides who may play).
    listed_bench = bench if backup_keeper else [*bench, backup]
    expected = tuple(
        LineupEntry(
            p.id,
            pos if p.id not in converted or rng.below(2) == 0 else p.usual_position,
            "Expected lineup",
            "INFERRED",
            True,
            85,
            Decimal("0.7"),
        )
        for p, pos in xi
    )
    confirmed = tuple(
        LineupEntry(p.id, pos, "Official lineup", "CONFIRMED", True, 85, Decimal("0.9")) for p, pos in xi
    )
    expected_subs = tuple(
        LineupEntry(p.id, p.usual_position, "Expected substitute", "INFERRED", False, 20, Decimal("0.6"))
        for p in listed_bench
    )
    subs = tuple(
        LineupEntry(p.id, p.usual_position, "Substitute", "CONFIRMED", False, 20, Decimal("0.6"))
        for p in listed_bench
    )
    world.lineups.append(
        LineupRecord(
            fid,
            clubname,
            "EXPECTED",
            kickoff - dt.timedelta(hours=24),
            "demo-feed",
            expected + expected_subs,
            USUAL_FORMATION,
        )  # fmt: skip
    )
    world.lineups.append(
        LineupRecord(fid, clubname, "CONFIRMED", published, "demo-feed", confirmed + subs, formation)
    )
    return _Side(squad, xi, bench, formation, converted, overlapping, starting_subs, featured, backup_keeper)


def _play(  # noqa: C901
    rng: _Rng,
    cfg: SyntheticConfig,
    fid: str,
    kickoff: dt.datetime,
    club: str,
    sd: _Side,
    skill: dict[str, Decimal],
    ctx: Decimal,
    opp_weak_zone: str | None,
    world: _World,
    *,
    keeper_factor: Decimal = Decimal(1),
    penalty_scale: Decimal = Decimal(1),
) -> None:
    """Statistics and match events for one team in one finished match (recorded 3 hours after kickoff).

    ``keeper_factor`` lifts goals per shot on target when the opponent's stand-in keeper plays.
    ``penalty_scale`` is the referee's effect on the chance of a penalty. Both use their own
    seeded stream where they add draws, so the main generator draws the same numbers as before.
    """
    side = _side_rng("play", str(cfg.seed), fid, club)
    recorded = kickoff + dt.timedelta(hours=3)
    # Who played and how long: starters 60 to 90 minutes, substitutes sometimes come on late.
    lines: list[tuple[PlayerRecord, Position, int]] = []
    for pl, pos in sd.xi:
        lines.append((pl, pos, 90 if rng.below(100) >= 35 else 60 + rng.below(30)))
    for pl in sd.bench:
        if rng.chance(cfg.substitute_appearance_prob):
            lines.append((pl, pl.usual_position, 10 + rng.below(26)))
    row: dict[str, dict[str, int]] = {}
    for pl, pos, mins in lines:
        frac = Decimal(mins) / 90
        zf = _zone_factor(pos, opp_weak_zone)
        lam_s, lam_a = _lambdas(
            pos, skill[pl.id], ctx, pl.id in sd.converted, Decimal(85),
            overlap=pl.id in sd.overlapping, zone=zf,
        )  # fmt: skip
        shots = _poisson_sample(rng, lam_s * frac)
        sot = _binomial_sample(rng, shots, _SOT_SHARE)
        goals = _binomial_sample(rng, sot, _GOAL_PER_SOT * keeper_factor)
        assists = _poisson_sample(rng, lam_a * frac)
        passes = int(Decimal(_PASSES90[pos]) * frac * (Decimal(80 + rng.below(41)) / 100))
        tackles = _poisson_sample(rng, Decimal(_TACKLES90[pos]) * frac)
        crosses = _poisson_sample(rng, Decimal(_CROSSES90[pos]) * frac)
        key_passes = _poisson_sample(rng, Decimal(_KEY_PASSES90[pos]) * frac)
        row[pl.id] = {
            "minutes": mins, "shots": shots, "sot": sot, "goals": goals, "assists": assists,
            "passes": passes, "tackles": tackles, "crosses": crosses, "key_passes": key_passes,
        }  # fmt: skip
        # One SHOT event per shot, from the player's zones (an open wing of the opponent pulls more).
        weights = [
            int(Decimal(w) * (_WEAK_ZONE_FACTOR if _ZONES[z] == opp_weak_zone else 1) * 10)
            for z, w in enumerate(_ZONE_USAGE[pos])
        ]
        for k in range(shots):
            world.events.append(
                MatchEventRecord(
                    fid,
                    club,
                    pl.id,
                    1 + rng.below(90),
                    "SHOT",
                    "ON_TARGET" if k < sot else "OFF_TARGET",
                    _ZONES[rng.weighted(weights)],
                    recorded,
                )  # fmt: skip
            )
    on_pitch = {pl.id for pl, _, _ in lines}
    starters = {pl.id for pl, _ in sd.xi}

    def taker(first: int, first_share: int, second: int) -> str | None:
        """The usual taker when he starts (most of the time), else the stand-in when he plays."""
        a, b = sd.squad[first].id, sd.squad[second].id
        if a in starters and rng.below(100) < first_share:
            return a
        if b in on_pitch:
            return b
        return a if a in on_pitch else None

    # Penalties: the striker takes most, the right winger some. The main draws are made as before;
    # the referee then cancels some (a lenient one) or adds some (a strict one) from his own stream.
    base_p = Decimal(cfg.penalty_prob)
    penalty: tuple[str, bool, int] | None = None
    if rng.chance(cfg.penalty_prob):
        pid = taker(_ST, 75, _RW)
        if pid is not None:
            scored = rng.below(100) < _PENALTY_SCORED_PER_100
            minute = 1 + rng.below(90)
            if penalty_scale >= 1 or side.unit() < penalty_scale:
                penalty = (pid, scored, minute)
    elif penalty_scale > 1 and side.unit() < base_p * (penalty_scale - 1) / (1 - base_p):
        first, second = sd.squad[_ST].id, sd.squad[_RW].id
        pid = first if first in on_pitch else (second if second in on_pitch else None)
        if pid is not None:
            penalty = (pid, side.below(100) < _PENALTY_SCORED_PER_100, 1 + side.below(90))
    if penalty is not None:
        pid, scored, minute = penalty
        world.events.append(
            MatchEventRecord(
                fid,
                club,
                pid,
                minute,
                "PENALTY",
                "SCORED" if scored else "MISSED",
                None,
                recorded,
            )  # fmt: skip
        )
        r = row[pid]
        r["shots"] += 1
        if scored:
            r["sot"] += 1
            r["goals"] += 1
    # Corners: the set-piece midfielder takes most, the left winger the rest.
    for _ in range(_poisson_sample(rng, Decimal(5))):
        pid = taker(_CM_SP, 85, _LW)
        if pid is None:
            continue
        world.events.append(
            MatchEventRecord(fid, club, pid, 1 + rng.below(90), "CORNER", None, None, recorded)
        )
        if rng.below(100) < _CORNER_ASSIST_PER_100:
            row[pid]["assists"] += 1
    # Free kicks in range: the set-piece midfielder most, the right winger the rest.
    for _ in range(_poisson_sample(rng, Decimal("1.5"))):
        pid = taker(_CM_SP, 70, _RW)
        if pid is not None:
            world.events.append(
                MatchEventRecord(fid, club, pid, 1 + rng.below(90), "FREE_KICK", None, None, recorded)
            )
    for pl, pos, _mins in lines:
        r = row[pl.id]
        world.stats.append(
            StatRecord(
                fid,
                pl.id,
                club,
                pos,
                r["minutes"],
                r["shots"],
                r["sot"],
                r["goals"],
                r["assists"],
                recorded,
                kickoff,
                r["passes"],
                r["tackles"],
                r["crosses"],
                r["key_passes"],
            )  # fmt: skip
        )


def _schedule(lag_match: bool, fresh: bool) -> list[tuple[int, Decimal, Decimal]]:
    """Price times (seconds before kickoff) with how far each book has moved toward the truth.

    Returns (seconds, weight Alpha, weight Beta). Normal matches: both books drift together. In a
    market-lag match the official lineup comes out ``_NEWS_LEAD_MIN`` before kickoff; Beta moves
    all the way within a minute, Alpha keeps its old price until after the decision.
    """
    if not lag_match:
        offsets = list(_OFFSETS_MIN)
        if fresh:
            offsets.insert(offsets.index(34) + 1, _FRESH_OFFSET_MIN)
        return [(m * 60, Decimal(_DRIFT[m]), Decimal(_DRIFT[m])) for m in offsets]
    before = Decimal(_DRIFT[60])
    out = [(m * 60, Decimal(_DRIFT[m]), Decimal(_DRIFT[m])) for m in (1440, 180, 60)]
    for m in range(_SERIES_FROM_MIN, _SERIES_TO_MIN - 1, -1):
        out.append((m * 60, before, before if m >= _NEWS_LEAD_MIN else Decimal(1)))
    out += [(m * 60, Decimal(_DRIFT[m]), Decimal(1)) for m in (10, 0)]
    return out


def _extra_rng(fid: str, player_id: str, book: str) -> _Rng:
    """A stream of its own per fixture, player and extra bookmaker (deterministic, no floats)."""
    digest = hashlib.sha256(f"{fid}|{player_id}|{book}".encode()).digest()
    return _Rng(int.from_bytes(digest[:8], "big"))


def _side_rng(*parts: str) -> _Rng:
    """A stream of its own for the goalkeeper and referee scenarios (deterministic, no floats)."""
    digest = hashlib.sha256("|".join(("side", *parts)).encode()).digest()
    return _Rng(int.from_bytes(digest[:8], "big"))


def _odds_for(
    rng: _Rng,
    margin: Decimal,
    fid: str,
    kickoff: dt.datetime,
    player_id: str,
    lam_true: tuple[Decimal, Decimal, Decimal],
    lam_lag: tuple[Decimal, Decimal, Decimal],
    out: list[OddsRecord],
    *,
    lag_match: bool,
    fresh: bool,
) -> None:
    schedule = _schedule(lag_match, fresh)
    books: list[tuple[int, str, _Rng]] = [(bi, book, rng) for bi, book in enumerate(BOOKMAKERS)]
    if fresh and not lag_match:
        books += [(1, book, _extra_rng(fid, player_id, book)) for book in EXTRA_BOOKMAKERS]
    for bi, book, book_rng in books:
        noise = Decimal(95 + book_rng.below(11)) / 100  # +-5% per bookmaker
        for market, line, sel_a, sel_b in _MARKETS:
            p_true = _prob_from_lambda(market, line, sel_a, *lam_true)
            p_lag = _prob_from_lambda(market, line, sel_a, *lam_lag)
            for seconds, w_alpha, w_beta in schedule:
                w = w_alpha if bi == 0 else w_beta
                p = (p_lag + w * (p_true - p_lag)) * noise
                p = min(Decimal("0.97"), max(Decimal("0.03"), p))
                status = "SUSPENDED" if (seconds == 600 and book_rng.below(100) < 3) else "OPEN"
                at = kickoff - dt.timedelta(seconds=seconds)
                for sel, prob in ((sel_a, p), (sel_b, Decimal(1) - p)):
                    q = prob * (1 + margin)
                    price = CTX.divide(Decimal(1), q).quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN)
                    price = max(price, Decimal("1.01"))
                    out.append(
                        OddsRecord(
                            fid,
                            player_id,
                            market,
                            Decimal(line) if line else None,
                            sel,
                            book,
                            price,
                            status,
                            at,
                            "DEMO",
                            SETTLEMENT_RULES,
                        )  # fmt: skip
                    )
