"""Strategy skill: expected-minutes mismatch, v1.1.0.

Plain idea: a player who usually comes off the bench is in the official starting
eleven (or a regular starter is on the bench). He will probably play far more (or
far fewer) minutes than usual. If the bookmaker's price still assumes his usual
playing time, the price may be off. We work out how many minutes the price seems
to assume and compare that with our own expectation.

A lineup change alone is never enough for a bet. This skill only produces
probability estimates; ``evaluate_opportunity`` compares them with the price.

Model (transparent baseline, documented in docs/STRATEGY_SKILLS.md)::

    rate90         = careerCount / careerMinutes * 90          (all role groups)
    lambda         = rate90 * expectedMinutes / 90
    P(OVER line)   = P(X >= floor(line) + 1), Poisson with mean lambda
    impliedLambda  = the lambda whose P(OVER line) equals the market probability
    impliedMinutes = impliedLambda / rate90 * 90                (capped at 0 to 90)

The market probability of the OVER (or YES) side is margin-free when both sides
are priced at a bookmaker, and averaged over bookmakers. A bookmaker that prices
only one side is used only when its margin works against the signal (an OVER or
YES only price in the MORE case, an UNDER or NO only price in the LESS case), so
the margin can never create a gap. Prices are only combined when every bookmaker
publishes the same settlement rules, and a price with unknown rules is not used.
In the LESS case (he is on the bench) a price whose rules require him to start is
not used, because that bet would be void. Estimates are kept between 0.01 and
0.99: the skill never claims certainty. Only the official lineup is used: the
skill never fires on an expected lineup.
"""

from __future__ import annotations

import re
from decimal import Decimal
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType, Selection
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    MarketEstimate,
    MatchMinutes,
    OddsSnapshot,
    PlayerAvailability,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

EXPECTED_MINUTES_MISMATCH_KEY = "expected-minutes-mismatch"
EXPECTED_MINUTES_MISMATCH_VERSION = "1.1.0"

#: MORE = a usual substitute starts (OVER and YES markets). LESS = a usual starter is on the bench
#: (UNDER and NO markets).
MinutesDirection = Literal["MORE", "LESS"]
SquadRole = Literal["STARTER", "SUBSTITUTE"]


class _Thresholds(NamedTuple):
    #: The official lineup must have been received no longer ago than this.
    max_lineup_age_minutes: int
    #: Player statistics older than this are stale.
    max_stats_age_days: int
    #: The newest minutes-history record must be no older than this.
    max_minutes_history_age_days: int
    #: Prices older than this are not used (same limit as the confidence price gate).
    max_price_age_minutes: int
    #: Below this minutes certainty (0 to 1) we abstain.
    min_minutes_certainty: Decimal
    #: How many recent matches define "usual" minutes.
    recent_matches: int
    #: A starter whose recent average is below this is a usual substitute (trigger MORE).
    usual_sub_max_average_minutes: int
    #: A substitute who started at least this many of the recent matches is a usual starter
    #: (trigger LESS).
    usual_starter_min_starts: int
    #: Total career minutes in the history needed to trust the per 90 rates.
    min_history_minutes: int
    #: Our expected minutes must differ from the market-implied minutes by at least this much.
    min_gap_minutes: int
    #: Estimates are kept between these bounds: the skill never claims certainty.
    min_probability: Decimal
    max_probability: Decimal


EMM_THRESHOLDS = _Thresholds(
    max_lineup_age_minutes=60,
    max_stats_age_days=14,
    max_minutes_history_age_days=14,
    max_price_age_minutes=10,
    min_minutes_certainty=Decimal("0.6"),
    recent_matches=5,
    usual_sub_max_average_minutes=45,
    usual_starter_min_starts=4,
    min_history_minutes=450,
    min_gap_minutes=15,
    min_probability=Decimal("0.01"),
    max_probability=Decimal("0.99"),
)

#: Markets this skill reads, in output order.
_MARKETS: tuple[MarketType, ...] = (
    "PLAYER_SHOTS",
    "PLAYER_SHOTS_ON_TARGET",
    "PLAYER_PASSES",
    "PLAYER_TACKLES",
    "ANYTIME_GOALSCORER",
)

