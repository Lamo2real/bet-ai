"""Strategy skill: penalty-responsibility, v1.1.0.

Plain idea: the player who usually takes the team's penalties is missing. Someone
else will take them today. If that someone is this player, his chance to score
goes up, and the bookmaker may not have noticed yet. We estimate his chances and
let the value check decide.

A taker change alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    pens90     = (penaltiesWon + PRIOR_PENS_PER_MATCH * PRIOR_MATCHES) / (teamMinutes / 90 + PRIOR_MATCHES)
    refRate    = (refPenalties + leagueRate * REF_PRIOR_MATCHES) / (refMatches + REF_PRIOR_MATCHES)
    pens90     = pens90 * clamp(refRate / leagueRate, 0.8, 1.25)   (v1.1.0, only with a usable referee)
    conversion = (scored + PRIOR_CONVERSION * PRIOR_ATTEMPTS) / (taken + PRIOR_ATTEMPTS)
    exposure   = expectedMinutes / 90 * contextMultiplier
    lambdaPenaltiesTaken = pens90 * exposure * takeShare
    lambdaGoals = openPlayGoals90 * exposure + lambdaPenaltiesTaken * conversion
    P(goal) = 1 - e^(-lambdaGoals)

Shots on target add ``lambdaPenaltiesTaken * PENALTY_ON_TARGET_RATE`` to the
open-play rate. Penalties he scored in the taker window are removed from his
goal total, and his estimated on-target penalties (``max(scored, taken * 0.92)``,
saved ones included) from his shots on target total, so penalties are not
counted twice.

The referee factor (v1.1.0) is 1 when no referee is assigned at the decision time, when he has
no past matches in the window, when his record or the league figure is stale, or when the
league figure rests on fewer than ``min_referee_league_matches`` matches. It never makes the skill abstain.

The priors are illustrative starting values, NOT fitted on licensed data yet.
They must be re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold, poisson_at_least
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    PlayerAvailability,
    RefereeProfile,
    SetPieceTakerOrder,
    SetPieceTakerRecord,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    TeamLineup,
    TeamSetPieceVolume,
    input_observation_times,
)

PENALTY_RESPONSIBILITY_KEY = "penalty-responsibility"
PENALTY_RESPONSIBILITY_VERSION = "1.1.0"


class _Thresholds(NamedTuple):
    #: Team lineup older than this is stale.
    max_lineup_age_minutes: int
    #: Availability news (injury, suspension) older than this is stale.
    max_availability_age_minutes: int
    #: Player statistics, taker records, taker orders and team volume older than this are stale.
    max_stats_age_days: int
    #: A taker or volume window that ended longer ago than this is out of date.
    max_window_end_age_days: int
    #: Team matches needed in the set-piece volume window.
    min_volume_matches: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Total career minutes in the history (all roles) needed to trust the open-play rate.
    min_history_minutes: int
    #: Below this chance that he takes a penalty awarded while he plays, we abstain.
    min_take_share: Decimal
    #: Take share when the club officially named him next in line.
    confirmed_take_share: Decimal
    #: Highest take share we allow when the order is only our reading of history.
    max_inferred_take_share: Decimal
    #: League prior for penalties won per team per 90 minutes (illustrative).
    prior_penalties_per90: Decimal
    #: Team matches at which own penalty rate and prior get equal weight.
    prior_strength_matches: int
    #: League prior for penalty conversion (illustrative).
    prior_conversion: Decimal
    #: Penalty attempts at which his own conversion and the prior get equal weight.
    prior_strength_attempts: int
    #: Share of penalties that hit the target (scored or saved), illustrative.
    penalty_on_target_rate: Decimal
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal
    #: Referee matches at which his own penalty rate and the league rate get equal weight.
    referee_prior_matches: int
    #: The league penalty figure must rest on at least this many matches to use a referee.
    min_referee_league_matches: int
    #: Limits for the referee factor.
    referee_factor_min: Decimal
    referee_factor_max: Decimal


PR_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_availability_age_minutes=24 * 60,
    max_stats_age_days=14,
    max_window_end_age_days=120,
    min_volume_matches=10,
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_history_minutes=450,
    min_take_share=Decimal("0.4"),
    confirmed_take_share=Decimal("0.9"),
    max_inferred_take_share=Decimal("0.8"),
    prior_penalties_per90=Decimal("0.15"),
    prior_strength_matches=10,
    prior_conversion=Decimal("0.76"),
    prior_strength_attempts=10,
    penalty_on_target_rate=Decimal("0.92"),
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
    referee_prior_matches=20,
    min_referee_league_matches=20,
    referee_factor_min=Decimal("0.8"),
    referee_factor_max=Decimal("1.25"),
)

_SOT_LINES = ("0.5", "1.5")

OrderBasis = Literal["CONFIRMED_ORDER", "INFERRED_ORDER", "HISTORY"]


class _Usual(NamedTuple):
    record: SetPieceTakerRecord
    #: How we know he is missing: the official lineup, or availability news.
    absence_kind: Literal["LINEUP", "AVAILABILITY"]
    availability: PlayerAvailability | None


class _Next(NamedTuple):
    basis: OrderBasis
    take_share: Decimal
    order: SetPieceTakerOrder | None
    own_record: SetPieceTakerRecord | None
    candidates: int


class _Referee(NamedTuple):
    #: Multiplier on the team's penalty rate (1 = no referee effect).
    factor: Decimal
    #: The referee profile the factor came from. None when no usable profile.
    profile: RefereeProfile | None
    #: His shrunk penalties per match. None when no usable profile.
    rate: Decimal | None


class _Model(NamedTuple):
    pens90: Decimal
    conversion: Decimal
    open_goals90: Decimal
    open_sot90: Decimal
    ctx: Decimal
    referee: _Referee


_LEAKAGE = "Some data is dated after the decision time. We never use information from the future."


def _age_over(stamp: str | None, now: str, limit_minutes: int) -> bool:
    if stamp is None:
        return True
    age = minutes_between(stamp, now)
    return age is None or age > limit_minutes


def _penalty_records(inp: StrategyInput) -> list[SetPieceTakerRecord]:
    """Latest PENALTY record per player (by observed time)."""
    latest: dict[str, SetPieceTakerRecord] = {}
    for r in inp.team.set_piece_takers:
        if r.kind != "PENALTY":
            continue
        prev = latest.get(r.player_id)
        if prev is None or (parse_ms(r.observed_at_utc) or 0) > (parse_ms(prev.observed_at_utc) or 0):
            latest[r.player_id] = r
    return sorted(latest.values(), key=lambda r: r.player_id)


def _penalty_order(inp: StrategyInput) -> SetPieceTakerOrder | None:
    orders = [o for o in inp.team.set_piece_orders if o.kind == "PENALTY"]
    if not orders:
        return None
    return max(orders, key=lambda o: (parse_ms(o.observed_at_utc) or 0, o.certainty == "CONFIRMED"))


def _usual_taker(records: list[SetPieceTakerRecord]) -> SetPieceTakerRecord | None:
    """The player who took the team's most recent penalty. None when it cannot be told apart."""
    takers = [r for r in records if r.taken > 0]
    if not takers:
        return None

    def rank(r: SetPieceTakerRecord) -> tuple[int, int]:
        last = parse_ms(r.last_taken_at_utc) if r.last_taken_at_utc else None
        return (last if last is not None else -1, r.taken)

    ranked = sorted(takers, key=rank, reverse=True)
    if len(ranked) > 1 and rank(ranked[0]) == rank(ranked[1]):
        return None
    return ranked[0]


