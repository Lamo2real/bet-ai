"""Turns a probability estimate plus a price into a decision.

The decision is RECOMMEND, NO_BET or INSUFFICIENT_DATA. A tactical signal (for
example a role change) is never enough on its own: the expected value against
the actual price must clear the user's minimum.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from .confidence import CONFIDENCE_FACTOR_LABELS, ConfidenceInsufficient, ConfidenceOk
from .decimals import (
    RangeError,
    core_context,
    dec,
    dec_to_string,
    fmt4,
    odds_dec,
    prob_dec,
    to_places,
)
from .odds import (
    expected_value,
    fair_probabilities,
    implied_probability,
    probability_to_fraction,
)
from .schemas import CamelModel, MarketType, OddsQuote, Settings


class OpportunityEstimate(CamelModel):
    market: MarketType
    line: str | None
    selection: str
    #: Estimated probability, decimal string.
    probability: str


class CompleteMarketOdds(CamelModel):
    odds: list[str]
    selection_index: int


class OpportunityInput(CamelModel):
    estimate: OpportunityEstimate
    #: The price we would take.
    quote: OddsQuote
    #: Prices for the exact same selection at other bookmakers.
    comparable_quotes: list[OddsQuote]
    #: Every selection of the same market at the quote's bookmaker, with the index of
    #: ours. Only pass when the market is complete; otherwise the margin-adjusted
    #: probability is None. The margin is removed with ``settings.picks.devig_method``.
    complete_market_odds: CompleteMarketOdds | None = None
    confidence: Annotated[ConfidenceOk | ConfidenceInsufficient, Field(discriminator="insufficient")]
    settings: Settings


class OpportunityRecommend(CamelModel):
    kind: Literal["RECOMMEND"]
    implied_probability: str
    margin_adjusted_probability: str | None
    expected_value: str
    confidence: int
    reasons: list[str]
    risks: list[str]


class OpportunityNoBet(CamelModel):
    kind: Literal["NO_BET"]
    reasons: list[str]


class OpportunityInsufficientData(CamelModel):
    kind: Literal["INSUFFICIENT_DATA"]
    reasons: list[str]


OpportunityResult = Annotated[
    OpportunityRecommend | OpportunityNoBet | OpportunityInsufficientData,
    Field(discriminator="kind"),
]


def _pct(x: str) -> str:
    return f"{dec_to_string(to_places(dec(x) * 100, 1))}%"


@core_context
def evaluate_opportunity(
    input: OpportunityInput,
) -> OpportunityRecommend | OpportunityNoBet | OpportunityInsufficientData:
    estimate, quote, settings, confidence = (
        input.estimate,
        input.quote,
        input.settings,
        input.confidence,
    )

    if isinstance(confidence, ConfidenceInsufficient):
        return OpportunityInsufficientData(kind="INSUFFICIENT_DATA", reasons=list(confidence.reasons))
    try:
        p = prob_dec(estimate.probability, "estimated probability")
        odds_dec(quote.odds)
    except RangeError as exc:
        return OpportunityInsufficientData(kind="INSUFFICIENT_DATA", reasons=[str(exc)])

    if quote.market_status != "OPEN":
        return OpportunityNoBet(
            kind="NO_BET", reasons=["The bookmaker is not taking bets on this right now."]
        )
    if estimate.market not in settings.picks.markets:
        return OpportunityNoBet(kind="NO_BET", reasons=["You switched off this type of bet in Settings."])

    implied = implied_probability(quote.odds)
    ev = expected_value(dec_to_string(p), quote.odds)
    margin_adjusted: str | None = None
    cm = input.complete_market_odds
    if cm is not None and len(cm.odds) >= 2 and 0 <= cm.selection_index < len(cm.odds):
        # The user's chosen method (Settings, "How we remove the bookmaker's margin").
        margin_adjusted = fair_probabilities(cm.odds, settings.picks.devig_method)[cm.selection_index]

    no_bet: list[str] = []
    if dec(ev) < dec(settings.picks.min_expected_value):
        no_bet.append(
            f"The price is not good enough. We expect {_pct(ev)} per bet on average, "
            f"but you asked for at least {_pct(settings.picks.min_expected_value)}."
        )
    if confidence.score < settings.picks.min_confidence:
        no_bet.append(
            f"We only trust this analysis {confidence.score} out of 100. "
            f"You asked for at least {settings.picks.min_confidence}."
        )
    if no_bet:
        return OpportunityNoBet(kind="NO_BET", reasons=no_bet)

    reasons = [
        f"We think this happens about {probability_to_fraction(dec_to_string(p))} times. "
        f"The odds of {quote.odds} only need {probability_to_fraction(implied)}.",
        f"If our estimate is right, you win back on average {_pct(ev)} more than you bet, "
        "over many bets like this.",
    ]
    if margin_adjusted is not None:
        reasons.append(
            "Without the bookmaker's built-in margin, the price means about "
            f"{probability_to_fraction(margin_adjusted)}."
        )

    risks = ["This is an estimate, not a guarantee. You can lose the whole stake."]
    if quote.data_source == "DEMO":
        risks.insert(0, "DEMO data: this is a made-up price for practice, not a real bookmaker offer.")
    if margin_adjusted is not None and dec(margin_adjusted) >= p:
        risks.append(
            "The fair market price thinks this is at least as likely as we do, "
            "so our edge may be smaller than it looks."
        )
    best: OddsQuote | None = None
    for q in input.comparable_quotes:
        if q.market_status != "OPEN":
            continue
        if best is None or dec(q.odds) > dec(best.odds):
            best = q
    if best is not None and dec(best.odds) > dec(quote.odds):
        risks.append(f"{best.bookmaker} pays more for the same bet ({best.odds} instead of {quote.odds}).")
    for f in confidence.factors:
        if f.score < 50:
            risks.append(f"Weak point: {CONFIDENCE_FACTOR_LABELS[f.key]} {f.note}")

    return OpportunityRecommend(
        kind="RECOMMEND",
        implied_probability=implied,
        margin_adjusted_probability=margin_adjusted,
        expected_value=fmt4(dec(ev)),
        confidence=confidence.score,
        reasons=reasons,
        risks=risks,
    )