_MARKET_WORDS: dict[MarketType, str] = {
    "PLAYER_SHOTS": "shots",
    "PLAYER_SHOTS_ON_TARGET": "shots on target",
    "PLAYER_PASSES": "passes",
    "PLAYER_TACKLES": "tackles",
    "ANYTIME_GOALSCORER": "goals",
}

#: Settlement rules that need him in the starting eleven. In the LESS case such a bet is void.
_STARTER_RULE = re.compile(r"\bstart", re.IGNORECASE)

_LEAKAGE = "Some data is dated after the decision time. We never use information from the future."
_NINETY = Decimal(90)


class _Rates(NamedTuple):
    """Career per 90 rates per market. None = the history does not count it."""

    by_market: dict[MarketType, Decimal | None]
    total_minutes: Decimal


class _Priced(NamedTuple):
    market: MarketType
    #: Line for over/under markets, None for the goalscorer market.
    line: str | None
    #: Market probability of the OVER (or YES) side.
    over_probability: Decimal
    #: True when every bookmaker used priced both sides (margin removed).
    margin_free: bool
    bookmakers: tuple[str, ...]
    latest_captured_at_utc: str


class _PriceSkips(NamedTuple):
    """How many fresh (market, line) prices were left out, and why."""

    no_rules: int
    mixed_rules: int
    void_rules: int
    one_sided: int


class _Row(NamedTuple):
    priced: _Priced
    selection: Selection
    probability: Decimal
    implied_minutes: Decimal
    gap: Decimal


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def _ms(iso: str) -> int:
    parsed = parse_ms(iso)
    return 0 if parsed is None else parsed


def _has_future_data(inp: StrategyInput) -> bool:
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        return False
    return any((parse_ms(t) or 0) > now_ms for t in input_observation_times(inp))


def _squad_role(inp: StrategyInput) -> SquadRole | None:
    lineup = inp.team.lineup
    if lineup is None:
        return None
    pid = inp.player.id
    if pid in lineup.starter_ids:
        return "STARTER"
    if pid in lineup.substitute_ids:
        return "SUBSTITUTE"
    return None


def recent_minutes(inp: StrategyInput) -> list[MatchMinutes]:
    """The player's last matches before ``now``, newest first, one record per fixture."""
    now_ms = _ms(inp.now)
    latest: dict[str, MatchMinutes] = {}
    for m in inp.minutes_history:
        if _ms(m.kickoff_utc) >= now_ms:
            continue
        seen = latest.get(m.fixture_id)
        if seen is None or _ms(m.observed_at_utc) > _ms(seen.observed_at_utc):
            latest[m.fixture_id] = m
    ordered = sorted(latest.values(), key=lambda m: (-_ms(m.kickoff_utc), m.fixture_id))
    return ordered[: EMM_THRESHOLDS.recent_matches]


def _average_minutes(recent: list[MatchMinutes]) -> Decimal:
    if not recent:
        return Decimal(0)
    return dec(sum(m.minutes for m in recent)) / len(recent)


def expected_minutes_mismatch_triggers(inp: StrategyInput) -> MinutesDirection | None:
    """Which trigger applies, if any.

    MORE: the official lineup lists him as a starter and he averaged under 45 minutes in his
    last 5 matches. LESS: the official lineup lists him on the bench and he started at least 4
    of his last 5 matches. Needs an official lineup and 5 past matches.
    """
    t = EMM_THRESHOLDS
    lineup = inp.team.lineup
    if lineup is None or lineup.status != "CONFIRMED" or inp.lineup_status != "CONFIRMED":
        return None
    role = _squad_role(inp)
    recent = recent_minutes(inp)
    if role is None or len(recent) < t.recent_matches:
        return None
    if role == "STARTER" and _average_minutes(recent) < t.usual_sub_max_average_minutes:
        return "MORE"
    if role == "SUBSTITUTE" and sum(1 for m in recent if m.started) >= t.usual_starter_min_starts:
        return "LESS"
    return None


def _latest_availability(inp: StrategyInput) -> PlayerAvailability | None:
    mine = [a for a in inp.team.availability if a.player_id == inp.player.id]
    if not mine:
        return None
    return max(mine, key=lambda a: (_ms(a.observed_at_utc), a.status))


