"""Rate maths and small formatters shared by the strategy skills (pure, Decimal only).

The role skills share one transparent baseline: a player's own per-90 rate is shrunk towards a
positional prior by how many minutes it rests on, and team and opponent strength scale the result
within limits. Every skill passes its own strengths and limits, so the numbers stay per skill.
"""

from __future__ import annotations

from decimal import Decimal

from ..decimals import dec, dec_to_string, max_dec, min_dec, to_places
from ..schemas import Evidence
from ..timeutil import minutes_between
from .types import RoleHistory, StrategyInput

#: Minutes in a full match without stoppage time.
NINETY_MINUTES = Decimal(90)

#: Probability limits for skills that clamp their model output. A model estimate is never a
#: certainty, and a 0 or 1 would break odds maths downstream.
PROBABILITY_FLOOR = Decimal("0.0001")
PROBABILITY_CEILING = Decimal("0.9999")

#: Shots-on-target lines the goal-threat skills price.
SHOTS_ON_TARGET_LINES = ("0.5", "1.5")


def empty_role_history() -> RoleHistory:
    """A role history with no matches (used when a role group is missing)."""
    return RoleHistory(appearances=0, minutes=Decimal(0), shots=0, shots_on_target=0, goals=0, assists=0)


def _optional_count(histories: list[RoleHistory], attr: str) -> int | None:
    """Total of an optional count, None when any group with minutes lacks it (no partial data)."""
    total = 0
    for h in histories:
        value: int | None = getattr(h, attr)
        if value is None:
            if h.minutes > 0:
                return None
            continue
        total += value
    return total


def _optional_amount(histories: list[RoleHistory], attr: str) -> Decimal | None:
    """Total of an optional model number (xG), None when any group with minutes lacks it."""
    total = Decimal(0)
    for h in histories:
        value: Decimal | None = getattr(h, attr)
        if value is None:
            if h.minutes > 0:
                return None
            continue
        total += value
    return total


def sum_history(inp: StrategyInput) -> RoleHistory:
    """Totals over every role group in the player's history.

    An optional total is None when any group with minutes lacks it, so a rate is never built
    from part of his career.
    """
    histories = list(inp.history.values())
    return RoleHistory(
        appearances=sum(h.appearances for h in histories),
        minutes=sum((h.minutes for h in histories), Decimal(0)),
        shots=sum(h.shots for h in histories),
        shots_on_target=sum(h.shots_on_target for h in histories),
        goals=sum(h.goals for h in histories),
        assists=sum(h.assists for h in histories),
        passes=_optional_count(histories, "passes"),
        tackles=_optional_count(histories, "tackles"),
        crosses=_optional_count(histories, "crosses"),
        key_passes=_optional_count(histories, "key_passes"),
        xg=_optional_amount(histories, "xg"),
        npxg=_optional_amount(histories, "npxg"),
    )


def per90(count: int | None, minutes: Decimal) -> Decimal:
    """Per 90 rate of a total over ``minutes`` (0 without minutes or without the total)."""
    if count is None or minutes <= 0:
        return Decimal(0)
    return dec(count) / minutes * 90


def history_weight(minutes: Decimal, prior_strength_minutes: int) -> Decimal:
    """Shrinkage weight of the player's own history: minutes / (minutes + prior strength)."""
    return minutes / (minutes + prior_strength_minutes)


def blend_rate(own_rate90: Decimal, prior_rate90: Decimal, weight: Decimal) -> Decimal:
    """Blend the player's own per 90 rate with a positional prior: w * own + (1 - w) * prior."""
    return weight * own_rate90 + (1 - weight) * prior_rate90


def blended_conversion(total: RoleHistory, prior_conversion: Decimal, prior_strength_shots: int) -> Decimal:
    """Goals per shot: career conversion blended with a prior, v = shots / (shots + strength)."""
    s = dec(total.shots)
    cw = s / (s + prior_strength_shots)
    own_conversion = dec(total.goals) / s if s > 0 else Decimal(0)
    return cw * own_conversion + (1 - cw) * prior_conversion


def context_multiplier(inp: StrategyInput, lo: Decimal, hi: Decimal) -> Decimal:
    """Team attack index times opponent defence weakness, clamped to ``lo`` to ``hi`` (1.0 if unknown)."""
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    return max_dec(lo, min_dec(hi, attack * weakness))


def has_npxg(hist: RoleHistory) -> bool:
    """True when the history has minutes and the provider supplied npxG for them."""
    return hist.minutes > 0 and hist.npxg is not None


def npxg_per90(hist: RoleHistory) -> Decimal:
    """Non-penalty expected goals per 90 (0 without minutes or npxG)."""
    if hist.npxg is None or hist.minutes <= 0:
        return Decimal(0)
    return hist.npxg / hist.minutes * 90


def clamp_probability(
    p: Decimal, lo: Decimal = PROBABILITY_FLOOR, hi: Decimal = PROBABILITY_CEILING
) -> Decimal:
    """Keep a model probability between ``lo`` and ``hi``."""
    return max_dec(lo, min_dec(hi, p))


def is_older_than(stamp: str | None, now: str, minutes: int) -> bool:
    """True when ``stamp`` is more than ``minutes`` before ``now``, missing, or not a valid time."""
    if stamp is None:
        return True
    age = minutes_between(stamp, now)
    return age is None or age > minutes


def percent(fraction: Decimal, places: int = 0) -> str:
    """A fraction as a percent number for evidence text (0.125 -> "12" or "12.5"), halves to even."""
    return dec_to_string(to_places(fraction * 100, places))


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
                f"in this role, they give about a {percent(p_goal)}% "
                "chance that he scores at least once. This is a model estimate, not a fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]
