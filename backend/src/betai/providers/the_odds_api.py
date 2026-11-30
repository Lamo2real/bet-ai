"""The Odds API v4 client (soccer events and player prop markets).

Documented behaviour used (read 2026-11-30):

* Host ``https://api.the-odds-api.com``, key in the ``x-api-key`` header (the ``apiKey`` query parameter
  also exists; the header keeps the key out of URLs and logs). https://the-odds-api.com/liveapi/guides/v4/
* ``GET /v4/sports/{sport}/events`` (free, no odds, optional ``commenceTimeFrom``/``commenceTimeTo``,
  ``dateFormat``). Response items: ``id, sport_key, sport_title, commence_time, home_team, away_team``.
* ``GET /v4/sports/{sport}/events/{eventId}/odds`` with ``regions``, ``markets``, ``oddsFormat``,
  ``dateFormat``, optional ``bookmakers``. Player props are only served by this endpoint, one event at a
  time. The response is one object. ``bookmakers[].markets[]`` carry ``key``, ``last_update`` and
  ``outcomes[]`` with ``name``, ``description`` (player name), ``price`` and ``point`` (line).
* Cost of this call: unique markets returned times regions. Every 10 bookmakers count as one region.
  ``/sports`` and ``/events`` are free. Empty responses are free.
  Headers ``x-requests-remaining``, ``x-requests-used``, ``x-requests-last`` on every response.
* Rate limit: 30 requests per second on paid plans, HTTP 429 (``EXCEEDED_FREQ_LIMIT``).
  https://the-odds-api.com/guide/rate-limit.html and
  https://the-odds-api.com/liveapi/guides/v4/api-error-codes.html
* Soccer player prop market keys, https://the-odds-api.com/sports-odds-data/betting-markets.html :
  ``player_goal_scorer_anytime``, ``player_first_goal_scorer``, ``player_last_goal_scorer``,
  ``player_assists``, ``player_shots``, ``player_shots_on_target`` (each also with ``_alternate`` for
  assists, shots, shots on target), ``player_to_receive_card``, ``player_to_receive_red_card``.
  Coverage: EPL, Ligue 1, Bundesliga, Serie A, La Liga and MLS, US bookmakers only.

Mapped to internal market types (everything else is ignored, never guessed):
``player_goal_scorer_anytime`` to ANYTIME_GOALSCORER, ``player_shots`` to PLAYER_SHOTS,
``player_shots_on_target`` to PLAYER_SHOTS_ON_TARGET, ``player_assists`` to PLAYER_ASSIST.
Alternate lines, first and last goalscorer and card markets are not mapped: this client does not know
that their settlement rules equal the main markets.

NOT documented, handled defensively and flagged for a live check:

* The soccer sport keys. The docs show ``soccer_epl`` only inside a cost example and ``soccer_usa_mls``
  in the ``/sports`` example, so the sport keys are configuration, not assumptions. Call ``/sports``.
* Which bookmaker keys carry soccer props. Recorded per quote (``bookmaker_key``), not assumed.
* The outcome shape of the anytime goalscorer market. This client accepts ``name`` Yes or No with the
  player in ``description`` (the shape of the other player markets), or the player name in ``name`` with
  no description (read as Yes). Anything else is dead-lettered.
* HTTP status bodies for 401 and 422. Statuses 401 and 403 are treated as authentication problems.
* Settlement rules (90 minutes, starter required). ``settlement_rules`` stays ``None``, which makes the
  market normaliser refuse to treat two such markets as equivalent.
* ``us_dfs`` and ``us_ex`` as values of ``regions``. Only ``us`` is used by default.
"""

from __future__ import annotations

import datetime as dt
import math
from collections.abc import Callable, Mapping, Sequence
from decimal import Decimal
from typing import Any

import httpx

from betai.core.schemas import MarketType, Selection
from betai.providers.base import OddsProvider
from betai.providers.http import (
    CircuitBreaker,
    CreditBudgetExceeded,
    ProviderHttpClient,
    RateLimiter,
    RetryPolicy,
)
from betai.providers.models import (
    Capability,
    FetchResult,
    InvalidPayload,
    ProviderCapabilities,
    ProviderOddsEvent,
    ProviderOddsQuote,
)

