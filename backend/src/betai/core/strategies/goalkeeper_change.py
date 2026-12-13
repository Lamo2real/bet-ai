"""Strategy skill: goalkeeper-change, v1.0.0.

Plain idea: the other team's usual goalkeeper is not playing, and the official team sheet
names his stand-in. A stand-in keeper may save fewer of the shots that reach him, so an
attacker's shots on target turn into goals a little more often. Prices are built around the
usual keeper and may not have caught up. We estimate the attacker's chance to score and let
the value check decide.

A keeper change alone is never enough for a bet. This skill only produces probability
estimates; ``evaluate_opportunity`` compares them with the price.

What is FACT and what is INFERENCE:

* FACT: the official (CONFIRMED) opponent lineup names the stand-in in goal and leaves the usual
  starter out of the starting eleven.
* STATISTIC: starts, shots on target faced and goals conceded by both keepers in recent matches.
* INFERENCE: that the stand-in concedes more per shot on target than the usual keeper, and how
  much more (the factor below).

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    rate(usual)   = (conceded + PRIOR_RATE * PRIOR_SOT) / (sotFaced + PRIOR_SOT)
    rate(stand-in)= (conceded + PRIOR_RATE * BACKUP_PRIOR_UPLIFT * PRIOR_SOT) / (sotFaced + PRIOR_SOT)
    factor        = rate(stand-in) / rate(usual), kept within 1 to MAX_FACTOR
                    (below MIN_FACTOR we abstain: no clear drop in quality)
    w             = roleMinutes / (roleMinutes + 900)
    sot90         = w * own shots on target per 90 + (1 - w) * role-group prior
    conversion    = (goals + PRIOR_CONVERSION * 10) / (shotsOnTarget + 10)
    exposure      = expectedMinutes / 90 * contextMultiplier (team attack x opponent defence, 0.6 to 1.6)
    lambdaGoals   = sot90 * exposure * conversion * factor
    P(goal)       = 1 - e^(-lambdaGoals)

Only the anytime goalscorer market is estimated: a keeper does not change how many shots an
attacker takes or how many reach the target, only how many of those go in.

The priors, shrinkage strengths and limits are illustrative starting values, NOT fitted on
licensed data yet. They must be validated (Stage 4) before LIVE use.
"""

from __future__ import annotations

from decimal import ROUND_HALF_EVEN, Decimal
from typing import NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence
from ..timeutil import minutes_between, parse_ms
from .poisson import poisson_at_least
from .positions import POSITION_NAMES, role_group_of
from .types import (
    GoalkeeperProfile,
    MarketEstimate,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    TeamLineup,
    input_observation_times,
)

GOALKEEPER_CHANGE_KEY = "goalkeeper-change"
GOALKEEPER_CHANGE_VERSION = "1.0.0"


class _Thresholds(NamedTuple):
    #: The opponent's official lineup older than this is stale.
    max_lineup_age_minutes: int
    #: Player statistics and keeper profiles older than this are stale.
    max_stats_age_days: int
    #: The usual starter must have started at least this many of the team's last 10 known lineups.
    min_usual_starts: int
    #: The team's window must cover at least this many matches with a known lineup.
    min_window_matches: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: Below this many expected minutes we abstain.
    min_expected_minutes: int
    #: Minutes in the role group of the match position needed for trustworthy own rates.
    min_role_minutes: int
    #: League prior: goals per shot on target faced (illustrative).
    prior_goals_per_sot: Decimal
    #: Shots on target faced at which a keeper's own rate and the prior get equal weight.
    prior_strength_sot: int
    #: A stand-in with little data is shrunk toward the prior times this (illustrative).
    backup_prior_uplift: Decimal
    #: Below this factor the stand-in is not clearly weaker and we abstain.
    min_factor: Decimal
    #: Highest factor we allow, whatever the data says.
    max_factor: Decimal
    #: League prior for the player's own goals per shot on target (illustrative).
    prior_conversion: Decimal
    #: Shots on target at which his own conversion and the prior get equal weight.
    prior_strength_conversion: int
    #: Role minutes at which his own shots on target rate and the role prior get equal weight.
    rate_prior_strength_minutes: int
    #: Role-group prior for shots on target per 90 (attacking roles, illustrative).
    prior_sot90: Decimal
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal


GK_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=120,
    max_stats_age_days=14,
    min_usual_starts=5,
    min_window_matches=5,
    min_minutes_certainty=Decimal("0.5"),
    min_expected_minutes=30,
    min_role_minutes=450,
    prior_goals_per_sot=Decimal("0.30"),
    prior_strength_sot=40,
    backup_prior_uplift=Decimal("1.10"),
    min_factor=Decimal("1.03"),
    max_factor=Decimal("1.25"),
    prior_conversion=Decimal("0.30"),
    prior_strength_conversion=10,
    rate_prior_strength_minutes=900,
    prior_sot90=Decimal("0.8"),
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
)

