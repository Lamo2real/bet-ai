"""Strategy skill: odds-comparison, v1.1.0.

Plain idea: several bookmakers may offer a price for exactly the same bet. This
skill finds which one pays the most and checks it against a "fair" chance worked
out from the OTHER bookmakers' prices once their margin is removed. Only when the
best price is clearly above that fair price does it give an estimate (the
consensus outlier rule from the research report, section "Soft book vs sharp
line"). It never fetches prices: it only compares the ``oddsSnapshots`` already
in the input. With only the paper bookmaker there is one price and nothing to
compare, so it abstains.

Equivalence (two quotes are the same bet only when all of these match):

* market, selection and line (lines compared as numbers, so "1.5" equals "1.50");
* the settlement rules text (whitespace normalised). Missing rules means we
  cannot check, so the quote is left out. Different rules are a hard stop;
* the quote is pre-match, OPEN, and no older than ``max_quote_age_minutes``.

Only each bookmaker's latest snapshot of a bet is its offer now. A newer in-play
snapshot replaces an older pre-match one, so that bookmaker is then left out as
in play. When one bet has two or more comparable groups under different rules
texts, we cannot tell which group is the offer to compare, so that bet is left
out (each bet gives at most one comparison, one set of feature keys and one
estimate).

Consensus fair probability (leave one out): the bookmakers offering the best
price are the candidates and are left out of the consensus, so a generous price
never props up its own fair value. For every OTHER bookmaker that prices BOTH
sides of the bet (YES and NO, or OVER and UNDER at the same line, same rules,
both usable), the margin is removed with
:func:`betai.core.odds.fair_probabilities` using ``inp.devig_method`` (the
user's setting, SHIN by default). The consensus is the plain average over those
bookmakers and is only used when at least ``min_consensus_bookmakers`` (3) of
them exist. ``dispersion`` is the largest minus the smallest of their fair
probabilities: how much the other bookmakers disagree.

Outlier rule::

    edge = consensus * best_price - 1
    estimate given only when edge > outlier_margin (0.03 = the best price pays more
    than 3% above the fair price of the other bookmakers)

When no bet passes both checks, the skill abstains with a plain reason. A best
price is not a recommendation: the value check still decides.
"""

from __future__ import annotations