def _career_rates(inp: StrategyInput) -> _Rates:
    histories = [inp.history[g] for g in sorted(inp.history)]
    minutes = sum((h.minutes for h in histories), Decimal(0))

    def per90(total: int | None) -> Decimal | None:
        if total is None or minutes <= 0:
            return None
        return dec(total) / minutes * _NINETY

    def optional_total(values: list[int | None]) -> int | None:
        if not values or any(v is None for v in values):
            return None
        return sum(v for v in values if v is not None)

    by_market: dict[MarketType, Decimal | None] = {
        "PLAYER_SHOTS": per90(sum(h.shots for h in histories)),
        "PLAYER_SHOTS_ON_TARGET": per90(sum(h.shots_on_target for h in histories)),
        "PLAYER_PASSES": per90(optional_total([h.passes for h in histories])),
        "PLAYER_TACKLES": per90(optional_total([h.tackles for h in histories])),
        "ANYTIME_GOALSCORER": per90(sum(h.goals for h in histories)),
    }
    return _Rates(by_market, minutes)


# ---------------------------------------------------------------------------
# Prices: current offer per bookmaker, and inversion into minutes
# ---------------------------------------------------------------------------


def _is_over_side(selection: Selection) -> bool:
    return selection in ("OVER", "YES")


def _fits_market(s: OddsSnapshot) -> bool:
    if s.market not in _MARKETS:
        return False
    if s.market == "ANYTIME_GOALSCORER":
        return s.line is None and s.selection in ("YES", "NO")
    return s.line is not None and s.selection in ("OVER", "UNDER")


def _normalise_rules(rules: str | None) -> str | None:
    if rules is None:
        return None
    text = " ".join(rules.split())
    return text or None


def _current_prices(inp: StrategyInput, direction: MinutesDirection) -> tuple[list[_Priced], _PriceSkips]:
    """Usable current prices per (market, line), averaged over bookmakers, and what was skipped.

    The latest snapshot per (bookmaker, market, line, selection) is the current offer. It is
    used only when it is pre-match, OPEN, not after ``now`` and no older than the price limit.
    A (market, line) is skipped when any of its prices has unknown settlement rules, when the
    bookmakers (or the two sides at one bookmaker) use different rules, or, in the LESS case,
    when the rules need him to start (he is on the bench, so the bet would be void). A bookmaker
    that prices only one side is used only when its margin works against the signal; otherwise
    it is left out.
    """
    t = EMM_THRESHOLDS
    now_ms = _ms(inp.now)
    latest: dict[tuple[str, MarketType, str | None, Selection], OddsSnapshot] = {}
    for s in inp.odds_snapshots:
        if not _fits_market(s) or _ms(s.captured_at_utc) > now_ms:
            continue
        line = None if s.line is None else dec_to_string(dec(s.line))
        key = (s.bookmaker, s.market, line, s.selection)
        seen = latest.get(key)
        if seen is None or _ms(s.captured_at_utc) > _ms(seen.captured_at_utc):
            latest[key] = s
    usable: dict[tuple[MarketType, str | None], dict[str, dict[bool, OddsSnapshot]]] = {}
    for (book, market, line, selection), s in latest.items():
        age = minutes_between(s.captured_at_utc, inp.now)
        if s.in_play or s.market_status != "OPEN" or age is None or age > t.max_price_age_minutes:
            continue
        usable.setdefault((market, line), {}).setdefault(book, {})[_is_over_side(selection)] = s
    # The one-sided price whose margin works against the signal: OVER or YES only when we expect
    # more minutes (the margin pushes the implied minutes up), UNDER or NO only when we expect fewer.
    safe_side = direction == "MORE"
    out: list[_Priced] = []
    no_rules = mixed_rules = void_rules = one_sided = 0
    for (market, line), books in usable.items():
        rules = {_normalise_rules(s.settlement_rules) for sides in books.values() for s in sides.values()}
        if None in rules:
            no_rules += 1
            continue
        if len(rules) != 1:
            mixed_rules += 1
            continue
        (rule_text,) = rules
        if direction == "LESS" and rule_text is not None and _STARTER_RULE.search(rule_text):
            void_rules += 1
            continue
        probabilities: list[Decimal] = []
        margin_free = True
        captured: list[str] = []
        used: list[str] = []
        for book in sorted(books):
            sides = books[book]
            over, under = sides.get(True), sides.get(False)
            if over is not None and under is not None:
                inv_over, inv_under = 1 / dec(over.odds), 1 / dec(under.odds)
                probabilities.append(inv_over / (inv_over + inv_under))
            elif over is not None and safe_side:
                probabilities.append(1 / dec(over.odds))
                margin_free = False
            elif under is not None and not safe_side:
                probabilities.append(1 - 1 / dec(under.odds))
                margin_free = False
            else:
                continue
            used.append(book)
            captured += [s.captured_at_utc for s in sides.values()]
        if not probabilities:
            one_sided += 1
            continue
        out.append(
            _Priced(
                market=market,
                line=line,
                over_probability=sum(probabilities, Decimal(0)) / len(probabilities),
                margin_free=margin_free,
                bookmakers=tuple(used),
                latest_captured_at_utc=max(captured, key=_ms),
            )
        )
    order = {m: i for i, m in enumerate(_MARKETS)}
    out.sort(key=lambda p: (order[p.market], Decimal(0) if p.line is None else dec(p.line)))
    return out, _PriceSkips(no_rules, mixed_rules, void_rules, one_sided)


