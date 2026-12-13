"""Strategy skill: market-lag, v1.1.0.

Plain idea: the official lineup is out, most bookmakers have changed a player's
price, but one bookmaker still shows the old price. That old price may be
generous for a short while. We point it out with the price history as evidence
and let the value check decide.

The skill reads only the lineup news time (``team.lineup.publishedAtUtc``) and
the price history (``oddsSnapshots``). It never invents prices and never reads
the clock: ``now`` comes in the input.

Rule per (market, line, selection), pre-match prices only::

    news      = official lineup publication time (FACT)
    pre[b]    = bookmaker b's last OPEN price at or before the news
    change[b] = current[b] / pre[b] - 1
    lagging   = b's price stayed exactly pre[b] (and OPEN) for MORE than 3 minutes after the news
    peers     = other bookmakers with the same, known settlement rules and a usable price path
    trigger   = mean(change[peers]) < -tolerance and no peer moved up by tolerance or more

Missing settlement rules are never treated as the same rules: without the rules
text on both sides we cannot tell that two prices are the same bet.

Only a price drop elsewhere counts: then the unchanged price pays more than the
market now thinks is fair. The estimate is the consensus fair probability: the
mean margin-free probability of the peers that price both sides of the market
(the lagging bookmaker is never one of them). The margin is removed with
:func:`betai.core.odds.fair_probabilities` using ``inp.devig_method``.
Without a complete market elsewhere there is no estimate (other skills can
supply one).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from decimal import Decimal
from itertools import pairwise
from typing import NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, to_places
from ..odds import fair_probabilities_dec
from ..schemas import DevigMethod, Evidence, MarketType, Selection
from ..timeutil import parse_ms
from .types import (
    MarketEstimate,
    OddsSnapshot,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    TeamLineup,
    input_observation_times,
)

MARKET_LAG_KEY = "market-lag"
MARKET_LAG_VERSION = "1.1.0"


class _Thresholds(NamedTuple):
    #: The lagging price must stay unchanged for MORE than this many minutes after the news.
    min_lag_minutes: Decimal
    #: Comparable prices elsewhere must drop by MORE than this fraction on average (0.03 = 3%).
    #: Same as the default allowed odds movement in Settings.
    move_tolerance: Decimal
    #: Snapshots of one price must be at most this many seconds apart ("every minute or faster").
    max_snapshot_gap_seconds: int
    #: The latest snapshot of a price must be at most this many seconds old at decision time.
    max_price_age_seconds: int
    #: News older than this is no longer "just out": the market has had time to react.
    max_news_age_minutes: int
    #: Bookmakers needed to compare prices at all.
    min_bookmakers: int


ML_THRESHOLDS = _Thresholds(
    min_lag_minutes=Decimal(3),
    move_tolerance=Decimal("0.03"),
    max_snapshot_gap_seconds=60,
    max_price_age_seconds=120,
    max_news_age_minutes=30,
    min_bookmakers=2,
)

_MARKETS: tuple[MarketType, ...] = (
    "ANYTIME_GOALSCORER",
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_ASSIST",
    "PLAYER_PASSES",
    "PLAYER_TACKLES",
)
_SELECTION_ORDER: tuple[Selection, ...] = ("YES", "NO", "OVER", "UNDER")
_OPPOSITE: dict[Selection, Selection] = {"YES": "NO", "NO": "YES", "OVER": "UNDER", "UNDER": "OVER"}

_YES_NO_WORDS: dict[MarketType, str] = {
    "ANYTIME_GOALSCORER": "to score at any time",
    "PLAYER_ASSIST": "to get an assist",
}
_LINE_NOUNS: dict[MarketType, str] = {
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots on target",
    "PLAYER_PASSES": "passes",
    "PLAYER_TACKLES": "tackles",
    "ANYTIME_GOALSCORER": "goals",
    "PLAYER_ASSIST": "assists",
}

# Problems with one bookmaker's price path, in the order they are reported.
_NO_PRE_NEWS = "NO_PRE_NEWS"
_SPARSE = "SPARSE"
_STALE = "STALE"
_NOT_OPEN = "NOT_OPEN"
_PROBLEM_TEXT: dict[str, str] = {
    _NO_PRE_NEWS: "For some prices we have no open price from before the lineup news to compare with.",
    _SPARSE: (
        f"For some prices the snapshots are too far apart (we need one at least every "
        f"{ML_THRESHOLDS.max_snapshot_gap_seconds} seconds) to see when they moved."
    ),
    _STALE: (
        f"For some prices the latest snapshot is too old (older than "
        f"{ML_THRESHOLDS.max_price_age_seconds} seconds)."
    ),
    _NOT_OPEN: "For some prices the market is suspended or closed, so there is no price to compare.",
}
_PROBLEM_ORDER = (_NO_PRE_NEWS, _SPARSE, _STALE, _NOT_OPEN)
_RULES_UNKNOWN_TEXT = (
    "Some bookmakers did not tell us their settlement rules, so we cannot be sure their prices are "
    "for the same bet. Prices with unknown rules are never compared."
)


_METHOD_WORDS: dict[DevigMethod, str] = {
    "PROPORTIONAL": "proportional method",
    "SHIN": "Shin method",
    "POWER": "power method",
    "ODDS_RATIO": "odds ratio method",
}


class _Key(NamedTuple):
    market: MarketType
    line: str | None
    selection: Selection


class _Track(NamedTuple):
    """One bookmaker's usable price path for one key."""

    bookmaker: str
    pre: OddsSnapshot
    current: OddsSnapshot
    #: current / pre - 1.
    change: Decimal
    #: Every snapshot after ``pre`` is OPEN at exactly the same odds.
    unchanged: bool
    #: Minutes from the news to the current snapshot.
    minutes_after_news: Decimal


