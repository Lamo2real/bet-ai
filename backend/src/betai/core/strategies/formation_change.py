"""Strategy skill: formation-change, v1.0.2.

Plain idea: the team switches shape for this match (for example from 4-3-3 to
3-5-2). That changes the job of several players at once: a full-back may become
a wing-back, a striker may get a partner. Bookmakers may still price each player
for his old job. We estimate how this player's numbers move in his new slot and
let the value check decide.

A shape change alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    usual   = most common formation in the team's last 5 matches (ties: most recent)
    slot    = SLOT_OF(formation, position)            (our reading, INFERENCE)
    ratio   = clamp(load[newSlot] / load[usualSlot], 0.5, 2.0)   per market
    rate90  = playerRate90 * ratio
    lambda  = rate90 * expectedMinutes / 90 * context (context for shots and assists only)
    P(X >= k) from a Poisson distribution with mean lambda.

Only markets whose rate moves by at least 10% get an estimate. The slot loads are
illustrative starting values, NOT fitted on licensed data yet. They must be
re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType, Position
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold, poisson_at_least
from .positions import POSITION_NAMES
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    FormationObservation,
    FormationRecord,
    MarketEstimate,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

FORMATION_CHANGE_KEY = "formation-change"
FORMATION_CHANGE_VERSION = "1.0.2"


class _Thresholds(NamedTuple):
    #: Lineup or role information older than this is stale.
    max_lineup_age_minutes: int
    #: The shape for this match is lineup news too: older than this is stale.
    max_formation_age_minutes: int
    #: Player statistics older than this are stale.
    max_stats_age_days: int
    #: Past matches with a known shape needed before we call anything "usual".
    min_formation_history: int
    #: The usual shape is the most common one in this many latest matches.
    usual_window: int
    #: At most this many latest matches are read from the history.
    max_formation_history: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Career minutes (all roles) needed before a player rate means anything.
    min_history_minutes: int
    #: Minutes with pass or tackle counts needed before those markets get an estimate.
    min_stat_minutes: int
    #: A market counts as affected when its rate moves by at least this share.
    min_rate_change: Decimal
    #: Limits for the slot ratio, so one odd table entry cannot explode a rate.
    ratio_min: Decimal
    ratio_max: Decimal
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal
    #: No estimate is ever more certain than this (the model is not that sure of anything).
    max_estimate_probability: Decimal
    #: Over/under lines whose estimate falls outside this band are left out: they are
    #: near-certain lines where a small model error decides everything.
    line_band_min: Decimal
    line_band_max: Decimal


FC_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_formation_age_minutes=120,
    max_stats_age_days=14,
    min_formation_history=5,
    usual_window=5,
    max_formation_history=10,
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_history_minutes=450,
    min_stat_minutes=450,
    min_rate_change=Decimal("0.10"),
    ratio_min=Decimal("0.5"),
    ratio_max=Decimal("2.0"),
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
    max_estimate_probability=Decimal("0.95"),
    line_band_min=Decimal("0.05"),
    line_band_max=Decimal("0.95"),
)


class SlotLoad(NamedTuple):
    """Relative workload of a slot per market. Only ratios between slots are used."""

    shots: Decimal
    passes: Decimal
    tackles: Decimal
    assists: Decimal


def _load(shots: str, passes: str, tackles: str, assists: str) -> SlotLoad:
    return SlotLoad(Decimal(shots), Decimal(passes), Decimal(tackles), Decimal(assists))


#: Relative loads per slot (illustrative, to be re-fitted on licensed data).
SLOT_LOADS: MappingProxyType[str, SlotLoad] = MappingProxyType(
    {
        "CENTRE_BACK_PAIR": _load("1.0", "1.0", "1.0", "1.0"),
        "CENTRE_BACK_TRIO": _load("0.9", "1.15", "0.9", "1.1"),
        "FULL_BACK": _load("1.0", "1.0", "1.0", "1.0"),
        "WING_BACK": _load("1.4", "1.1", "0.85", "1.4"),
        "WING_BACK_DEEP": _load("1.1", "0.95", "1.1", "1.15"),
        "SINGLE_PIVOT": _load("0.8", "1.2", "1.25", "0.85"),
        "DOUBLE_PIVOT": _load("0.9", "1.1", "1.1", "0.9"),
        "CENTRAL_PAIR": _load("1.0", "1.0", "1.15", "1.0"),
        "NUMBER_EIGHT": _load("1.15", "1.0", "0.95", "1.15"),
        "NUMBER_TEN": _load("1.45", "0.9", "0.7", "1.4"),
        "WIDE_MIDFIELDER": _load("1.0", "0.9", "1.05", "1.1"),
        "WINGER": _load("1.4", "0.85", "0.7", "1.3"),
        "SECOND_STRIKER": _load("1.3", "0.75", "0.6", "1.35"),
        "STRIKE_PARTNER": _load("1.5", "0.65", "0.55", "1.15"),
        "LONE_STRIKER": _load("1.6", "0.6", "0.5", "1.0"),
    }
)

#: Plain names for the UI.
SLOT_NAMES: MappingProxyType[str, str] = MappingProxyType(
    {
        "CENTRE_BACK_PAIR": "centre-back in a back four",
        "CENTRE_BACK_TRIO": "centre-back in a back three",
        "FULL_BACK": "full-back in a back four",
        "WING_BACK": "wing-back",
        "WING_BACK_DEEP": "wing-back in a back five",
        "SINGLE_PIVOT": "lone holding midfielder",
        "DOUBLE_PIVOT": "one of two holding midfielders",
        "CENTRAL_PAIR": "one of two central midfielders",
        "NUMBER_EIGHT": "central midfielder in a three",
        "NUMBER_TEN": "attacking midfielder behind the striker",
        "WIDE_MIDFIELDER": "wide midfielder",
        "WINGER": "winger in a front three",
        "SECOND_STRIKER": "second striker",
        "STRIKE_PARTNER": "one of two strikers",
        "LONE_STRIKER": "lone striker",
    }
)

_BACK_LINE: MappingProxyType[int, dict[Position, str]] = MappingProxyType(
    {
        4: {
            "CB": "CENTRE_BACK_PAIR",
            "LB": "FULL_BACK",
            "RB": "FULL_BACK",
            "LWB": "FULL_BACK",
            "RWB": "FULL_BACK",
        },
        3: {
            "CB": "CENTRE_BACK_TRIO",
            "LB": "WING_BACK",
            "RB": "WING_BACK",
            "LWB": "WING_BACK",
            "RWB": "WING_BACK",
            "LM": "WING_BACK",
            "RM": "WING_BACK",
        },
        5: {
            "CB": "CENTRE_BACK_TRIO",
            "LB": "WING_BACK_DEEP",
            "RB": "WING_BACK_DEEP",
            "LWB": "WING_BACK_DEEP",
            "RWB": "WING_BACK_DEEP",
        },
    }
)


def _slots(**groups: tuple[Position, ...]) -> dict[Position, str]:
    return {pos: slot for slot, positions in groups.items() for pos in positions}


_WIDE: tuple[Position, ...] = ("LM", "RM", "LW", "RW")

#: Midfield and attack slots per supported formation. The back line follows from the first digit.
_MID_FRONT: MappingProxyType[str, dict[Position, str]] = MappingProxyType(
    {
        "4-4-2": _slots(
            CENTRAL_PAIR=("DM", "CM"),
            WIDE_MIDFIELDER=_WIDE,
            STRIKE_PARTNER=("ST", "CF"),
            SECOND_STRIKER=("SS",),
        ),
        "4-4-1-1": _slots(
            CENTRAL_PAIR=("DM", "CM"),
            WIDE_MIDFIELDER=_WIDE,
            SECOND_STRIKER=("AM", "SS"),
            LONE_STRIKER=("ST", "CF"),
        ),
        "4-3-3": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM", "AM"),
            WINGER=_WIDE,
            LONE_STRIKER=("ST", "CF"),
        ),
        "4-1-4-1": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM", "AM"),
            WIDE_MIDFIELDER=_WIDE,
            LONE_STRIKER=("ST", "CF"),
        ),
        "4-5-1": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM", "AM"),
            WIDE_MIDFIELDER=_WIDE,
            LONE_STRIKER=("ST", "CF"),
        ),
        "4-2-3-1": _slots(
            DOUBLE_PIVOT=("DM", "CM"),
            NUMBER_TEN=("AM", "SS"),
            WINGER=_WIDE,
            LONE_STRIKER=("ST", "CF"),
        ),
        "4-3-1-2": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM",),
            NUMBER_TEN=("AM",),
            STRIKE_PARTNER=("ST", "CF", "SS"),
        ),
        "4-3-2-1": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM",),
            NUMBER_TEN=("AM", "SS", "LW", "RW"),
            LONE_STRIKER=("ST", "CF"),
        ),
        "3-5-2": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM", "AM"),
            STRIKE_PARTNER=("ST", "CF", "SS"),
        ),
        "3-4-3": _slots(
            DOUBLE_PIVOT=("DM", "CM"),
            WINGER=("LW", "RW"),
            LONE_STRIKER=("ST", "CF"),
        ),
        "3-4-2-1": _slots(
            DOUBLE_PIVOT=("DM", "CM"),
            NUMBER_TEN=("AM", "SS", "LW", "RW"),
            LONE_STRIKER=("ST", "CF"),
        ),
        "3-4-1-2": _slots(
            DOUBLE_PIVOT=("DM", "CM"),
            NUMBER_TEN=("AM",),
            STRIKE_PARTNER=("ST", "CF", "SS"),
        ),
        "5-3-2": _slots(
            SINGLE_PIVOT=("DM",),
            NUMBER_EIGHT=("CM", "AM"),
            STRIKE_PARTNER=("ST", "CF", "SS"),
        ),
        "5-4-1": _slots(
            CENTRAL_PAIR=("DM", "CM"),
            WIDE_MIDFIELDER=_WIDE,
            LONE_STRIKER=("ST", "CF"),
        ),
    }
)

#: Formations this skill can map. Others make it abstain.
SUPPORTED_FORMATIONS: tuple[str, ...] = tuple(_MID_FRONT.keys())


def slot_of(formation: str, position: Position) -> str | None:
    """Slot of a position in a formation, or None when we have no mapping for it."""
    mid_front = _MID_FRONT.get(formation)
    if mid_front is None:
        return None
    back = _BACK_LINE.get(int(formation.split("-")[0]), {})
    return {**back, **mid_front}.get(position)


def _latest_history(inp: StrategyInput) -> list[FormationRecord]:
    """Past matches with a known shape, newest first, one per fixture, at most 10.

    When a fixture appears more than once (for example a provider correction), the record
    observed last wins, so the result never depends on the order of the input list. Exact
    ties on the observation time fall back to the formation and source text.
    """
    now_ms = parse_ms(inp.now)
    best: dict[str, tuple[int, int, str, str, FormationRecord]] = {}
    for rec in inp.team.formation_history:
        ms = parse_ms(rec.kickoff_utc)
        if ms is None or now_ms is None or ms > now_ms:
            continue
        observed = parse_ms(rec.observed_at_utc) or 0
        candidate = (ms, observed, rec.formation, rec.source, rec)
        current = best.get(rec.fixture_id)
        if current is None or candidate[1:4] > current[1:4]:
            best[rec.fixture_id] = candidate
    dated = sorted(best.items(), key=lambda kv: (kv[1][0], kv[0]), reverse=True)
    return [entry[4] for _, entry in dated][: FC_THRESHOLDS.max_formation_history]


def usual_formation(inp: StrategyInput) -> tuple[str, int] | None:
    """Most common shape in the last 5 matches and how often it was used (ties: most recent).

    None when fewer than 5 past matches with a known shape are supplied.
    """
    t = FC_THRESHOLDS
    latest = _latest_history(inp)
    if len(latest) < t.min_formation_history:
        return None
    window = latest[: t.usual_window]
    counts: dict[str, int] = {}
    for rec in window:
        counts[rec.formation] = counts.get(rec.formation, 0) + 1
    best = max(counts.values())
    # window is newest first, so the first shape with the top count is the most recent one.
    usual = next(rec.formation for rec in window if counts[rec.formation] == best)
    return usual, best


def formation_change_triggers(inp: StrategyInput) -> bool:
    """True when this match's shape differs from the team's usual shape of its last 5 matches."""
    if inp.team.formation is None:
        return False
    usual = usual_formation(inp)
    return usual is not None and usual[0] != inp.team.formation.formation


class _Rate(NamedTuple):
    market: MarketType
    key: str
    base90: Decimal
    ratio: Decimal
    uses_context: bool
    lines: tuple[str | None, ...]


_SHOT_LINES: tuple[str | None, ...] = ("0.5", "1.5", "2.5")
_PASS_LINES: tuple[str | None, ...] = ("19.5", "29.5", "39.5", "49.5", "59.5")
_TACKLE_LINES: tuple[str | None, ...] = ("0.5", "1.5", "2.5")


def _ratio(new: Decimal, usual: Decimal) -> Decimal:
    t = FC_THRESHOLDS
    return max_dec(t.ratio_min, min_dec(t.ratio_max, new / usual))


def _optional_per90(inp: StrategyInput, attr: str) -> Decimal | None:
    """Per-90 rate from the groups that report ``attr``, or None if too few minutes have it."""
    minutes = Decimal(0)
    count = 0
    for h in inp.history.values():
        value = getattr(h, attr)
        if value is None:
            continue
        minutes += h.minutes
        count += value
    if minutes < FC_THRESHOLDS.min_stat_minutes:
        return None
    return dec(count) / minutes * 90


def _rates(inp: StrategyInput, usual_slot: str, new_slot: str, total_minutes: Decimal) -> list[_Rate]:
    old, new = SLOT_LOADS[usual_slot], SLOT_LOADS[new_slot]
    histories = list(inp.history.values())
    shots = sum(h.shots for h in histories)
    assists = sum(h.assists for h in histories)
    rates = [
        _Rate(
            "PLAYER_SHOTS",
            "shots",
            dec(shots) / total_minutes * 90,
            _ratio(new.shots, old.shots),
            True,
            _SHOT_LINES,
        ),
    ]
    passes = _optional_per90(inp, "passes")
    if passes is not None:
        rates.append(
            _Rate("PLAYER_PASSES", "passes", passes, _ratio(new.passes, old.passes), False, _PASS_LINES)
        )
    tackles = _optional_per90(inp, "tackles")
    if tackles is not None:
        rates.append(
            _Rate(
                "PLAYER_TACKLES", "tackles", tackles, _ratio(new.tackles, old.tackles), False, _TACKLE_LINES
            )
        )
    rates.append(
        _Rate(
            "PLAYER_ASSIST",
            "assists",
            dec(assists) / total_minutes * 90,
            _ratio(new.assists, old.assists),
            True,
            (None,),
        )
    )
    return rates


def _affected(rate: _Rate) -> bool:
    return abs(rate.ratio - 1) >= FC_THRESHOLDS.min_rate_change


def _context_multiplier(inp: StrategyInput) -> Decimal:
    t = FC_THRESHOLDS
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    return max_dec(t.context_min, min_dec(t.context_max, attack * weakness))


def _lambda(rate: _Rate, minutes: Decimal, ctx: Decimal, effect_scale: Decimal = Decimal(1)) -> Decimal:
    ratio = 1 + (rate.ratio - 1) * effect_scale
    return rate.base90 * ratio * minutes / 90 * (ctx if rate.uses_context else Decimal(1))


def _threshold(line: str | None) -> int:
    return 1 if line is None else over_line_threshold(line)


_FUTURE = "Some data is dated after the decision time. We never use information from the future."


def _leaks(inp: StrategyInput) -> bool:
    """True when any time in the input is after the decision time (or ``now`` is invalid)."""
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        return True
    for stamp in input_observation_times(inp):
        stamp_ms = parse_ms(stamp)
        if stamp_ms is not None and stamp_ms > now_ms:
            return True
    return False


def _abstain_reasons(inp: StrategyInput, total_minutes: Decimal) -> list[str]:
    t = FC_THRESHOLDS
    reasons: list[str] = []
    lineup = inp.team.lineup
    lineup_at = (
        lineup.observed_at_utc
        if lineup is not None
        else inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc
    )
    lineup_age = minutes_between(lineup_at, inp.now)
    if lineup_age is None or lineup_age > t.max_lineup_age_minutes:
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    if inp.lineup_status == "UNKNOWN":
        reasons.append("There is no lineup yet, not even an expected one.")
    if lineup is not None and inp.player.id not in lineup.starter_ids:
        reasons.append(f"{inp.player.name} is not in the team's starting lineup.")
    if any(
        a.player_id == inp.player.id and a.status in ("INJURED", "SUSPENDED") for a in inp.team.availability
    ):
        reasons.append(f"{inp.player.name} is reported injured or suspended.")
    if inp.match_role.certainty == "UNCERTAIN" and inp.lineup_status != "CONFIRMED":
        reasons.append("We are unsure about his role and the lineup is not official yet.")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    else:
        stats_age = minutes_between(inp.timestamps.stats_at_utc, inp.now)
        if stats_age is None or stats_age > t.max_stats_age_days * 24 * 60:
            reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if inp.expected_minutes.certainty < t.min_minutes_certainty:
        reasons.append("We are too unsure how long he will play.")
    if inp.expected_minutes.minutes < t.min_expected_minutes:
        reasons.append(f"He is expected to play fewer than {t.min_expected_minutes} minutes.")
    if total_minutes < t.min_history_minutes:
        reasons.append(
            f"Not enough past playing time to judge him ({dec_to_string(total_minutes)} minutes, "
            f"we need {t.min_history_minutes})."
        )
    return reasons


def _formation_reasons(inp: StrategyInput) -> list[str]:
    """Reasons the shape information itself cannot be used."""
    t = FC_THRESHOLDS
    reasons: list[str] = []
    obs = inp.team.formation
    if obs is None:
        reasons.append("We do not know the team's shape for this match.")
    else:
        if not obs.source.strip():
            reasons.append("The source of the team's shape for this match is unknown.")
        if obs.certainty == "UNCERTAIN":
            reasons.append("We are unsure which shape the team will use in this match.")
        age = minutes_between(obs.observed_at_utc, inp.now)
        if age is None or age > t.max_formation_age_minutes:
            reasons.append(
                "The team's shape for this match is too old "
                f"(older than {t.max_formation_age_minutes} minutes)."
            )
    count = len(_latest_history(inp))
    if count < t.min_formation_history:
        reasons.append(
            f"We know the team's shape for only {count} past matches, we need {t.min_formation_history}."
        )
    return reasons


def _build_evidence(
    inp: StrategyInput,
    obs: FormationObservation,
    usual: str,
    usual_count: int,
    usual_slot: str,
    new_slot: str,
    affected: list[_Rate],
) -> list[Evidence]:
    p = inp.player
    role = inp.match_role
    pos = role.position
    team = inp.team.name
    skill_source = f"{FORMATION_CHANGE_KEY} v{FORMATION_CHANGE_VERSION}"
    window = _latest_history(inp)[: FC_THRESHOLDS.usual_window]
    latest = window[0]
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"{team} used {usual} in {usual_count} of its last {len(window)} matches. "
                "We treat that as its usual shape."
            ),
            source=latest.source,
            observed_at_utc=max(window, key=lambda r: parse_ms(r.observed_at_utc) or 0).observed_at_utc,
        )
    ]
    if obs.certainty == "CONFIRMED":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"The announced shape for {team} in this match is {obs.formation}.",
                source=obs.source,
                observed_at_utc=obs.observed_at_utc,
            )
        )
    else:
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"From the lineup we think {team} will line up in {obs.formation}. "
                    "This shape has not been announced."
                ),
                source=obs.source,
                observed_at_utc=obs.observed_at_utc,
            )
        )
    if inp.lineup_status == "CONFIRMED" and role.certainty == "CONFIRMED":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"The official lineup lists {p.name} as {POSITION_NAMES[pos]} ({pos}).",
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            )
        )
    elif inp.lineup_status == "CONFIRMED":
        evidence.append(
            Evidence(
                kind="FACT",
                text=f"{p.name} is in the official starting lineup.",
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            )
        )
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"From the shape of the lineup we think he will play as {POSITION_NAMES[pos]} "
                    f"({pos}). The lineup does not say this directly."
                ),
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            )
        )
    else:
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"The expected lineup (not official yet) suggests {p.name} will play as "
                    f"{POSITION_NAMES[pos]} ({pos})."
                ),
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            )
        )
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                f"In {obs.formation} we expect him to play as {SLOT_NAMES[new_slot]}, where in {usual} "
                f"he plays as {SLOT_NAMES[usual_slot]}. This is our reading of the shape, "
                "not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    changes = ", ".join(
        f"{r.key} {'up' if r.ratio > 1 else 'down'} about "
        f"{dec_to_string(to_places(abs(r.ratio - 1) * 100, 0))}%"
        for r in affected
    )
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=f"Our estimate for the new job, per 90 minutes compared with his usual job: {changes}.",
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    return evidence


@core_context
def evaluate_formation_change(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    # Leakage guard first: nothing may be observed after the decision time.
    if _leaks(inp):
        return StrategyAbstain(kind="ABSTAIN", reasons=[_FUTURE])
    shape_reasons = _formation_reasons(inp)
    obs = inp.team.formation
    found = usual_formation(inp)
    if shape_reasons or obs is None or found is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=shape_reasons)
    usual, usual_count = found
    if usual == obs.formation:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[f"The team is set to use its usual shape ({usual}), so nothing changes."],
        )

    total_minutes = sum((h.minutes for h in inp.history.values()), Decimal(0))
    reasons = _abstain_reasons(inp, total_minutes)
    pos = inp.match_role.position
    usual_slot = slot_of(usual, inp.player.usual_position)
    new_slot = slot_of(obs.formation, pos)
    if usual not in _MID_FRONT or obs.formation not in _MID_FRONT:
        reasons.append(
            f"We cannot map players to slots for this change of shape ({usual} to {obs.formation})."
        )
    elif usual_slot is None or new_slot is None:
        reasons.append("We cannot tell which job he has in one of the two shapes.")
    if reasons or usual_slot is None or new_slot is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    rates = _rates(inp, usual_slot, new_slot, total_minutes)
    affected = [r for r in rates if _affected(r)]
    if not affected:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                f"The new shape does not change his job enough to move his numbers "
                f"(less than {dec_to_string(FC_THRESHOLDS.min_rate_change * 100)}%)."
            ],
        )

    ctx = _context_multiplier(inp)
    minutes = inp.expected_minutes.minutes
    estimates: list[MarketEstimate] = []
    for r in affected:
        lam = _lambda(r, minutes, ctx)
        for line in r.lines:
            p = poisson_at_least(lam, _threshold(line))
            if line is not None and not (FC_THRESHOLDS.line_band_min <= p <= FC_THRESHOLDS.line_band_max):
                continue
            estimates.append(
                MarketEstimate(
                    market=r.market,
                    line=line,
                    selection="YES" if line is None else "OVER",
                    probability=fmt4(min_dec(p, FC_THRESHOLDS.max_estimate_probability)),
                )
            )

    # Sensitivity on the biggest change: nudge minutes by 15% and the slot effect by 20% both
    # ways and take the spread over all four combinations. Whether a weaker slot effect pushes
    # lambda up or down depends on the direction of the change, so we never assume it.
    main = max(affected, key=lambda r: abs(r.ratio - 1))
    k = _threshold(main.lines[0])
    base = poisson_at_least(_lambda(main, minutes, ctx), k)
    scenarios = [
        poisson_at_least(_lambda(main, m, ctx, scale), k)
        for m in (minutes * Decimal("0.85"), min(Decimal(90), minutes * Decimal("1.15")))
        for scale in (Decimal("0.8"), Decimal("1.2"))
    ]
    sensitivity = (max(scenarios) - min(scenarios)) / (base * 2) if base > 0 else Decimal(1)

    features = [
        StrategyFeature(key="team.formation_change", value=True),
        StrategyFeature(key="team.formation_from", value=usual),
        StrategyFeature(key="team.formation_to", value=obs.formation),
        StrategyFeature(key="team.formation_certainty", value=obs.certainty),
        StrategyFeature(key="team.formation_usual_count", value=usual_count),
        StrategyFeature(key="team.formation_history_matches", value=len(_latest_history(inp))),
        StrategyFeature(key="formation.usual_slot", value=usual_slot),
        StrategyFeature(key="formation.match_slot", value=new_slot),
        StrategyFeature(key="role.match_position", value=pos),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="history.total_minutes", value=total_minutes),
        *(StrategyFeature(key=f"formation.{r.key}_ratio", value=fmt4(r.ratio)) for r in rates),
        *(StrategyFeature(key=f"formation.{r.key}_per90", value=fmt4(r.base90 * r.ratio)) for r in rates),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="context.multiplier", value=fmt4(ctx)),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=FORMATION_CHANGE_KEY,
                headline=(
                    f"{inp.team.name} is set to switch from {usual} to {obs.formation}, so "
                    f"{inp.player.name} is expected to play as {SLOT_NAMES[new_slot]}."
                ),
            )
        ],
        evidence=_build_evidence(inp, obs, usual, usual_count, usual_slot, new_slot, affected),
        features=features,
        estimates=estimates,
    )


FORMATION_CHANGE = StrategySkill(
    key=FORMATION_CHANGE_KEY,
    version=FORMATION_CHANGE_VERSION,
    name="Formation change",
    description=(
        "Detects a team shape that differs from the most common shape of its last 5 matches, "
        "maps the player to a slot in the usual and the new shape, and scales his per-90 shots, "
        "passes, tackles and assists by the ratio of slot loads, with a Poisson baseline for "
        "markets that move by at least 10%."
    ),
    plain_description=(
        "The team changes its shape (for example from four defenders to three), "
        "which changes the jobs of several players."
    ),
    relevant_markets=("PLAYER_SHOTS", "PLAYER_PASSES", "PLAYER_TACKLES", "PLAYER_ASSIST"),
    evaluate=evaluate_formation_change,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