def _threshold(priced: _Priced) -> int:
    return 1 if priced.line is None else over_line_threshold(priced.line)


@core_context
def poisson_tail(lam: Decimal, k: int) -> Decimal:
    """P(X >= k) for a Poisson with mean ``lam``, summed in one pass (fast for large k)."""
    if k <= 0:
        return Decimal(1)
    term = (-lam).exp()
    below = term
    for i in range(1, k):
        term = term * lam / i
        below += term
    p = 1 - below
    return Decimal(0) if p < 0 else p


@core_context
def implied_lambda(target: Decimal, k: int) -> Decimal:
    """The Poisson mean at which P(X >= k) equals ``target`` (bisection, Decimal only)."""
    lo, hi = Decimal(0), Decimal(1)
    while poisson_tail(hi, k) < target and hi < 1024:
        lo, hi = hi, hi * 2
    for _ in range(80):
        mid = (lo + hi) / 2
        if poisson_tail(mid, k) < target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


@core_context
def market_implied_minutes(over_probability: Decimal, k: int, rate90: Decimal) -> Decimal:
    """Minutes a price assumes at the player's usual rate, capped at 0 to 90."""
    minutes = implied_lambda(over_probability, k) / rate90 * _NINETY
    return max_dec(Decimal(0), min_dec(_NINETY, minutes))


def _probability(rate90: Decimal, minutes: Decimal, k: int, over_side: bool) -> Decimal:
    p_over = poisson_tail(rate90 * minutes / _NINETY, k)
    return p_over if over_side else 1 - p_over


def _clamp_probability(p: Decimal) -> Decimal:
    """Keep an estimate between 0.01 and 0.99: a model estimate is never a certainty."""
    t = EMM_THRESHOLDS
    return max_dec(t.min_probability, min_dec(t.max_probability, p))


# ---------------------------------------------------------------------------
# Abstain rules
# ---------------------------------------------------------------------------


def _gate_reasons(inp: StrategyInput) -> list[str]:
    """Reasons that stop us before the trigger can even be checked."""
    t = EMM_THRESHOLDS
    reasons: list[str] = []
    if _has_future_data(inp):
        reasons.append(_LEAKAGE)
    lineup = inp.team.lineup
    if lineup is None:
        reasons.append("There is no official lineup for his team yet.")
    elif lineup.status != "CONFIRMED" or inp.lineup_status != "CONFIRMED":
        reasons.append(
            "The lineup is not official yet. This skill only uses the official lineup, never an expected one."
        )
    else:
        age = minutes_between(lineup.observed_at_utc, inp.now)
        if age is None or age > t.max_lineup_age_minutes:
            reasons.append(
                f"The lineup information is too old (older than {t.max_lineup_age_minutes} minutes)."
            )
        pid = inp.player.id
        if pid in lineup.starter_ids and pid in lineup.substitute_ids:
            reasons.append("The lineup lists him both as a starter and as a substitute, so it is unclear.")
        elif _squad_role(inp) is None:
            reasons.append("He is not in the official matchday squad.")
    recent = recent_minutes(inp)
    if len(recent) < t.recent_matches:
        reasons.append(
            f"We need his minutes in at least {t.recent_matches} past matches (we have {len(recent)})."
        )
    return reasons


