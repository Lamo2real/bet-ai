"""Seeded generator of a FICTIONAL football league, so the whole pipeline can run end to end.

EVERYTHING here is DEMO data: made-up clubs, made-up players, made-up bookmakers,
made-up prices. It exists to exercise the code, not to measure an edge. Results on it
are never evidence of anything, and every report built from it says so.

Hidden truth: each player has a skill multiplier and each position has base rates;
shots, goals and assists are drawn from Poisson and binomial processes with those rates.
Bookmakers price from the same process with a lag (some defenders deployed as attackers
are still priced as defenders), a small per-bookmaker noise and a built-in margin, and
their prices drift toward the truth as kickoff approaches (so closing lines are sharper).

Determinism: one ``random.Random(seed)`` and integer draws only. No floats are used for
probabilities or prices: Poisson sampling uses Decimal inverse transform.
"""

from __future__ import annotations

import datetime as dt
import random
from dataclasses import dataclass
from decimal import ROUND_HALF_EVEN, Decimal

from betai.core.decimals import CTX
from betai.core.schemas import Position
from betai.core.strategies.poisson import poisson_at_least, poisson_pmf

from .pit import InMemoryHistoryStore
from .records import (
    FixtureRecord,
    LineupEntry,
    LineupRecord,
    OddsRecord,
    PlayerRecord,
    StatRecord,
    TeamRecord,
)

DEMO_BANNER = "DEMO DATA, NOT EVIDENCE OF AN EDGE"
COMPETITION = "Demo Premier Division (fictional)"
BOOKMAKERS = ("Demo Book Alpha", "Demo Book Beta")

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
    "CB", "CM", "ST",  # spares
)  # fmt: skip
_ATTACK_ROLES: tuple[Position, ...] = ("SS", "AM", "LW", "RW", "CF", "ST")
_SHOTS90 = {
    "GK": "0.02", "CB": "0.55", "LB": "0.7", "RB": "0.7", "LWB": "0.8", "RWB": "0.8", "DM": "0.8",
    "CM": "1.1", "LM": "1.4", "RM": "1.4", "AM": "1.9", "LW": "2.0", "RW": "2.0", "SS": "2.2",
    "CF": "2.6", "ST": "2.8",
}  # fmt: skip
_ASSISTS90 = {"GK": "0.01", "CB": "0.05", "LB": "0.1", "RB": "0.1", "DM": "0.08", "CM": "0.15",
              "AM": "0.22", "LW": "0.2", "RW": "0.2", "SS": "0.2", "CF": "0.15", "ST": "0.14"}  # fmt: skip
_SOT_SHARE = Decimal("0.36")
_GOAL_PER_SOT = Decimal("0.30")
#: Converted defenders in the hidden truth are somewhat less sharp than natural attackers.
_CONVERT_FACTOR = Decimal("0.8")
_OFFSETS_MIN = (1440, 180, 60, 34, 10, 0)
_DRIFT = {1440: "0.15", 180: "0.30", 60: "0.45", 34: "0.55", 10: "0.70", 0: "0.85"}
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
    market: str, line: str | None, selection: str, lam_shots: Decimal, lam_assist: Decimal
) -> Decimal:
    lam_sot = lam_shots * _SOT_SHARE
    if market == "PLAYER_SHOTS":
        assert line is not None
        p = poisson_at_least(lam_shots, int(Decimal(line)) + 1)
    elif market == "PLAYER_SHOTS_ON_TARGET":
        assert line is not None
        p = poisson_at_least(lam_sot, int(Decimal(line)) + 1)
    elif market == "ANYTIME_GOALSCORER":
        p = poisson_at_least(lam_sot * _GOAL_PER_SOT, 1)
    else:
        p = poisson_at_least(lam_assist, 1)
    return p if selection in ("OVER", "YES") else Decimal(1) - p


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

    # Hidden team strengths, exposed as dated indices (known from the start of each season).
    attack = [Decimal(80 + rng.below(46)) / 100 for _ in clubs]
    weak = [Decimal(80 + rng.below(46)) / 100 for _ in clubs]
    teams: list[TeamRecord] = []
    fixtures: list[FixtureRecord] = []
    lineups: list[LineupRecord] = []
    stats: list[StatRecord] = []
    odds: list[OddsRecord] = []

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
                fixtures.append(
                    FixtureRecord(
                        fid,
                        COMPETITION,
                        clubs[hi],
                        clubs[ai],
                        kickoff,
                        "POSTPONED" if postponed else "FINISHED",
                        "DEMO",
                    )
                )
                side = {
                    ti: _build_side(rng, cfg, fid, kickoff, clubs[ti], squads[ti], lineups) for ti in (hi, ai)
                }
                for ti, opp in ((hi, ai), (ai, hi)):
                    xi, changed = side[ti]
                    ctx = attack[ti] * weak[opp]
                    for pl, pos in xi:
                        lam_s, lam_a = _lambdas(pl, pos, skill[pl.id], ctx, pl.id in changed, Decimal(85))
                        if not postponed:
                            mins = 90 if rng.below(100) >= 35 else 60 + rng.below(30)
                            frac = Decimal(mins) / 90
                            shots = _poisson_sample(rng, lam_s * frac)
                            sot = _binomial_sample(rng, shots, _SOT_SHARE)
                            goals = _binomial_sample(rng, sot, _GOAL_PER_SOT)
                            assists = _poisson_sample(rng, lam_a * frac)
                            stats.append(
                                StatRecord(
                                    fid,
                                    pl.id,
                                    clubs[ti],
                                    pos,
                                    mins,
                                    shots,
                                    sot,
                                    goals,
                                    assists,
                                    kickoff + dt.timedelta(hours=3),
                                    kickoff,
                                )
                            )
                    featured = _featured(xi, changed)
                    for pl, pos in featured:
                        _odds_for(
                            rng, cfg, margin, fid, kickoff, pl, pos, skill[pl.id], ctx, pl.id in changed, odds
                        )
            date += dt.timedelta(days=7)
        date += dt.timedelta(days=60)
    return InMemoryHistoryStore(
        fixtures=fixtures,
        players=players,
        teams=teams,
        lineups=lineups,
        stats=stats,
        odds=odds,
        data_source="DEMO",
    )