class _Lag(NamedTuple):
    key: _Key
    lagging: _Track
    peers: tuple[_Track, ...]
    #: Mean relative change of the peers (negative = they shortened).
    move_elsewhere: Decimal
    #: Consensus fair probability, or None without a complete market elsewhere.
    fair: Decimal | None
    fair_bookmakers: tuple[str, ...]


def _norm_line(line: str | None) -> str | None:
    return None if line is None else dec_to_string(dec(line, "line"))


def _key_of(s: OddsSnapshot) -> _Key:
    return _Key(s.market, _norm_line(s.line), s.selection)


def _ms(stamp: str) -> int:
    value = parse_ms(stamp)
    # IsoUtc is validated by the model, so this never happens with a valid input.
    if value is None:  # pragma: no cover
        raise ValueError(f"Not a timestamp: {stamp}")
    return value


def _sorted_snaps(snaps: Sequence[OddsSnapshot]) -> list[OddsSnapshot]:
    return sorted(snaps, key=lambda s: (_ms(s.captured_at_utc), dec(s.odds, "odds"), s.market_status))


def _track(bookmaker: str, snaps: Sequence[OddsSnapshot], news_ms: int, now_ms: int) -> _Track | str:
    """A usable price path, or the problem code that makes it unusable."""
    t = ML_THRESHOLDS
    ordered = _sorted_snaps(snaps)
    before = [i for i, s in enumerate(ordered) if _ms(s.captured_at_utc) <= news_ms]
    if not before:
        return _NO_PRE_NEWS
    window = ordered[before[-1] :]
    pre, current = window[0], window[-1]
    if pre.market_status != "OPEN":
        return _NO_PRE_NEWS
    gap_ms = t.max_snapshot_gap_seconds * 1000
    for a, b in pairwise(window):
        if _ms(b.captured_at_utc) - _ms(a.captured_at_utc) > gap_ms:
            return _SPARSE
    if now_ms - _ms(current.captured_at_utc) > t.max_price_age_seconds * 1000:
        return _STALE
    if current.market_status != "OPEN":
        return _NOT_OPEN
    pre_odds = dec(pre.odds, "odds")
    unchanged = all(s.market_status == "OPEN" and dec(s.odds, "odds") == pre_odds for s in window[1:])
    return _Track(
        bookmaker=bookmaker,
        pre=pre,
        current=current,
        change=dec(current.odds, "odds") / pre_odds - 1,
        unchanged=unchanged,
        minutes_after_news=Decimal(_ms(current.captured_at_utc) - news_ms) / Decimal(60_000),
    )


def _same_rules(a: str | None, b: str | None) -> bool:
    """Known and equal settlement rules. A missing rules text is never comparable."""
    return a is not None and b is not None and a == b


