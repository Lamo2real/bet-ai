"""Benter-style blend of our model's probability with the market's fair probability.

Research report, "The Benter method" and "Include the market as a feature": a fundamental model
alone is usually only about as good as the market. The profit in Benter's system came from a
second stage that combined the model's probability with the public's implied probability, because
the two make different mistakes. Never throw the market away; treat it as the strongest input.

The second stage is a conditional (multinomial) logit over the outcomes of one market::

    p_i = exp(a * ln(m_i) + b * ln(q_i)) / sum_j exp(a * ln(m_j) + b * ln(q_j))

where ``m`` is our model's probability, ``q`` the fair (margin-free) market probability, ``a`` the
model weight and ``b`` the market weight. For a two-way market (our selection against the rest)
this is exactly ``sigmoid(a * logit(m) + b * logit(q))``, renormalised so both sides add up to 1.
With ``a = 0`` and ``b = 1`` the result is the market; with ``a = 1`` and ``b = 0`` it is the model.

Pure: Decimal ``ln`` and ``exp`` only (no float, no I/O). The weights in :data:`DEFAULT_BLEND` are
illustrative and conservative (the market dominates). They are NOT fitted on real data; the
offline helper :mod:`betai.evaluation.blend_fit` fits them on the VALIDATION split and only
reports them, it never applies them.
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal

from pydantic import Field, field_validator

from .decimals import CTX, DecimalInput, core_context, dec, fmt4, prob_dec
from .schemas import CamelModel

#: Probabilities are kept inside [BLEND_EPSILON, 1 - BLEND_EPSILON] before taking logs, so a model
#: probability of exactly 0 or 1 cannot give an infinite logit.
BLEND_EPSILON = Decimal("0.0001")
#: Highest weight accepted for either input (a sanity bound, far above any sensible fit).
MAX_WEIGHT = Decimal(5)

_ONE = Decimal(1)
_ZERO = Decimal(0)


class BlendParams(CamelModel):
    """Versioned blend weights."""

    version: str
    #: ``a``: weight of our model's log probability.
    model_weight: str
    #: ``b``: weight of the fair market log probability.
    market_weight: str
    #: True only for weights fitted on real, licensed data. Never true for DEMO data.
    fitted: bool = False
    note: str = Field(default="")

    @field_validator("model_weight", "market_weight")
    @classmethod
    def _check_weight(cls, value: str) -> str:
        w = dec(value, "blend weight")
        if w < 0 or w > MAX_WEIGHT:
            raise ValueError(f"A blend weight must be between 0 and {MAX_WEIGHT} (got {value}).")
        return value


#: Conservative illustrative weights: the market counts more than twice as much as our model.
#: Not fitted on real data (there is none yet); change them only with a fit on licensed data and a
#: new version.
DEFAULT_BLEND = BlendParams(
    version="benter-blend-0.1.0",
    model_weight="0.3",
    market_weight="0.7",
    fitted=False,
    note=(
        "Illustrative weights, not fitted on real data. The market weighs more than our model "
        "because a soft market is usually closer to the truth than a young model."
    ),
)


def _clamp(p: Decimal) -> Decimal:
    lo, hi = BLEND_EPSILON, _ONE - BLEND_EPSILON
    return lo if p < lo else hi if p > hi else p


@core_context
def logit(p: DecimalInput) -> Decimal:
    """ln(p / (1 - p)), with p clamped into [BLEND_EPSILON, 1 - BLEND_EPSILON]."""
    c = _clamp(prob_dec(p))
    return CTX.divide(c, _ONE - c).ln(CTX)


@core_context
def sigmoid(x: Decimal) -> Decimal:
    """1 / (1 + exp(-x)), computed on the side that cannot overflow."""
    if x >= 0:
        return CTX.divide(_ONE, _ONE + (-x).exp(CTX))
    e = x.exp(CTX)
    return CTX.divide(e, _ONE + e)


@core_context
def blend_outcomes(
    model: Sequence[DecimalInput], market: Sequence[DecimalInput], params: BlendParams = DEFAULT_BLEND
) -> list[Decimal]:
    """Blend every outcome of one market (conditional logit), renormalised to add up to 1.

    ``model`` and ``market`` list the same outcomes in the same order. Unrounded Decimals.
    """
    if len(model) != len(market) or len(model) < 2:
        raise ValueError("Blending needs the same outcomes (at least two) from the model and the market.")
    a, b = dec(params.model_weight), dec(params.market_weight)
    scores = [
        a * _clamp(prob_dec(m)).ln(CTX) + b * _clamp(prob_dec(q)).ln(CTX)
        for m, q in zip(model, market, strict=True)
    ]
    top = max(scores)
    # Shift by the largest score before exp so nothing overflows; the shift cancels out.
    weights = [(s - top).exp(CTX) for s in scores]
    total = sum(weights, _ZERO)
    return [CTX.divide(w, total) for w in weights]


@core_context
def blend_two_way(
    model_probability: DecimalInput, market_probability: DecimalInput, params: BlendParams = DEFAULT_BLEND
) -> Decimal:
    """Blended probability of our selection against the rest of its market (unrounded).

    Equal to ``sigmoid(a * logit(model) + b * logit(market))``.
    """
    m, q = prob_dec(model_probability), prob_dec(market_probability)
    return blend_outcomes([m, _ONE - m], [q, _ONE - q], params)[0]


def _whole_pct(p: Decimal) -> str:
    from .decimals import round_half_up_int

    return f"{round_half_up_int(p * 100)}%"


BLEND_APPLIED = "BLENDED"
BLEND_NO_MARKET = "NO_FAIR_MARKET"
BLEND_MARKET_SKILL = "MARKET_DERIVED"


class BlendOutcome(CamelModel):
    """The probability the pick decision uses, and how it was made."""

    #: The probability used for expected value, value gates and stake (4 dp).
    probability: str
    #: Our model's probability (the skill's estimate, unchanged).
    model_probability: str
    #: Fair (margin-free) market probability the blend used, None when no blend was made.
    market_probability: str | None
    #: The blended probability, None when no blend was made.
    blended_probability: str | None
    #: BLENDED, NO_FAIR_MARKET or MARKET_DERIVED.
    kind: str
    #: Blend version, None when no blend was made.
    version: str | None
    #: One plain sentence for the reasons shown with the pick.
    note: str


@core_context
def blend_estimate(
    model_probability: DecimalInput,
    market_probability: DecimalInput | None,
    *,
    market_derived: bool,
    params: BlendParams = DEFAULT_BLEND,
) -> BlendOutcome:
    """Decide which probability a pick uses.

    * Market-derived skills (they already read the prices): the model probability, unchanged.
    * No fair market probability (the market is not complete): the model probability, and say so.
    * Otherwise: the blend of both, rounded to 4 dp and kept strictly inside (0, 1).
    """
    m = prob_dec(model_probability, "model probability")
    # The skill's own string is kept as is, so a pick without a blend is decided exactly as before.
    model_s = model_probability if isinstance(model_probability, str) else fmt4(m)
    q = None if market_probability is None else prob_dec(market_probability, "market probability")
    market_s = None if q is None else fmt4(q)
    if market_derived:
        # No blend is made, so no market probability is recorded as "used by the blend".
        return BlendOutcome(
            probability=model_s,
            model_probability=model_s,
            market_probability=None,
            blended_probability=None,
            kind=BLEND_MARKET_SKILL,
            version=None,
            note="This estimate already comes from market prices, so we do not mix the market in again.",
        )
    if q is None:
        return BlendOutcome(
            probability=model_s,
            model_probability=model_s,
            market_probability=None,
            blended_probability=None,
            kind=BLEND_NO_MARKET,
            version=None,
            note=(
                "We could not work out a fair market price (we need prices for every result), "
                "so this pick uses our model's estimate alone."
            ),
        )
    raw = blend_two_way(m, q, params)
    lo, hi = BLEND_EPSILON, _ONE - BLEND_EPSILON
    blended = dec(fmt4(raw))
    blended = lo if blended < lo else hi if blended > hi else blended
    blended_s = fmt4(blended)
    return BlendOutcome(
        probability=blended_s,
        model_probability=model_s,
        market_probability=market_s,
        blended_probability=blended_s,
        kind=BLEND_APPLIED,
        version=params.version,
        note=(
            f"Our model says {_whole_pct(m)}, the market {_whole_pct(q)}, combined {_whole_pct(blended)}. "
            "We lean on the market because it is usually right, and use the combined chance for "
            "the value check and the stake."
        ),
    )


__all__ = [
    "BLEND_APPLIED",
    "BLEND_EPSILON",
    "BLEND_MARKET_SKILL",
    "BLEND_NO_MARKET",
    "DEFAULT_BLEND",
    "BlendOutcome",
    "BlendParams",
    "blend_estimate",
    "blend_outcomes",
    "blend_two_way",
    "logit",
    "sigmoid",
]