def _data_reasons(inp: StrategyInput, direction: MinutesDirection, rates: _Rates) -> list[str]:
    t = EMM_THRESHOLDS
    reasons: list[str] = []
    if inp.expected_minutes.certainty < t.min_minutes_certainty:
        reasons.append("We are too unsure how long he will play.")
    news = _latest_availability(inp)
    if news is not None:
        if news.status in ("DOUBTFUL", "UNKNOWN") or news.certainty == "UNCERTAIN":
            reasons.append("The injury news about him is unclear.")
        elif news.status in ("INJURED", "SUSPENDED"):
            reasons.append(
                "The latest team news says he cannot play, but the lineup includes him. The news is unclear."
            )
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    else:
        stats_age = minutes_between(inp.timestamps.stats_at_utc, inp.now)
        if stats_age is None or stats_age > t.max_stats_age_days * 24 * 60:
            reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    recent = recent_minutes(inp)
    newest = max((m.observed_at_utc for m in recent), key=_ms)
    history_age = minutes_between(newest, inp.now)
    if history_age is None or history_age > t.max_minutes_history_age_days * 24 * 60:
        reasons.append(f"His recent minutes are too old (older than {t.max_minutes_history_age_days} days).")
    if rates.total_minutes < t.min_history_minutes:
        reasons.append(
            f"Not enough past playing time to judge him ({dec_to_string(rates.total_minutes)} minutes, "
            f"we need {t.min_history_minutes})."
        )
    average = _average_minutes(recent)
    expected = inp.expected_minutes.minutes
    if direction == "MORE" and expected <= average:
        reasons.append("We do not expect him to play longer than usual, even though he starts.")
    if direction == "LESS" and expected >= average:
        reasons.append("We do not expect him to play less than usual, even though he is on the bench.")
    return reasons


# ---------------------------------------------------------------------------
# Wording
# ---------------------------------------------------------------------------


def _whole(value: Decimal) -> str:
    return dec_to_string(to_places(value, 0))


def _bet_words(market: MarketType, line: str | None, selection: Selection) -> str:
    if market == "ANYTIME_GOALSCORER":
        return "to score at any time" if selection == "YES" else "not to score"
    side = "over" if selection == "OVER" else "under"
    return f"{side} {line} {_MARKET_WORDS[market]}"


def _feature_suffix(priced: _Priced) -> str:
    return f"{priced.market}.{priced.line if priced.line is not None else 'ANY'}"


