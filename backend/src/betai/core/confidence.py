"""AI confidence score (1 to 100).

IMPORTANT: confidence is NOT a probability. It does not mean "the bet wins X% of
the time". It measures how much we trust the analysis behind an estimate: are
the facts confirmed, is the data fresh and complete, has the model proved
itself, is the market stable.

The score is a weighted sum of ten documented factors. Weights are fixed in
:data:`CONFIDENCE_WEIGHTS` and sum to exactly 1. Before scoring, hard gates check
critical inputs. If any gate fails the result is :class:`ConfidenceInsufficient`
and no recommendation may be made.
"""

from __future__ import annotations

from decimal import Decimal
from types import MappingProxyType
from typing import Annotated, Literal

from pydantic import Field

from .decimals import ROUND_HALF_UP, core_context, round_half_up_int, to_places
from .numbers import Num
from .schemas import CamelModel, Certainty, ConfidenceFactor, ConfidenceFactorKey, LooseCamelModel

LineupStatus = Literal["CONFIRMED", "EXPECTED", "UNKNOWN"]


class ConfidenceInputs(LooseCamelModel):
    """Inputs to the score. Plain numbers are Decimals (floats are rejected)."""

    #: Is the player's place in the lineup officially confirmed?
    lineup_status: LineupStatus
    #: How sure we are about the player's actual role in this match.
    role_certainty: Certainty | Literal["UNKNOWN"]
    #: Is there a current price for the selection at all?
    odds_available: bool
    #: Age of the price, in minutes. None when unknown.
    odds_age_minutes: Num | None
    #: Age of the lineup or role information, in minutes. None when there is none.
    lineup_age_minutes: Num | None
    #: Age of the player statistics, in minutes. None when there are none.
    stats_age_minutes: Num | None
    #: Share of required statistics fields that are present, 0 to 1.
    stats_completeness: Num
    #: How sure we are about expected minutes, 0 to 1.
    minutes_certainty: Num
    #: Number of relevant past matches behind the estimate.
    sample_size: int
    #: Out-of-sample Brier score of the model, or None if not validated yet.
    model_brier: Num | None
    #: Brier score of a simple baseline on the same data.
    baseline_brier: Num | None
    #: Largest relative odds movement in the recent window, e.g. 0.05 = 5%.
    market_movement: Num
    #: Spread between independent model probabilities, or None if only one model.
    model_spread: Num | None
    #: Relative change of the probability when key assumptions are nudged.
    sensitivity: Num


class ConfidenceThresholds(CamelModel):
    #: Older prices than this are stale: hard gate.
    max_odds_age_minutes: int
    #: Lineup information older than this scores 50 on freshness, twice as old scores 0.
    max_lineup_age_minutes: int
    #: Statistics older than this score 50 on freshness, twice as old scores 0.
    max_stats_age_minutes: int
    #: Fewer relevant matches than this: hard gate.
    min_sample_size: int
    #: Sample size that earns a full SAMPLE_SIZE score.
    target_sample_size: int


DEFAULT_CONFIDENCE_THRESHOLDS = ConfidenceThresholds(
    max_odds_age_minutes=10,
    max_lineup_age_minutes=90,
    max_stats_age_minutes=7 * 24 * 60,
    min_sample_size=5,
    target_sample_size=30,
)

#: Default factor weights. They sum to exactly 1 (checked by tests).
CONFIDENCE_WEIGHTS: MappingProxyType[ConfidenceFactorKey, Decimal] = MappingProxyType(
    {
        "LINEUP_STATUS": Decimal("0.15"),
        "ROLE_CERTAINTY": Decimal("0.15"),
        "DATA_FRESHNESS": Decimal("0.1"),
        "STATS_QUALITY": Decimal("0.1"),
        "MINUTES_CERTAINTY": Decimal("0.1"),
        "SAMPLE_SIZE": Decimal("0.1"),
        "MODEL_CALIBRATION": Decimal("0.1"),
        "MARKET_STABILITY": Decimal("0.08"),
        "MODEL_AGREEMENT": Decimal("0.06"),
        "ASSUMPTION_SENSITIVITY": Decimal("0.06"),
    }
)

