"""Strategy skill: defender-to-attacker, v1.1.0.

Plain idea: a player who usually defends is picked to play in attack. The
bookmaker may still price him like a defender (few shots, rarely scores). We
estimate his chances in the new role and let the value check decide.

A role change alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    rate90  = w * playerAttackingRate90 + (1 - w) * positionalPrior * DEFENDER_ADJUSTMENT
    w       = attackingMinutes / (attackingMinutes + PRIOR_STRENGTH_MINUTES)
    P(X >= k) = sum_i w_i * Poisson(rate90 * m_i / 90 * contextMultiplier) tail at k

Minutes are a small mixture (m_i, w_i) built from his recent matches and the
lineup (``minutes.py``), not one number: averaging the probability over the
mixture avoids the upward bias of plugging in the average minutes (Jensen).

Goals: when his attacking-role history carries non-penalty expected goals
(npxG), npxG90 = w * ownNpxG90 + (1 - w) * positionalGoals90 (same shrinkage)
and P(score) = sum_i w_i * (1 - exp(-npxG90 * m_i / 90 * context)). Otherwise
lambda_goals = lambda_shots * conversion, where conversion blends the
player's own goals per shot with a positional prior.

The priors are illustrative starting values, NOT fitted on licensed data yet.
They must be re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType
from ..timeutil import minutes_between, parse_ms
from .minutes import (
    MinutesDistribution,
    build_minutes_distribution,
    describe_distribution,
    distribution_words,
    mean_minutes,
    prob_at_least_mixture,
    scale_minutes,
)
from .poisson import over_line_threshold
from .positions import ATTACKING_POSITIONS, POSITION_NAMES, position_group_of
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
)

DEFENDER_TO_ATTACKER_KEY = "defender-to-attacker"
DEFENDER_TO_ATTACKER_VERSION = "1.1.0"


class _Thresholds(NamedTuple):
    #: Lineup or role information older than this is stale.
    max_lineup_age_minutes: int
    #: Statistics older than this are stale.
    max_stats_age_days: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Total career minutes in the history (all roles) needed to trust anything.
    min_history_minutes: int
    #: Attacking-role minutes at which player history and prior get equal weight.
    prior_strength_minutes: int
    #: Shots at which the player's own conversion and the prior get equal weight.
    conversion_prior_strength_shots: int
    #: Converted defenders are assumed less sharp than natural attackers: volume priors x 0.75.
    defender_volume_adjustment: Decimal
    #: And finishing (goals per shot) prior x 0.85.
    defender_conversion_adjustment: Decimal
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal


DTA_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_stats_age_days=14,
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_history_minutes=450,
    prior_strength_minutes=900,
    conversion_prior_strength_shots=30,
    defender_volume_adjustment=Decimal("0.75"),
    defender_conversion_adjustment=Decimal("0.85"),
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
)


class _Prior(NamedTuple):
    shots: Decimal
    shots_on_target: Decimal
    assists: Decimal
    conversion: Decimal


def _prior(shots: str, sot: str, assists: str, conversion: str) -> _Prior:
    return _Prior(Decimal(shots), Decimal(sot), Decimal(assists), Decimal(conversion))


#: Per-90 positional priors for attacking roles (illustrative, to be re-fitted).
ATTACKING_ROLE_PRIORS: MappingProxyType[str, _Prior] = MappingProxyType(
    {
        "ST": _prior("2.6", "0.95", "0.1", "0.13"),
        "CF": _prior("2.5", "0.9", "0.11", "0.13"),
        "SS": _prior("2.1", "0.75", "0.15", "0.12"),
        "LW": _prior("1.9", "0.65", "0.17", "0.1"),
        "RW": _prior("1.9", "0.65", "0.17", "0.1"),
        "AM": _prior("1.7", "0.6", "0.2", "0.09"),
    }
)

_SHOT_LINES = ("0.5", "1.5", "2.5")
_SOT_LINES = ("0.5", "1.5")


class _Rates(NamedTuple):
    shots: Decimal
    shots_on_target: Decimal
    assists: Decimal
    conversion: Decimal
    #: Blended non-penalty expected goals per 90. None = no npxG in his attacking history.
    npxg: Decimal | None = None


def empty_role_history() -> RoleHistory:
    """A role history with no matches (used when a role group is missing)."""
    return RoleHistory(appearances=0, minutes=Decimal(0), shots=0, shots_on_target=0, goals=0, assists=0)


def _optional_sum(histories: list[RoleHistory], attr: str) -> Decimal | None:
    """Total of an optional number, None when any group with minutes lacks it."""
    total = Decimal(0)
    for h in histories:
        value: Decimal | None = getattr(h, attr)
        if value is None:
            if h.minutes > 0:
                return None
            continue
        total += value
    return total


def sum_role_history(inp: StrategyInput) -> RoleHistory:
    """Totals over every role group in the player's history."""
    histories = list(inp.history.values())
    return RoleHistory(
        appearances=sum(h.appearances for h in histories),
        minutes=sum((h.minutes for h in histories), Decimal(0)),
        shots=sum(h.shots for h in histories),
        shots_on_target=sum(h.shots_on_target for h in histories),
        goals=sum(h.goals for h in histories),
        assists=sum(h.assists for h in histories),
        xg=_optional_sum(histories, "xg"),
        npxg=_optional_sum(histories, "npxg"),
    )