def _latest(snaps: Sequence[OddsSnapshot]) -> OddsSnapshot:
    return _sorted_snaps(snaps)[-1]


def _fair_probability(
    key: _Key,
    peers: Sequence[_Track],
    paths: dict[_Key, dict[str, list[OddsSnapshot]]],
    now_ms: int,
    method: DevigMethod,
) -> tuple[Decimal | None, tuple[str, ...]]:
    """Mean margin-free probability of ``key`` at the peers that price both sides now."""
    opposite = _Key(key.market, key.line, _OPPOSITE[key.selection])
    other_side = paths.get(opposite, {})
    fair: list[Decimal] = []
    used: list[str] = []
    for peer in peers:
        snaps = other_side.get(peer.bookmaker)
        if not snaps:
            continue
        opp = _latest(snaps)
        if opp.market_status != "OPEN":
            continue
        if not _same_rules(opp.settlement_rules, peer.current.settlement_rules):
            continue
        if now_ms - _ms(opp.captured_at_utc) > ML_THRESHOLDS.max_price_age_seconds * 1000:
            continue
        fair.append(fair_probabilities_dec([peer.current.odds, opp.odds], method)[0])
        used.append(peer.bookmaker)
    if not fair:
        return None, ()
    return sum(fair, Decimal(0)) / len(fair), tuple(used)


def _gate_reasons(inp: StrategyInput, lineup: TeamLineup | None, now_ms: int | None) -> list[str]:
    t = ML_THRESHOLDS
    reasons: list[str] = []
    if now_ms is None:
        return ["The decision time is not a valid timestamp."]
    if any(_ms(stamp) > now_ms for stamp in input_observation_times(inp)):
        reasons.append(
            "Some data is dated after the decision time. We never use information from the future."
        )
    if lineup is None:
        reasons.append("There is no team lineup in the data, so there is no news to react to.")
    elif lineup.status != "CONFIRMED":
        reasons.append("The lineup is not official yet, so there is no confirmed news.")
    elif lineup.published_at_utc is None:
        reasons.append("We do not know when the official lineup was published (the news time).")
    elif now_ms - _ms(lineup.published_at_utc) > t.max_news_age_minutes * 60_000:
        reasons.append(
            f"The lineup news is older than {t.max_news_age_minutes} minutes, "
            "so the market has had time to react."
        )
    pre_match = [s for s in inp.odds_snapshots if not s.in_play]
    if not pre_match:
        reasons.append("There is no pre-match price history for this player.")
    elif len({s.bookmaker for s in pre_match}) < t.min_bookmakers:
        reasons.append("Only one bookmaker is connected, so there is nothing to compare the price with.")
    return reasons


class _Scan(NamedTuple):
    lags: list[_Lag]
    #: Path problem codes seen for any bookmaker and bet.
    problems: set[str]
    #: Some bet had usable price paths from two or more bookmakers.
    comparable_seen: bool
    #: An unchanged price could not be compared because settlement rules were missing.
    rules_unknown: bool
    #: Some unchanged price had at least one comparable price to be checked against.
    candidate_compared: bool


def _find_lags(inp: StrategyInput, news_ms: int, now_ms: int) -> _Scan:
    """Lagging prices plus what stopped the other comparisons."""
    t = ML_THRESHOLDS
    paths: dict[_Key, dict[str, list[OddsSnapshot]]] = defaultdict(lambda: defaultdict(list))
    for s in inp.odds_snapshots:
        if not s.in_play and s.market in _MARKETS:
            paths[_key_of(s)][s.bookmaker].append(s)

    def order(k: _Key) -> tuple[int, Decimal, int]:
        line = Decimal(-1) if k.line is None else dec(k.line, "line")
        return (_MARKETS.index(k.market), line, _SELECTION_ORDER.index(k.selection))

    lags: list[_Lag] = []
    problems: set[str] = set()
    comparable_seen = False
    rules_unknown = False
    candidate_compared = False
    for key in sorted(paths, key=order):
        tracks: list[_Track] = []
        for bookmaker in sorted(paths[key]):
            result = _track(bookmaker, paths[key][bookmaker], news_ms, now_ms)
            if isinstance(result, str):
                problems.add(result)
            else:
                tracks.append(result)
        if len(tracks) < t.min_bookmakers:
            continue
        comparable_seen = True
        for lagging in tracks:
            if not lagging.unchanged or lagging.minutes_after_news <= t.min_lag_minutes:
                continue
            others = [p for p in tracks if p.bookmaker != lagging.bookmaker]
            if lagging.current.settlement_rules is None or any(
                p.current.settlement_rules is None for p in others
            ):
                rules_unknown = True
            peers = tuple(
                p for p in others if _same_rules(p.current.settlement_rules, lagging.current.settlement_rules)
            )
            if not peers:
                continue
            candidate_compared = True
            move = sum((p.change for p in peers), Decimal(0)) / len(peers)
            # Prices elsewhere must drop by MORE than the tolerance; exactly the tolerance is noise.
            if move >= -t.move_tolerance or any(p.change >= t.move_tolerance for p in peers):
                continue
            fair, used = _fair_probability(key, peers, paths, now_ms, inp.devig_method)
            lags.append(_Lag(key, lagging, peers, move, fair, used))
    return _Scan(lags, problems, comparable_seen, rules_unknown, candidate_compared)