#: Plain names for the UI.
CONFIDENCE_FACTOR_LABELS: MappingProxyType[ConfidenceFactorKey, str] = MappingProxyType(
    {
        "LINEUP_STATUS": "Is the lineup confirmed?",
        "ROLE_CERTAINTY": "Do we know where the player will play?",
        "DATA_FRESHNESS": "Is the data fresh?",
        "STATS_QUALITY": "Are the player stats complete?",
        "MINUTES_CERTAINTY": "Do we know how long the player will play?",
        "SAMPLE_SIZE": "Do we have enough past matches?",
        "MODEL_CALIBRATION": "Has the model been right before?",
        "MARKET_STABILITY": "Are the odds steady?",
        "MODEL_AGREEMENT": "Do different models agree?",
        "ASSUMPTION_SENSITIVITY": "Does the answer hold if our guesses are a bit off?",
    }
)


class ConfidenceOk(CamelModel):
    insufficient: Literal[False]
    score: int
    factors: list[ConfidenceFactor]


class ConfidenceInsufficient(CamelModel):
    insufficient: Literal[True]
    reasons: list[str]


ConfidenceResult = Annotated[
    ConfidenceOk | ConfidenceInsufficient, Field(discriminator="insufficient")
]

_ZERO = Decimal(0)
_HUNDRED = Decimal(100)


def _clamp(x: Decimal, lo: int = 0, hi: int = 100) -> Decimal:
    return min(Decimal(hi), max(Decimal(lo), x))


def _to_int(x: Decimal) -> int:
    return round_half_up_int(_clamp(x))


def _fixed1(x: Decimal) -> str:
    """Like JavaScript ``toFixed(1)`` for non-negative numbers: halves round up."""
    return format(to_places(x, 1, ROUND_HALF_UP), "f")


def _freshness_score(age_minutes: Decimal, threshold: int) -> Decimal:
    """100 when brand new, 50 at the threshold, 0 at twice the threshold."""
    if threshold <= 0:
        return _ZERO
    return _clamp(_HUNDRED * (1 - max(_ZERO, age_minutes) / (2 * threshold)))


@core_context
def confidence_gates(
    inputs: ConfidenceInputs,
    thresholds: ConfidenceThresholds = DEFAULT_CONFIDENCE_THRESHOLDS,
) -> list[str]:
    """Hard gates. Returns plain reasons; an empty list means all gates passed."""
    reasons: list[str] = []
    if not inputs.odds_available:
        reasons.append("There is no price for this bet right now.")
    elif (
        inputs.odds_age_minutes is None or inputs.odds_age_minutes > thresholds.max_odds_age_minutes
    ):
        reasons.append(
            f"The price is too old to trust (older than {thresholds.max_odds_age_minutes} "
            "minutes or of unknown age)."
        )
    if inputs.lineup_status == "UNKNOWN" and inputs.role_certainty == "UNKNOWN":
        reasons.append("We do not know if the player starts or where he will play.")
    if inputs.sample_size < thresholds.min_sample_size:
        reasons.append(
            f"Not enough past matches to judge this player ({inputs.sample_size}, "
            f"we need at least {thresholds.min_sample_size})."
        )
    return reasons


def _lineup_factor(status: LineupStatus) -> tuple[int, str]:
    if status == "CONFIRMED":
        return 100, "The official lineup is out and confirms it."
    if status == "EXPECTED":
        return 60, "This is the expected lineup, not the official one yet."
    return 10, "We do not know the lineup yet."


def _role_factor(c: Certainty | Literal["UNKNOWN"]) -> tuple[int, str]:
    if c == "CONFIRMED":
        return 100, "The position is confirmed by the official lineup."
    if c == "INFERRED":
        return 65, "The position is our best reading of the lineup, not official."
    if c == "UNCERTAIN":
        return 30, "We are unsure where the player will play."
    return 0, "We do not know where the player will play."


def _freshness_factor(i: ConfidenceInputs, t: ConfidenceThresholds) -> tuple[int, str]:
    parts: list[tuple[str, Decimal]] = []
    if i.odds_age_minutes is not None:
        parts.append(("price", _freshness_score(i.odds_age_minutes, t.max_odds_age_minutes)))
    if i.lineup_age_minutes is not None:
        parts.append(("lineup", _freshness_score(i.lineup_age_minutes, t.max_lineup_age_minutes)))
    if i.stats_age_minutes is not None:
        parts.append(("stats", _freshness_score(i.stats_age_minutes, t.max_stats_age_minutes)))
    if not parts:
        return 0, "We do not know how old the data is."
    # The weakest source decides: one stale input is enough to doubt the whole picture.
    worst = parts[0]
    for part in parts[1:]:
        if part[1] < worst[1]:
            worst = part
    note = "All data is fresh enough." if worst[1] >= 50 else f"The {worst[0]} data is getting old."
    return _to_int(worst[1]), note


