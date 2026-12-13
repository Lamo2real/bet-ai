"""Strategy skill: advanced-full-back, v1.1.0.

Plain idea: a full-back (LB or RB) is told to play much higher than usual, as a
wing-back, as a wide midfielder, or tucked inside into midfield. Higher up he
usually crosses, makes key passes and shoots more. The bookmaker may still price
him like a normal full-back. We estimate his chances in the advanced role and let
the value check decide.

A role change alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    own90   = player's own per-90 rate over his whole history (mostly as a full-back)
    rate90  = w * own90 * uplift[profile] + (1 - w) * prior[profile]
    w       = historyMinutes / (historyMinutes + PRIOR_STRENGTH_MINUTES)
    P(X >= k) = sum_i w_i * Poisson(rate90 * m_i / 90 * contextMultiplier) tail at k

Minutes are a small mixture (m_i, w_i) from his recent matches and the lineup
(``minutes.py``), so the probabilities are not biased upward by plugging in the
average minutes (Jensen).

Assists use a chance-based own rate: own90 = (assists90 + keyPasses90 * 0.12) / 2,
so the key pass numbers count as much as the (noisy) assist count.

The priors and uplifts are illustrative starting values, NOT fitted on licensed
data yet. They must be re-fitted and validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType, Position
from ..timeutil import minutes_between, parse_ms
from .defender_to_attacker import minutes_evidence, no_minutes_reason
from .minutes import (
    MinutesDistribution,
    build_minutes_distribution,
    describe_distribution,
    mean_minutes,
    prob_at_least_mixture,
    scale_minutes,
)
from .poisson import over_line_threshold
from .positions import POSITION_NAMES, position_group_of
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    RoleHistory,
    RoleInstruction,
    RoleInstructionFlag,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

ADVANCED_FULL_BACK_KEY = "advanced-full-back"
ADVANCED_FULL_BACK_VERSION = "1.1.0"

#: Usual positions this skill looks at.
FULL_BACK_POSITIONS: tuple[Position, ...] = ("LB", "RB")
#: Match positions that are higher up than full-back.
ADVANCED_POSITIONS: tuple[Position, ...] = ("LWB", "RWB", "LM", "RM")
#: Instruction flags that push a full-back forward.
ADVANCING_FLAGS: tuple[RoleInstructionFlag, ...] = ("OVERLAPPING", "INVERTED", "ONLY_WIDE_PLAYER_ON_SIDE")

#: How the advanced role is played. Decides which prior and uplift apply.
AdvancedProfile = Literal["WING_BACK", "WIDE_MIDFIELD", "INVERTED"]


class _Thresholds(NamedTuple):
    #: Lineup or role information older than this is stale.
    max_lineup_age_minutes: int
    #: Formation and role instructions older than this are stale.
    max_tactics_age_minutes: int
    #: Statistics older than this are stale.
    max_stats_age_days: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Total minutes in the history (all roles) needed to trust anything.
    min_history_minutes: int
    #: History minutes at which the player's own rate and the prior get equal weight.
    prior_strength_minutes: int
    #: Share of key passes assumed to become assists (illustrative).
    key_pass_assist_rate: Decimal
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal
    #: Highest probability any estimate may carry. Poisson tails are not a certainty.
    max_estimate_probability: Decimal
    #: Pass lines are left out when their probability falls outside this band, because pass
    #: counts are less spread out than Poisson and the tails would overstate the chance.
    pass_band_min: Decimal
    pass_band_max: Decimal


AFB_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_tactics_age_minutes=120,
    max_stats_age_days=14,
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_history_minutes=450,
    prior_strength_minutes=900,
    key_pass_assist_rate=Decimal("0.12"),
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
    max_estimate_probability=Decimal("0.95"),
    pass_band_min=Decimal("0.05"),
    pass_band_max=Decimal("0.95"),
)


class _Rates(NamedTuple):
    shots: Decimal
    assists: Decimal
    key_passes: Decimal
    crosses: Decimal
    passes: Decimal


def _rates(shots: str, assists: str, key_passes: str, crosses: str, passes: str) -> _Rates:
    return _Rates(Decimal(shots), Decimal(assists), Decimal(key_passes), Decimal(crosses), Decimal(passes))


#: Per-90 priors for each advanced profile (illustrative, to be re-fitted).
ADVANCED_ROLE_PRIORS: MappingProxyType[AdvancedProfile, _Rates] = MappingProxyType(
    {
        "WING_BACK": _rates("0.9", "0.16", "1.2", "3.2", "38"),
        "WIDE_MIDFIELD": _rates("1.3", "0.18", "1.4", "3.0", "32"),
        "INVERTED": _rates("0.8", "0.12", "1.1", "1.0", "52"),
    }
)

#: Multipliers from the player's own (mostly full-back) rate to the advanced role (illustrative).
ADVANCED_ROLE_UPLIFT: MappingProxyType[AdvancedProfile, _Rates] = MappingProxyType(
    {
        "WING_BACK": _rates("1.4", "1.3", "1.3", "1.35", "0.95"),
        "WIDE_MIDFIELD": _rates("1.7", "1.4", "1.4", "1.25", "0.85"),
        "INVERTED": _rates("1.2", "1.1", "1.2", "0.6", "1.2"),
    }
)

_SHOT_LINES = ("0.5", "1.5")
_PASS_LINES = ("29.5", "39.5", "49.5")

_PROFILE_NAMES: MappingProxyType[AdvancedProfile, str] = MappingProxyType(
    {
        "WING_BACK": "a wing-back pushing high and wide",
        "WIDE_MIDFIELD": "a wide midfielder",
        "INVERTED": "a full-back moving inside into midfield",
    }
)

_FLAG_NAMES: MappingProxyType[RoleInstructionFlag, str] = MappingProxyType(
    {
        "OVERLAPPING": "push high and wide (overlapping)",
        "INVERTED": "move inside into midfield (inverted)",
        "ONLY_WIDE_PLAYER_ON_SIDE": "be the only wide player on his side",
        "STAYS_BACK": "stay back and defend",
    }
)


class _Totals(NamedTuple):
    appearances: int
    minutes: Decimal
    shots: int
    assists: int
    #: None when any group with minutes lacks the number (partial data is not used).
    key_passes: int | None
    crosses: int | None
    passes: int | None


def _optional_total(histories: list[RoleHistory], attr: str) -> int | None:
    total = 0
    for h in histories:
        value: int | None = getattr(h, attr)
        if value is None:
            if h.minutes > 0:
                return None
            continue
        total += value
    return total


def _sum_history(inp: StrategyInput) -> _Totals:
    histories = list(inp.history.values())
    return _Totals(
        appearances=sum(h.appearances for h in histories),
        minutes=sum((h.minutes for h in histories), Decimal(0)),
        shots=sum(h.shots for h in histories),
        assists=sum(h.assists for h in histories),
        key_passes=_optional_total(histories, "key_passes"),
        crosses=_optional_total(histories, "crosses"),
        passes=_optional_total(histories, "passes"),
    )


def _usable_instructions(inp: StrategyInput) -> list[RoleInstruction]:
    """Instructions we act on: UNCERTAIN ones are ignored."""
    return [i for i in inp.role_instructions if i.certainty != "UNCERTAIN"]


def _advancing_instructions(inp: StrategyInput) -> list[RoleInstruction]:
    return [i for i in _usable_instructions(inp) if i.flag in ADVANCING_FLAGS]


def advanced_full_back_triggers(inp: StrategyInput) -> bool:
    """True when a usual LB or RB plays higher: an advanced position or an advancing instruction."""
    if inp.player.usual_position not in FULL_BACK_POSITIONS:
        return False
    position = inp.match_role.position
    if position in ADVANCED_POSITIONS:
        return True
    return position in FULL_BACK_POSITIONS and bool(_advancing_instructions(inp))


def advanced_profile(inp: StrategyInput) -> AdvancedProfile:
    """How the advanced role is played. INVERTED wins, then wide midfield, else wing-back."""
    if any(i.flag == "INVERTED" for i in _usable_instructions(inp)):
        return "INVERTED"
    if inp.match_role.position in ("LM", "RM"):
        return "WIDE_MIDFIELD"
    return "WING_BACK"


def _too_old(stamp: str | None, now: str, limit_minutes: int) -> bool:
    if stamp is None:
        return True
    age = minutes_between(stamp, now)
    return age is None or age > limit_minutes


def _abstain_reasons(inp: StrategyInput, total: _Totals) -> list[str]:
    t = AFB_THRESHOLDS
    reasons: list[str] = []
    # Leakage guard: nothing in the input may be observed after the decision time.
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        reasons.append("The decision time is not a valid date.")
    else:
        for stamp in input_observation_times(inp):
            stamp_ms = parse_ms(stamp)
            if stamp_ms is not None and stamp_ms > now_ms:
                reasons.append(
                    "Some data is dated after the decision time. We never use information from the future."
                )
                break
    if any(i.flag == "STAYS_BACK" for i in _usable_instructions(inp)):
        reasons.append("He is told to stay back and defend in this match, so he will not push forward.")
    # The role is the trigger itself, so the role time is always checked. The lineup time is
    # checked too when the provider gives one (without it the role time stands in for it).
    lineup_at = inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc
    if _too_old(lineup_at, inp.now, t.max_lineup_age_minutes):
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    if _too_old(inp.match_role.observed_at_utc, inp.now, t.max_lineup_age_minutes):
        reasons.append(
            "The information about his role in this match is too old "
            f"(older than {t.max_lineup_age_minutes} minutes)."
        )
    formation = inp.team.formation
    if formation is None or formation.certainty == "UNCERTAIN":
        reasons.append("We do not know the team's formation for this match.")
    elif _too_old(formation.observed_at_utc, inp.now, t.max_tactics_age_minutes):
        reasons.append(
            f"The formation information is too old (older than {t.max_tactics_age_minutes} minutes)."
        )
    if any(_too_old(i.observed_at_utc, inp.now, t.max_tactics_age_minutes) for i in inp.role_instructions):
        reasons.append(
            f"A tactical instruction for him is too old (older than {t.max_tactics_age_minutes} minutes)."
        )
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    elif _too_old(inp.timestamps.stats_at_utc, inp.now, t.max_stats_age_days * 24 * 60):
        reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if inp.lineup_status == "UNKNOWN":
        reasons.append("There is no lineup yet, not even an expected one.")
    if inp.match_role.certainty == "UNCERTAIN" and inp.lineup_status != "CONFIRMED":
        reasons.append("We are unsure about his role and the lineup is not official yet.")
    if total.crosses is None or total.key_passes is None:
        reasons.append("We have no complete cross and key pass numbers for him.")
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


def _per90(count: int | None, minutes: Decimal) -> Decimal:
    if count is None or minutes <= 0:
        return Decimal(0)
    return dec(count) / minutes * 90


def _own_rates(total: _Totals) -> _Rates:
    """The player's own per-90 rates over his whole history. Assists are chance based."""
    m = total.minutes
    key_passes = _per90(total.key_passes, m)
    assists = (_per90(total.assists, m) + key_passes * AFB_THRESHOLDS.key_pass_assist_rate) / 2
    return _Rates(
        shots=_per90(total.shots, m),
        assists=assists,
        key_passes=key_passes,
        crosses=_per90(total.crosses, m),
        passes=_per90(total.passes, m),
    )