PROVIDER_KEY = "the-odds-api"
BASE_URL = "https://api.the-odds-api.com"

#: Provider market key to internal market type.
MARKET_MAP: Mapping[str, MarketType] = {
    "player_goal_scorer_anytime": "ANYTIME_GOALSCORER",
    "player_shots": "PLAYER_SHOTS",
    "player_shots_on_target": "PLAYER_SHOTS_ON_TARGET",
    "player_assists": "PLAYER_ASSIST",
}
#: Every soccer player prop key the documentation lists (for reference and for the capability record).
DOCUMENTED_SOCCER_PLAYER_MARKETS: tuple[str, ...] = (
    "player_assists",
    "player_assists_alternate",
    "player_first_goal_scorer",
    "player_goal_scorer_anytime",
    "player_last_goal_scorer",
    "player_shots",
    "player_shots_alternate",
    "player_shots_on_target",
    "player_shots_on_target_alternate",
    "player_to_receive_card",
    "player_to_receive_red_card",
)
DEFAULT_MARKETS: tuple[str, ...] = tuple(MARKET_MAP)

CAPABILITIES = ProviderCapabilities(
    provider_key=PROVIDER_KEY,
    kind="ODDS_FEED",
    supports=frozenset({Capability.EVENTS, Capability.PLAYER_PROPS, Capability.ODDS_HISTORY}),
    granularity={
        "events": "per sport key, free of credits, no odds",
        "player_props": "one event per request, polling only, refreshed about every 60 s; "
        "US bookmakers only for soccer; leagues EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS",
        "odds_history": "paid plans only, 5 minute snapshots, props since 2023-05-03 (not implemented)",
    },
    rate_limits="30 requests per second on paid plans (429 EXCEEDED_FREQ_LIMIT); free tier not documented",
    credit_notes="event odds: unique markets returned x regions; every 10 bookmakers count as 1 region; "
    "events and sports are free; free plan 500 credits",
    verified_on=dt.date(2026, 11, 30),
    doc_urls=(
        "https://the-odds-api.com/liveapi/guides/v4/",
        "https://the-odds-api.com/sports-odds-data/betting-markets.html",
        "https://the-odds-api.com/sports-odds-data/bookmaker-apis.html",
        "https://the-odds-api.com/guide/rate-limit.html",
        "https://the-odds-api.com/liveapi/guides/v4/api-error-codes.html",
    ),
    unverified=(
        "soccer sport keys beyond the doc examples soccer_epl and soccer_usa_mls",
        "which bookmaker keys carry soccer player props",
        "outcome shape of player_goal_scorer_anytime",
        "error response bodies and the 401 and 422 statuses",
        "settlement rules of every soccer prop market",
    ),
)


def estimate_event_odds_cost(markets: int, regions: int = 1, bookmakers: int = 0) -> int:
    """Credits of one event odds call: unique markets returned x regions (10 bookmakers = 1 region)."""
    effective_regions = math.ceil(bookmakers / 10) if bookmakers else regions
    return markets * effective_regions


class OddsApiError(ValueError):
    """A single payload item did not match the documented shape."""


def _parse_time(value: Any) -> dt.datetime:
    if not isinstance(value, str):
        raise OddsApiError("timestamp is not a string")
    parsed = dt.datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise OddsApiError("timestamp has no timezone")
    return parsed.astimezone(dt.UTC)


def _header_int(headers: Mapping[str, str], name: str) -> int | None:
    value = headers.get(name)
    if value is None:
        return None
    try:
        return int(Decimal(value))
    except ArithmeticError:
        return None