from collections import defaultdict
from decimal import Decimal
from typing import NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, to_places
from ..odds import bookmaker_margin, fair_probabilities, relative_odds_change
from ..schemas import DevigMethod, Evidence, MarketType, Selection
from ..timeutil import minutes_between, parse_ms
from .types import (
    MarketEstimate,
    OddsSnapshot,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

ODDS_COMPARISON_KEY = "odds-comparison"
ODDS_COMPARISON_VERSION = "1.1.0"


class OddsComparisonThresholds(NamedTuple):
    #: A quote older than this (minutes before ``now``) is stale and left out.
    max_quote_age_minutes: int
    #: Distinct bookmakers that must price the same bet before we compare.
    min_bookmakers: int
    #: Bookmakers OTHER than the best-price ones with a complete two-sided market, needed for a
    #: consensus probability (leave one out).
    min_consensus_bookmakers: int
    #: The best price must beat the consensus fair price by MORE than this (0.03 = 3%):
    #: consensus * best_price - 1 > outlier_margin.
    outlier_margin: Decimal


OC_THRESHOLDS = OddsComparisonThresholds(
    max_quote_age_minutes=2,
    min_bookmakers=2,
    min_consensus_bookmakers=3,
    outlier_margin=Decimal("0.03"),
)

_OPPOSITE: dict[Selection, Selection] = {"YES": "NO", "NO": "YES", "OVER": "UNDER", "UNDER": "OVER"}

_MARKET_WORDS: dict[MarketType, str] = {
    "ANYTIME_GOALSCORER": "goals",
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots on target",
    "PLAYER_ASSIST": "assists",
    "PLAYER_PASSES": "passes",
    "PLAYER_TACKLES": "tackles",
}

_YES_NO_WORDS: dict[tuple[MarketType, Selection], str] = {
    ("ANYTIME_GOALSCORER", "YES"): "to score at any time",
    ("ANYTIME_GOALSCORER", "NO"): "not to score",
    ("PLAYER_ASSIST", "YES"): "to get an assist",
    ("PLAYER_ASSIST", "NO"): "not to get an assist",
}


class _Quote(NamedTuple):
    bookmaker: str
    market: MarketType
    #: Normalised line ("1.5"), or None for yes/no markets.
    line: str | None
    selection: Selection
    odds: Decimal
    odds_text: str
    #: Normalised settlement rules text, or None when the bookmaker gave none.
    rules: str | None
    captured_at_utc: str
    captured_ms: int


#: The same bet: market, line, selection.
_BetKey = tuple[MarketType, str | None, Selection]


def _normalise_line(line: str | None) -> str | None:
    return None if line is None else dec_to_string(dec(line, "line"))


def _normalise_rules(rules: str | None) -> str | None:
    if rules is None:
        return None
    text = " ".join(rules.split())
    return text or None


class _Pool(NamedTuple):
    #: Usable quotes (pre-match, OPEN, fresh, with rules).
    usable: list[_Quote]
    stale: int
    not_open: int
    in_play: int
    no_rules: int
    bookmakers: frozenset[str]


def _rank(q: _Quote, s: OddsSnapshot) -> tuple[int, bool, Decimal, str, str]:
    # In play ranks above pre-match at the same capture time: the safer reading.
    return (q.captured_ms, s.in_play, -q.odds, q.rules or "", s.market_status)


def _pool(inp: StrategyInput, t: OddsComparisonThresholds) -> _Pool:
    # Keyed without in_play: a newer in-play quote replaces the bookmaker's older pre-match one,
    # because that pre-match price is no longer on offer.
    latest: dict[tuple[str, MarketType, str | None, Selection], tuple[_Quote, OddsSnapshot]] = {}
    for s in inp.odds_snapshots:
        ms = parse_ms(s.captured_at_utc)
        if ms is None:  # pragma: no cover - IsoUtc validation guards this
            continue
        q = _Quote(
            bookmaker=s.bookmaker,
            market=s.market,
            line=_normalise_line(s.line),
            selection=s.selection,
            odds=dec(s.odds, "odds"),
            odds_text=s.odds,
            rules=_normalise_rules(s.settlement_rules),
            captured_at_utc=s.captured_at_utc,
            captured_ms=ms,
        )
        key = (q.bookmaker, q.market, q.line, q.selection)
        current = latest.get(key)
        # Latest capture wins. Same capture time: keep the lower price, then a fixed order on
        # rules and status, so the result never depends on the order of the input.
        if current is None or _rank(q, s) > _rank(*current):
            latest[key] = (q, s)

    usable: list[_Quote] = []
    stale = not_open = in_play = no_rules = 0
    for q, s in latest.values():
        if s.in_play:
            in_play += 1
            continue
        if s.market_status != "OPEN":
            not_open += 1
            continue
        age = minutes_between(q.captured_at_utc, inp.now)
        if age is None or age > t.max_quote_age_minutes:
            stale += 1
            continue
        if q.rules is None:
            no_rules += 1
            continue
        usable.append(q)
    bookmakers = frozenset(q.bookmaker for q, _ in latest.values())
    return _Pool(usable, stale, not_open, in_play, no_rules, bookmakers)


class _Comparison(NamedTuple):
    bet: _BetKey
    rules: str
    #: One quote per bookmaker, best price first, then bookmaker name.
    quotes: list[_Quote]
    best: list[_Quote]
    #: Leave-one-out consensus fair probability (Decimal), or None with too few other bookmakers.
    consensus: Decimal | None
    #: The other bookmakers (not offering the best price) with a complete two-sided market.
    consensus_bookmakers: list[str]
    #: Margin of each complete market used for the consensus, per bookmaker.
    margins: dict[str, str]
    #: Largest minus smallest fair probability among the consensus bookmakers, or None.
    dispersion: Decimal | None
    #: consensus * best price - 1, or None without a consensus.
    edge: Decimal | None
    #: The best price is clearly above the consensus: edge > outlier_margin.
    outlier: bool


def _bet_sort_key(bet: _BetKey) -> tuple[str, str, str]:
    market, line, selection = bet
    return (market, "" if line is None else line, selection)


class _Compared(NamedTuple):
    comparisons: list[_Comparison]
    #: Some bet was priced by enough bookmakers, but under different rules texts.
    rules_differ: bool
    #: Some bet had two or more comparable groups under different rules texts.
    ambiguous: bool


def _consensus(
    quotes: list[_Quote],
    best: list[_Quote],
    other_side: dict[str, _Quote],
    method: DevigMethod,
    t: OddsComparisonThresholds,
) -> tuple[Decimal | None, list[str], dict[str, str], Decimal | None]:
    """Leave-one-out consensus: mean fair probability of the bookmakers NOT offering the best price."""
    candidates = {q.bookmaker for q in best}
    fair: list[Decimal] = []
    books: list[str] = []
    margins: dict[str, str] = {}
    for q in quotes:
        partner = other_side.get(q.bookmaker)
        if q.bookmaker in candidates or partner is None:
            continue
        fair.append(dec(fair_probabilities([q.odds, partner.odds], method)[0]))
        books.append(q.bookmaker)
        margins[q.bookmaker] = bookmaker_margin([q.odds, partner.odds])
    if len(fair) < t.min_consensus_bookmakers:
        return None, sorted(books), margins, None
    return sum(fair, Decimal(0)) / len(fair), sorted(books), margins, max(fair) - min(fair)


def _compare(usable: list[_Quote], method: DevigMethod, t: OddsComparisonThresholds) -> _Compared:
    """Comparable bets (at most one per bet), with the reasons other bets were left out."""
    by_bet_rules: dict[tuple[_BetKey, str], dict[str, _Quote]] = defaultdict(dict)
    bookmakers_per_bet: dict[_BetKey, set[str]] = defaultdict(set)
    for q in usable:
        if q.rules is None:  # pragma: no cover - _pool leaves these out
            continue
        bet: _BetKey = (q.market, q.line, q.selection)
        by_bet_rules[(bet, q.rules)][q.bookmaker] = q
        bookmakers_per_bet[bet].add(q.bookmaker)

    comparisons: list[_Comparison] = []
    compared_bets: set[_BetKey] = set()
    for (bet, rules), per_book in sorted(
        by_bet_rules.items(), key=lambda item: (_bet_sort_key(item[0][0]), item[0][1])
    ):
        if len(per_book) < t.min_bookmakers:
            continue
        quotes = sorted(per_book.values(), key=lambda q: (-q.odds, q.bookmaker))
        best = [q for q in quotes if q.odds == quotes[0].odds]
        market, line, selection = bet
        other = by_bet_rules.get(((market, line, _OPPOSITE[selection]), rules), {})
        consensus, books, margins, dispersion = _consensus(quotes, best, other, method, t)
        edge = None if consensus is None else consensus * best[0].odds - 1
        comparisons.append(
            _Comparison(
                bet=bet,
                rules=rules,
                quotes=quotes,
                best=best,
                consensus=consensus,
                consensus_bookmakers=books,
                margins=margins,
                dispersion=dispersion,
                edge=edge,
                outlier=edge is not None and edge > t.outlier_margin,
            )
        )
        compared_bets.add(bet)
    rules_differ = any(
        len(books) >= t.min_bookmakers and bet not in compared_bets
        for bet, books in bookmakers_per_bet.items()
    )
    groups_per_bet: dict[_BetKey, int] = defaultdict(int)
    for c in comparisons:
        groups_per_bet[c.bet] += 1
    ambiguous_bets = {bet for bet, n in groups_per_bet.items() if n > 1}
    kept = [c for c in comparisons if c.bet not in ambiguous_bets]
    return _Compared(kept, rules_differ, bool(ambiguous_bets))


def _bet_words(bet: _BetKey) -> str:
    market, line, selection = bet
    words = _YES_NO_WORDS.get((market, selection))
    if words is not None and line is None:
        return words
    noun = _MARKET_WORDS[market]
    if line is not None and selection in ("OVER", "UNDER"):
        return f"{selection.lower()} {line} {noun}"
    suffix = f" {line}" if line is not None else ""
    return f"{selection.lower()}{suffix} {noun}"


def _feature_suffix(bet: _BetKey) -> str:
    market, line, selection = bet
    return f"{market}:{selection}" if line is None else f"{market}:{selection}:{line}"


def _pct(fraction: Decimal) -> str:
    return dec_to_string(to_places(fraction * 100, 1))


#: Plain names of the margin removal methods, for evidence text.
DEVIG_METHOD_WORDS: dict[DevigMethod, str] = {
    "PROPORTIONAL": "the proportional method",
    "SHIN": "the Shin method",
    "POWER": "the power method",
    "ODDS_RATIO": "the odds ratio method",
}


def _abstain_reasons(inp: StrategyInput) -> list[str]:
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        return ["The decision time is not a valid time, so we cannot check how fresh the prices are."]
    for stamp in input_observation_times(inp):
        stamp_ms = parse_ms(stamp)
        if stamp_ms is not None and stamp_ms > now_ms:
            return ["Some data is dated after the decision time. We never use information from the future."]
    if not inp.odds_snapshots:
        return ["There are no prices for this player, so there is nothing to compare."]
    if len({s.data_source for s in inp.odds_snapshots}) > 1:
        return ["The prices mix DEMO and real data. We never compare those with each other."]
    return []


def _no_comparison_reasons(pool: _Pool, compared: _Compared, t: OddsComparisonThresholds) -> list[str]:
    why: list[str] = []
    if compared.ambiguous:
        why.append(
            "The same bet is priced by several bookmakers under more than one set of "
            "settlement rules, so we cannot tell which prices to compare."
        )
    if compared.rules_differ:
        why.append(
            "The bookmakers use different settlement rules for the same bet, "
            "so their prices cannot be compared."
        )
    if pool.stale:
        why.append(f"Some prices are older than {t.max_quote_age_minutes} minutes.")
    if pool.no_rules:
        why.append("Some prices come without settlement rules, so we cannot check they are the same bet.")
    if pool.not_open:
        why.append("Some markets are suspended or closed.")
    if pool.in_play:
        why.append("In-play prices are not compared by this skill.")
    why.append("No two bookmakers offer exactly the same bet with fresh, open prices.")
    return why


def _no_outlier_reasons(comparisons: list[_Comparison], t: OddsComparisonThresholds) -> list[str]:
    why: list[str] = []
    if any(c.consensus is None for c in comparisons):
        why.append(
            f"Too few other bookmakers price both sides of the same bet. We need at least "
            f"{t.min_consensus_bookmakers} besides the one with the best price to work out a fair price."
        )
    if any(c.consensus is not None for c in comparisons):
        why.append(
            "The best price is not clearly above the fair price of the other bookmakers "
            f"(it must pay more than {_pct(t.outlier_margin)}% above it)."
        )
    return why


@core_context
def evaluate_odds_comparison_with(
    inp: StrategyInput, t: OddsComparisonThresholds
) -> StrategyAbstain | StrategySignalResult:
    """The skill with custom thresholds (for tests and research). The app uses OC_THRESHOLDS."""
    reasons = _abstain_reasons(inp)
    if reasons:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    pool = _pool(inp, t)
    if len(pool.bookmakers) < t.min_bookmakers:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=["Only one bookmaker has prices for this player, so there is nothing to compare."],
        )
    method = inp.devig_method
    compared = _compare(pool.usable, method, t)
    if not compared.comparisons:
        return StrategyAbstain(kind="ABSTAIN", reasons=_no_comparison_reasons(pool, compared, t))
    outliers = [c for c in compared.comparisons if c.outlier]
    if not outliers:
        return StrategyAbstain(kind="ABSTAIN", reasons=_no_outlier_reasons(compared.comparisons, t))

    skill_source = f"{ODDS_COMPARISON_KEY} v{ODDS_COMPARISON_VERSION}"
    player = inp.player.name
    method_words = DEVIG_METHOD_WORDS[method]
    signals: list[StrategySignal] = []
    evidence: list[Evidence] = []
    features: list[StrategyFeature] = [
        StrategyFeature(key="market.comparable_bets", value=len(compared.comparisons)),
        StrategyFeature(key="market.outlier_bets", value=len(outliers)),
        StrategyFeature(
            key="market.bookmakers_compared",
            value=len({q.bookmaker for c in compared.comparisons for q in c.quotes}),
        ),
        StrategyFeature(
            key="market.quotes_left_out",
            value=pool.stale + pool.not_open + pool.in_play + pool.no_rules,
        ),
        StrategyFeature(key="market.devig_method", value=method),
    ]
    estimates: list[MarketEstimate] = []

    for c in outliers:
        # The outlier rule guarantees a consensus, its dispersion and the edge.
        assert c.consensus is not None and c.dispersion is not None and c.edge is not None
        market, line, selection = c.bet
        words = _bet_words(c.bet)
        best = c.best[0]
        best_names = ", ".join(sorted(q.bookmaker for q in c.best))
        lowest = c.quotes[-1]
        improvement = relative_odds_change(lowest.odds, best.odds)
        suffix = _feature_suffix(c.bet)
        p = fmt4(c.consensus)
        edge = fmt4(c.edge)

        signals.append(
            StrategySignal(
                key=ODDS_COMPARISON_KEY,
                headline=(
                    f"{best_names} pays {dec_to_string(best.odds)} for {player} {words}, clearly more "
                    f"than the other {len(c.consensus_bookmakers)} bookmakers think is fair "
                    f"({len(c.quotes)} bookmakers compared)."
                ),
            )
        )
        for q in c.quotes:
            evidence.append(
                Evidence(
                    kind="MARKET",
                    text=f"{q.bookmaker} offers {q.odds_text} for {player} {words}.",
                    source=q.bookmaker,
                    observed_at_utc=q.captured_at_utc,
                )
            )
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"We treat these {len(c.quotes)} prices as the same bet because the market, line, "
                    "selection and settlement rules text all match. This is our check, "
                    "not a statement from the bookmakers."
                ),
                source=skill_source,
                observed_at_utc=inp.now,
            )
        )
        evidence.append(
            Evidence(
                kind="MARKET",
                text=(
                    f"The best price, {dec_to_string(best.odds)} at {best_names}, pays "
                    f"{dec_to_string(dec(improvement) * 100)}% more than the lowest price "
                    f"({dec_to_string(lowest.odds)})."
                ),
                source=skill_source,
                observed_at_utc=inp.now,
            )
        )
        margins = ", ".join(f"{b} {c.margins[b]}" for b in c.consensus_bookmakers)
        evidence.append(
            Evidence(
                kind="STATISTIC",
                text=(
                    f"Leaving out {best_names}, we removed each other bookmaker's margin ({margins}) "
                    f"with {method_words}. Together their prices suggest a fair chance of about {p} "
                    f"for {player} {words}; they differ by up to {fmt4(c.dispersion)}. "
                    "This is our calculation from the prices, not a promise of any result."
                ),
                source=skill_source,
                observed_at_utc=inp.now,
            )
        )
        evidence.append(
            Evidence(
                kind="INFERENCE",
                text=(
                    f"If that fair chance is right, {dec_to_string(best.odds)} would win back on average "
                    f"about {_pct(c.edge)}% more than the stake over many bets like this (we need more "
                    f"than {_pct(t.outlier_margin)}%). We think {best_names} is slow or generous on this "
                    "price. Such prices often move quickly, and the other bookmakers can be wrong too."
                ),
                source=skill_source,
                observed_at_utc=inp.now,
            )
        )
        features += [
            StrategyFeature(key=f"market.best_price:{suffix}", value=dec_to_string(best.odds)),
            StrategyFeature(key=f"market.best_bookmaker:{suffix}", value=best_names),
            StrategyFeature(key=f"market.lowest_price:{suffix}", value=dec_to_string(lowest.odds)),
            StrategyFeature(key=f"market.price_improvement:{suffix}", value=improvement),
            StrategyFeature(key=f"market.bookmaker_count:{suffix}", value=len(c.quotes)),
            StrategyFeature(key=f"market.consensus_probability:{suffix}", value=p),
            StrategyFeature(key=f"market.consensus_bookmakers:{suffix}", value=len(c.consensus_bookmakers)),
            StrategyFeature(key=f"market.consensus_dispersion:{suffix}", value=fmt4(c.dispersion)),
            StrategyFeature(key=f"market.edge_vs_consensus:{suffix}", value=edge),
        ]
        estimates.append(MarketEstimate(market=market, line=line, selection=selection, probability=p))

    return StrategySignalResult(
        kind="SIGNAL",
        signals=signals,
        evidence=evidence,
        features=features,
        estimates=estimates,
    )


def evaluate_odds_comparison(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    return evaluate_odds_comparison_with(inp, OC_THRESHOLDS)


ODDS_COMPARISON = StrategySkill(
    key=ODDS_COMPARISON_KEY,
    version=ODDS_COMPARISON_VERSION,
    name="Odds comparison",
    description=(
        "Compares the latest fresh, open, pre-match prices for the same bet (market, line, "
        "selection and settlement rules) across the bookmakers in the input. Gives an estimate only "
        "when the best price beats, by more than 3%, the leave-one-out consensus fair probability "
        "of at least 3 other bookmakers with complete two-sided markets (margin removed with the "
        "user's method)."
    ),
    plain_description="Finds which connected bookmaker pays the most for the exact same bet.",
    relevant_markets=(
        "ANYTIME_GOALSCORER",
        "PLAYER_SHOTS",
        "PLAYER_SHOTS_ON_TARGET",
        "PLAYER_ASSIST",
        "PLAYER_PASSES",
        "PLAYER_TACKLES",
    ),
    evaluate=evaluate_odds_comparison,
)
