"""Strategy skill: set-piece-responsibility, v1.0.0.

Plain idea: the player who usually takes the team's corners or free kicks is
not in the starting lineup, and this player is the likely stand-in. Taking set
pieces gives him extra chances to assist (corners and free kicks) and to shoot
(direct free kicks). We estimate those chances and let the value check decide.

A new set-piece duty alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    usual taker  = the player with the most takes of that kind in the window (at least 50%)
    takeShare    = 0.85 when a CONFIRMED club order names him next, else read from history
    takes        = setPiecesPer90 * expectedMinutes / 90 * takeShare
    assistPerTake = v * ownAssistsPerTake + (1 - v) * prior,  v = ownTakes / (ownTakes + 100)
    lambdaAssists = openPlayAssistsPer90 * expectedMinutes / 90 + sum(takes * assistPerTake)
    P(assist)    = 1 - e^(-lambdaAssists)

Direct free kicks add shots: ``takesFreeKick * 0.30`` shots, of which 35% on target.

The priors are illustrative starting values, NOT fitted on licensed data yet.
They must be re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, min_dec, to_places
from ..schemas import Evidence, MarketType
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold, poisson_at_least
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    RoleHistory,
    SetPieceTakerOrder,
    SetPieceTakerRecord,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    TeamLineup,
    input_observation_times,
)

SET_PIECE_RESPONSIBILITY_KEY = "set-piece-responsibility"
SET_PIECE_RESPONSIBILITY_VERSION = "1.0.0"

#: The set-piece kinds this skill reads. Penalties belong to penalty-responsibility.
SetPieceDuty = Literal["CORNER", "FREE_KICK"]
_DUTIES: tuple[SetPieceDuty, ...] = ("CORNER", "FREE_KICK")

#: How the stand-in was identified.
#: CONFIRMED_ORDER: the club named him first after the absent usual taker.
#: CONFIRMED_ORDER_NEXT_STARTER: he is the first starter in a confirmed order, but the club
#: ranked other players (not starting) above him. That reading is ours, so it is an inference.
TakerAssignment = Literal["CONFIRMED_ORDER", "CONFIRMED_ORDER_NEXT_STARTER", "INFERRED_ORDER", "HISTORY"]

_SINGULAR: MappingProxyType[SetPieceDuty, str] = MappingProxyType(
    {"CORNER": "corner", "FREE_KICK": "free-kick"}
)
_PLURAL: MappingProxyType[SetPieceDuty, str] = MappingProxyType(
    {"CORNER": "corners", "FREE_KICK": "free kicks"}
)
#: Stable feature key fragment per kind.
_FEATURE: MappingProxyType[SetPieceDuty, str] = MappingProxyType(
    {"CORNER": "corner", "FREE_KICK": "freekick"}
)


class _Thresholds(NamedTuple):
    #: Lineup information older than this is stale.
    max_lineup_age_minutes: int
    #: Player statistics older than this are stale.
    max_stats_age_days: int
    #: Set-piece taker records, taker orders and team totals older than this are stale.
    max_set_piece_data_age_days: int
    #: The taker window must end no longer ago than this (it must cover recent matches).
    max_window_end_age_days: int
    #: Fewest team matches the taker window may cover.
    min_window_matches: int
    #: Fewest team set pieces of one kind in the window.
    min_team_takes: int
    #: The usual taker must have taken at least this share of the team's set pieces of that kind.
    min_usual_taker_share: Decimal
    #: Two stand-in candidates count as "shared" when the second has at least this share of the
    #: first one's takes.
    shared_candidate_ratio: Decimal
    #: Share of set pieces he takes when the club confirmed him as first choice.
    confirmed_take_share: Decimal
    #: Lowest share when an inferred order names him first.
    inferred_order_min_take_share: Decimal
    #: Highest share we assume without an official statement.
    max_inferred_take_share: Decimal
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Total career minutes in the history needed to trust open-play rates.
    min_history_minutes: int
    #: Takes at which the player's own assist rate and the prior get equal weight.
    assist_prior_strength_takes: int
    #: Share of free kicks taken that are direct shots.
    free_kick_direct_shot_share: Decimal
    #: Share of direct free-kick shots that hit the target.
    free_kick_on_target_share: Decimal


SPR_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_stats_age_days=14,
    max_set_piece_data_age_days=14,
    max_window_end_age_days=30,
    min_window_matches=5,
    min_team_takes=10,
    min_usual_taker_share=Decimal("0.5"),
    shared_candidate_ratio=Decimal("0.75"),
    confirmed_take_share=Decimal("0.85"),
    inferred_order_min_take_share=Decimal("0.6"),
    max_inferred_take_share=Decimal("0.8"),
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_history_minutes=450,
    assist_prior_strength_takes=100,
    free_kick_direct_shot_share=Decimal("0.3"),
    free_kick_on_target_share=Decimal("0.35"),
)

#: Assists per set piece taken (illustrative, to be re-fitted on licensed data).
SET_PIECE_ASSIST_PRIORS: MappingProxyType[SetPieceDuty, Decimal] = MappingProxyType(
    {"CORNER": Decimal("0.025"), "FREE_KICK": Decimal("0.02")}
)

_SHOT_LINES = ("0.5", "1.5")
_SOT_LINES = ("0.5",)


class _DutyChange(NamedTuple):
    """One set-piece kind where this player takes over from an absent usual taker."""

    kind: SetPieceDuty
    usual: SetPieceTakerRecord
    team_taken: int
    window_matches: int
    window_matches_max: int
    assignment: TakerAssignment
    order: SetPieceTakerOrder | None
    own: SetPieceTakerRecord | None
    take_share: Decimal
    previous_share: Decimal
    per90: Decimal
    per90_from_volume: bool


class _OpenPlay(NamedTuple):
    assists: Decimal
    shots: Decimal
    shots_on_target: Decimal


class _Model(NamedTuple):
    lambda_assists: Decimal
    lambda_setpiece_assists: Decimal
    lambda_shots: Decimal
    lambda_sot: Decimal
    takes: dict[SetPieceDuty, Decimal]
    assist_per_take: dict[SetPieceDuty, Decimal]


def _age_days_over(stamp: str, now: str, days: int) -> bool:
    age = minutes_between(stamp, now)
    return age is None or age > days * 24 * 60


def _sum_history(inp: StrategyInput) -> RoleHistory:
    histories = list(inp.history.values())
    return RoleHistory(
        appearances=sum(h.appearances for h in histories),
        minutes=sum((h.minutes for h in histories), Decimal(0)),
        shots=sum(h.shots for h in histories),
        shots_on_target=sum(h.shots_on_target for h in histories),
        goals=sum(h.goals for h in histories),
        assists=sum(h.assists for h in histories),
    )


def _latest_order(inp: StrategyInput, kind: SetPieceDuty) -> SetPieceTakerOrder | None:
    latest: SetPieceTakerOrder | None = None
    latest_ms = -1
    for order in inp.team.set_piece_orders:
        if order.kind != kind:
            continue
        ms = parse_ms(order.observed_at_utc) or 0
        if ms > latest_ms:
            latest, latest_ms = order, ms
    return latest


def _per90(
    inp: StrategyInput, kind: SetPieceDuty, records: list[SetPieceTakerRecord]
) -> tuple[Decimal, bool]:
    """Team set pieces of this kind per 90 minutes: from team totals when given, else from takes."""
    vol = inp.team.set_piece_volume
    if vol is not None and vol.minutes > 0:
        won = vol.corners_won if kind == "CORNER" else vol.free_kicks_won
        return dec(won) / vol.minutes * 90, True
    # One team match is about 90 minutes. Each record is a rate over its own window, so records
    # with different window lengths are added as rates, never as raw counts over one window.
    return sum((dec(r.taken) / dec(r.window_matches) for r in records), Decimal(0)), False


def _duty_change(inp: StrategyInput, kind: SetPieceDuty, lineup: TeamLineup) -> _DutyChange | str:
    """The duty change for one kind, or the reason why there is none."""
    t = SPR_THRESHOLDS
    one, many = _SINGULAR[kind], _PLURAL[kind]
    records = [r for r in inp.team.set_piece_takers if r.kind == kind]
    if not records:
        return f"We have no {one} taker data for this team."
    if any(_age_days_over(r.observed_at_utc, inp.now, t.max_set_piece_data_age_days) for r in records):
        return f"The {one} taker data is too old (older than {t.max_set_piece_data_age_days} days)."
    if any(_age_days_over(r.window_end_utc, inp.now, t.max_window_end_age_days) for r in records):
        return (
            f"The {one} taker data does not cover recent matches "
            f"(it ends more than {t.max_window_end_age_days} days ago)."
        )
    window_matches = min(r.window_matches for r in records)
    if window_matches < t.min_window_matches:
        return f"The {one} taker data covers only {window_matches} matches, we need {t.min_window_matches}."
    team_taken = sum(r.taken for r in records)
    if team_taken < t.min_team_takes:
        return f"Too few {many} in the data ({team_taken}, we need {t.min_team_takes})."

    ranked = sorted(records, key=lambda r: (-r.taken, r.player_id))
    usual = ranked[0]
    usual_share = dec(usual.taken) / dec(team_taken)
    if usual_share < t.min_usual_taker_share:
        return f"No single player has taken most of the team's {many}, so there is no clear usual taker."
    player_id = inp.player.id
    if usual.player_id == player_id:
        return f"He is already the usual {one} taker, so nothing changes."
    starters = set(lineup.starter_ids)
    if usual.player_id in starters:
        return f"{usual.player_name}, who usually takes the {many}, is in the starting lineup."

    assignment: TakerAssignment | None = None
    order = _latest_order(inp, kind)
    if order is not None:
        if _age_days_over(order.observed_at_utc, inp.now, t.max_set_piece_data_age_days):
            return f"The {one} taker order is too old (older than {t.max_set_piece_data_age_days} days)."
        if order.certainty != "UNCERTAIN":
            others = [p for p in order.player_ids if p != usual.player_id]
            first = next((p for p in others if p in starters), None)
            if first is not None and first != player_id:
                return f"The {one} taker order names someone else as the next choice."
            if first == player_id:
                if order.certainty != "CONFIRMED":
                    assignment = "INFERRED_ORDER"
                elif others[0] == player_id:
                    assignment = "CONFIRMED_ORDER"
                else:
                    # The club named someone else (not starting) ahead of him.
                    assignment = "CONFIRMED_ORDER_NEXT_STARTER"
        if assignment is None:
            order = None
    if assignment is None:
        candidates = [
            r for r in ranked if r.player_id in starters and r.player_id != usual.player_id and r.taken > 0
        ]
        if not candidates:
            return (
                f"Nobody in the starting lineup has taken the team's {many} before, "
                "so the stand-in is unclear."
            )
        top = candidates[0]
        if top.player_id != player_id:
            return f"{top.player_name} is the more likely stand-in for the {many}."
        if len(candidates) > 1 and dec(candidates[1].taken) >= dec(top.taken) * t.shared_candidate_ratio:
            return (
                f"The {many} are likely to be shared between several players, so no single stand-in is clear."
            )
        assignment = "HISTORY"

    own = next((r for r in records if r.player_id == player_id), None)
    own_taken = own.taken if own is not None else 0
    remaining = sum(r.taken for r in records if r.player_id in starters and r.player_id != usual.player_id)
    history_share = dec(own_taken) / dec(remaining) if remaining > 0 else Decimal(0)
    if assignment == "CONFIRMED_ORDER":
        take_share = t.confirmed_take_share
    elif assignment in ("INFERRED_ORDER", "CONFIRMED_ORDER_NEXT_STARTER"):
        take_share = min_dec(t.max_inferred_take_share, max(t.inferred_order_min_take_share, history_share))
    else:
        take_share = min_dec(t.max_inferred_take_share, history_share)
    # Always below take_share: the usual taker (at least half the takes) is out of the count.
    previous_share = dec(own_taken) / dec(team_taken)
    per90, from_volume = _per90(inp, kind, records)
    return _DutyChange(
        kind=kind,
        usual=usual,
        team_taken=team_taken,
        window_matches=window_matches,
        window_matches_max=max(r.window_matches for r in records),
        assignment=assignment,
        order=order,
        own=own,
        take_share=take_share,
        previous_share=previous_share,
        per90=per90,
        per90_from_volume=from_volume,
    )


def _general_reasons(inp: StrategyInput, total: RoleHistory) -> list[str]:
    t = SPR_THRESHOLDS
    reasons: list[str] = []
    now_ms = parse_ms(inp.now)
    if now_ms is not None:
        for stamp in input_observation_times(inp):
            stamp_ms = parse_ms(stamp)
            if stamp_ms is not None and stamp_ms > now_ms:
                reasons.append(
                    "Some data is dated after the decision time. We never use information from the future."
                )
                break
    lineup = inp.team.lineup
    if lineup is None:
        reasons.append("There is no team lineup yet, so we cannot tell who is missing.")
    else:
        if lineup.status == "UNKNOWN":
            reasons.append("There is no lineup yet, not even an expected one.")
        age = minutes_between(lineup.observed_at_utc, inp.now)
        if age is None or age > t.max_lineup_age_minutes:
            reasons.append(
                f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes)."
            )
        if inp.player.id not in lineup.starter_ids:
            reasons.append(f"{inp.player.name} is not in the starting lineup.")
        if inp.match_role.certainty == "UNCERTAIN" and lineup.status != "CONFIRMED":
            reasons.append("We are unsure about his role and the lineup is not official yet.")
    if not any(r.kind in _DUTIES for r in inp.team.set_piece_takers):
        reasons.append("We have no corner or free-kick taker data for this team.")
    vol = inp.team.set_piece_volume
    if vol is not None:
        if _age_days_over(vol.observed_at_utc, inp.now, t.max_set_piece_data_age_days):
            reasons.append(
                f"The team set-piece totals are too old (older than {t.max_set_piece_data_age_days} days)."
            )
        if _age_days_over(vol.window_end_utc, inp.now, t.max_window_end_age_days):
            reasons.append(
                "The team set-piece totals do not cover recent matches "
                f"(they end more than {t.max_window_end_age_days} days ago)."
            )
        if vol.matches < t.min_window_matches or vol.minutes <= 0:
            reasons.append(f"The team set-piece totals cover fewer than {t.min_window_matches} matches.")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    elif _age_days_over(inp.timestamps.stats_at_utc, inp.now, t.max_stats_age_days):
        reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if inp.expected_minutes.certainty < t.min_minutes_certainty:
        reasons.append("We are too unsure how long he will play.")
    if inp.expected_minutes.minutes < t.min_expected_minutes:
        reasons.append(f"He is expected to play fewer than {t.min_expected_minutes} minutes.")
    if total.minutes < t.min_history_minutes:
        reasons.append(
            f"Not enough past playing time to judge him ({dec_to_string(total.minutes)} minutes, "
            f"we need {t.min_history_minutes})."
        )
    return reasons


def _open_play(total: RoleHistory, changes: dict[SetPieceDuty, _DutyChange]) -> _OpenPlay:
    """Open-play rates per 90: past set-piece output for the changed duties is taken out first."""
    t = SPR_THRESHOLDS
    m = total.minutes
    past_sp_assists = sum((c.own.assists or 0) for c in changes.values() if c.own is not None)
    fk = changes.get("FREE_KICK")
    past_fk_shots = (
        dec(fk.own.taken) * t.free_kick_direct_shot_share
        if fk is not None and fk.own is not None
        else Decimal(0)
    )
    past_fk_sot = past_fk_shots * t.free_kick_on_target_share
    assists = max(Decimal(0), dec(total.assists) - dec(past_sp_assists)) / m * 90
    shots = max(Decimal(0), dec(total.shots) - past_fk_shots) / m * 90
    sot = min_dec(max(Decimal(0), dec(total.shots_on_target) - past_fk_sot) / m * 90, shots)
    return _OpenPlay(assists, shots, sot)


def _assist_per_take(change: _DutyChange, scale: Decimal) -> Decimal:
    t = SPR_THRESHOLDS
    prior = SET_PIECE_ASSIST_PRIORS[change.kind] * scale
    own = change.own
    if own is None or own.assists is None or own.taken <= 0:
        return prior
    taken = dec(own.taken)
    v = taken / (taken + t.assist_prior_strength_takes)
    return v * (dec(own.assists) / taken) + (1 - v) * prior


def _model(
    changes: dict[SetPieceDuty, _DutyChange],
    open_play: _OpenPlay,
    minutes: Decimal,
    *,
    share_scale: Decimal = Decimal(1),
    prior_scale: Decimal = Decimal(1),
    use_previous_share: bool = False,
) -> _Model:
    t = SPR_THRESHOLDS
    exposure = minutes / 90
    takes: dict[SetPieceDuty, Decimal] = {}
    per_take: dict[SetPieceDuty, Decimal] = {}
    for kind, c in changes.items():
        share = c.previous_share if use_previous_share else min_dec(Decimal(1), c.take_share * share_scale)
        takes[kind] = c.per90 * exposure * share
        per_take[kind] = _assist_per_take(c, prior_scale)
    lambda_sp = sum((takes[k] * per_take[k] for k in changes), Decimal(0))
    fk_shots = takes.get("FREE_KICK", Decimal(0)) * t.free_kick_direct_shot_share
    return _Model(
        lambda_assists=open_play.assists * exposure + lambda_sp,
        lambda_setpiece_assists=lambda_sp,
        lambda_shots=open_play.shots * exposure + fk_shots,
        lambda_sot=open_play.shots_on_target * exposure + fk_shots * t.free_kick_on_target_share,
        takes=takes,
        assist_per_take=per_take,
    )


def _in_100(p: Decimal) -> str:
    return dec_to_string(to_places(p * 100, 0))


def _absence_evidence(inp: StrategyInput, lineup: TeamLineup, usual: SetPieceTakerRecord) -> list[Evidence]:
    """Lineup absence and injury or suspension news for one absent usual taker."""
    evidence: list[Evidence] = []
    if lineup.status == "CONFIRMED":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{usual.player_name} is not in the official starting lineup.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    else:
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=f"The expected lineup (not official yet) leaves out {usual.player_name}.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    news = next((a for a in inp.team.availability if a.player_id == usual.player_id), None)
    if news is not None and news.status in ("INJURED", "SUSPENDED"):
        word = news.status.lower()
        evidence.append(
            Evidence(
                kind="FACT" if news.certainty == "CONFIRMED" else "INFERENCE",
                text=(
                    f"{usual.player_name} is {word}."
                    if news.certainty == "CONFIRMED"
                    else f"Reports suggest {usual.player_name} is {word}. This is not confirmed."
                ),
                source=news.source,
                observed_at_utc=news.observed_at_utc,
            )
        )
    return evidence


def _build_evidence(
    inp: StrategyInput,
    lineup: TeamLineup,
    changes: dict[SetPieceDuty, _DutyChange],
    model: _Model,
    p_assist: Decimal,
    p_assist_before: Decimal,
) -> list[Evidence]:
    name = inp.player.name
    skill_source = f"{SET_PIECE_RESPONSIBILITY_KEY} v{SET_PIECE_RESPONSIBILITY_VERSION}"
    official = lineup.status == "CONFIRMED"
    evidence: list[Evidence] = []
    #: Absent usual takers already described (one player can be the usual taker for both kinds).
    described: set[str] = set()
    if official:
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{name} is in the official starting lineup.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    else:
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=f"The expected lineup (not official yet) has {name} starting.",
                source=lineup.source,
                observed_at_utc=lineup.observed_at_utc,
            )
        )
    for kind, c in changes.items():
        many = _PLURAL[kind]
        usual = c.usual
        window = (
            f"{c.window_matches}"
            if c.window_matches == c.window_matches_max
            else f"{c.window_matches} to {c.window_matches_max}"
        )
        evidence.append(
            Evidence(
                kind="STATISTIC",
                text=(
                    f"{usual.player_name} took {usual.taken} of the team's {c.team_taken} {many} "
                    f"in the last {window} matches."
                ),
                source=usual.source,
                observed_at_utc=usual.observed_at_utc,
            )
        )
        if usual.player_id not in described:
            evidence += _absence_evidence(inp, lineup, usual)
            described.add(usual.player_id)
        if c.assignment == "CONFIRMED_ORDER" and c.order is not None:
            evidence.append(
                Evidence(
                    kind="FACT",
                    text=f"The club has named {name} as the next choice for {many}.",
                    source=c.order.source,
                    observed_at_utc=c.order.observed_at_utc,
                )
            )
        elif c.assignment == "CONFIRMED_ORDER_NEXT_STARTER" and c.order is not None:
            evidence.append(
                Evidence(
                    kind="FACT",
                    text=(
                        f"The club's {_SINGULAR[kind]} order ranks other players ahead of {name}, "
                        "and none of them is in this starting lineup."
                    ),
                    source=c.order.source,
                    observed_at_utc=c.order.observed_at_utc,
                )
            )
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=(
                        f"So we think {name}, the next starter in the club's order, will take the "
                        f"{many}. The club did not name him as the next choice."
                    ),
                    source=skill_source,
                    observed_at_utc=inp.now,
                )
            )
        elif c.assignment == "INFERRED_ORDER" and c.order is not None:
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=(
                        f"We think {name} is next in line for {many}. This is read from past "
                        "matches, not announced by the club."
                    ),
                    source=c.order.source,
                    observed_at_utc=c.order.observed_at_utc,
                )
            )
        else:
            own_taken = c.own.taken if c.own is not None else 0
            observed = c.own.observed_at_utc if c.own is not None else usual.observed_at_utc
            evidence.append(
                Evidence(
                    kind="STATISTIC",
                    text=(
                        f"{name} took {own_taken} of the team's {many} in the same matches, "
                        "more than anyone else in this starting lineup."
                    ),
                    source=c.own.source if c.own is not None else usual.source,
                    observed_at_utc=observed,
                )
            )
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=(
                        f"So we think {name} will take most of the {many} in this match. "
                        "This is our reading, not a confirmed fact."
                    ),
                    source=skill_source,
                    observed_at_utc=inp.now,
                )
            )
    takes_text = " and ".join(
        f"about {dec_to_string(to_places(model.takes[k], 1))} {_PLURAL[k]}" for k in changes
    )
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=(
                f"Our estimate: he takes {takes_text} in this match. His chance of an assist is "
                f"about {_in_100(p_assist)} in 100, compared with about {_in_100(p_assist_before)} "
                "in 100 without the extra set pieces. This is an estimate, not a guarantee."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    return evidence


def _estimate(
    market: MarketType, line: str | None, selection: Literal["OVER", "YES"], p: Decimal
) -> MarketEstimate:
    return MarketEstimate(market=market, line=line, selection=selection, probability=fmt4(p))


def set_piece_changes(inp: StrategyInput) -> tuple[dict[SetPieceDuty, _DutyChange], list[str]]:
    """Duty changes per kind for this player, plus the reasons for kinds that did not change."""
    lineup = inp.team.lineup
    if lineup is None:
        return {}, ["There is no team lineup yet, so we cannot tell who is missing."]
    changes: dict[SetPieceDuty, _DutyChange] = {}
    reasons: list[str] = []
    for kind in _DUTIES:
        result = _duty_change(inp, kind, lineup)
        if isinstance(result, str):
            reasons.append(result)
        else:
            changes[kind] = result
    return changes, reasons


def set_piece_responsibility_triggers(inp: StrategyInput) -> bool:
    """True when the usual corner or free-kick taker is absent and this player is the stand-in."""
    return bool(set_piece_changes(inp)[0])


@core_context
def evaluate_set_piece_responsibility(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    total = _sum_history(inp)
    reasons = _general_reasons(inp, total)
    lineup = inp.team.lineup
    if lineup is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)
    changes, kind_reasons = set_piece_changes(inp)
    if not changes:
        reasons += [r for r in kind_reasons if r not in reasons]
    if reasons:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    minutes = inp.expected_minutes.minutes
    open_play = _open_play(total, changes)
    model = _model(changes, open_play, minutes)
    before = _model(changes, open_play, minutes, use_previous_share=True)
    p_assist = poisson_at_least(model.lambda_assists, 1)
    p_assist_before = poisson_at_least(before.lambda_assists, 1)

    estimates: list[MarketEstimate] = [_estimate("PLAYER_ASSIST", None, "YES", p_assist)]
    if "FREE_KICK" in changes:
        estimates += [
            _estimate(
                "PLAYER_SHOTS", line, "OVER", poisson_at_least(model.lambda_shots, over_line_threshold(line))
            )
            for line in _SHOT_LINES
        ]
        estimates += [
            _estimate(
                "PLAYER_SHOTS_ON_TARGET",
                line,
                "OVER",
                poisson_at_least(model.lambda_sot, over_line_threshold(line)),
            )
            for line in _SOT_LINES
        ]

    # Sensitivity: nudge take share and priors by 20% and minutes by 15% both ways.
    low = _model(
        changes, open_play, minutes * Decimal("0.85"), share_scale=Decimal("0.8"), prior_scale=Decimal("0.8")
    )
    high = _model(
        changes,
        open_play,
        min(Decimal(90), minutes * Decimal("1.15")),
        share_scale=Decimal("1.2"),
        prior_scale=Decimal("1.2"),
    )
    p_low = poisson_at_least(low.lambda_assists, 1)
    p_high = poisson_at_least(high.lambda_assists, 1)
    sensitivity = (p_high - p_low) / (p_assist * 2) if p_assist > 0 else Decimal(1)

    features: list[StrategyFeature] = []
    for kind in _DUTIES:
        c = changes.get(kind)
        f = _FEATURE[kind]
        features += [
            StrategyFeature(key=f"setpiece.{f}_taker_change", value=c is not None),
            StrategyFeature(key=f"setpiece.{f}_assignment", value=c.assignment if c is not None else "NONE"),
            StrategyFeature(key=f"setpiece.{f}_take_share", value=fmt4(c.take_share if c else Decimal(0))),
            StrategyFeature(
                key=f"setpiece.{f}_previous_share", value=fmt4(c.previous_share if c else Decimal(0))
            ),
            StrategyFeature(key=f"setpiece.{f}s_per90", value=fmt4(c.per90 if c else Decimal(0))),
            StrategyFeature(key=f"model.{f}_takes", value=fmt4(model.takes.get(kind, Decimal(0)))),
            StrategyFeature(
                key=f"model.{f}_assist_per_take", value=fmt4(model.assist_per_take.get(kind, Decimal(0)))
            ),
        ]
    features += [
        StrategyFeature(key="lineup.status", value=lineup.status),
        StrategyFeature(key="history.total_minutes", value=total.minutes),
        StrategyFeature(key="history.total_appearances", value=total.appearances),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="model.open_play_assists_per90", value=fmt4(open_play.assists)),
        StrategyFeature(key="model.open_play_shots_per90", value=fmt4(open_play.shots)),
        StrategyFeature(key="model.lambda_setpiece_assists", value=fmt4(model.lambda_setpiece_assists)),
        StrategyFeature(key="model.lambda_assists", value=fmt4(model.lambda_assists)),
        StrategyFeature(key="model.lambda_shots", value=fmt4(model.lambda_shots)),
        StrategyFeature(key="model.assist_probability_before", value=fmt4(p_assist_before)),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    duties = " and ".join(_PLURAL[k] for k in changes)
    absent_names = list(dict.fromkeys(c.usual.player_name for c in changes.values()))
    absent = " and ".join(absent_names)
    verb = "is" if len(absent_names) == 1 else "are"
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=SET_PIECE_RESPONSIBILITY_KEY,
                headline=(
                    f"{inp.player.name} is likely to take the {duties} while {absent} {verb} not starting."
                ),
            )
        ],
        evidence=_build_evidence(inp, lineup, changes, model, p_assist, p_assist_before),
        features=features,
        estimates=estimates,
    )


SET_PIECE_RESPONSIBILITY = StrategySkill(
    key=SET_PIECE_RESPONSIBILITY_KEY,
    version=SET_PIECE_RESPONSIBILITY_VERSION,
    name="Set-piece responsibility",
    description=(
        "Detects that the team's usual corner or free-kick taker is not starting and this player "
        "is the stand-in (club order or taker history). Adds his expected set pieces to open-play "
        "rates and estimates assist, shots and shots on target probabilities with a Poisson baseline."
    ),
    plain_description=("Someone new takes the corners and free kicks, so he may get more assists and shots."),
    relevant_markets=("PLAYER_ASSIST", "PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET"),
    evaluate=evaluate_set_piece_responsibility,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
