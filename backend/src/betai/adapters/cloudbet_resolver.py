"""Cloudbet selection resolver backed by Feed v2 data. LOCKED: nothing in the application wires it in.

``docs/BOOKMAKER_CLOUDBET.md`` section 6 step 8 lists "a ``SelectionResolver`` backed by feed data" as one of
the pieces needed before live placement. This module is that piece, and only that piece:

* It maps a bet-ai selection (fixture, player, market) to a Cloudbet event id, ``marketUrl`` and the
  current price, using only the read methods of ``CloudbetReadAdapter`` (``fixtures_on``, ``event_odds``,
  ``selection_line``) and only the feed shapes modelled in ``cloudbet_models.py``.
* It never guesses. Anything that does not match exactly, a stale or closed event, a missing or disabled
  price, or any feed error gives an explicit ``UnresolvedSelection``. Markets other than
  ``soccer.anytime_goalscorer`` give ``Unsupported`` (from ``map_market``).
* It never places a bet and holds no trading client. ``as_selection_resolver`` adapts it to the adapter's
  ``SelectionResolver`` protocol for tests and for the future, separately reviewed change that enables
  placement (section 6 step 8). No production code path imports this module today, and a test checks that.

UNVERIFIED assumptions (each one makes the resolver refuse, never accept, when reality differs):

1. Player outcome key. How a player is written inside an ``soccer.anytime_goalscorer`` ``marketUrl`` is not
   documented, so the resolver cannot find a player by itself. It needs a ``PlayerOutcomeMatcher``
   supplied by the owner after the read-only live contract tests (section 6 step 5). Without one, every
   query is unresolved. ``ExactMarketUrlMatcher`` matches a player to a ``marketUrl`` the owner copied
   from the feed, character for character.
2. Event matching without a known event id: the fixture's kickoff must equal the feed ``cutoffTime`` to the
   second, and the feed ``home.name`` and ``away.name`` must equal bet-ai's team names (ignoring case and
   repeated spaces). Exactly one event must match.
3. Only the feed event status ``TRADING`` is accepted (the value in the schema example). Any other status
   is treated as not open for pre-match betting.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal, Protocol

from betai.adapters.cloudbet import (
    CloudbetError,
    CloudbetPayloadError,
    CloudbetReadAdapter,
    CloudbetSelection,
    MarketMapping,
    SelectionResolver,
    Unsupported,
    map_market,
    market_url_from_feed,
    scrub,
)
from betai.adapters.cloudbet_models import FeedEvent, FeedSelection
from betai.core.schemas import (
    BetIntent,
    FixtureSummary,
    MarketSpec,
    PlayerSummary,
    Recommendation,
)

#: Upper bound on events fetched while matching a fixture. Every call spends the shared 2 per second budget.
MAX_EVENT_CANDIDATES = 5
#: Longest time allowed between the first feed read and the price read of one resolution.
DEFAULT_MAX_FEED_AGE_SECONDS = 30.0
#: The only feed event status accepted (UNVERIFIED enum, taken from the schema example).
OPEN_EVENT_STATUS = "TRADING"

UnresolvedCode = Literal[
    "NO_PLAYER_MATCHER",
    "FIXTURE_NOT_OPEN",
    "EVENT_NOT_FOUND",
    "EVENT_AMBIGUOUS",
    "EVENT_MISMATCH",
    "MARKET_NOT_FOUND",
    "OUTCOME_NOT_FOUND",
    "OUTCOME_AMBIGUOUS",
    "OUTCOME_NOT_AVAILABLE",
    "STALE",
    "PRICE_MISSING",
    "FEED_ERROR",
]


@dataclass(frozen=True)
class SelectionQuery:
    """What bet-ai knows about the bet: the fixture, the player and the internal market.

    ``cloudbet_event_id`` is optional: when the owner already knows the Cloudbet event id it is used
    directly (the teams are still checked). ``expires_at_utc`` is the recommendation's expiry, if any.
    """

    fixture: FixtureSummary
    player: PlayerSummary
    market: MarketSpec
    cloudbet_event_id: str | None = None
    expires_at_utc: str | None = None

    @classmethod
    def from_recommendation(
        cls, recommendation: Recommendation, cloudbet_event_id: str | None = None
    ) -> SelectionQuery:
        return cls(
            fixture=recommendation.fixture,
            player=recommendation.player,
            market=recommendation.market,
            cloudbet_event_id=cloudbet_event_id,
            expires_at_utc=recommendation.expires_at_utc,
        )


@dataclass(frozen=True)
class ResolvedSelection:
    """An exact match with a live price. ``price`` is the feed's current price, never the bet-ai quote."""

    event_id: str
    market_url: str
    price: Decimal
    min_stake: Decimal | None
    max_stake: Decimal | None
    checked_at_utc: str

    def selection(self) -> CloudbetSelection:
        return CloudbetSelection(self.event_id, self.market_url)