def _availability(inp: StrategyInput, player_id: str) -> PlayerAvailability | None:
    items = [a for a in inp.team.availability if a.player_id == player_id]
    if not items:
        return None
    return max(items, key=lambda a: parse_ms(a.observed_at_utc) or 0)


def _usual_absence(
    inp: StrategyInput, lineup: TeamLineup, usual: SetPieceTakerRecord
) -> tuple[_Usual | None, str | None]:
    """Is the usual taker missing? Returns the finding or one abstain reason."""
    name = usual.player_name
    if usual.player_id in lineup.starter_ids:
        return None, f"{name}, the usual penalty taker, is in the starting lineup."
    if usual.player_id in lineup.substitute_ids:
        return None, f"{name}, the usual penalty taker, is on the bench and could come on."
    if lineup.status == "CONFIRMED":
        return _Usual(usual, "LINEUP", None), None
    news = _availability(inp, usual.player_id)
    if (
        news is not None
        and news.status in ("INJURED", "SUSPENDED")
        and news.certainty != "UNCERTAIN"
        and not _age_over(news.observed_at_utc, inp.now, PR_THRESHOLDS.max_availability_age_minutes)
    ):
        return _Usual(usual, "AVAILABILITY", news), None
    return None, (
        f"We do not know whether {name}, the usual penalty taker, will play. "
        "The lineup is not official and there is no recent injury or suspension news."
    )