def _describe(key: _Key) -> str:
    if key.line is None:
        words = _YES_NO_WORDS.get(key.market, key.market.lower().replace("_", " "))
        return f"{words} ({key.selection.lower()})"
    return f"{key.selection.lower()} {key.line} {_LINE_NOUNS[key.market]}"


def _pct(fraction: Decimal) -> str:
    return dec_to_string(to_places(fraction * 100, 1))


def _minutes(value: Decimal) -> str:
    return dec_to_string(to_places(value, 1))


def _build_evidence(
    inp: StrategyInput, lineup: TeamLineup, news: str, lags: Sequence[_Lag]
) -> list[Evidence]:
    p = inp.player
    skill_source = f"{MARKET_LAG_KEY} v{MARKET_LAG_VERSION}"
    if p.id in lineup.starter_ids:
        listed = f" It lists {p.name} in the starting lineup."
    elif p.id in lineup.substitute_ids:
        listed = f" It lists {p.name} as a substitute."
    else:
        listed = f" {p.name} is not listed in it."
    evidence: list[Evidence] = [
        Evidence(
            kind="FACT",
            text=f"The official lineup for {inp.team.name} was published at {news}.{listed}",
            source=lineup.source,
            observed_at_utc=lineup.observed_at_utc,
        )
    ]
    for lag in lags:
        lg = lag.lagging
        what = _describe(lag.key)
        evidence.append(
            Evidence(
                kind="MARKET",
                text=(
                    f"{lg.bookmaker} still offers {lg.current.odds} on {p.name} {what}, the same price as "
                    f"before the news, {_minutes(lg.minutes_after_news)} minutes after it."
                ),
                source=f"{lg.bookmaker} prices ({lg.current.data_source})",
                observed_at_utc=lg.current.captured_at_utc,
            )
        )
        for peer in lag.peers:
            evidence.append(
                Evidence(
                    kind="MARKET",
                    text=(
                        f"{peer.bookmaker} moved {p.name} {what} from {peer.pre.odds} to "
                        f"{peer.current.odds} ({_pct(peer.change)}%) after the news."
                    ),
                    source=f"{peer.bookmaker} prices ({peer.current.data_source})",
                    observed_at_utc=peer.current.captured_at_utc,
                )
            )
        if lag.fair is not None:
            evidence.append(
                Evidence(
                    kind="STATISTIC",
                    text=(
                        f"With the bookmaker margin removed ({_METHOD_WORDS[inp.devig_method]}), "
                        f"{', '.join(lag.fair_bookmakers)} now price {what} at about {fmt4(lag.fair)} "
                        "(consensus fair probability)."
                    ),
                    source=skill_source,
                    observed_at_utc=inp.now,
                )
            )
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                "We think the unchanged price has not caught up with the lineup news yet. This is our "
                "reading of the price history, not a confirmed fact. The price can change at any moment, "
                "and a move elsewhere is not proof that the old price is wrong."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    return evidence