def _build_evidence(
    inp: StrategyInput,
    direction: MinutesDirection,
    recent: list[MatchMinutes],
    rates: _Rates,
    rows: list[_Row],
) -> list[Evidence]:
    p = inp.player
    lineup = inp.team.lineup
    assert lineup is not None
    skill_source = f"{EXPECTED_MINUTES_MISMATCH_KEY} v{EXPECTED_MINUTES_MISMATCH_VERSION}"
    starts = sum(1 for m in recent if m.started)
    newest = max(recent, key=lambda m: _ms(m.observed_at_utc))
    where = "starting eleven" if direction == "MORE" else "substitutes"
    evidence: list[Evidence] = [
        Evidence(
            kind="FACT",
            text=f"The official lineup lists {p.name} among the {where}.",
            source=lineup.source,
            observed_at_utc=lineup.observed_at_utc,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"In his last {len(recent)} matches he started {starts} and played on average "
                f"{_whole(_average_minutes(recent))} minutes."
            ),
            source=newest.source,
            observed_at_utc=newest.observed_at_utc,
        ),
    ]
    news = _latest_availability(inp)
    if news is not None and news.status == "AVAILABLE":
        evidence.append(
            Evidence(
                kind="FACT" if news.certainty == "CONFIRMED" else "INFERENCE",
                text=(
                    f"The latest team news lists {p.name} as available."
                    if news.certainty == "CONFIRMED"
                    else f"We read the latest team news as saying {p.name} is available. It is not confirmed."
                ),
                source=news.source,
                observed_at_utc=news.observed_at_utc,
            )
        )
    minutes = _whole(inp.expected_minutes.minutes)
    certainty = _whole(inp.expected_minutes.certainty * 100)
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                f"We expect him to play about {minutes} minutes today (certainty {certainty} in 100). "
                "This is our estimate, not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    shots = rates.by_market["PLAYER_SHOTS"]
    goals = rates.by_market["ANYTIME_GOALSCORER"]
    if shots is not None and goals is not None:
        evidence.append(
            Evidence(
                kind="STATISTIC",
                text=(
                    f"Over {dec_to_string(rates.total_minutes)} recorded minutes he averaged "
                    f"{dec_to_string(to_places(shots, 2))} shots and "
                    f"{dec_to_string(to_places(goals, 2))} goals per 90 minutes."
                ),
                source="player history",
                observed_at_utc=inp.timestamps.stats_at_utc or inp.now,
            )
        )
    for row in rows:
        pr = row.priced
        books = len(pr.bookmakers)
        how = "margin removed" if pr.margin_free else "bookmaker margin still included"
        evidence.append(
            Evidence(
                kind="MARKET",
                text=(
                    f'The price of the "{_bet_words(pr.market, pr.line, row.selection)}" bet seems to assume '
                    f"about {_whole(row.implied_minutes)} minutes at his usual rate "
                    f"({books} bookmaker{'s' if books != 1 else ''}, {how})."
                ),
                source=", ".join(pr.bookmakers),
                observed_at_utc=pr.latest_captured_at_utc,
            )
        )
    evidence.append(
        Evidence(
            kind="INFERENCE",
            text=(
                "More time on the pitch usually means more chances to shoot, pass and tackle. "
                if direction == "MORE"
                else "Less time on the pitch usually means fewer chances to shoot, pass and tackle. "
            )
            + "This is our reading, not a confirmed fact, and it assumes he keeps his usual rate.",
            source=skill_source,
            observed_at_utc=inp.now,
        )
    )
    return evidence


# ---------------------------------------------------------------------------
# The skill
# ---------------------------------------------------------------------------


def _abstain(reasons: list[str]) -> StrategyAbstain:
    return StrategyAbstain(kind="ABSTAIN", reasons=reasons)