@dataclass(frozen=True)
class UnresolvedSelection:
    """No exact match. The bet must not be sent. ``reason`` is plain words and never holds a secret."""

    code: UnresolvedCode
    reason: str


ResolveResult = ResolvedSelection | UnresolvedSelection | Unsupported


class PlayerOutcomeMatcher(Protocol):
    """Decides whether a feed selection is this player's "scores" outcome. Must be exact, never fuzzy."""

    def __call__(self, player: PlayerSummary, selection: FeedSelection) -> bool: ...


class ExactMarketUrlMatcher:
    """Matches a bet-ai player id to a Cloudbet ``marketUrl`` the owner copied from the feed.

    The comparison is character for character. A player with no entry matches nothing.
    """

    def __init__(self, market_urls_by_player_id: Mapping[str, str]) -> None:
        self._urls = dict(market_urls_by_player_id)

    def __call__(self, player: PlayerSummary, selection: FeedSelection) -> bool:
        expected = self._urls.get(player.id)
        return expected is not None and selection.market_url == expected


def _parse_utc(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(UTC)


def _same_name(a: str | None, b: str) -> bool:
    if a is None:
        return False
    return " ".join(a.split()).casefold() == " ".join(b.split()).casefold()


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class FeedSelectionResolver:
    """Resolves a ``SelectionQuery`` against Cloudbet Feed v2 data. Read only."""

    def __init__(
        self,
        reader: CloudbetReadAdapter,
        player_matcher: PlayerOutcomeMatcher | None = None,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        clock: Callable[[], float] = time.monotonic,
        max_feed_age_seconds: float = DEFAULT_MAX_FEED_AGE_SECONDS,
    ) -> None:
        self._reader = reader
        self._matcher = player_matcher
        self._now = now
        self._clock = clock
        self._max_age = max_feed_age_seconds

    def __repr__(self) -> str:
        return f"FeedSelectionResolver(has_matcher={self._matcher is not None})"

    def resolve(self, query: SelectionQuery) -> ResolveResult:
        mapping = map_market(query.market)
        if isinstance(mapping, Unsupported):
            return mapping
        matcher = self._matcher
        if matcher is None:
            return UnresolvedSelection(
                "NO_PLAYER_MATCHER",
                "The player outcome format is not documented and no verified player matcher is set.",
            )
        stale = self._fixture_not_open(query)
        if stale is not None:
            return stale
        started = self._clock()
        try:
            found = self._find_event(query, mapping)
            if isinstance(found, UnresolvedSelection):
                return found
            event_id, event = found
            outcome = _find_outcome(event, query.player, mapping, matcher)
            if isinstance(outcome, UnresolvedSelection):
                return outcome
        except (CloudbetError, ValueError) as exc:
            return UnresolvedSelection("FEED_ERROR", f"Feed read failed: {scrub(str(exc))[:200]}")
        try:
            line = self._reader.selection_line(event_id, outcome.market_url)
        except CloudbetPayloadError:
            return UnresolvedSelection("PRICE_MISSING", "The price answer had no usable price.")
        except (CloudbetError, ValueError) as exc:
            return UnresolvedSelection("FEED_ERROR", f"Price read failed: {scrub(str(exc))[:200]}")
        if self._clock() - started > self._max_age:
            return UnresolvedSelection("STALE", "The feed reads took too long; the price may be out of date.")
        if line.market_url is not None and line.market_url != outcome.market_url:
            return UnresolvedSelection(
                "OUTCOME_NOT_FOUND", "The price lookup answered for another selection."
            )
        if line.status != "SELECTION_ENABLED":
            return UnresolvedSelection("PRICE_MISSING", "The selection is disabled at Cloudbet right now.")
        if not line.price.is_finite() or line.price <= 1:
            return UnresolvedSelection("PRICE_MISSING", "Cloudbet gave no usable price for this selection.")
        stale = self._fixture_not_open(query, event)
        if stale is not None:
            return stale
        return ResolvedSelection(
            event_id=event_id,
            market_url=outcome.market_url,
            price=line.price,
            min_stake=line.min_stake,
            max_stake=line.max_stake,
            checked_at_utc=_iso(self._now()),
        )

    # Steps -----------------------------------------------------------------------

    def _fixture_not_open(
        self, query: SelectionQuery, event: FeedEvent | None = None
    ) -> UnresolvedSelection | None:
        now = self._now()
        if query.fixture.status != "SCHEDULED":
            return UnresolvedSelection(
                "FIXTURE_NOT_OPEN", "The match is not scheduled (started, over or off)."
            )
        kickoff = _parse_utc(query.fixture.kickoff_utc)
        if kickoff is None or now >= kickoff:
            return UnresolvedSelection("STALE", "Kickoff has passed or is unknown.")
        if query.expires_at_utc is not None:
            expires = _parse_utc(query.expires_at_utc)
            if expires is None or now >= expires:
                return UnresolvedSelection("STALE", "The recommendation has expired.")
        if event is not None:
            cutoff = _parse_utc(event.cutoff_time)
            if cutoff is None or now >= cutoff:
                return UnresolvedSelection("STALE", "Cloudbet's betting cutoff has passed or is unknown.")
        return None

    def _find_event(
        self, query: SelectionQuery, mapping: MarketMapping
    ) -> tuple[str, FeedEvent] | UnresolvedSelection:
        if query.cloudbet_event_id is not None:
            candidates: Sequence[str] = [query.cloudbet_event_id]
        else:
            kickoff = _parse_utc(query.fixture.kickoff_utc)
            if kickoff is None:  # pragma: no cover - checked before
                return UnresolvedSelection("STALE", "Kickoff is unknown.")
            fixtures = self._reader.fixtures_on(kickoff.strftime("%Y-%m-%d"))
            candidates = [
                str(fx.id)
                for comp in fixtures.competitions
                for fx in comp.events
                if _parse_utc(fx.cutoff_time) == kickoff
            ]
            if not candidates:
                return UnresolvedSelection(
                    "EVENT_NOT_FOUND", "No Cloudbet event starts at this kickoff time."
                )
            if len(candidates) > MAX_EVENT_CANDIDATES:
                return UnresolvedSelection(
                    "EVENT_AMBIGUOUS", "Too many Cloudbet events start at this kickoff time to check safely."
                )
        matches: list[tuple[str, FeedEvent]] = []
        for event_id in dict.fromkeys(candidates):
            event = self._reader.event_odds(event_id, [mapping.market_key])
            if str(event.id) != event_id:
                return UnresolvedSelection("EVENT_MISMATCH", "The feed answered with a different event.")
            home = event.home.name if event.home else None
            away = event.away.name if event.away else None
            if _same_name(home, query.fixture.home_team) and _same_name(away, query.fixture.away_team):
                matches.append((event_id, event))
        if not matches:
            code: UnresolvedCode = "EVENT_MISMATCH" if query.cloudbet_event_id else "EVENT_NOT_FOUND"
            return UnresolvedSelection(code, "No Cloudbet event has exactly these two teams.")
        if len(matches) > 1:
            return UnresolvedSelection(
                "EVENT_AMBIGUOUS", "More than one Cloudbet event matches this fixture."
            )
        event_id, event = matches[0]
        if event.status != OPEN_EVENT_STATUS:
            return UnresolvedSelection(
                "FIXTURE_NOT_OPEN", "The Cloudbet event is not open for pre-match bets."
            )
        return event_id, event


def _find_outcome(
    event: FeedEvent, player: PlayerSummary, mapping: MarketMapping, matcher: PlayerOutcomeMatcher
) -> FeedSelection | UnresolvedSelection:
    market = event.markets.get(mapping.market_key)
    if market is None:
        return UnresolvedSelection("MARKET_NOT_FOUND", "Cloudbet offers no anytime goalscorer market here.")
    found = [
        sel
        for sub in market.submarkets.values()
        for sel in sub.selections
        if market_url_from_feed(mapping, sel.market_url) is not None and matcher(player, sel)
    ]
    if not found:
        return UnresolvedSelection("OUTCOME_NOT_FOUND", "This player is not offered in the market.")
    if len(found) > 1:
        return UnresolvedSelection("OUTCOME_AMBIGUOUS", "More than one selection matches this player.")
    selection = found[0]
    if selection.status != "SELECTION_ENABLED" or selection.side == "LAY":
        return UnresolvedSelection("OUTCOME_NOT_AVAILABLE", "The player's selection is not open to back.")
    return selection


def as_selection_resolver(
    resolver: FeedSelectionResolver, lookup: Callable[[str], SelectionQuery | None]
) -> SelectionResolver:
    """Adapt to the adapter's ``SelectionResolver`` protocol: an intent becomes a ``CloudbetSelection`` only
    when its recommendation is found by ``lookup`` and resolves exactly. Anything else is ``None``, which
    makes ``submit`` refuse the bet. NOT wired into any production path (see the module docstring)."""

    def resolve_intent(intent: BetIntent) -> CloudbetSelection | None:
        query = lookup(intent.recommendation_id)
        if query is None:
            return None
        result = resolver.resolve(query)
        return result.selection() if isinstance(result, ResolvedSelection) else None

    return resolve_intent