def _calibration_factor(model: Decimal | None, baseline: Decimal | None) -> tuple[int, str]:
    if model is None or baseline is None or baseline <= 0:
        return 40, "The model has not been tested on enough past results yet."
    # Brier skill: 0 = as good as the baseline, 0.2 = 20% better. 50 + skill * 250.
    skill = 1 - model / baseline
    note = (
        f"In past tests the model beat a simple baseline by {_fixed1(skill * 100)}%."
        if skill > 0
        else "In past tests the model did not beat a simple baseline."
    )
    return _to_int(50 + skill * 250), note


@core_context
def compute_confidence(
    inputs: ConfidenceInputs,
    thresholds: ConfidenceThresholds = DEFAULT_CONFIDENCE_THRESHOLDS,
) -> ConfidenceOk | ConfidenceInsufficient:
    """Compute the confidence score. Remember: this is NOT a probability."""
    reasons = confidence_gates(inputs, thresholds)
    if reasons:
        return ConfidenceInsufficient(insufficient=True, reasons=reasons)

    stats_pct = _to_int(inputs.stats_completeness * 100)
    minutes_pct = _to_int(inputs.minutes_certainty * 100)
    sample = Decimal(max(0, inputs.sample_size)) / thresholds.target_sample_size
    movement = abs(inputs.market_movement)

    scores: dict[ConfidenceFactorKey, tuple[int, str]] = {
        "LINEUP_STATUS": _lineup_factor(inputs.lineup_status),
        "ROLE_CERTAINTY": _role_factor(inputs.role_certainty),
        "DATA_FRESHNESS": _freshness_factor(inputs, thresholds),
        "STATS_QUALITY": (stats_pct, f"{stats_pct} out of 100 of the needed stats are present."),
        "MINUTES_CERTAINTY": (
            minutes_pct,
            "We are fairly sure how long the player will play."
            if inputs.minutes_certainty >= Decimal("0.8")
            else "We are not sure how long the player will play.",
        ),
        "SAMPLE_SIZE": (
            # Square root: the first matches teach us the most.
            _to_int(_HUNDRED * sample.sqrt()),
            f"{inputs.sample_size} relevant past matches "
            f"(full marks from {thresholds.target_sample_size}).",
        ),
        "MODEL_CALIBRATION": _calibration_factor(inputs.model_brier, inputs.baseline_brier),
        "MARKET_STABILITY": (
            # 0% movement = 100, 5% = 50, 10% or more = 0.
            _to_int(100 - movement * 1000),
            f"The odds moved up to {_fixed1(movement * 100)}% recently.",
        ),
        "MODEL_AGREEMENT": (
            (50, "Only one model looked at this, so there is nothing to compare with.")
            if inputs.model_spread is None
            else (
                # Spread 0 = 100, 0.10 = 50, 0.20 or more = 0.
                _to_int(100 - abs(inputs.model_spread) * 500),
                f"Models differ by {_fixed1(abs(inputs.model_spread) * 100)} percentage points.",
            )
        ),
        "ASSUMPTION_SENSITIVITY": (
            # 0% change = 100, 25% = 50, 50% or more = 0.
            _to_int(100 - abs(inputs.sensitivity) * 200),
            "The estimate barely changes if our guesses are a bit off."
            if inputs.sensitivity <= Decimal("0.15")
            else "The estimate changes a lot if our guesses are a bit off.",
        ),
    }

    # Integer arithmetic (weights in hundredths) so the sum is exact.
    weighted = 0
    factors: list[ConfidenceFactor] = []
    for key, weight in CONFIDENCE_WEIGHTS.items():
        score, note = scores[key]
        weighted += int(weight * 100) * score
        factors.append(ConfidenceFactor(key=key, score=score, weight=weight, note=note))
    score_total = max(1, min(100, round_half_up_int(Decimal(weighted) / 100)))
    return ConfidenceOk(insufficient=False, score=score_total, factors=factors)