def _blended_rates(
    total: _Totals, profile: AdvancedProfile, scale: Decimal = Decimal(1)
) -> tuple[_Rates, Decimal]:
    """Blend the player's own rates (with the role uplift) with the role prior.

    ``scale`` nudges the uplift and the prior together, for the sensitivity check.
    """
    t = AFB_THRESHOLDS
    prior = ADVANCED_ROLE_PRIORS[profile]
    uplift = ADVANCED_ROLE_UPLIFT[profile]
    own = _own_rates(total)
    m = total.minutes
    weight = m / (m + t.prior_strength_minutes)

    def blend(own_rate: Decimal, up: Decimal, prior_rate: Decimal) -> Decimal:
        return weight * own_rate * up * scale + (1 - weight) * prior_rate * scale

    return (
        _Rates(
            shots=blend(own.shots, uplift.shots, prior.shots),
            assists=blend(own.assists, uplift.assists, prior.assists),
            key_passes=blend(own.key_passes, uplift.key_passes, prior.key_passes),
            crosses=blend(own.crosses, uplift.crosses, prior.crosses),
            passes=blend(own.passes, uplift.passes, prior.passes),
        ),
        weight,
    )


def _context_multiplier(inp: StrategyInput) -> Decimal:
    t = AFB_THRESHOLDS
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    return max_dec(t.context_min, min_dec(t.context_max, attack * weakness))