def _history_share(
    records: list[SetPieceTakerRecord], player_id: str, starters: set[str], usual_id: str
) -> tuple[Decimal, int]:
    """Smoothed share of the remaining starters' penalties that this player took.

    Only starters who actually took a penalty count as candidates (plus this player),
    so rows with ``taken == 0`` from the feed do not change the share.
    """
    pool = [r for r in records if r.player_id != usual_id and r.player_id in starters and r.taken > 0]
    ids = {r.player_id for r in pool}
    n = len(ids | {player_id})
    total = sum(r.taken for r in pool)
    own = next((r.taken for r in pool if r.player_id == player_id), 0)
    share = (dec(own) + 1) / (dec(total) + n)
    return min_dec(share, PR_THRESHOLDS.max_inferred_take_share), n


def _next_taker(
    inp: StrategyInput,
    records: list[SetPieceTakerRecord],
    lineup: TeamLineup,
    usual: SetPieceTakerRecord,
) -> tuple[_Next | None, str | None]:
    """Is this player next in line? Returns the finding or one abstain reason."""
    t = PR_THRESHOLDS
    pid = inp.player.id
    starters = set(lineup.starter_ids)
    own = next((r for r in records if r.player_id == pid), None)
    order = _penalty_order(inp)
    if order is not None:
        next_ids = [i for i in order.player_ids if i != usual.player_id and i in starters]
        if not next_ids:
            return None, "Nobody else in the starting lineup is on the penalty taker list."
        if next_ids[0] != pid:
            return None, "Someone else in the starting lineup is ahead of him on the penalty taker list."
        if order.certainty == "CONFIRMED":
            return _Next("CONFIRMED_ORDER", t.confirmed_take_share, order, own, 1), None
        if order.certainty == "UNCERTAIN":
            return None, "The penalty taker list is marked as uncertain."
        share, n = _history_share(records, pid, starters, usual.player_id)
        return _Next("INFERRED_ORDER", share, order, own, n), None
    pool = sorted(
        (r for r in records if r.player_id != usual.player_id and r.player_id in starters and r.taken > 0),
        key=lambda r: r.taken,
        reverse=True,
    )
    if not pool:
        return None, (
            "No one else in the starting lineup has taken a penalty for the team, "
            "so we cannot tell who will take them."
        )
    if len(pool) > 1 and pool[0].taken == pool[1].taken:
        return None, "Two or more players are equally likely to take the penalties."
    if pool[0].player_id != pid:
        return None, f"{pool[0].player_name} is more likely than him to take the penalties."
    share, n = _history_share(records, pid, starters, usual.player_id)
    return _Next("HISTORY", share, None, own, n), None


def _stat_reasons(inp: StrategyInput, lineup: TeamLineup, records: list[SetPieceTakerRecord]) -> list[str]:
    t = PR_THRESHOLDS
    stats_limit = t.max_stats_age_days * 24 * 60
    window_limit = t.max_window_end_age_days * 24 * 60
    reasons: list[str] = []
    if _age_over(lineup.observed_at_utc, inp.now, t.max_lineup_age_minutes):
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    elif _age_over(inp.timestamps.stats_at_utc, inp.now, stats_limit):
        reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if any(
        _age_over(r.observed_at_utc, inp.now, stats_limit)
        or _age_over(r.window_end_utc, inp.now, window_limit)
        for r in records
    ):
        reasons.append("The penalty taker history is out of date.")
    order = _penalty_order(inp)
    if order is not None and _age_over(order.observed_at_utc, inp.now, stats_limit):
        reasons.append(f"The penalty taker list is too old (older than {t.max_stats_age_days} days).")
    return reasons