def _lambdas(
    pl: PlayerRecord, pos: Position, sk: Decimal, ctx: Decimal, converted: bool, minutes: Decimal
) -> tuple[Decimal, Decimal]:
    base_s = Decimal(_SHOTS90[pos]) * (_CONVERT_FACTOR if converted else Decimal(1))
    base_a = Decimal(_ASSISTS90[pos]) * (_CONVERT_FACTOR if converted else Decimal(1))
    exposure = minutes / 90 * ctx * sk
    return base_s * exposure, base_a * exposure


def _build_side(
    rng: _Rng,
    cfg: SyntheticConfig,
    fid: str,
    kickoff: dt.datetime,
    clubname: str,
    squad: list[PlayerRecord],
    lineups: list[LineupRecord],
) -> tuple[list[tuple[PlayerRecord, Position]], set[str]]:
    xi: list[tuple[PlayerRecord, Position]] = [(p, p.usual_position) for p in squad[:11]]
    # Small rotation: a starter is replaced by the spare of the same group.
    spare = {"CB": squad[11], "CM": squad[12], "ST": squad[13]}
    for i, (_p, pos) in enumerate(xi):
        sp = spare.get(pos)
        if sp is not None and pos != "GK" and rng.below(100) < 8 and all(sp.id != q.id for q, _ in xi):
            xi[i] = (sp, pos)
    changed: set[str] = set()
    if rng.chance(cfg.role_change_prob):
        defenders = [i for i, (p, pos) in enumerate(xi) if pos in ("CB", "LB", "RB")]
        attackers = [i for i, (p, pos) in enumerate(xi) if pos in ("LW", "RW", "ST")]
        cover = squad[11]  # spare centre-back takes the defender's place
        if defenders and attackers and all(cover.id != q.id for q, _ in xi):
            di = rng.pick(defenders)
            ai = rng.pick(attackers)
            dpl, _dpos = xi[di]
            # The attacker is dropped, the defender plays up front, the spare covers at the back.
            xi[ai] = (dpl, rng.pick(_ATTACK_ROLES))
            xi[di] = (cover, "CB")
            changed.add(dpl.id)
    expected = tuple(
        LineupEntry(
            p.id,
            pos if p.id not in changed or rng.below(2) == 0 else p.usual_position,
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
    lineups.append(
        LineupRecord(fid, clubname, "EXPECTED", kickoff - dt.timedelta(hours=24), "demo-feed", expected)
    )
    late = rng.chance(cfg.late_lineup_prob)
    lineups.append(
        LineupRecord(
            fid,
            clubname,
            "CONFIRMED",
            kickoff - dt.timedelta(minutes=20 if late else 75),
            "demo-feed",
            confirmed,
        )
    )
    return xi, changed


def _featured(
    xi: list[tuple[PlayerRecord, Position]], changed: set[str]
) -> list[tuple[PlayerRecord, Position]]:
    out = [(p, pos) for p, pos in xi if p.id in changed]
    best = next(((p, pos) for p, pos in xi if pos == "ST" and p.id not in changed), None)
    if best is not None:
        out.append(best)
    return out


def _odds_for(
    rng: _Rng,
    cfg: SyntheticConfig,
    margin: Decimal,
    fid: str,
    kickoff: dt.datetime,
    pl: PlayerRecord,
    pos: Position,
    sk: Decimal,
    ctx: Decimal,
    converted: bool,
    out: list[OddsRecord],
) -> None:
    lam_true = _lambdas(pl, pos, sk, ctx, converted, Decimal(85))
    # What a lagging book assumes: the player in his usual role.
    lam_lag = _lambdas(pl, pl.usual_position, sk, ctx, False, Decimal(85))
    knows = (not converted) or rng.chance(cfg.book_knows_prob)
    for book in BOOKMAKERS:
        noise = Decimal(95 + rng.below(11)) / 100  # +-5% per bookmaker
        for market, line, sel_a, sel_b in _MARKETS:
            p_true = _prob_from_lambda(market, line, sel_a, *lam_true)
            p_lag = p_true if knows else _prob_from_lambda(market, line, sel_a, *lam_lag)
            for off in _OFFSETS_MIN:
                w = Decimal(_DRIFT[off])
                p = (p_lag + w * (p_true - p_lag)) * noise
                p = min(Decimal("0.97"), max(Decimal("0.03"), p))
                status = "SUSPENDED" if (off == 10 and rng.below(100) < 3) else "OPEN"
                at = kickoff - dt.timedelta(minutes=off)
                for sel, prob in ((sel_a, p), (sel_b, Decimal(1) - p)):
                    q = prob * (1 + margin)
                    price = CTX.divide(Decimal(1), q).quantize(Decimal("0.01"), rounding=ROUND_HALF_EVEN)
                    price = max(price, Decimal("1.01"))
                    out.append(
                        OddsRecord(
                            fid,
                            pl.id,
                            market,
                            Decimal(line) if line else None,
                            sel,
                            book,
                            price,
                            status,
                            at,
                            "DEMO",
                        )
                    )