def has_npxg(hist: RoleHistory) -> bool:
    """True when the history has minutes and the provider supplied npxG for them."""
    return hist.minutes > 0 and hist.npxg is not None


def npxg_per90(hist: RoleHistory) -> Decimal:
    """Non-penalty expected goals per 90 (0 without minutes or npxG)."""
    if hist.npxg is None or hist.minutes <= 0:
        return Decimal(0)
    return hist.npxg / hist.minutes * 90


def no_minutes_reason() -> str:
    """Abstain reason shared by the role skills when the minutes mixture cannot be built."""
    return "We have no past minutes and no lineup, so we cannot tell how long he will play."


def minutes_evidence(inp: StrategyInput, dist: MinutesDistribution, skill_source: str) -> list[Evidence]:
    """Evidence for a history-built minutes mixture: the record (STATISTIC), then our reading."""
    if dist.source != "HISTORY":
        return []
    stats_at = inp.timestamps.stats_at_utc or inp.now
    record = f"In his last {dist.matches} matches"
    if dist.full_match_share is not None:
        pct = dec_to_string(to_places(dist.full_match_share * 100, 0))
        record += f" he played the full match in {pct}% of his starts"
        if dist.typical_sub_minute is not None:
            record += (
                f" and was taken off after about {dec_to_string(dist.typical_sub_minute)} minutes otherwise"
            )
    else:
        record += " he started too rarely to show a pattern"
    reading = (
        f"We expect one of these if he plays: {distribution_words(dist)}. We average the chances "
        "over these cases instead of using one minutes number."
    )
    if dist.did_not_play_share > 0:
        left_out = dec_to_string(to_places(dist.did_not_play_share * 100, 0))
        reading += (
            f" We leave out the {left_out}% chance that he does not play at all, because player bets "
            "are normally void (stake returned) then. Check the bookmaker's rules."
        )
    return [
        Evidence(kind="STATISTIC", text=f"{record}.", source="minutes history", observed_at_utc=stats_at),
        Evidence(
            kind="INFERENCE",
            text=f"{reading} This is our estimate, not a fact.",
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]


def xg_evidence(
    inp: StrategyInput, hist: RoleHistory, where: str, p_goal: Decimal, skill_source: str
) -> list[Evidence]:
    """npxG evidence: the provider's number is a FACT, the scoring chance we derive is INFERENCE."""
    if hist.npxg is None:
        return []
    stats_at = inp.timestamps.stats_at_utc or inp.now
    per90_text = dec_to_string(to_places(npxg_per90(hist), 2))
    return [
        Evidence(
            kind="FACT",
            text=(
                f"The data provider records {dec_to_string(to_places(hist.npxg, 2))} non-penalty "
                f"expected goals (npxG) for him in {dec_to_string(hist.minutes)} minutes {where} "
                f"({per90_text} per 90 minutes)."
            ),
            source="player history",
            observed_at_utc=stats_at,
        ),
        Evidence(
            kind="INFERENCE",
            text=(
                "Expected goals measure the quality of his chances. Blended with a typical player "
                f"in this role, they give about a {dec_to_string(to_places(p_goal * 100, 0))}% "
                "chance that he scores at least once. This is a model estimate, not a fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]


def defender_to_attacker_triggers(inp: StrategyInput) -> bool:
    """True when the trigger applies: usual position is a defender, match position attacks."""
    return (
        position_group_of(inp.player.usual_position) == "DEF"
        and inp.match_role.position in ATTACKING_POSITIONS
    )


def _abstain_reasons(inp: StrategyInput, total: RoleHistory) -> list[str]:
    t = DTA_THRESHOLDS
    reasons: list[str] = []
    # Leakage guard: nothing may be observed after the decision time.
    now_ms = parse_ms(inp.now)
    observed = (
        inp.timestamps.lineup_at_utc,
        inp.timestamps.stats_at_utc,
        inp.match_role.observed_at_utc,
    )
    if now_ms is not None:
        for stamp in observed:
            stamp_ms = None if stamp is None else parse_ms(stamp)
            if stamp_ms is not None and stamp_ms > now_ms:
                reasons.append(
                    "Some data is dated after the decision time. We never use information from the future."
                )
                break
    lineup_at = inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc
    lineup_age = minutes_between(lineup_at, inp.now)
    if lineup_age is None or lineup_age > t.max_lineup_age_minutes:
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


def per90(count: int, minutes: Decimal) -> Decimal:
    """Per 90 rate of a total over ``minutes`` (0 when there are no minutes)."""
    return dec(count) / minutes * 90 if minutes > 0 else Decimal(0)


def history_weight(minutes: Decimal) -> Decimal:
    """Shrinkage weight of the player's own history: minutes / (minutes + prior strength)."""
    return minutes / (minutes + DTA_THRESHOLDS.prior_strength_minutes)


def blend_rate(own_rate90: Decimal, prior_rate90: Decimal, weight: Decimal) -> Decimal:
    """Blend the player's own per 90 rate with a positional prior: w * own + (1 - w) * prior."""
    return weight * own_rate90 + (1 - weight) * prior_rate90


def blended_conversion(total: RoleHistory, prior_conversion: Decimal) -> Decimal:
    """Goals per shot: career conversion blended with a prior, v = shots / (shots + 30)."""
    s = dec(total.shots)
    cw = s / (s + DTA_THRESHOLDS.conversion_prior_strength_shots)
    own_conversion = dec(total.goals) / s if s > 0 else Decimal(0)
    return cw * own_conversion + (1 - cw) * prior_conversion


def _blended_rates(
    inp: StrategyInput,
    position: str,
    total: RoleHistory,
    scale: Decimal = Decimal(1),
) -> tuple[_Rates, Decimal]:
    t = DTA_THRESHOLDS
    prior = ATTACKING_ROLE_PRIORS[position]
    att = inp.history.get("ATTACKING") or empty_role_history()
    m = att.minutes
    weight = history_weight(m)

    def blend(count: int, prior_rate: Decimal) -> Decimal:
        return blend_rate(per90(count, m), prior_rate * t.defender_volume_adjustment * scale, weight)

    shots = blend(att.shots, prior.shots)
    shots_on_target = min_dec(blend(att.shots_on_target, prior.shots_on_target), shots)
    assists = blend(att.assists, prior.assists)

    conversion = blended_conversion(total, prior.conversion * t.defender_conversion_adjustment * scale)
    npxg: Decimal | None = None
    if has_npxg(att):
        prior_goals = (
            prior.shots * t.defender_volume_adjustment * prior.conversion * t.defender_conversion_adjustment
        )
        npxg = blend_rate(npxg_per90(att), prior_goals * scale, weight)
    return _Rates(shots, shots_on_target, assists, conversion, npxg), weight


def context_multiplier(inp: StrategyInput) -> Decimal:
    """Team attack index times opponent defence weakness, clamped to 0.6 to 1.6 (1.0 if unknown)."""
    t = DTA_THRESHOLDS
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    return max_dec(t.context_min, min_dec(t.context_max, attack * weakness))


def _goals_per90(rates: _Rates) -> Decimal:
    """Goals per 90: blended npxG when available, else shots times conversion."""
    return rates.npxg if rates.npxg is not None else rates.shots * rates.conversion


def _goal_probability(rates: _Rates, dist: MinutesDistribution, ctx: Decimal) -> Decimal:
    """P(score at least once) = sum_i w_i * (1 - exp(-goals90 * m_i / 90 * ctx))."""
    return prob_at_least_mixture(_goals_per90(rates) * ctx, dist, 1)


def lineup_role_evidence(inp: StrategyInput) -> list[Evidence]:
    """Lineup evidence, FACT versus INFERENCE.

    Official lineup with a confirmed position: one FACT. Official lineup without a stated position:
    a FACT that he starts plus an INFERENCE about the position. Expected lineup: INFERENCE only.
    """
    p = inp.player
    pos = inp.match_role.position
    role = inp.match_role
    evidence: list[Evidence] = []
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
    return evidence


def _build_evidence(
    inp: StrategyInput, total: RoleHistory, rates: _Rates, dist: MinutesDistribution, p_goal: Decimal
) -> list[Evidence]:
    p = inp.player
    pos = inp.match_role.position
    stats_at = inp.timestamps.stats_at_utc or inp.now
    defence = inp.history.get("DEFENSIVE") or empty_role_history()
    skill_source = f"{DEFENDER_TO_ATTACKER_KEY} v{DEFENDER_TO_ATTACKER_VERSION}"
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"{p.name} usually plays as a {POSITION_NAMES[p.usual_position]}. "
                f"{dec_to_string(defence.minutes)} of his {dec_to_string(total.minutes)} "
                "recorded minutes were in defence."
            ),
            source="player history",
            observed_at_utc=stats_at,
        )
    ]
    evidence.extend(lineup_role_evidence(inp))
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                f"Playing as {POSITION_NAMES[pos]} usually means more shots and chances near "
                "goal than playing in defence. This is our reading of the tactics, "
                "not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=(
                f"Our estimate for this role: about {dec_to_string(to_places(rates.shots, 2))} "
                f"shots and {dec_to_string(to_places(rates.shots_on_target, 2))} shots on target "
                "per 90 minutes."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    if rates.npxg is not None:
        attacking = inp.history.get("ATTACKING") or empty_role_history()
        evidence.extend(xg_evidence(inp, attacking, "in attacking roles", p_goal, skill_source))
    evidence.extend(minutes_evidence(inp, dist, skill_source))
    return evidence


def _estimate(
    market: MarketType, line: str | None, selection: Literal["OVER", "YES"], p: Decimal
) -> MarketEstimate:
    return MarketEstimate(market=market, line=line, selection=selection, probability=fmt4(p))


@core_context
def evaluate_defender_to_attacker(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    if not defender_to_attacker_triggers(inp):
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=["This player is not a defender playing in an attacking role."],
        )
    total = sum_role_history(inp)
    reasons = _abstain_reasons(inp, total)
    dist = build_minutes_distribution(inp)
    if dist is None and not reasons:
        # Only when nothing else explains it (today the no-lineup reason always does).
        reasons.append(no_minutes_reason())
    if reasons or dist is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    pos = inp.match_role.position
    rates, weight = _blended_rates(inp, pos, total)
    ctx = context_multiplier(inp)
    minutes = inp.expected_minutes.minutes
    # The lambda features show the mean exposure; the probabilities average over the mixture.
    exposure = mean_minutes(dist) / 90 * ctx
    lambda_shots = rates.shots * exposure
    lambda_goals = _goals_per90(rates) * exposure
    p_goal = _goal_probability(rates, dist, ctx)

    estimates: list[MarketEstimate] = [
        *(
            _estimate(
                "PLAYER_SHOTS",
                line,
                "OVER",
                prob_at_least_mixture(rates.shots * ctx, dist, over_line_threshold(line)),
            )
            for line in _SHOT_LINES
        ),
        *(
            _estimate(
                "PLAYER_SHOTS_ON_TARGET",
                line,
                "OVER",
                prob_at_least_mixture(rates.shots_on_target * ctx, dist, over_line_threshold(line)),
            )
            for line in _SOT_LINES
        ),
        _estimate("ANYTIME_GOALSCORER", None, "YES", p_goal),
        _estimate("PLAYER_ASSIST", None, "YES", prob_at_least_mixture(rates.assists * ctx, dist, 1)),
    ]

    # Sensitivity: nudge minutes by 15% and priors by 20% both ways, see how P(goal) moves.
    base = p_goal
    low = _goal_probability(
        _blended_rates(inp, pos, total, Decimal("0.8"))[0], scale_minutes(dist, Decimal("0.85")), ctx
    )
    high = _goal_probability(
        _blended_rates(inp, pos, total, Decimal("1.2"))[0], scale_minutes(dist, Decimal("1.15")), ctx
    )
    sensitivity = (high - low) / (base * 2) if base > 0 else Decimal(1)

    attacking = inp.history.get("ATTACKING")
    goal_model = "NPXG" if rates.npxg is not None else "SHOTS_X_CONVERSION"
    features = [
        StrategyFeature(key="role.usual_group", value=position_group_of(inp.player.usual_position)),
        StrategyFeature(key="role.match_position", value=pos),
        StrategyFeature(key="role.position_change", value=True),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="history.total_minutes", value=total.minutes),
        StrategyFeature(key="history.total_appearances", value=total.appearances),
        StrategyFeature(
            key="history.attacking_minutes",
            value=attacking.minutes if attacking is not None else 0,
        ),
        StrategyFeature(key="model.history_weight", value=fmt4(weight)),
        StrategyFeature(key="model.shots_per90", value=fmt4(rates.shots)),
        StrategyFeature(key="model.shots_on_target_per90", value=fmt4(rates.shots_on_target)),
        StrategyFeature(key="model.assists_per90", value=fmt4(rates.assists)),
        StrategyFeature(key="model.conversion", value=fmt4(rates.conversion)),
        StrategyFeature(key="model.goal_model", value=goal_model),
        *(
            [StrategyFeature(key="model.npxg_per90", value=fmt4(rates.npxg))]
            if rates.npxg is not None
            else []
        ),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="minutes.distribution", value=describe_distribution(dist)),
        StrategyFeature(key="minutes.source", value=dist.source),
        StrategyFeature(key="minutes.did_not_play_share", value=fmt4(dist.did_not_play_share)),
        StrategyFeature(key="context.multiplier", value=fmt4(ctx)),
        StrategyFeature(key="model.lambda_shots", value=fmt4(lambda_shots)),
        StrategyFeature(key="model.lambda_goals", value=fmt4(lambda_goals)),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    usual = POSITION_NAMES[inp.player.usual_position]
    new_role = POSITION_NAMES[pos]
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=DEFENDER_TO_ATTACKER_KEY,
                headline=f"{inp.player.name}, usually a {usual}, is set to play as {new_role}.",
            )
        ],
        evidence=_build_evidence(inp, total, rates, dist, p_goal),
        features=features,
        estimates=estimates,
    )


DEFENDER_TO_ATTACKER = StrategySkill(
    key=DEFENDER_TO_ATTACKER_KEY,
    version=DEFENDER_TO_ATTACKER_VERSION,
    name="Defender to attacker",
    description=(
        "Detects a usual defender (CB, LB, RB, LWB, RWB) deployed in an attacking role "
        "(AM, SS, CF, ST, LW, RW) and estimates shots, shots on target, goal and assist "
        "probabilities with a Poisson baseline that blends attacking-role history with "
        "positional priors, averaged over a minutes mixture from his recent matches. Goals use "
        "blended non-penalty xG when the history has it."
    ),
    plain_description=(
        "A player who normally defends has been picked to play in attack. Bookmakers may "
        "still price him like a defender, so his odds to shoot or score could be too generous."
    ),
    relevant_markets=(
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "ANYTIME_GOALSCORER",
        "PLAYER_ASSIST",
    ),
    evaluate=evaluate_defender_to_attacker,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