def _volume_reasons(inp: StrategyInput, volume: TeamSetPieceVolume | None) -> list[str]:
    t = PR_THRESHOLDS
    if volume is None:
        return ["We do not know how often the team wins penalties."]
    reasons: list[str] = []
    if volume.matches < t.min_volume_matches or volume.minutes <= 0:
        reasons.append(
            f"The team penalty count covers too few matches ({volume.matches}, "
            f"we need {t.min_volume_matches})."
        )
    if _age_over(volume.observed_at_utc, inp.now, t.max_stats_age_days * 24 * 60) or _age_over(
        volume.window_end_utc, inp.now, t.max_window_end_age_days * 24 * 60
    ):
        reasons.append("The team penalty count is out of date.")
    return reasons


def _player_reasons(inp: StrategyInput) -> list[str]:
    t = PR_THRESHOLDS
    reasons: list[str] = []
    if inp.expected_minutes.certainty < t.min_minutes_certainty:
        reasons.append("We are too unsure how long he will play.")
    if inp.expected_minutes.minutes < t.min_expected_minutes:
        reasons.append(f"He is expected to play fewer than {t.min_expected_minutes} minutes.")
    total_minutes = sum((h.minutes for h in inp.history.values()), Decimal(0))
    if total_minutes < t.min_history_minutes:
        reasons.append(
            f"Not enough past playing time to judge him ({dec_to_string(total_minutes)} minutes, "
            f"we need {t.min_history_minutes})."
        )
    return reasons


_NO_REFEREE = _Referee(Decimal(1), None, None)


def _referee(inp: StrategyInput) -> _Referee:
    """Shrunk, capped referee effect on the penalty rate. 1 when the referee data is not usable."""
    t = PR_THRESHOLDS
    ref = inp.referee
    if ref is None or ref.league_matches < t.min_referee_league_matches:
        return _NO_REFEREE
    if ref.league_penalties_per_match <= 0:
        return _NO_REFEREE
    # A referee with no past matches in the window says nothing about him: no factor, no evidence.
    if ref.matches <= 0 or ref.penalties_awarded < 0:
        return _NO_REFEREE
    if _age_over(ref.observed_at_utc, inp.now, t.max_stats_age_days * 24 * 60):
        return _NO_REFEREE
    if _age_over(ref.assigned_at_utc, inp.now, t.max_window_end_age_days * 24 * 60):
        return _NO_REFEREE
    league = ref.league_penalties_per_match
    rate = (dec(ref.penalties_awarded) + league * t.referee_prior_matches) / (
        dec(ref.matches) + t.referee_prior_matches
    )
    factor = max_dec(t.referee_factor_min, min_dec(t.referee_factor_max, rate / league))
    return _Referee(factor, ref, rate)


def _model(inp: StrategyInput, volume: TeamSetPieceVolume, own: SetPieceTakerRecord | None) -> _Model:
    t = PR_THRESHOLDS
    team_matches = volume.minutes / 90
    referee = _referee(inp)
    pens90 = (dec(volume.penalties_won) + t.prior_penalties_per90 * t.prior_strength_matches) / (
        team_matches + t.prior_strength_matches
    )
    pens90 = pens90 * referee.factor
    taken = own.taken if own is not None and own.scored is not None else 0
    scored = own.scored if own is not None and own.scored is not None else 0
    conversion = (dec(scored) + t.prior_conversion * t.prior_strength_attempts) / (
        dec(taken) + t.prior_strength_attempts
    )
    histories = list(inp.history.values())
    minutes = sum((h.minutes for h in histories), Decimal(0))
    pen_goals = dec(own.scored) if own is not None and own.scored is not None else Decimal(0)
    # Saved penalties were on target too, so take out his estimated on-target penalties
    # (at least the ones he scored), not only the goals.
    pen_taken = dec(own.taken) if own is not None else Decimal(0)
    pen_sot = max_dec(pen_goals, pen_taken * t.penalty_on_target_rate)
    open_goals = max_dec(Decimal(0), dec(sum(h.goals for h in histories)) - pen_goals)
    open_sot = max_dec(Decimal(0), dec(sum(h.shots_on_target for h in histories)) - pen_sot)
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    ctx = max_dec(t.context_min, min_dec(t.context_max, attack * weakness))
    return _Model(
        pens90=pens90,
        conversion=conversion,
        open_goals90=open_goals / minutes * 90,
        open_sot90=open_sot / minutes * 90,
        ctx=ctx,
        referee=referee,
    )


