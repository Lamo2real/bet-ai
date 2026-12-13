"""Strategy skill: opponent-weakness, v1.1.0.

Plain idea: the opponent lets in a lot exactly where this player does most of
his work (for example many shots down its left side, facing a right winger).
We scale the player's own per-90 rates by how leaky the opponent is in his
zones and let the value check decide whether any price is worth it.

A weak zone alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    trigger  : weakness index in the player's main zone >= 1.25, over 6 to 10 opponent matches
    weak     : a metric whose main-zone index is usable and >= 1.25
    metric   : the trigger's own market uses the trigger metric; every other market uses
               its first weak metric. A market with no weak metric gets no estimate.
    shrunk   = 1 + (index - 1) * matches / (matches + 10)
    mult     = sum(zoneShare * shrunk) + (1 - sum(zoneShare)) * 1, clamped to 0.6 to 1.6
               (a market whose mult is not above 1 gets no estimate)
    w        = roleMinutes / (roleMinutes + 900)
    rate90   = w * own per-90 rate + (1 - w) * role-group prior (role group of his match position)
    lambda   = rate90 * expectedMinutes / 90 * mult
    P(X >= k) from a Poisson distribution with mean lambda, kept within 0.0001 to 0.9999.

The zone multiplier replaces the generic team and opponent context multiplier
(``context.multiplier``), it is never stacked on top of it.

The shrinkage strengths, priors and limits are illustrative starting values, NOT fitted
on licensed data yet. They must be validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import ROUND_HALF_EVEN, Decimal
from types import MappingProxyType
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold, poisson_at_least
from .positions import POSITION_NAMES, role_group_of
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    PitchZone,
    RoleGroup,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    ZoneMetric,
    ZoneUsage,
    ZoneWeakness,
    input_observation_times,
)

OPPONENT_WEAKNESS_KEY = "opponent-weakness"
OPPONENT_WEAKNESS_VERSION = "1.1.0"


class _Thresholds(NamedTuple):
    #: Weakness index in the player's main zone needed to trigger (25% above league average).
    trigger_index: Decimal
    #: The index must cover at least this many opponent matches.
    min_opponent_matches: int
    #: And at most this many (the spec reads "over the last 10 matches").
    max_opponent_matches: int
    #: Statistics (player stats, zone weakness, zone usage) older than this are stale.
    max_stats_age_days: int
    #: Lineup or role information older than this is stale (shared gate, as defender-to-attacker).
    max_lineup_age_minutes: int
    #: A zone counts as "his zone" only with at least this share of his actions, and a unique top.
    min_main_zone_share: Decimal
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Minutes in the role group of the match position needed for trustworthy own rates.
    min_role_minutes: int
    #: Opponent matches at which the raw index and "league average" (1.0) get equal weight.
    index_prior_strength_matches: int
    #: Role minutes at which the player's own rates and the role-group prior get equal weight.
    rate_prior_strength_minutes: int
    #: Limits for the zone multiplier.
    multiplier_min: Decimal
    multiplier_max: Decimal


OW_THRESHOLDS = _Thresholds(
    trigger_index=Decimal("1.25"),
    min_opponent_matches=6,
    max_opponent_matches=10,
    max_stats_age_days=7,
    max_lineup_age_minutes=120,
    min_main_zone_share=Decimal("0.25"),
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_role_minutes=450,
    index_prior_strength_matches=10,
    rate_prior_strength_minutes=900,
    multiplier_min=Decimal("0.6"),
    multiplier_max=Decimal("1.6"),
)

#: Plain names for zones, from the attacking player's point of view (plain words first).
ZONE_NAMES: MappingProxyType[PitchZone, str] = MappingProxyType(
    {
        "LEFT_WING": "left wing (the opponent's right side)",
        "LEFT_HALF_SPACE": "inside-left channel (left half-space)",
        "CENTRE": "centre",
        "RIGHT_HALF_SPACE": "inside-right channel (right half-space)",
        "RIGHT_WING": "right wing (the opponent's left side)",
    }
)

_METRIC_NAMES: MappingProxyType[ZoneMetric, str] = MappingProxyType(
    {
        "SHOTS": "shots",
        "SHOTS_ON_TARGET": "shots on target",
        "GOALS": "goals",
        "CHANCES_CREATED": "chances",
        "CROSSES": "crosses",
    }
)

_Market = Literal["PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER", "PLAYER_ASSIST"]

#: Which conceded metric moves which market, best match first (the first one present is used).
MARKET_METRICS: MappingProxyType[_Market, tuple[ZoneMetric, ...]] = MappingProxyType(
    {
        "PLAYER_SHOTS": ("SHOTS",),
        "PLAYER_SHOTS_ON_TARGET": ("SHOTS_ON_TARGET", "SHOTS"),
        "ANYTIME_GOALSCORER": ("GOALS", "SHOTS_ON_TARGET", "SHOTS"),
        "PLAYER_ASSIST": ("CHANCES_CREATED", "CROSSES"),
    }
)

#: Market a trigger metric speaks to most directly (used for the headline and sensitivity).
_METRIC_MARKET: MappingProxyType[ZoneMetric, _Market] = MappingProxyType(
    {
        "SHOTS": "PLAYER_SHOTS",
        "SHOTS_ON_TARGET": "PLAYER_SHOTS_ON_TARGET",
        "GOALS": "ANYTIME_GOALSCORER",
        "CHANCES_CREATED": "PLAYER_ASSIST",
        "CROSSES": "PLAYER_ASSIST",
    }
)

#: Stable feature key suffix per market.
_MARKET_SLUG: MappingProxyType[_Market, str] = MappingProxyType(
    {
        "PLAYER_SHOTS": "shots",
        "PLAYER_SHOTS_ON_TARGET": "shots_on_target",
        "ANYTIME_GOALSCORER": "goals",
        "PLAYER_ASSIST": "assists",
    }
)

_MARKET_ORDER: tuple[_Market, ...] = (
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "ANYTIME_GOALSCORER",
    "PLAYER_ASSIST",
)
_METRIC_ORDER: tuple[ZoneMetric, ...] = ("SHOTS", "SHOTS_ON_TARGET", "GOALS", "CHANCES_CREATED", "CROSSES")
_ZONE_ORDER: tuple[PitchZone, ...] = (
    "LEFT_WING",
    "LEFT_HALF_SPACE",
    "CENTRE",
    "RIGHT_HALF_SPACE",
    "RIGHT_WING",
)
_LINES: MappingProxyType[_Market, tuple[str | None, ...]] = MappingProxyType(
    {
        "PLAYER_SHOTS": ("0.5", "1.5", "2.5"),
        "PLAYER_SHOTS_ON_TARGET": ("0.5", "1.5"),
        "ANYTIME_GOALSCORER": (None,),
        "PLAYER_ASSIST": (None,),
    }
)

_PROB_MIN = Decimal("0.0001")
_PROB_MAX = Decimal("0.9999")

_FUTURE = "Some data is dated after the decision time. We never use information from the future."


class _Rates(NamedTuple):
    shots: Decimal
    shots_on_target: Decimal
    goals: Decimal
    assists: Decimal

    def of(self, market: _Market) -> Decimal:
        if market == "PLAYER_SHOTS":
            return self.shots
        if market == "PLAYER_SHOTS_ON_TARGET":
            return self.shots_on_target
        if market == "ANYTIME_GOALSCORER":
            return self.goals
        return self.assists


#: Per-90 priors per role group (illustrative, to be re-fitted on licensed data).
ROLE_GROUP_PRIORS: MappingProxyType[RoleGroup, _Rates] = MappingProxyType(
    {
        "ATTACKING": _Rates(Decimal("2.2"), Decimal("0.8"), Decimal("0.3"), Decimal("0.15")),
        "MIDFIELD": _Rates(Decimal("1.1"), Decimal("0.35"), Decimal("0.08"), Decimal("0.12")),
        "DEFENSIVE": _Rates(Decimal("0.6"), Decimal("0.18"), Decimal("0.04"), Decimal("0.06")),
        "GOALKEEPER": _Rates(Decimal("0.01"), Decimal("0.005"), Decimal("0.001"), Decimal("0.002")),
    }
)


class _MainZone(NamedTuple):
    zone: PitchZone
    usage: ZoneUsage


def _later(a: str, b: str) -> bool:
    a_ms, b_ms = parse_ms(a), parse_ms(b)
    return a_ms is not None and b_ms is not None and a_ms > b_ms


def _latest_weakness(inp: StrategyInput) -> dict[tuple[PitchZone, ZoneMetric], ZoneWeakness]:
    """Latest entry per (zone, metric). Older duplicates are superseded and ignored."""
    out: dict[tuple[PitchZone, ZoneMetric], ZoneWeakness] = {}
    for w in inp.opponent.zone_weakness:
        key = (w.zone, w.metric)
        if key not in out or _later(w.observed_at_utc, out[key].observed_at_utc):
            out[key] = w
    return out


def _latest_usage(inp: StrategyInput) -> dict[PitchZone, ZoneUsage]:
    """Latest usage entry per zone."""
    out: dict[PitchZone, ZoneUsage] = {}
    for u in inp.zone_usage:
        if u.zone not in out or _later(u.observed_at_utc, out[u.zone].observed_at_utc):
            out[u.zone] = u
    return out


def _main_zone(usage: dict[PitchZone, ZoneUsage]) -> _MainZone | None:
    """The zone with the largest share, if it is unique and large enough. Otherwise unknown."""
    t = OW_THRESHOLDS
    if not usage or any(u.share < 0 or u.share > 1 for u in usage.values()):
        return None
    ranked = sorted(usage.values(), key=lambda u: (-u.share, _ZONE_ORDER.index(u.zone)))
    top = ranked[0]
    if top.share < t.min_main_zone_share:
        return None
    if len(ranked) > 1 and ranked[1].share == top.share:
        return None
    return _MainZone(top.zone, top)


def _usable(w: ZoneWeakness | None) -> bool:
    t = OW_THRESHOLDS
    return (
        w is not None
        and w.weakness_index >= 0
        and t.min_opponent_matches <= w.matches <= t.max_opponent_matches
    )


def _shrunk_index(w: ZoneWeakness, effect_scale: Decimal = Decimal(1)) -> Decimal:
    """Pull the raw index towards league average (1.0) when it rests on few matches."""
    n = dec(w.matches)
    weight = n / (n + OW_THRESHOLDS.index_prior_strength_matches)
    return 1 + (w.weakness_index - 1) * weight * effect_scale


def _weak(w: ZoneWeakness | None) -> bool:
    """Usable and at or above the trigger level: the opponent is clearly weak on this metric."""
    return w is not None and _usable(w) and w.weakness_index >= OW_THRESHOLDS.trigger_index


def _market_metric(
    market: _Market,
    main: PitchZone,
    weakness: dict[tuple[PitchZone, ZoneMetric], ZoneWeakness],
    trigger: ZoneMetric,
) -> ZoneMetric | None:
    """Metric that moves this market, or None when the opponent is not weak on any of its metrics.

    The trigger's own market always uses the trigger metric, so the headline, the evidence and
    the estimate speak about the same weakness. Other markets use their first weak metric.
    """
    if _METRIC_MARKET[trigger] == market:
        return trigger
    for metric in MARKET_METRICS[market]:
        if _weak(weakness.get((main, metric))):
            return metric
    return None


def _zone_multiplier(
    metric: ZoneMetric,
    usage: dict[PitchZone, ZoneUsage],
    weakness: dict[tuple[PitchZone, ZoneMetric], ZoneWeakness],
    effect_scale: Decimal = Decimal(1),
) -> Decimal:
    """Share-weighted zone matchup. Zones without usable data count as league average (1.0)."""
    t = OW_THRESHOLDS
    total = sum((u.share for u in usage.values()), Decimal(0))
    norm = total if total > 1 else Decimal(1)
    acc = Decimal(0)
    for zone in _ZONE_ORDER:
        u = usage.get(zone)
        if u is None:
            continue
        w = weakness.get((zone, metric))
        index = _shrunk_index(w, effect_scale) if w is not None and _usable(w) else Decimal(1)
        acc += u.share / norm * index
    covered = total / norm
    acc += (1 - covered) * 1
    return max_dec(t.multiplier_min, min_dec(t.multiplier_max, acc))


def _role_history(inp: StrategyInput) -> RoleHistory | None:
    return inp.history.get(role_group_of(inp.match_role.position))


def _abstain_reasons(
    inp: StrategyInput,
    weakness: dict[tuple[PitchZone, ZoneMetric], ZoneWeakness],
    usage: dict[PitchZone, ZoneUsage],
    main: _MainZone | None,
) -> list[str]:
    t = OW_THRESHOLDS
    reasons: list[str] = []
    max_stats_minutes = t.max_stats_age_days * 24 * 60

    # Leakage guard: nothing anywhere in the input may be dated after the decision time.
    now_ms = parse_ms(inp.now)
    if now_ms is not None:
        for stamp in input_observation_times(inp):
            stamp_ms = parse_ms(stamp)
            if stamp_ms is not None and stamp_ms > now_ms:
                reasons.append(_FUTURE)
                break

    # Zone data: the core of this skill.
    if not weakness:
        reasons.append("We have no data on where the opponent concedes (no zone data).")
    if main is None:
        reasons.append(
            "We do not know which part of the pitch he mainly plays in, so we cannot match him "
            "against the opponent's weak spots."
        )
    elif weakness:
        in_zone = [weakness[(main.zone, m)] for m in _METRIC_ORDER if (main.zone, m) in weakness]
        usable = [w for w in in_zone if _usable(w)]
        if not in_zone:
            reasons.append(f"We have no data on what the opponent concedes in the {ZONE_NAMES[main.zone]}.")
        elif not usable:
            if any(w.matches < t.min_opponent_matches for w in in_zone):
                reasons.append(
                    "The opponent's zone figures rest on too few matches "
                    f"(fewer than {t.min_opponent_matches})."
                )
            if any(w.matches > t.max_opponent_matches for w in in_zone):
                reasons.append(
                    f"The opponent's zone figures cover more than their last {t.max_opponent_matches} "
                    "matches, so they may not reflect the current team."
                )
            if any(w.weakness_index < 0 for w in in_zone):
                reasons.append("The opponent's zone figures contain an impossible (negative) value.")
        elif max(w.weakness_index for w in usable) < t.trigger_index:
            reasons.append(
                f"The opponent is not clearly weak in the {ZONE_NAMES[main.zone]}, where he plays most "
                "(less than 25% above the league average)."
            )

    # Freshness of every statistic we read.
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    else:
        stats_age = minutes_between(inp.timestamps.stats_at_utc, inp.now)
        if stats_age is None or stats_age > max_stats_minutes:
            reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    for w in weakness.values():
        age = minutes_between(w.observed_at_utc, inp.now)
        if age is None or age > max_stats_minutes:
            reasons.append(
                f"The opponent's zone figures are too old (older than {t.max_stats_age_days} days)."
            )
            break
    for u in usage.values():
        age = minutes_between(u.observed_at_utc, inp.now)
        if age is None or age > max_stats_minutes:
            reasons.append(f"His zone figures are too old (older than {t.max_stats_age_days} days).")
            break

    # Shared gates on lineup, role and playing time.
    lineup_at = inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc
    lineup_age = minutes_between(lineup_at, inp.now)
    if lineup_age is None or lineup_age > t.max_lineup_age_minutes:
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    if inp.lineup_status == "UNKNOWN":
        reasons.append("There is no lineup yet, not even an expected one.")
    if inp.match_role.certainty == "UNCERTAIN" and inp.lineup_status != "CONFIRMED":
        reasons.append("We are unsure about his role and the lineup is not official yet.")
    if inp.match_role.position == "GK":
        reasons.append("Goalkeepers are not covered by this skill.")
    if inp.expected_minutes.certainty < t.min_minutes_certainty:
        reasons.append("We are too unsure how long he will play.")
    if inp.expected_minutes.minutes < t.min_expected_minutes:
        reasons.append(f"He is expected to play fewer than {t.min_expected_minutes} minutes.")
    role = _role_history(inp)
    role_minutes = role.minutes if role is not None else Decimal(0)
    if role_minutes < t.min_role_minutes:
        reasons.append(
            f"Not enough past playing time in this kind of role to judge him "
            f"({dec_to_string(role_minutes)} minutes, we need {t.min_role_minutes})."
        )
    return reasons


def _history_weight(role: RoleHistory) -> Decimal:
    m = max_dec(Decimal(0), role.minutes)
    return m / (m + OW_THRESHOLDS.rate_prior_strength_minutes)


def _own_rates(role: RoleHistory, group: RoleGroup) -> _Rates:
    """Own per-90 rates blended with the role-group prior, so a short history counts less."""
    m = role.minutes
    prior = ROLE_GROUP_PRIORS[group]
    weight = _history_weight(role)

    def blend(count: int, prior_rate: Decimal) -> Decimal:
        own = dec(count) / m * 90 if m > 0 else Decimal(0)
        return weight * own + (1 - weight) * prior_rate

    shots = blend(role.shots, prior.shots)
    return _Rates(
        shots=shots,
        shots_on_target=min_dec(blend(role.shots_on_target, prior.shots_on_target), shots),
        goals=blend(role.goals, prior.goals),
        assists=blend(role.assists, prior.assists),
    )


def _percent_above(index: Decimal) -> str:
    return dec_to_string(to_places((index - 1) * 100, 0, ROUND_HALF_EVEN))


def _percent(share: Decimal) -> str:
    return dec_to_string(to_places(share * 100, 0, ROUND_HALF_EVEN))


def _build_evidence(
    inp: StrategyInput,
    main: _MainZone,
    trigger: ZoneWeakness,
    rates: _Rates,
    multipliers: dict[_Market, Decimal],
    metrics: dict[_Market, ZoneMetric],
) -> list[Evidence]:
    p = inp.player
    pos = inp.match_role.position
    role = inp.match_role
    zone = ZONE_NAMES[main.zone]
    skill_source = f"{OPPONENT_WEAKNESS_KEY} v{OPPONENT_WEAKNESS_VERSION}"
    stats_at = inp.timestamps.stats_at_utc or inp.now
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"Over their last {trigger.matches} matches, {inp.opponent.name} allowed about "
                f"{_percent_above(trigger.weakness_index)}% more {_METRIC_NAMES[trigger.metric]} than the "
                f"league average in the {zone}."
            ),
            source=trigger.source,
            observed_at_utc=trigger.observed_at_utc,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"About {_percent(main.usage.share)}% of {p.name}'s actions happen in the {zone} "
                f"(over {main.usage.matches} matches)."
            ),
            source=main.usage.source,
            observed_at_utc=main.usage.observed_at_utc,
        ),
    ]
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
                    "From the shape of the lineup we think he will play as "
                    f"{POSITION_NAMES[pos]} ({pos}). The lineup does not say this directly."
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
                f"We think {inp.opponent.name}'s weakness in the {zone} will give him more chances than "
                "usual, because that is where he does most of his work. This is our reading of the "
                "matchup, not a confirmed fact. It replaces the general opponent strength in our "
                "numbers, so the two are not counted twice."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    parts = [
        f"{_METRIC_NAMES_BY_MARKET[market]} x{dec_to_string(to_places(mult, 2))} "
        f"(from {_METRIC_NAMES[metrics[market]]} allowed)"
        for market, mult in multipliers.items()
    ]
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=(
                f"His own rates in this kind of role: about {dec_to_string(to_places(rates.shots, 2))} "
                f"shots and {dec_to_string(to_places(rates.shots_on_target, 2))} shots on target per 90 "
                "minutes (blended with a typical rate for the role, so a short history counts "
                f"less). Our matchup adjustment: {', '.join(parts)}. Markets where the opponent is "
                "not clearly weak get no estimate from this skill."
            ),
            source=skill_source,
            observed_at_utc=stats_at,
        )
    )
    return evidence


_METRIC_NAMES_BY_MARKET: MappingProxyType[_Market, str] = MappingProxyType(
    {
        "PLAYER_SHOTS": "shots",
        "PLAYER_SHOTS_ON_TARGET": "shots on target",
        "ANYTIME_GOALSCORER": "goals",
        "PLAYER_ASSIST": "assists",
    }
)


def _estimate(
    market: MarketType, line: str | None, selection: Literal["OVER", "YES"], p: Decimal
) -> MarketEstimate:
    bounded = max_dec(_PROB_MIN, min_dec(_PROB_MAX, p))
    return MarketEstimate(market=market, line=line, selection=selection, probability=fmt4(bounded))


@core_context
def evaluate_opponent_weakness(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    weakness = _latest_weakness(inp)
    usage = _latest_usage(inp)
    main = _main_zone(usage)
    reasons = _abstain_reasons(inp, weakness, usage, main)
    role = _role_history(inp)
    if reasons or main is None or role is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons or ["Required data is missing."])

    usable = [
        weakness[(main.zone, m)]
        for m in _METRIC_ORDER
        if (main.zone, m) in weakness and _usable(weakness[(main.zone, m)])
    ]
    # Strongest weakness in his main zone (ties: the first metric in a fixed order).
    trigger = max(usable, key=lambda w: (w.weakness_index, -_METRIC_ORDER.index(w.metric)))

    group = role_group_of(inp.match_role.position)
    rates = _own_rates(role, group)
    minutes = inp.expected_minutes.minutes
    metrics: dict[_Market, ZoneMetric] = {}
    multipliers: dict[_Market, Decimal] = {}
    lambdas: dict[_Market, Decimal] = {}
    for market in _MARKET_ORDER:
        metric = _market_metric(market, main.zone, weakness, trigger.metric)
        if metric is None:
            continue
        mult = _zone_multiplier(metric, usage, weakness)
        # Strong zones elsewhere can cancel the weakness. Then this skill has nothing to say here.
        if mult <= 1:
            continue
        metrics[market] = metric
        multipliers[market] = mult
        lambdas[market] = rates.of(market) * minutes / 90 * mult

    head = _METRIC_MARKET[trigger.metric]
    if head not in lambdas:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                f"{inp.opponent.name} are weak in the {ZONE_NAMES[main.zone]}, but he spends a lot of "
                "time in zones where they are strong, so overall the matchup is not in his favour."
            ],
        )

    estimates: list[MarketEstimate] = []
    for market, lam in lambdas.items():
        for line in _LINES[market]:
            if line is None:
                estimates.append(_estimate(market, None, "YES", poisson_at_least(lam, 1)))
            else:
                estimates.append(
                    _estimate(market, line, "OVER", poisson_at_least(lam, over_line_threshold(line)))
                )

    # Sensitivity on the market the trigger speaks to: minutes +-15%, zone effect half or one and a half.
    head_metric = metrics[head]  # always the trigger metric

    def p_head(mins: Decimal, scale: Decimal) -> Decimal:
        mult = _zone_multiplier(head_metric, usage, weakness, scale)
        return poisson_at_least(rates.of(head) * mins / 90 * mult, 1)

    base = poisson_at_least(lambdas[head], 1)
    low = p_head(minutes * Decimal("0.85"), Decimal("0.5"))
    high = p_head(min(Decimal(90), minutes * Decimal("1.15")), Decimal("1.5"))
    sensitivity = (high - low) / (base * 2) if base > 0 else Decimal(1)

    features: list[StrategyFeature] = [
        StrategyFeature(key="opponent.zone", value=main.zone),
        StrategyFeature(key="opponent.zone_weakness", value=fmt4(trigger.weakness_index)),
        StrategyFeature(key="opponent.zone_metric", value=trigger.metric),
        StrategyFeature(key="opponent.zone_matches", value=trigger.matches),
        StrategyFeature(key="player.zone_share", value=fmt4(main.usage.share)),
        StrategyFeature(key="player.zone_matches", value=main.usage.matches),
        StrategyFeature(key="role.match_position", value=inp.match_role.position),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="history.role_group", value=role_group_of(inp.match_role.position)),
        StrategyFeature(key="history.role_minutes", value=role.minutes),
        StrategyFeature(key="history.role_appearances", value=role.appearances),
        StrategyFeature(key="model.history_weight", value=fmt4(_history_weight(role))),
        StrategyFeature(key="history.shots_per90", value=fmt4(rates.shots)),
        StrategyFeature(key="history.shots_on_target_per90", value=fmt4(rates.shots_on_target)),
        StrategyFeature(key="history.goals_per90", value=fmt4(rates.goals)),
        StrategyFeature(key="history.assists_per90", value=fmt4(rates.assists)),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        *(
            StrategyFeature(key=f"opponent.zone_multiplier_{_MARKET_SLUG[m]}", value=fmt4(multipliers[m]))
            for m in multipliers
        ),
        *(StrategyFeature(key=f"opponent.zone_metric_{_MARKET_SLUG[m]}", value=metrics[m]) for m in metrics),
        *(StrategyFeature(key=f"opponent.lambda_{_MARKET_SLUG[m]}", value=fmt4(lambdas[m])) for m in lambdas),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    headline = (
        f"{inp.opponent.name} allow {_percent_above(trigger.weakness_index)}% more "
        f"{_METRIC_NAMES[trigger.metric]} than average in the {ZONE_NAMES[main.zone]}, "
        f"where {inp.player.name} plays most."
    )
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[StrategySignal(key=OPPONENT_WEAKNESS_KEY, headline=headline)],
        evidence=_build_evidence(inp, main, trigger, rates, multipliers, metrics),
        features=features,
        estimates=estimates,
    )


OPPONENT_WEAKNESS = StrategySkill(
    key=OPPONENT_WEAKNESS_KEY,
    version=OPPONENT_WEAKNESS_VERSION,
    name="Opponent weakness",
    description=(
        "Triggers when the opponent's conceded rate in the player's main pitch zone is at least 25% "
        "above league average over 6 to 10 matches. Scales the player's per-90 rates in the role "
        "group of his match position (blended with role-group priors) by a share-weighted, "
        "sample-shrunk zone multiplier (replacing the generic context multiplier) and estimates "
        "probabilities with a Poisson baseline, only for markets whose own metric shows the weakness."
    ),
    plain_description=(
        "The other team lets in a lot exactly where this player usually plays, "
        "for example down the side a winger attacks. He may get more chances than usual."
    ),
    relevant_markets=(
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST",
    ),
    evaluate=evaluate_opponent_weakness,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
