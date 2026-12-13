"""Strategy skill: position-mismatch, v1.1.0.

Plain idea: a player is picked in a different position group (GK, DEF, MID, FWD) from his usual
one, in any direction. His job on the pitch changes, so his shots, assists, passes and tackles
change too. A bookmaker may still price him on his usual role. We estimate his numbers in the new
role and let the value check decide.

A role change alone is never enough for a bet. This skill only produces probability estimates;
``evaluate_opportunity`` compares them with the price.

This is the general version of defender-to-attacker and reuses its blending helpers::

    usual90 = w0 * playerRate90(usual role group) + (1 - w0) * prior(usual position)
    factor  = usual90 / prior(usual position), kept between 0.5 and 2
    personal = prior(new position) * factor
    rate90  = w * playerRate90(new role group) + (1 - w) * personal
    w       = groupMinutes / (groupMinutes + 900)   (same shrinkage as defender-to-attacker)
    change  = rate90 / usual90 - 1

Goals: shots times conversion by default. When every role group used carries non-penalty
expected goals (npxG), goals per 90 are blended the same way from npxG90 and the positional
goals prior (prior shots times prior conversion), and P(score) = 1 - exp(-lambda).

Probabilities are averaged over a minutes mixture from his recent matches and the lineup
(``minutes.py``) instead of one expected minutes value (no Jensen bias).

The positional prior for the new role is scaled to the player (``personal``), so a quiet
winger moved to midfield is not lifted to an average midfielder's numbers. The player factor
is capped so one unusual history cannot produce extreme numbers.

Only markets whose rate changes by more than 15% get an estimate. A rate that goes up gives
OVER or YES estimates, a rate that goes down gives UNDER or NO estimates (the direction decides).

No double counting with defender-to-attacker: a usual defender (CB, LB, RB, LWB, RWB) picked in
an attacking role (AM, SS, CF, ST, LW, RW) is that skill's case. This skill abstains on exactly
that case (``defender_to_attacker_triggers``), so the two skills never both fire for one player.
The same holds for advanced-full-back: a usual LB or RB picked as LM or RM is that skill's case
(``advanced_full_back_triggers``).

The priors are illustrative starting values, NOT fitted on licensed data yet. They must be
re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import NamedTuple

from ..decimals import core_context, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType, Position, Selection
from ..timeutil import minutes_between, parse_ms
from .advanced_full_back import advanced_full_back_triggers
from .defender_to_attacker import (
    ATTACKING_ROLE_PRIORS,
    blend_rate,
    blended_conversion,
    context_multiplier,
    defender_to_attacker_triggers,
    empty_role_history,
    has_npxg,
    history_weight,
    lineup_role_evidence,
    minutes_evidence,
    no_minutes_reason,
    npxg_per90,
    per90,
    sum_role_history,
    xg_evidence,
)
from .minutes import (
    MinutesDistribution,
    build_minutes_distribution,
    describe_distribution,
    mean_minutes,
    prob_at_least_mixture,
    scale_minutes,
)
from .poisson import over_line_threshold
from .positions import POSITION_NAMES, position_group_of, role_group_of
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    RoleGroup,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

POSITION_MISMATCH_KEY = "position-mismatch"
POSITION_MISMATCH_VERSION = "1.1.0"


class _Thresholds(NamedTuple):
    #: Lineup or role information older than this is stale.
    max_lineup_age_minutes: int
    #: Statistics older than this are stale.
    max_stats_age_days: int
    #: Total career minutes in the history (all roles) needed to trust anything.
    min_history_minutes: int
    #: A market gets an estimate only when its rate moves by more than this share (0.15 = 15%).
    min_rate_change: Decimal
    #: Below this minutes certainty (0 to 1) we abstain (same gate as defender-to-attacker).
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain (same gate as defender-to-attacker).
    min_expected_minutes: int
    #: Limits for the player factor (his usual rate / the usual position prior).
    player_factor_min: Decimal
    player_factor_max: Decimal
    #: Emitted probabilities are kept between these limits. A Poisson count model is only a rough
    #: fit (especially for passes), so we never present an outcome as certain or impossible.
    min_probability: Decimal
    max_probability: Decimal


PM_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_stats_age_days=14,
    min_history_minutes=450,
    min_rate_change=Decimal("0.15"),
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    player_factor_min=Decimal("0.5"),
    player_factor_max=Decimal("2"),
    min_probability=Decimal("0.01"),
    max_probability=Decimal("0.99"),
)


class PositionPrior(NamedTuple):
    """Per 90 rates for a typical player in one position (illustrative, to be re-fitted)."""

    shots: Decimal
    shots_on_target: Decimal
    assists: Decimal
    #: Goals per shot.
    conversion: Decimal
    passes: Decimal
    tackles: Decimal


def _prior(shots: str, sot: str, assists: str, conversion: str, passes: str, tackles: str) -> PositionPrior:
    return PositionPrior(
        Decimal(shots), Decimal(sot), Decimal(assists), Decimal(conversion), Decimal(passes), Decimal(tackles)
    )


def _attacking(position: Position, passes: str, tackles: str) -> PositionPrior:
    """Attacking positions reuse the defender-to-attacker priors, plus passes and tackles."""
    a = ATTACKING_ROLE_PRIORS[position]
    return PositionPrior(
        a.shots, a.shots_on_target, a.assists, a.conversion, Decimal(passes), Decimal(tackles)
    )


#: Per 90 positional priors for every position (illustrative starting values, to be re-fitted).
POSITION_PRIORS: MappingProxyType[Position, PositionPrior] = MappingProxyType(
    {
        "GK": _prior("0.02", "0.01", "0.01", "0.02", "28", "0.1"),
        "CB": _prior("0.6", "0.2", "0.03", "0.08", "55", "1.3"),
        "LB": _prior("0.5", "0.15", "0.08", "0.05", "45", "1.9"),
        "RB": _prior("0.5", "0.15", "0.08", "0.05", "45", "1.9"),
        "LWB": _prior("0.7", "0.22", "0.12", "0.06", "42", "1.7"),
        "RWB": _prior("0.7", "0.22", "0.12", "0.06", "42", "1.7"),
        "DM": _prior("0.7", "0.2", "0.07", "0.05", "58", "2.3"),
        "CM": _prior("1.0", "0.33", "0.1", "0.07", "50", "1.8"),
        "LM": _prior("1.2", "0.4", "0.15", "0.08", "35", "1.5"),
        "RM": _prior("1.2", "0.4", "0.15", "0.08", "35", "1.5"),
        "AM": _attacking("AM", "40", "1.1"),
        "LW": _attacking("LW", "28", "0.9"),
        "RW": _attacking("RW", "28", "0.9"),
        "SS": _attacking("SS", "25", "0.7"),
        "CF": _attacking("CF", "22", "0.6"),
        "ST": _attacking("ST", "20", "0.5"),
    }
)


class _Metric(NamedTuple):
    #: Stable name used in feature keys (``model.<name>_per90``, ``change.<name>``).
    name: str
    #: Plain words for the UI.
    words: str
    market: MarketType
    #: Over/under lines; None for a yes/no market.
    lines: tuple[str, ...] | None
    #: True when team and opponent context scales the rate (attacking numbers only).
    uses_context: bool


_METRICS: tuple[_Metric, ...] = (
    _Metric("shots", "shots", "PLAYER_SHOTS", ("0.5", "1.5", "2.5"), True),
    _Metric("shots_on_target", "shots on target", "PLAYER_SHOTS_ON_TARGET", ("0.5", "1.5"), True),
    _Metric("goals", "goals", "ANYTIME_GOALSCORER", None, True),
    _Metric("assists", "assists", "PLAYER_ASSIST", None, True),
    _Metric("passes", "completed passes", "PLAYER_PASSES", ("29.5", "39.5", "49.5"), False),
    _Metric("tackles", "tackles", "PLAYER_TACKLES", ("0.5", "1.5", "2.5"), False),
)

_GROUP_WORDS: MappingProxyType[RoleGroup, str] = MappingProxyType(
    {"GOALKEEPER": "in goal", "DEFENSIVE": "in defence", "MIDFIELD": "in midfield", "ATTACKING": "in attack"}
)


class _Rates(NamedTuple):
    #: Per 90 rate per metric name. Passes and tackles are None when the history lacks them.
    per90: dict[str, Decimal | None]
    conversion: Decimal
    weight: Decimal
    group_minutes: Decimal


class _Pick(NamedTuple):
    metric: _Metric
    line: str | None
    selection: Selection


def position_mismatch_triggers(inp: StrategyInput) -> bool:
    """True when the position group changes and it is not the defender-to-attacker or the
    advanced-full-back case (usual LB or RB playing LM or RM)."""
    changed = position_group_of(inp.player.usual_position) != position_group_of(inp.match_role.position)
    return changed and not defender_to_attacker_triggers(inp) and not advanced_full_back_triggers(inp)


#: Metrics counted in the history (goals come from shots times conversion).
_COUNTED: tuple[str, ...] = ("shots", "shots_on_target", "assists", "passes", "tackles")


#: Optional metrics: only estimated when the history supplies them.
_OPTIONAL: tuple[str, ...] = ("passes", "tackles")


def _counts(hist: RoleHistory) -> dict[str, int | None]:
    """Totals per counted metric. An empty group counts as 0 (its weight is 0 anyway)."""
    if hist.minutes <= 0:
        return dict.fromkeys(_COUNTED, 0)
    return {
        "shots": hist.shots,
        "shots_on_target": hist.shots_on_target,
        "assists": hist.assists,
        "passes": hist.passes,
        "tackles": hist.tackles,
    }


def _blend_all(
    hist: RoleHistory,
    weight: Decimal,
    priors: dict[str, Decimal | None],
    conversion: Decimal,
    goals_prior: Decimal | None = None,
) -> dict[str, Decimal | None]:
    """Blend each counted metric (None when the history or the prior lacks it), then derive goals.

    With ``goals_prior`` (the npxG path), goals per 90 blend his own npxG per 90 with that prior;
    otherwise goals are shots times conversion.
    """
    counts = _counts(hist)
    out: dict[str, Decimal | None] = {}
    for name in _COUNTED:
        count, prior = counts[name], priors[name]
        out[name] = (
            None if count is None or prior is None else blend_rate(per90(count, hist.minutes), prior, weight)
        )
    shots = out["shots"] or Decimal(0)
    out["shots_on_target"] = min_dec(out["shots_on_target"] or Decimal(0), shots)
    if goals_prior is None:
        out["goals"] = shots * conversion
    else:
        out["goals"] = blend_rate(npxg_per90(hist), goals_prior, weight)
    return out


def _prior_goals(prior: PositionPrior) -> Decimal:
    """Positional goals per 90: prior shots times prior conversion."""
    return prior.shots * prior.conversion


def uses_npxg(inp: StrategyInput) -> bool:
    """The npxG path: his usual role group has npxG, and the new group has it too when it has
    minutes (a group without minutes gets weight 0 anyway)."""
    usual = inp.history.get(role_group_of(inp.player.usual_position)) or empty_role_history()
    if not has_npxg(usual):
        return False
    group = role_group_of(inp.match_role.position)
    new = inp.history.get(group) or empty_role_history()
    return new.minutes <= 0 or new.npxg is not None


def _prior_rate(prior: PositionPrior, name: str) -> Decimal:
    value: Decimal = getattr(prior, name)
    return value


def _usual_rates(inp: StrategyInput, total: RoleHistory, xg: bool = False) -> _Rates:
    """Baseline: his usual role group history blended with the prior for his usual position."""
    position = inp.player.usual_position
    prior = POSITION_PRIORS[position]
    hist = inp.history.get(role_group_of(position)) or empty_role_history()
    weight = history_weight(hist.minutes)
    conversion = blended_conversion(total, prior.conversion)
    priors: dict[str, Decimal | None] = {n: _prior_rate(prior, n) for n in _COUNTED}
    if hist.minutes <= 0:
        # No usual role history at all: there is no player data for passes or tackles, so a
        # bare positional prior must not stand in for it (spec: every group used supplies them).
        for name in _OPTIONAL:
            priors[name] = None
    goals_prior = _prior_goals(prior) if xg else None
    return _Rates(_blend_all(hist, weight, priors, conversion, goals_prior), conversion, weight, hist.minutes)


def _new_rates(
    inp: StrategyInput, total: RoleHistory, usual: _Rates, scale: Decimal = Decimal(1), xg: bool = False
) -> _Rates:
    """New role: his new role group history blended with a personal prior for the new position.

    Personal prior = prior for the new position times his player factor (usual rate / prior for
    the usual position, kept between 0.5 and 2), times ``scale`` (the sensitivity nudge). With no
    history in the new role group and an uncapped factor, the change is exactly the positional
    effect. When both positions share a role group, that history is his
    usual-role history, so it is not counted again (weight 0).
    """
    t = PM_THRESHOLDS
    position = inp.match_role.position
    new_prior = POSITION_PRIORS[position]
    usual_prior = POSITION_PRIORS[inp.player.usual_position]
    priors: dict[str, Decimal | None] = {}
    for name in _COUNTED:
        base = usual.per90[name]
        if base is None:
            priors[name] = None
            continue
        factor = base / _prior_rate(usual_prior, name)
        factor = max_dec(t.player_factor_min, min_dec(t.player_factor_max, factor))
        priors[name] = _prior_rate(new_prior, name) * factor * scale
    group = role_group_of(position)
    same_group = group == role_group_of(inp.player.usual_position)
    hist = empty_role_history() if same_group else inp.history.get(group) or empty_role_history()
    weight = history_weight(hist.minutes)
    conversion = blended_conversion(total, new_prior.conversion * scale)
    goals_prior: Decimal | None = None
    usual_goals = usual.per90["goals"]
    if xg and usual_goals is not None:
        # Same player factor idea as the counted metrics: his usual goals rate over the prior.
        factor = usual_goals / _prior_goals(usual_prior)
        factor = max_dec(t.player_factor_min, min_dec(t.player_factor_max, factor))
        goals_prior = _prior_goals(new_prior) * factor * scale
    return _Rates(_blend_all(hist, weight, priors, conversion, goals_prior), conversion, weight, hist.minutes)


def _abstain_reasons(inp: StrategyInput, total: RoleHistory) -> list[str]:
    t = PM_THRESHOLDS
    reasons: list[str] = []
    # Leakage guard: nothing in the input may be observed after the decision time.
    now_ms = parse_ms(inp.now)
    if now_ms is not None:
        for stamp in input_observation_times(inp):
            stamp_ms = parse_ms(stamp)
            if stamp_ms is not None and stamp_ms > now_ms:
                reasons.append(
                    "Some data is dated after the decision time. We never use information from the future."
                )
                break
    # Both the lineup time (when known) and the role observation must be fresh.
    stamps = [inp.match_role.observed_at_utc]
    if inp.timestamps.lineup_at_utc:
        stamps.append(inp.timestamps.lineup_at_utc)
    ages = [minutes_between(stamp, inp.now) for stamp in stamps]
    if any(age is None or age > t.max_lineup_age_minutes for age in ages):
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    else:
        stats_age = minutes_between(inp.timestamps.stats_at_utc, inp.now)
        if stats_age is None or stats_age > t.max_stats_age_days * 24 * 60:
            reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if inp.lineup_status == "UNKNOWN":
        reasons.append("There is no lineup yet, not even an expected one.")
    if inp.match_role.certainty == "UNCERTAIN" and inp.lineup_status != "CONFIRMED":
        reasons.append("We are unsure about his role and the lineup is not official yet.")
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


def _change(new: Decimal | None, usual: Decimal | None) -> Decimal | None:
    """Relative change new / usual - 1. None when either rate is unknown or the baseline is 0."""
    if new is None or usual is None or usual <= 0:
        return None
    return new / usual - 1


def _probability(rate: Decimal, dist: MinutesDistribution, line: str | None, selection: Selection) -> Decimal:
    p_over = prob_at_least_mixture(rate, dist, 1 if line is None else over_line_threshold(line))
    return p_over if selection in ("OVER", "YES") else Decimal(1) - p_over


def _clamp_probability(p: Decimal) -> Decimal:
    t = PM_THRESHOLDS
    return max_dec(t.min_probability, min_dec(t.max_probability, p))


def _with_article(words: str) -> str:
    """ "a striker", "an attacking midfielder"."""
    return f"{'an' if words[:1].lower() in 'aeiou' else 'a'} {words}"


def _probabilities(
    picks: list[_Pick], rates: _Rates, dist: MinutesDistribution, ctx: Decimal
) -> list[Decimal]:
    out: list[Decimal] = []
    for pick in picks:
        rate = rates.per90[pick.metric.name] or Decimal(0)
        scaled = rate * (ctx if pick.metric.uses_context else Decimal(1))
        out.append(_probability(scaled, dist, pick.line, pick.selection))
    return out


def _picks(changes: dict[str, Decimal | None]) -> list[_Pick]:
    picks: list[_Pick] = []
    for metric in _METRICS:
        change = changes[metric.name]
        if change is None or abs(change) <= PM_THRESHOLDS.min_rate_change:
            continue
        up = change > 0
        if metric.lines is None:
            picks.append(_Pick(metric, None, "YES" if up else "NO"))
        else:
            picks.extend(_Pick(metric, line, "OVER" if up else "UNDER") for line in metric.lines)
    return picks


def _two(value: Decimal) -> str:
    return dec_to_string(to_places(value, 2))


def _build_evidence(
    inp: StrategyInput,
    total: RoleHistory,
    new: _Rates,
    usual: _Rates,
    changes: dict[str, Decimal | None],
    moved: list[_Metric],
    dist: MinutesDistribution,
    p_goal: Decimal | None,
) -> list[Evidence]:
    p = inp.player
    pos = inp.match_role.position
    usual_group = role_group_of(p.usual_position)
    usual_hist = inp.history.get(usual_group) or empty_role_history()
    stats_at = inp.timestamps.stats_at_utc or inp.now
    skill_source = f"{POSITION_MISMATCH_KEY} v{POSITION_MISMATCH_VERSION}"
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"{p.name} usually plays as {_with_article(POSITION_NAMES[p.usual_position])}. "
                f"{dec_to_string(usual_hist.minutes)} of his {dec_to_string(total.minutes)} "
                f"recorded minutes were {_GROUP_WORDS[usual_group]}."
            ),
            source="player history",
            observed_at_utc=stats_at,
        )
    ]
    evidence.extend(lineup_role_evidence(inp))
    ups = [m.words for m in moved if (changes[m.name] or Decimal(0)) > 0]
    downs = [m.words for m in moved if (changes[m.name] or Decimal(0)) < 0]
    parts = []
    if ups:
        parts.append(f"more {', '.join(ups)}")
    if downs:
        parts.append(f"fewer {', '.join(downs)}")
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                f"Playing as {POSITION_NAMES[pos]} instead of {POSITION_NAMES[p.usual_position]} "
                f"changes his job on the pitch, so we expect {' and '.join(parts)} than usual. "
                "This is our reading of the tactics, not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )

    def describe(m: _Metric) -> str:
        now_rate = _two(new.per90[m.name] or Decimal(0))
        usual_rate = _two(usual.per90[m.name] or Decimal(0))
        return f"{m.words} {now_rate} (usual role {usual_rate})"

    numbers = "; ".join(describe(m) for m in moved)
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=f"Our estimate per 90 minutes in the new role: {numbers}.",
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    if p_goal is not None:
        evidence.extend(xg_evidence(inp, usual_hist, _GROUP_WORDS[usual_group], p_goal, skill_source))
    evidence.extend(minutes_evidence(inp, dist, skill_source))
    return evidence


@core_context
def evaluate_position_mismatch(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    usual_pos = inp.player.usual_position
    pos = inp.match_role.position
    if defender_to_attacker_triggers(inp):
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                "A defender playing in attack is the defender-to-attacker skill's case, "
                "so this skill stays out to avoid counting it twice."
            ],
        )
    if position_group_of(usual_pos) != position_group_of(pos) and advanced_full_back_triggers(inp):
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                "A full-back pushed up into wide midfield is the advanced-full-back skill's case, "
                "so this skill stays out to avoid counting it twice."
            ],
        )
    if position_group_of(usual_pos) == position_group_of(pos):
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                "His position in this match is in the same group as his usual one "
                "(for example centre-back to left-back), so this is not a position mismatch."
            ],
        )
    total = sum_role_history(inp)
    reasons = _abstain_reasons(inp, total)
    dist = build_minutes_distribution(inp)
    if dist is None and not reasons:
        # Only when nothing else explains it (today the no-lineup reason always does).
        reasons.append(no_minutes_reason())
    if reasons or dist is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    xg = uses_npxg(inp)
    usual = _usual_rates(inp, total, xg)
    new = _new_rates(inp, total, usual, xg=xg)
    changes = {m.name: _change(new.per90[m.name], usual.per90[m.name]) for m in _METRICS}
    picks = _picks(changes)
    if not picks:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                "The new position does not change any of his estimated numbers by more than "
                f"{dec_to_string(PM_THRESHOLDS.min_rate_change * 100)}%."
            ],
        )

    ctx = context_multiplier(inp)
    minutes = inp.expected_minutes.minutes
    base = _probabilities(picks, new, dist, ctx)
    estimates = [
        MarketEstimate(
            market=pk.metric.market,
            line=pk.line,
            selection=pk.selection,
            probability=fmt4(_clamp_probability(p)),
        )
        for pk, p in zip(picks, base, strict=True)
    ]

    # Sensitivity: nudge minutes by 15% and priors by 20% both ways; keep the largest relative move.
    low = _probabilities(
        picks, _new_rates(inp, total, usual, Decimal("0.8"), xg), scale_minutes(dist, Decimal("0.85")), ctx
    )
    high = _probabilities(
        picks, _new_rates(inp, total, usual, Decimal("1.2"), xg), scale_minutes(dist, Decimal("1.15")), ctx
    )
    sensitivity = Decimal(0)
    for b, lo, hi in zip(base, low, high, strict=True):
        s = abs(hi - lo) / (b * 2) if b > 0 else Decimal(1)
        sensitivity = max(sensitivity, s)

    exposure = mean_minutes(dist) / 90 * ctx
    features = [
        StrategyFeature(key="role.usual_group", value=position_group_of(usual_pos)),
        StrategyFeature(key="role.match_group", value=position_group_of(pos)),
        StrategyFeature(key="role.match_position", value=pos),
        StrategyFeature(key="role.position_change", value=True),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="history.total_minutes", value=total.minutes),
        StrategyFeature(key="history.total_appearances", value=total.appearances),
        StrategyFeature(key="history.match_group_minutes", value=new.group_minutes),
        StrategyFeature(key="model.history_weight", value=fmt4(new.weight)),
    ]
    for m in _METRICS:
        rate, before, change = new.per90[m.name], usual.per90[m.name], changes[m.name]
        if rate is None or before is None or change is None:
            continue
        features.append(StrategyFeature(key=f"model.{m.name}_per90", value=fmt4(rate)))
        features.append(StrategyFeature(key=f"model.usual_{m.name}_per90", value=fmt4(before)))
        features.append(StrategyFeature(key=f"change.{m.name}", value=fmt4(change)))
    features += [
        StrategyFeature(key="model.conversion", value=fmt4(new.conversion)),
        StrategyFeature(key="model.goal_model", value="NPXG" if xg else "SHOTS_X_CONVERSION"),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="minutes.distribution", value=describe_distribution(dist)),
        StrategyFeature(key="minutes.source", value=dist.source),
        StrategyFeature(key="minutes.did_not_play_share", value=fmt4(dist.did_not_play_share)),
        StrategyFeature(key="context.multiplier", value=fmt4(ctx)),
        StrategyFeature(key="model.lambda_shots", value=fmt4((new.per90["shots"] or Decimal(0)) * exposure)),
        StrategyFeature(key="model.lambda_goals", value=fmt4((new.per90["goals"] or Decimal(0)) * exposure)),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    moved = [m for m in _METRICS if any(pk.metric is m for pk in picks)]
    p_goal: Decimal | None = None
    if xg:
        p_goal = prob_at_least_mixture((new.per90["goals"] or Decimal(0)) * ctx, dist, 1)
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=POSITION_MISMATCH_KEY,
                headline=(
                    f"{inp.player.name}, usually {_with_article(POSITION_NAMES[usual_pos])}, "
                    f"is set to play as {POSITION_NAMES[pos]}."
                ),
            )
        ],
        evidence=_build_evidence(inp, total, new, usual, changes, moved, dist, p_goal),
        features=features,
        estimates=estimates,
    )


POSITION_MISMATCH = StrategySkill(
    key=POSITION_MISMATCH_KEY,
    version=POSITION_MISMATCH_VERSION,
    name="Position mismatch",
    description=(
        "Detects a player picked in a different position group (GK, DEF, MID, FWD) from his usual "
        "one, in any direction, except the defender-to-attacker case. Blends the role group history "
        "with positional priors (the defender-to-attacker shrinkage) and estimates shots, shots on "
        "target, goal, assist, passes and tackles probabilities for markets whose rate moves by more "
        "than 15%, OVER or YES when it rises and UNDER or NO when it falls."
    ),
    plain_description=(
        "A player is picked to play somewhere different from his usual position, "
        "which can change what he does on the pitch."
    ),
    relevant_markets=(
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES",
    ),
    evaluate=evaluate_position_mismatch,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