def _goal_probability(m: _Model, minutes: Decimal, take_share: Decimal, pen_scale: Decimal) -> Decimal:
    exposure = minutes / 90 * m.ctx
    lam = m.open_goals90 * exposure + m.pens90 * pen_scale * exposure * take_share * m.conversion
    return poisson_at_least(lam, 1)


def _build_evidence(
    inp: StrategyInput,
    lineup: TeamLineup,
    usual: _Usual,
    nxt: _Next,
    volume: TeamSetPieceVolume,
    m: _Model,
) -> list[Evidence]:
    p = inp.player
    u = usual.record
    skill_source = f"{PENALTY_RESPONSIBILITY_KEY} v{PENALTY_RESPONSIBILITY_VERSION}"
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"{u.player_name} took {u.taken} penalties for the team over the last "
                f"{u.window_matches} matches, including the most recent one."
            ),
            source=u.source,
            observed_at_utc=u.observed_at_utc,
        )
    ]
    if usual.absence_kind == "LINEUP":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{u.player_name} is not in the official matchday squad.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    else:
        news = usual.availability
        assert news is not None
        word = "injured" if news.status == "INJURED" else "suspended"
        if news.certainty == "CONFIRMED":
            evidence.append(
                Evidence(
                    kind="FACT",
                    text=f"{u.player_name} is reported {word} and will miss the match.",
                    source=news.source,
                    observed_at_utc=news.observed_at_utc,
                )
            )
        else:
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=(
                        f"We think {u.player_name} is {word} and will miss the match. "
                        "This is not confirmed yet."
                    ),
                    source=news.source,
                    observed_at_utc=news.observed_at_utc,
                )
            )
    if lineup.status == "CONFIRMED":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{p.name} is in the official starting lineup.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    else:
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=f"The expected lineup (not official yet) has {p.name} starting.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    if nxt.basis == "CONFIRMED_ORDER":
        assert nxt.order is not None
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"The club's official penalty taker list has {p.name} next in line.",
                source=nxt.order.source,
                observed_at_utc=nxt.order.observed_at_utc,
            )
        )
    elif nxt.basis == "INFERRED_ORDER":
        assert nxt.order is not None
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"A taker list read from past matches has {p.name} next in line. "
                    "The club has not confirmed this."
                ),
                source=nxt.order.source,
                observed_at_utc=nxt.order.observed_at_utc,
            )
        )
    else:
        own = nxt.own_record
        assert own is not None
        evidence.append(
            Evidence(
                kind="STATISTIC",
                text=f"{p.name} took {own.taken} penalties for the team in the same period.",
                source=own.source,
                observed_at_utc=own.observed_at_utc,
            )
        )
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"From the team's penalty history we think {p.name} will take the penalties "
                    "today. This is our reading, not a confirmed fact."
                ),
                source=skill_source,
                observed_at_utc=inp.now,
            )
        )
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=(
                f"The team won {volume.penalties_won} penalties in its last {volume.matches} matches. "
                f"Our estimate: about {dec_to_string(to_places(m.pens90, 2))} penalties per 90 minutes, "
                f"and he would score about {dec_to_string(to_places(m.conversion * 100, 0))} in 100."
            ),
            source=volume.source,
            observed_at_utc=volume.observed_at_utc,
        )
    )
    ref = m.referee.profile
    if ref is not None and m.referee.rate is not None:
        own_rate = dec(ref.penalties_awarded) / dec(ref.matches) if ref.matches > 0 else Decimal(0)
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{ref.name} is the assigned referee.",
                source=ref.source,
                observed_at_utc=ref.assigned_at_utc,
            )
        )
        evidence.append(
            Evidence(
                kind="STATISTIC",
                text=(
                    f"{ref.name} gave {ref.penalties_awarded} penalties in his last {ref.matches} matches "
                    f"(about {dec_to_string(to_places(own_rate, 2))} a match), against a league average of "
                    f"about {dec_to_string(to_places(ref.league_penalties_per_match, 2))} a match over "
                    f"{ref.league_matches} matches."
                ),
                source=ref.source,
                observed_at_utc=ref.observed_at_utc,
            )
        )
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    "Pulled toward the league average because one referee's sample is small, we expect "
                    f"about {dec_to_string(to_places(m.referee.factor * 100, 0))} penalties for every 100 "
                    "a typical referee would give. Our reading, with a cap, not a fact."
                ),
                source=f"{PENALTY_RESPONSIBILITY_KEY} v{PENALTY_RESPONSIBILITY_VERSION}",
                observed_at_utc=inp.now,
            )
        )
    return evidence