@core_context
def evaluate_expected_minutes_mismatch(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    t = EMM_THRESHOLDS
    gate = _gate_reasons(inp)
    if gate:
        return _abstain(gate)
    direction = expected_minutes_mismatch_triggers(inp)
    if direction is None:
        return _abstain(
            [
                "This is not a minutes mismatch: he is neither a usual substitute who starts "
                "nor a usual starter on the bench."
            ]
        )
    rates = _career_rates(inp)
    reasons = _data_reasons(inp, direction, rates)
    all_priced, skips = _current_prices(inp, direction)
    priced = [p for p in all_priced if (rates.by_market[p.market] or 0) > 0]
    if not priced:
        reasons.append(
            f"There is no fresh price (newer than {t.max_price_age_minutes} minutes) for a market "
            "we can rate, so we cannot tell what the bookmaker assumes."
        )
        if skips.no_rules:
            reasons.append("Some prices do not say how the bet is settled, so we cannot compare them.")
        if skips.mixed_rules:
            reasons.append(
                "The bookmakers settle the same bet under different rules, so we do not mix their prices."
            )
        if skips.void_rules:
            reasons.append(
                "The bet would be void: the bookmaker's rules need him to start, and he is on the bench."
            )
        if skips.one_sided:
            reasons.append(
                "A bookmaker priced only one side, and its margin would make the gap look bigger than it is."
            )
    if reasons:
        return _abstain(reasons)

    expected = inp.expected_minutes.minutes
    over_side = direction == "MORE"
    rows: list[_Row] = []
    for pr in priced:
        rate = rates.by_market[pr.market]
        assert rate is not None
        k = _threshold(pr)
        implied = market_implied_minutes(pr.over_probability, k, rate)
        gap = expected - implied if over_side else implied - expected
        if gap < t.min_gap_minutes:
            continue
        if pr.market == "ANYTIME_GOALSCORER":
            selection: Selection = "YES" if over_side else "NO"
        else:
            selection = "OVER" if over_side else "UNDER"
        probability = _clamp_probability(_probability(rate, expected, k, over_side))
        rows.append(_Row(pr, selection, probability, implied, gap))
    if not rows:
        return _abstain(
            [
                f"The prices already seem to allow for about the right playing time (less than "
                f"{t.min_gap_minutes} minutes apart from our estimate)."
            ]
        )

    # Sensitivity: nudge our expected minutes by 15% both ways and see how the first estimate moves.
    first = rows[0]
    first_rate = rates.by_market[first.priced.market]
    assert first_rate is not None
    k0 = _threshold(first.priced)
    low = _probability(first_rate, expected * Decimal("0.85"), k0, over_side)
    high = _probability(first_rate, min_dec(_NINETY, expected * Decimal("1.15")), k0, over_side)
    sensitivity = abs(high - low) / (first.probability * 2) if first.probability > 0 else Decimal(1)

    recent = recent_minutes(inp)
    average = _average_minutes(recent)
    implied_avg = sum((r.implied_minutes for r in rows), Decimal(0)) / len(rows)
    features: list[StrategyFeature] = [
        StrategyFeature(key="lineup.status", value="CONFIRMED"),
        StrategyFeature(key="lineup.squad_role", value="STARTER" if over_side else "SUBSTITUTE"),
        StrategyFeature(key="minutes.direction", value=direction),
        StrategyFeature(key="minutes.recent_matches", value=len(recent)),
        StrategyFeature(key="minutes.recent_starts", value=sum(1 for m in recent if m.started)),
        StrategyFeature(key="minutes.recent_average", value=fmt4(average)),
        StrategyFeature(key="minutes.expected", value=expected),
        StrategyFeature(key="minutes.certainty", value=inp.expected_minutes.certainty),
        StrategyFeature(key="minutes.market_implied", value=fmt4(implied_avg)),
        StrategyFeature(key="minutes.gap", value=fmt4(expected - implied_avg)),
        *(
            StrategyFeature(
                key=f"minutes.market_implied.{_feature_suffix(r.priced)}", value=fmt4(r.implied_minutes)
            )
            for r in rows
        ),
        StrategyFeature(key="history.total_minutes", value=rates.total_minutes),
        *(
            StrategyFeature(key=f"model.career_per90.{market}", value=fmt4(rate))
            for market, rate in rates.by_market.items()
            if rate is not None
        ),
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]
    estimates = [
        MarketEstimate(
            market=r.priced.market,
            line=r.priced.line,
            selection=r.selection,
            probability=fmt4(r.probability),
        )
        for r in rows
    ]
    name = inp.player.name
    headline = (
        f"{name}, who played about {_whole(average)} minutes a match lately, starts today. "
        f"The prices seem to assume about {_whole(implied_avg)} minutes; we expect about {_whole(expected)}."
        if over_side
        else f"{name}, a regular starter, is on the bench today. The prices seem to assume about "
        f"{_whole(implied_avg)} minutes; we expect about {_whole(expected)}."
    )
    return StrategySignalResult(
        kind="SIGNAL",
        signals=[StrategySignal(key=EXPECTED_MINUTES_MISMATCH_KEY, headline=headline)],
        evidence=_build_evidence(inp, direction, recent, rates, rows),
        features=features,
        estimates=estimates,
    )


EXPECTED_MINUTES_MISMATCH = StrategySkill(
    key=EXPECTED_MINUTES_MISMATCH_KEY,
    version=EXPECTED_MINUTES_MISMATCH_VERSION,
    name="Expected-minutes mismatch",
    description=(
        "Detects a usual substitute (under 45 minutes on average in the last 5 matches) in the "
        "official starting eleven, or a usual starter (4 of the last 5 matches) on the official "
        "bench. Inverts each current price through a Poisson model at the player's career per 90 "
        "rate to get the minutes the market assumes, and estimates OVER or YES (or UNDER or NO) "
        "probabilities from our expected minutes when the gap is at least 15 minutes."
    ),
    plain_description=(
        "The player will probably play a lot more (or less) than the bookmaker seems to think."
    ),
    relevant_markets=_MARKETS,
    evaluate=evaluate_expected_minutes_mismatch,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