_FUTURE = "Some data is dated after the decision time. We never use information from the future."
_PROB_MIN = Decimal("0.0001")
_PROB_MAX = Decimal("0.9999")


class _Keepers(NamedTuple):
    starting: GoalkeeperProfile
    usual: GoalkeeperProfile


class _Model(NamedTuple):
    usual_rate: Decimal
    backup_rate: Decimal
    raw_factor: Decimal
    factor: Decimal
    sot90: Decimal
    conversion: Decimal
    ctx: Decimal
    weight: Decimal


def _age_over(stamp: str | None, now: str, limit_minutes: int) -> bool:
    if stamp is None:
        return True
    age = minutes_between(stamp, now)
    return age is None or age > limit_minutes


def _keepers(lineup: TeamLineup, profiles: list[GoalkeeperProfile]) -> tuple[_Keepers | None, str | None]:
    """The keeper in goal today and the usual starter, or one abstain reason."""
    starters = set(lineup.starter_ids)
    in_goal = [g for g in profiles if g.player_id in starters]
    if not in_goal:
        return None, "The opponent's lineup does not name a goalkeeper we have a record for."
    if len(in_goal) > 1:
        return None, "The opponent's lineup names more than one goalkeeper, so we cannot tell who plays."
    starting = in_goal[0]
    if starting.is_usual_starter:
        return None, f"{starting.player_name}, the usual goalkeeper, starts in goal."
    usual = [g for g in profiles if g.is_usual_starter]
    if len(usual) != 1:
        return None, "We cannot tell who the opponent's usual goalkeeper is."
    if usual[0].player_id in starters:
        return None, f"{usual[0].player_name}, the usual goalkeeper, is in the starting lineup."
    return _Keepers(starting, usual[0]), None


def _rate(g: GoalkeeperProfile, prior: Decimal) -> Decimal:
    t = GK_THRESHOLDS
    return (dec(g.goals_conceded) + prior * t.prior_strength_sot) / (
        dec(g.shots_on_target_faced) + t.prior_strength_sot
    )


def _role_history(inp: StrategyInput) -> RoleHistory | None:
    return inp.history.get(role_group_of(inp.match_role.position))


def _gate_reasons(inp: StrategyInput, lineup: TeamLineup, keepers: _Keepers) -> list[str]:
    t = GK_THRESHOLDS
    stats_limit = t.max_stats_age_days * 24 * 60
    reasons: list[str] = []
    usual = keepers.usual
    if usual.window_matches < t.min_window_matches:
        reasons.append(
            f"We know too few of the opponent's recent lineups ({usual.window_matches}, "
            f"we need {t.min_window_matches})."
        )
    if usual.starts_last_10 < t.min_usual_starts:
        reasons.append(
            f"{usual.player_name} started too few recent matches to count as the usual goalkeeper "
            f"({usual.starts_last_10}, we need {t.min_usual_starts})."
        )
    if _age_over(lineup.observed_at_utc, inp.now, t.max_lineup_age_minutes):
        reasons.append(
            f"The opponent's lineup information is too old (older than {t.max_lineup_age_minutes} minutes)."
        )
    if any(_age_over(g.observed_at_utc, inp.now, stats_limit) for g in keepers):
        reasons.append(f"The goalkeeper records are too old (older than {t.max_stats_age_days} days).")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    elif _age_over(inp.timestamps.stats_at_utc, inp.now, stats_limit):
        reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    lineup_at = inp.timestamps.lineup_at_utc or inp.match_role.observed_at_utc
    if _age_over(lineup_at, inp.now, t.max_lineup_age_minutes):
        reasons.append(f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes).")
    return reasons


def _player_reasons(inp: StrategyInput) -> list[str]:
    t = GK_THRESHOLDS
    reasons: list[str] = []
    if inp.lineup_status == "UNKNOWN":
        reasons.append("There is no lineup for his team yet, not even an expected one.")
    if inp.match_role.certainty == "UNCERTAIN":
        reasons.append("We are unsure about his role in this match.")
    if role_group_of(inp.match_role.position) != "ATTACKING":
        reasons.append(
            f"He plays as {POSITION_NAMES[inp.match_role.position]} today. "
            "This skill only covers attacking roles."
        )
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