def _assist_probability(rates: _Rates, dist: MinutesDistribution, ctx: Decimal) -> Decimal:
    return prob_at_least_mixture(rates.assists * ctx, dist, 1)


def _role_evidence(inp: StrategyInput) -> list[Evidence]:
    p = inp.player
    role = inp.match_role
    pos = role.position
    where = f"{POSITION_NAMES[pos]} ({pos})"
    if inp.lineup_status == "CONFIRMED" and role.certainty == "CONFIRMED":
        return [
            Evidence(
                kind="FACT",
                text=f"The official lineup lists {p.name} as {where}.",
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            )
        ]
    if inp.lineup_status == "CONFIRMED":
        return [
            Evidence(
                kind="FACT",
                text=f"{p.name} is in the official starting lineup.",
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            ),
            Evidence(
                kind="INFERENCE",
                text=(
                    f"From the shape of the lineup we think he will play as {where}. "
                    "The lineup does not say this directly."
                ),
                source=role.source,
                observed_at_utc=role.observed_at_utc,
            ),
        ]
    return [
        Evidence(
            kind="INFERENCE",
            text=f"The expected lineup (not official yet) suggests {p.name} will play as {where}.",
            source=role.source,
            observed_at_utc=role.observed_at_utc,
        )
    ]


def _build_evidence(
    inp: StrategyInput, total: _Totals, own: _Rates, rates: _Rates, profile: AdvancedProfile
) -> list[Evidence]:
    p = inp.player
    stats_at = inp.timestamps.stats_at_utc or inp.now
    skill_source = f"{ADVANCED_FULL_BACK_KEY} v{ADVANCED_FULL_BACK_VERSION}"
    evidence: list[Evidence] = [
        Evidence(
            kind="STATISTIC",
            text=(
                f"{p.name} usually plays as a {POSITION_NAMES[p.usual_position]}. Over "
                f"{dec_to_string(total.minutes)} recorded minutes he averaged "
                f"{dec_to_string(to_places(own.crosses, 2))} crosses and "
                f"{dec_to_string(to_places(own.key_passes, 2))} key passes per 90 minutes."
            ),
            source="player history",
            observed_at_utc=stats_at,
        ),
        *_role_evidence(inp),
    ]
    formation = inp.team.formation
    if formation is not None:
        if formation.certainty == "CONFIRMED":
            evidence.append(
                Evidence(
                    kind="FACT",
                    text=f"{inp.team.name} is announced in a {formation.formation} formation.",
                    source=formation.source,
                    observed_at_utc=formation.observed_at_utc,
                )
            )
        else:
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=(
                        f"We read {inp.team.name}'s shape as {formation.formation}. "
                        "This formation has not been announced."
                    ),
                    source=formation.source,
                    observed_at_utc=formation.observed_at_utc,
                )
            )
    for instruction in _usable_instructions(inp):
        told = f"He is set to {_FLAG_NAMES[instruction.flag]}: {instruction.description}"
        if instruction.certainty == "CONFIRMED":
            evidence.append(
                Evidence(
                    kind="FACT",
                    text=f"{told} (stated by the source).",
                    source=instruction.source,
                    observed_at_utc=instruction.observed_at_utc,
                )
            )
        else:
            evidence.append(
                Evidence(
                    kind="INFERENCE",
                    text=f"{told} (our reading, not stated by the source).",
                    source=instruction.source,
                    observed_at_utc=instruction.observed_at_utc,
                )
            )
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                f"Playing as {_PROFILE_NAMES[profile]} usually means more time in the opponent's half "
                "than as a normal full-back. This is our reading of the tactics, not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    evidence.append(
        Evidence(
            kind="STATISTIC",
            text=(
                f"Our estimate for this role: about {dec_to_string(to_places(rates.shots, 2))} shots, "
                f"{dec_to_string(to_places(rates.key_passes, 2))} key passes and "
                f"{dec_to_string(to_places(rates.crosses, 2))} crosses per 90 minutes."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    return evidence


def _estimate(
    market: MarketType, line: str | None, selection: Literal["OVER", "YES"], p: Decimal
) -> MarketEstimate:
    capped = min_dec(p, AFB_THRESHOLDS.max_estimate_probability)
    return MarketEstimate(market=market, line=line, selection=selection, probability=fmt4(capped))


def _headline(inp: StrategyInput, profile: AdvancedProfile) -> str:
    name = inp.player.name
    usual = POSITION_NAMES[inp.player.usual_position]
    pos = inp.match_role.position
    if pos in ADVANCED_POSITIONS:
        return f"{name}, usually a {usual}, is set to play higher up as {POSITION_NAMES[pos]}."
    flags = {i.flag for i in _advancing_instructions(inp)}
    if profile == "INVERTED":
        return f"{name}, a {usual}, is set to move inside into midfield in this match."
    if "OVERLAPPING" in flags:
        return f"{name}, a {usual}, is set to push high and wide in this match."
    return f"{name}, a {usual}, is set to be the only wide player on his side in this match."


@core_context
def evaluate_advanced_full_back(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    if not advanced_full_back_triggers(inp):
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=["This player is not a full-back set to play higher up than usual."],
        )
    total = _sum_history(inp)
    reasons = _abstain_reasons(inp, total)
    dist = build_minutes_distribution(inp)
    if dist is None and not reasons:
        # Only when nothing else explains it (today the no-lineup reason always does).
        reasons.append(no_minutes_reason())
    if reasons or dist is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    profile = advanced_profile(inp)
    own = _own_rates(total)
    rates, weight = _blended_rates(total, profile)
    ctx = _context_multiplier(inp)
    minutes = inp.expected_minutes.minutes
    # The lambda features show the mean exposure; the probabilities average over the mixture.
    mean = mean_minutes(dist)
    exposure = mean / 90 * ctx
    lambda_shots = rates.shots * exposure
    lambda_assists = rates.assists * exposure
    # Passes depend on the team's possession more than on the opponent's defence: no context.
    lambda_passes = rates.passes * mean / 90
    has_passes = total.passes is not None
    base = _assist_probability(rates, dist, ctx)

    estimates: list[MarketEstimate] = [
        _estimate("PLAYER_ASSIST", None, "YES", base),
        *(
            _estimate(
                "PLAYER_SHOTS",
                line,
                "OVER",
                prob_at_least_mixture(rates.shots * ctx, dist, over_line_threshold(line)),
            )
            for line in _SHOT_LINES
        ),
    ]
    if has_passes:
        for line in _PASS_LINES:
            p_pass = prob_at_least_mixture(rates.passes, dist, over_line_threshold(line))
            # Outside the band the Poisson tail is not trustworthy for passes: leave the line out.
            if AFB_THRESHOLDS.pass_band_min <= p_pass <= AFB_THRESHOLDS.pass_band_max:
                estimates.append(_estimate("PLAYER_PASSES", line, "OVER", p_pass))

    # Sensitivity: nudge minutes by 15% and uplift and priors by 20% both ways, see how P(assist) moves.
    low = _assist_probability(
        _blended_rates(total, profile, Decimal("0.8"))[0], scale_minutes(dist, Decimal("0.85")), ctx
    )
    high = _assist_probability(
        _blended_rates(total, profile, Decimal("1.2"))[0], scale_minutes(dist, Decimal("1.15")), ctx
    )
    sensitivity = (high - low) / (base * 2) if base > 0 else Decimal(1)

    pos = inp.match_role.position
    formation = inp.team.formation
    features = [
        StrategyFeature(key="role.usual_group", value=position_group_of(inp.player.usual_position)),
        StrategyFeature(key="role.match_position", value=pos),
        StrategyFeature(key="role.position_change", value=pos != inp.player.usual_position),
        StrategyFeature(key="role.advanced_full_back", value=True),
        StrategyFeature(key="role.advanced_profile", value=profile),
        StrategyFeature(
            key="role.advanced_trigger",
            value="POSITION" if pos in ADVANCED_POSITIONS else "INSTRUCTION",
        ),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="formation.shape", value=formation.formation if formation else "UNKNOWN"),
        StrategyFeature(key="formation.certainty", value=formation.certainty if formation else "UNKNOWN"),
        StrategyFeature(key="history.total_minutes", value=total.minutes),
        StrategyFeature(key="history.total_appearances", value=total.appearances),
        StrategyFeature(key="model.history_weight", value=fmt4(weight)),
        StrategyFeature(key="model.shots_per90", value=fmt4(rates.shots)),
        StrategyFeature(key="model.assists_per90", value=fmt4(rates.assists)),
        StrategyFeature(key="model.key_passes_per90", value=fmt4(rates.key_passes)),
        StrategyFeature(key="model.crosses_per90", value=fmt4(rates.crosses)),
        *([StrategyFeature(key="model.passes_per90", value=fmt4(rates.passes))] if has_passes else []),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="minutes.distribution", value=describe_distribution(dist)),
        StrategyFeature(key="minutes.source", value=dist.source),
        StrategyFeature(key="minutes.did_not_play_share", value=fmt4(dist.did_not_play_share)),
        StrategyFeature(key="context.multiplier", value=fmt4(ctx)),
        StrategyFeature(key="model.lambda_shots", value=fmt4(lambda_shots)),
        StrategyFeature(key="model.lambda_assists", value=fmt4(lambda_assists)),
        *([StrategyFeature(key="model.lambda_passes", value=fmt4(lambda_passes))] if has_passes else []),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    return StrategySignalResult(
        kind="SIGNAL",
        signals=[StrategySignal(key=ADVANCED_FULL_BACK_KEY, headline=_headline(inp, profile))],
        evidence=[
            *_build_evidence(inp, total, own, rates, profile),
            *minutes_evidence(inp, dist, f"{ADVANCED_FULL_BACK_KEY} v{ADVANCED_FULL_BACK_VERSION}"),
        ],
        features=features,
        estimates=estimates,
    )


ADVANCED_FULL_BACK = StrategySkill(
    key=ADVANCED_FULL_BACK_KEY,
    version=ADVANCED_FULL_BACK_VERSION,
    name="Advanced full-back",
    description=(
        "Detects a usual full-back (LB, RB) deployed higher up (LWB, RWB, LM, RM) or told to "
        "overlap, invert or be the only wide player on his side, and estimates assist, shots and "
        "passes probabilities with a Poisson baseline that blends his own rates, scaled by a role "
        "uplift, with an advanced-role prior, averaged over a minutes mixture from his recent "
        "matches. Assists are chance based (key passes)."
    ),
    plain_description=(
        "A full-back is told to push much further forward than usual, so he may cross, shoot or assist more."
    ),
    relevant_markets=("PLAYER_ASSIST", "PLAYER_SHOTS", "PLAYER_PASSES"),
    evaluate=evaluate_advanced_full_back,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