def _no_lag_reasons(scan: _Scan) -> list[str]:
    """Why nothing was flagged. Prices we could not check are named, never called "reacted"."""
    reasons = [_PROBLEM_TEXT[c] for c in _PROBLEM_ORDER if c in scan.problems]
    if scan.rules_unknown:
        reasons.append(_RULES_UNKNOWN_TEXT)
    # With unknown rules and nothing else compared, there is no checked price to talk about.
    if scan.comparable_seen and (scan.candidate_compared or not scan.rules_unknown):
        checked = "the prices we could check" if reasons else "the prices"
        reasons.append(
            f"No bookmaker is lagging among {checked}: each one reacted to the news within "
            f"{dec_to_string(ML_THRESHOLDS.min_lag_minutes)} minutes, or prices elsewhere did not drop "
            f"by more than {_pct(ML_THRESHOLDS.move_tolerance)}%, or the settlement rules differ."
        )
    elif not reasons and not scan.comparable_seen:
        reasons.append("No two bookmakers price the same bet, so there is nothing to compare.")
    return reasons


@core_context
def evaluate_market_lag(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    lineup = inp.team.lineup
    now_ms = parse_ms(inp.now)
    reasons = _gate_reasons(inp, lineup, now_ms)
    if reasons:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)
    # The gates guarantee these.
    assert lineup is not None and lineup.published_at_utc is not None and now_ms is not None
    news = lineup.published_at_utc
    news_ms = _ms(news)

    scan = _find_lags(inp, news_ms, now_ms)
    lags = scan.lags
    if not lags:
        return StrategyAbstain(kind="ABSTAIN", reasons=_no_lag_reasons(scan))

    estimates: list[MarketEstimate] = []
    seen: set[_Key] = set()
    for lag in lags:
        if lag.fair is not None and lag.key not in seen:
            seen.add(lag.key)
            estimates.append(
                MarketEstimate(
                    market=lag.key.market,
                    line=lag.key.line,
                    selection=lag.key.selection,
                    probability=fmt4(lag.fair),
                )
            )

    strongest = min(lags, key=lambda lag: (lag.move_elsewhere, lag.lagging.bookmaker))
    lagging_books = sorted({lag.lagging.bookmaker for lag in lags})
    compared = sorted(
        {lag.lagging.bookmaker for lag in lags} | {p.bookmaker for lag in lags for p in lag.peers}
    )
    longest = max(lag.lagging.minutes_after_news for lag in lags)
    minutes_since_news = Decimal(now_ms - news_ms) / Decimal(60_000)
    features = [
        StrategyFeature(key="lineup.status", value=lineup.status),
        StrategyFeature(key="market.minutes_since_news", value=to_places(minutes_since_news, 2)),
        StrategyFeature(key="market.lagging_bookmaker", value=", ".join(lagging_books)),
        StrategyFeature(key="market.move_elsewhere", value=fmt4(strongest.move_elsewhere)),
        StrategyFeature(key="market.lag_minutes", value=to_places(longest, 2)),
        StrategyFeature(key="market.lagging_selections", value=len({lag.key for lag in lags})),
        StrategyFeature(key="market.bookmakers_compared", value=len(compared)),
        StrategyFeature(key="market.has_fair_estimate", value=bool(estimates)),
        StrategyFeature(key="market.devig_method", value=inp.devig_method),
    ]

    books = " and ".join(lagging_books) if len(lagging_books) <= 2 else ", ".join(lagging_books)
    verb = "has" if len(lagging_books) == 1 else "have"
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(
                key=MARKET_LAG_KEY,
                headline=(
                    f"The official lineup is out and other bookmakers changed {inp.player.name}'s price, "
                    f"but {books} {verb} not moved yet."
                ),
            )
        ],
        evidence=_build_evidence(inp, lineup, news, lags),
        features=features,
        estimates=estimates,
    )


MARKET_LAG = StrategySkill(
    key=MARKET_LAG_KEY,
    version=MARKET_LAG_VERSION,
    name="Market lag",
    description=(
        "After the official lineup is published, flags a bookmaker whose pre-match player price stayed "
        "unchanged for more than 3 minutes while comparable prices (same market, line, selection and "
        "settlement rules, never unknown rules) at other bookmakers dropped by more than 3% on average. "
        "Needs snapshots at least every 60 seconds. "
        "Estimates are the margin-free consensus of the bookmakers that moved (margin removed with "
        "the user's method)."
    ),
    plain_description=(
        "Important news (like the official lineup) is out, but the bookmaker has not changed the price yet."
    ),
    relevant_markets=_MARKETS,
    evaluate=evaluate_market_lag,
)