def _model(inp: StrategyInput, keepers: _Keepers, role: RoleHistory) -> _Model:
    t = GK_THRESHOLDS
    usual_rate = _rate(keepers.usual, t.prior_goals_per_sot)
    backup_rate = _rate(keepers.starting, t.prior_goals_per_sot * t.backup_prior_uplift)
    raw = backup_rate / usual_rate
    factor = max_dec(Decimal(1), min_dec(t.max_factor, raw))
    minutes = max_dec(Decimal(0), role.minutes)
    weight = minutes / (minutes + t.rate_prior_strength_minutes)
    own_sot90 = dec(role.shots_on_target) / minutes * 90 if minutes > 0 else Decimal(0)
    sot90 = weight * own_sot90 + (1 - weight) * t.prior_sot90
    conversion = (dec(role.goals) + t.prior_conversion * t.prior_strength_conversion) / (
        dec(role.shots_on_target) + t.prior_strength_conversion
    )
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    ctx = max_dec(t.context_min, min_dec(t.context_max, attack * weakness))
    return _Model(usual_rate, backup_rate, raw, factor, sot90, conversion, ctx, weight)


def _clamp(p: Decimal) -> Decimal:
    return max_dec(_PROB_MIN, min_dec(_PROB_MAX, p))


def _percent(value: Decimal) -> str:
    return dec_to_string(to_places(value * 100, 0, ROUND_HALF_EVEN))