def _estimate(
    market: MarketType, line: str | None, selection: Literal["OVER", "YES"], p: Decimal
) -> MarketEstimate:
    return MarketEstimate(market=market, line=line, selection=selection, probability=fmt4(p))


def _abstain(reasons: list[str]) -> StrategyAbstain:
    return StrategyAbstain(kind="ABSTAIN", reasons=reasons)


@core_context
def evaluate_penalty_responsibility(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    reasons: list[str] = []
    now_ms = parse_ms(inp.now)
    if now_ms is not None and any(
        (ms := parse_ms(s)) is not None and ms > now_ms for s in input_observation_times(inp)
    ):
        reasons.append(_LEAKAGE)

    lineup = inp.team.lineup
    if lineup is None or lineup.status == "UNKNOWN":
        return _abstain([*reasons, "There is no team lineup yet, not even an expected one."])
    records = _penalty_records(inp)
    if not any(r.taken > 0 for r in records):
        return _abstain([*reasons, "We have no penalty taker history for the team."])
    usual_record = _usual_taker(records)
    if usual_record is None:
        return _abstain([*reasons, "We cannot tell who the usual penalty taker is."])
    if usual_record.player_id == inp.player.id:
        return _abstain([*reasons, "This player is already the usual penalty taker."])
    usual, why = _usual_absence(inp, lineup, usual_record)
    if usual is None:
        return _abstain([*reasons, why or "The usual penalty taker is not missing."])
    if inp.player.id not in lineup.starter_ids:
        return _abstain([*reasons, "This player is not in the starting lineup."])
    nxt, why = _next_taker(inp, records, lineup, usual_record)
    if nxt is None:
        return _abstain([*reasons, why or "This player is not next in line for penalties."])

    volume = inp.team.set_piece_volume
    reasons += _stat_reasons(inp, lineup, records)
    reasons += _volume_reasons(inp, volume)
    reasons += _player_reasons(inp)
    if nxt.take_share < PR_THRESHOLDS.min_take_share:
        reasons.append("We are too unsure that he will be the one taking the penalties.")
    if reasons or volume is None:
        return _abstain(reasons)

    m = _model(inp, volume, nxt.own_record)
    minutes = inp.expected_minutes.minutes
    exposure = minutes / 90 * m.ctx
    lambda_pens = m.pens90 * exposure * nxt.take_share
    lambda_pen_goals = lambda_pens * m.conversion
    lambda_open_goals = m.open_goals90 * exposure
    lambda_goals = lambda_open_goals + lambda_pen_goals
    lambda_sot = m.open_sot90 * exposure + lambda_pens * PR_THRESHOLDS.penalty_on_target_rate

    p_goal = poisson_at_least(lambda_goals, 1)
    p_open = poisson_at_least(lambda_open_goals, 1)
    estimates = [
        _estimate("ANYTIME_GOALSCORER", None, "YES", p_goal),
        *(
            _estimate(
                "PLAYER_SHOTS_ON_TARGET",
                line,
                "OVER",
                poisson_at_least(lambda_sot, over_line_threshold(line)),
            )
            for line in _SOT_LINES
        ),
    ]

    # Sensitivity: nudge minutes by 15%, take share and penalty rate by 20%, see how P(goal) moves.
    low = _goal_probability(m, minutes * Decimal("0.85"), nxt.take_share * Decimal("0.8"), Decimal("0.8"))
    high = _goal_probability(
        m,
        min(Decimal(90), minutes * Decimal("1.15")),
        min_dec(Decimal(1), nxt.take_share * Decimal("1.2")),
        Decimal("1.2"),
    )
    sensitivity = (high - low) / (p_goal * 2) if p_goal > 0 else Decimal(1)

    total_minutes = sum((h.minutes for h in inp.history.values()), Decimal(0))
    total_apps = sum(h.appearances for h in inp.history.values())
    features = [
        StrategyFeature(key="setpiece.penalty_taker_change", value=True),
        StrategyFeature(key="setpiece.penalty_take_share", value=fmt4(nxt.take_share)),
        StrategyFeature(key="setpiece.usual_penalty_taker", value=usual_record.player_id),
        StrategyFeature(key="setpiece.usual_penalty_taker_absence", value=usual.absence_kind),
        StrategyFeature(key="setpiece.penalty_order_basis", value=nxt.basis),
        StrategyFeature(key="setpiece.penalty_candidates", value=nxt.candidates),
        StrategyFeature(key="lineup.status", value=lineup.status),
        StrategyFeature(key="history.total_minutes", value=total_minutes),
        StrategyFeature(key="history.total_appearances", value=total_apps),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="context.multiplier", value=fmt4(m.ctx)),
        StrategyFeature(key="team.penalties_per90", value=fmt4(m.pens90)),
        StrategyFeature(key="model.penalty_conversion", value=fmt4(m.conversion)),
        StrategyFeature(key="model.open_play_goals_per90", value=fmt4(m.open_goals90)),
        StrategyFeature(key="model.lambda_penalties_taken", value=fmt4(lambda_pens)),
        StrategyFeature(key="model.lambda_penalty_goals", value=fmt4(lambda_pen_goals)),
        StrategyFeature(key="model.penalty_goal_uplift", value=fmt4(p_goal - p_open)),
        StrategyFeature(key="model.penalty_assumption_sensitivity", value=fmt4(sensitivity)),
        StrategyFeature(key="referee.used", value=m.referee.profile is not None),
        StrategyFeature(key="referee.penalty_factor", value=fmt4(m.referee.factor)),
        *(
            [
                StrategyFeature(key="referee.id", value=m.referee.profile.referee_id),
                StrategyFeature(key="referee.matches", value=m.referee.profile.matches),
                StrategyFeature(key="referee.penalties_per_match", value=fmt4(m.referee.rate)),
                StrategyFeature(
                    key="referee.league_penalties_per_match",
                    value=fmt4(m.referee.profile.league_penalties_per_match),
                ),
            ]
            if m.referee.profile is not None and m.referee.rate is not None
            else []
        ),
    ]

    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=PENALTY_RESPONSIBILITY_KEY,
                headline=(
                    f"{usual_record.player_name} usually takes the penalties but is missing, "
                    f"so {inp.player.name} is likely to take them."
                ),
            )
        ],
        evidence=_build_evidence(inp, lineup, usual, nxt, volume, m),
        features=features,
        estimates=estimates,
    )


PENALTY_RESPONSIBILITY = StrategySkill(
    key=PENALTY_RESPONSIBILITY_KEY,
    version=PENALTY_RESPONSIBILITY_VERSION,
    name="Penalty responsibility",
    description=(
        "Detects that the team's most recent penalty taker is missing from the lineup and that "
        "this starter is next in line (official taker list, inferred list or taker history). "
        "Adds P(penalty awarded) x P(he takes it) x P(he scores) to his open-play goal rate "
        "with a Poisson baseline, for anytime goalscorer and shots on target. Since v1.1.0 the "
        "team's penalty rate is scaled by the assigned referee's shrunk penalty rate against the "
        "league average, capped at 0.8 to 1.25."
    ),
    plain_description=(
        "The player who usually takes the penalties is missing, so someone else will take them. "
        "If that is this player, he has a better chance to score than usual."
    ),
    relevant_markets=("ANYTIME_GOALSCORER", "PLAYER_SHOTS_ON_TARGET"),
    evaluate=evaluate_penalty_responsibility,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