class OddsApiClient(OddsProvider):
    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = BASE_URL,
        regions: Sequence[str] = ("us",),
        bookmakers: Sequence[str] = (),
        transport: httpx.BaseTransport | None = None,
        requests_per_second: int = 5,
        min_credits_reserve: int = 0,
        now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
        sleep: Callable[[float], None] | None = None,
        rate_limiter: RateLimiter | None = None,
        retry: RetryPolicy | None = None,
        breaker: CircuitBreaker | None = None,
    ) -> None:
        if not api_key:
            raise ValueError("an Odds API key is required")
        self._regions = tuple(regions)
        self._bookmakers = tuple(bookmakers)
        self._reserve = min_credits_reserve
        self._now = now
        kwargs: dict[str, Any] = {}
        if sleep is not None:
            kwargs["sleep"] = sleep
        self.http = ProviderHttpClient(
            provider=PROVIDER_KEY,
            base_url=base_url,
            auth_header="x-api-key",
            auth_value=api_key,
            transport=transport,
            rate_limiter=rate_limiter or RateLimiter(requests_per_second, 1.0),
            retry=retry or RetryPolicy(),
            breaker=breaker or CircuitBreaker(),
            **kwargs,
        )
        self.credits_remaining: int | None = None
        self.credits_used: int | None = None
        self.credits_last_call: int | None = None

    @property
    def capabilities(self) -> ProviderCapabilities:
        return CAPABILITIES

    def _record_credits(self, headers: Mapping[str, str]) -> None:
        self.credits_remaining = _header_int(headers, "x-requests-remaining")
        self.credits_used = _header_int(headers, "x-requests-used")
        self.credits_last_call = _header_int(headers, "x-requests-last")

    # -- events (free) ---------------------------------------------------------------------------

    def events(
        self, sport_key: str, start: dt.datetime | None = None, end: dt.datetime | None = None
    ) -> FetchResult[ProviderOddsEvent]:
        params = {"dateFormat": "iso"}
        if start is not None:
            params["commenceTimeFrom"] = start.astimezone(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        if end is not None:
            params["commenceTimeTo"] = end.astimezone(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        result = self.http.get_json(f"/v4/sports/{sport_key}/events", params)
        self._record_credits(result.headers)
        now = self._now()
        valid: list[ProviderOddsEvent] = []
        invalid: list[InvalidPayload] = []
        rows = result.data if isinstance(result.data, list) else []
        if not isinstance(result.data, list):
            invalid.append(self._invalid("event_list", result.data, "events response is not a list"))
        for raw in rows:
            try:
                valid.append(self._parse_event(raw, sport_key))
            except (OddsApiError, ValueError, TypeError, KeyError) as exc:
                invalid.append(self._invalid("event", raw, str(exc)))
        return FetchResult[ProviderOddsEvent](
            items=tuple(valid),
            invalid=tuple(invalid),
            requests_made=1,
            credits_remaining=self.credits_remaining,
            fetched_at=now,
        )

    @staticmethod
    def _invalid(entity: str, raw: Any, reason: str) -> InvalidPayload:
        ext = raw.get("id") if isinstance(raw, dict) else None
        return InvalidPayload(
            provider_key=PROVIDER_KEY,
            entity=entity,
            reason=reason[:500],
            raw=raw,
            external_id=None if ext is None else str(ext),
        )

    @staticmethod
    def _parse_event(raw: Any, sport_key: str) -> ProviderOddsEvent:
        if not isinstance(raw, dict):
            raise OddsApiError("event is not an object")
        for key in ("id", "commence_time", "home_team", "away_team"):
            if not isinstance(raw.get(key), str) or not raw[key]:
                raise OddsApiError(f"event is missing {key}")
        return ProviderOddsEvent(
            provider_key=PROVIDER_KEY,
            external_id=raw["id"],
            sport_key=str(raw.get("sport_key") or sport_key),
            commence_time_utc=_parse_time(raw["commence_time"]),
            home_team=raw["home_team"],
            away_team=raw["away_team"],
        )

    # -- player props ----------------------------------------------------------------------------

    def player_prop_quotes(
        self, sport_key: str, event_external_id: str, markets: Sequence[str] | None = None
    ) -> FetchResult[ProviderOddsQuote]:
        wanted = tuple(markets) if markets else DEFAULT_MARKETS
        estimate = estimate_event_odds_cost(len(wanted), len(self._regions), len(self._bookmakers))
        if self.credits_remaining is not None and self.credits_remaining - estimate < self._reserve:
            raise CreditBudgetExceeded(
                f"{self.credits_remaining} credits left, this call costs up to {estimate}, "
                f"reserve is {self._reserve}"
            )
        params = {
            "markets": ",".join(wanted),
            "oddsFormat": "decimal",
            "dateFormat": "iso",
        }
        if self._bookmakers:
            params["bookmakers"] = ",".join(self._bookmakers)
        else:
            params["regions"] = ",".join(self._regions)
        result = self.http.get_json(f"/v4/sports/{sport_key}/events/{event_external_id}/odds", params)
        self._record_credits(result.headers)
        captured = self._now()
        valid: list[ProviderOddsQuote] = []
        invalid: list[InvalidPayload] = []
        body = result.data
        if not isinstance(body, dict) or not isinstance(body.get("bookmakers"), list):
            invalid.append(self._invalid("event_odds", body, "event odds response has no bookmakers list"))
        else:
            for bm in body["bookmakers"]:
                self._parse_bookmaker(bm, event_external_id, captured, valid, invalid)
        return FetchResult[ProviderOddsQuote](
            items=tuple(valid),
            invalid=tuple(invalid),
            requests_made=1,
            credits_remaining=self.credits_remaining,
            fetched_at=captured,
        )

    def _parse_bookmaker(
        self,
        bm: Any,
        event_id: str,
        captured: dt.datetime,
        valid: list[ProviderOddsQuote],
        invalid: list[InvalidPayload],
    ) -> None:
        if not isinstance(bm, dict) or not isinstance(bm.get("key"), str):
            invalid.append(self._invalid("bookmaker", bm, "bookmaker without key"))
            return
        for market in bm.get("markets") or []:
            key = market.get("key") if isinstance(market, dict) else None
            market_type = MARKET_MAP.get(key) if isinstance(key, str) else None
            if market_type is None:
                continue  # unmapped market: ignored on purpose (see module docstring)
            stamp = market.get("last_update") or bm.get("last_update")
            for outcome in market.get("outcomes") or []:
                try:
                    valid.append(
                        self._parse_outcome(
                            outcome, bm["key"], str(key), market_type, stamp, event_id, captured
                        )
                    )
                except (OddsApiError, ValueError, TypeError, ArithmeticError) as exc:
                    invalid.append(self._invalid("outcome", outcome, str(exc)))

    @staticmethod
    def _parse_outcome(
        outcome: Any,
        bookmaker_key: str,
        market_key: str,
        market_type: MarketType,
        stamp: Any,
        event_id: str,
        captured: dt.datetime,
    ) -> ProviderOddsQuote:
        if not isinstance(outcome, dict):
            raise OddsApiError("outcome is not an object")
        name = outcome.get("name")
        description = outcome.get("description")
        price = outcome.get("price")
        if isinstance(price, bool) or not isinstance(price, (int, Decimal)):
            raise OddsApiError("price is not a decimal number")
        if not isinstance(name, str):
            raise OddsApiError("outcome without name")
        selection: Selection
        player: str | None
        line: Decimal | None = None
        if market_type == "ANYTIME_GOALSCORER":
            if name in ("Yes", "No") and isinstance(description, str) and description:
                selection, player = ("YES" if name == "Yes" else "NO"), description
            elif not description and name not in ("Yes", "No", "Over", "Under"):
                selection, player = "YES", name
            else:
                raise OddsApiError("unrecognised anytime goalscorer outcome shape")
        else:
            if name not in ("Over", "Under") or not isinstance(description, str) or not description:
                raise OddsApiError("over/under outcome needs name Over or Under and a player description")
            point = outcome.get("point")
            if isinstance(point, bool) or not isinstance(point, (int, Decimal)):
                raise OddsApiError("over/under outcome without a numeric point")
            selection, player, line = ("OVER" if name == "Over" else "UNDER"), description, Decimal(point)
        return ProviderOddsQuote(
            provider_key=PROVIDER_KEY,
            event_external_id=event_id,
            bookmaker_key=bookmaker_key,
            provider_market_key=market_key,
            market_type=market_type,
            player_name=player,
            line=line,
            selection=selection,
            odds=Decimal(price),
            market_status="OPEN",
            provider_timestamp=_parse_time(stamp) if stamp is not None else None,
            captured_at=captured,
            settlement_rules=None,
        )