def _build_evidence(inp: StrategyInput, lineup: TeamLineup, keepers: _Keepers, m: _Model) -> list[Evidence]:
    opp = inp.opponent.name
    backup, usual = keepers.starting, keepers.usual
    skill_source = f"{GOALKEEPER_CHANGE_KEY} v{GOALKEEPER_CHANGE_VERSION}"
    return [
        Evidence(
            kind="FACT",
            text=(
                f"{opp}'s official lineup names {backup.player_name} in goal. "
                f"{usual.player_name} is not in the starting eleven."
            ),
            source=lineup.source,
            observed_at_utc=lineup.observed_at_utc,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"{usual.player_name} started {usual.starts_last_10} of {opp}'s last "
                f"{usual.window_matches} matches with a known lineup; {backup.player_name} started "
                f"{backup.starts_last_10}."
            ),
            source=usual.source,
            observed_at_utc=usual.observed_at_utc,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"In his recent starts {usual.player_name} let in {usual.goals_conceded} goals from "
                f"{usual.shots_on_target_faced} shots on target; {backup.player_name} let in "
                f"{backup.goals_conceded} from {backup.shots_on_target_faced}."
            ),
            source=backup.source,
            observed_at_utc=backup.observed_at_utc,
        ),
        Evidence(
            kind="INFERENCE",
            text=(
                f"We think about {_percent(m.backup_rate)} in 100 shots on target will go in against "
                f"{backup.player_name}, against {_percent(m.usual_rate)} in 100 against "
                f"{usual.player_name}. So {inp.player.name}'s shots on target may turn into goals "
                f"about {_percent(m.factor - 1)}% more often than usual. Our reading, with a cap, "
                "not a fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]


@core_context
def evaluate_goalkeeper_change(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    reasons: list[str] = []
    now_ms = parse_ms(inp.now)
    if now_ms is not None and any(
        (ms := parse_ms(s)) is not None and ms > now_ms for s in input_observation_times(inp)
    ):
        reasons.append(_FUTURE)

    lineup = inp.opponent.lineup
    if lineup is None or lineup.status == "UNKNOWN":
        return StrategyAbstain(kind="ABSTAIN", reasons=[*reasons, "The opponent has no lineup yet."])
    if lineup.status != "CONFIRMED":
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                *reasons,
                "The opponent's lineup is not official yet. A goalkeeper change counts only on the "
                "official team sheet.",
            ],
        )
    keepers, why = _keepers(lineup, inp.opponent.goalkeepers)
    if keepers is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=[*reasons, why or "No goalkeeper change."])

    reasons += _gate_reasons(inp, lineup, keepers)
    reasons += _player_reasons(inp)
    role = _role_history(inp)
    if reasons or role is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons or ["We have no history in this role."])

    m = _model(inp, keepers, role)
    if m.raw_factor < GK_THRESHOLDS.min_factor:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                f"{keepers.starting.player_name} does not look clearly weaker than "
                f"{keepers.usual.player_name} on the shots he faced."
            ],
        )

    minutes = inp.expected_minutes.minutes
    exposure = minutes / 90 * m.ctx
    lambda_base = m.sot90 * exposure * m.conversion
    lambda_goals = lambda_base * m.factor
    p_goal = _clamp(poisson_at_least(lambda_goals, 1))
    p_base = _clamp(poisson_at_least(lambda_base, 1))

    # Sensitivity: minutes +-15%, keeper effect half or one and a half (still capped).
    def p_at(mins: Decimal, scale: Decimal) -> Decimal:
        f = max_dec(Decimal(1), min_dec(GK_THRESHOLDS.max_factor, 1 + (m.factor - 1) * scale))
        return poisson_at_least(m.sot90 * mins / 90 * m.ctx * m.conversion * f, 1)

    low = p_at(minutes * Decimal("0.85"), Decimal("0.5"))
    high = p_at(min(Decimal(90), minutes * Decimal("1.15")), Decimal("1.5"))
    sensitivity = (high - low) / (p_goal * 2) if p_goal > 0 else Decimal(1)

    backup, usual = keepers.starting, keepers.usual
    features = [
        StrategyFeature(key="opponent.goalkeeper_change", value=True),
        StrategyFeature(key="opponent.goalkeeper_in_goal", value=backup.player_id),
        StrategyFeature(key="opponent.goalkeeper_usual", value=usual.player_id),
        StrategyFeature(key="opponent.goalkeeper_usual_starts_last_10", value=usual.starts_last_10),
        StrategyFeature(key="opponent.goalkeeper_backup_starts_last_10", value=backup.starts_last_10),
        StrategyFeature(key="opponent.goalkeeper_backup_sot_faced", value=backup.shots_on_target_faced),
        StrategyFeature(key="opponent.goalkeeper_usual_sot_faced", value=usual.shots_on_target_faced),
        StrategyFeature(key="opponent.goalkeeper_backup_goals_per_sot", value=fmt4(m.backup_rate)),
        StrategyFeature(key="opponent.goalkeeper_usual_goals_per_sot", value=fmt4(m.usual_rate)),
        StrategyFeature(key="opponent.goalkeeper_raw_factor", value=fmt4(m.raw_factor)),
        StrategyFeature(key="opponent.goalkeeper_factor", value=fmt4(m.factor)),
        StrategyFeature(key="role.match_position", value=inp.match_role.position),
        StrategyFeature(key="role.certainty", value=inp.match_role.certainty),
        StrategyFeature(key="lineup.status", value=inp.lineup_status),
        StrategyFeature(key="history.role_group", value=role_group_of(inp.match_role.position)),
        StrategyFeature(key="history.role_minutes", value=role.minutes),
        StrategyFeature(key="minutes.expected", value=minutes),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="context.multiplier", value=fmt4(m.ctx)),
        StrategyFeature(key="model.goalkeeper_history_weight", value=fmt4(m.weight)),
        StrategyFeature(key="model.shots_on_target_per90", value=fmt4(m.sot90)),
        StrategyFeature(key="model.goals_per_shot_on_target", value=fmt4(m.conversion)),
        StrategyFeature(key="model.lambda_goals_usual_keeper", value=fmt4(lambda_base)),
        StrategyFeature(key="model.lambda_goals", value=fmt4(lambda_goals)),
        StrategyFeature(key="model.goalkeeper_goal_uplift", value=fmt4(p_goal - p_base)),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=GOALKEEPER_CHANGE_KEY,
                headline=(
                    f"{inp.opponent.name} start their stand-in goalkeeper {backup.player_name} "
                    f"instead of {usual.player_name}, so {inp.player.name}'s shots on target may go in "
                    "more often."
                ),
            )
        ],
        evidence=_build_evidence(inp, lineup, keepers, m),
        features=features,
        estimates=[
            MarketEstimate(market="ANYTIME_GOALSCORER", line=None, selection="YES", probability=fmt4(p_goal))
        ],
    )


GOALKEEPER_CHANGE = StrategySkill(
    key=GOALKEEPER_CHANGE_KEY,
    version=GOALKEEPER_CHANGE_VERSION,
    name="Goalkeeper change",
    description=(
        "Triggers when the opponent's official lineup names a stand-in goalkeeper instead of the "
        "usual starter (most starts in the last 10 known lineups). Compares both keepers' goals "
        "conceded per shot on target faced, each shrunk toward a league prior (the stand-in toward a "
        "slightly worse one), and raises an attacker's own shrunk shots-on-target-to-goal conversion "
        "by the ratio, capped at 1.25. Estimates anytime goalscorer with a Poisson baseline."
    ),
    plain_description=(
        "The other team's usual goalkeeper is not playing and a stand-in is in goal. "
        "Shots on target from this attacker may go in a little more often than usual."
    ),
    relevant_markets=("ANYTIME_GOALSCORER",),
    evaluate=evaluate_goalkeeper_change,
)
