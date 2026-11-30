"""Cloudbet adapter: LOCKED. Built for the owner to verify and enable later. Real-money betting is OFF.

What this module is
-------------------
* ``CloudbetReadClient`` / ``CloudbetTradingClient``: typed ``httpx`` clients for the Cloudbet Feed API v2,
  Account API v1 and Trading API v4, with an injectable transport and secret provider, a shared
  2 requests per second limiter, timeouts, no automatic retries and secret redaction.
* ``CloudbetReadAdapter``: read only view (odds, balance, history, status). It has no ``submit``.
  This is the ONLY Cloudbet object the adapter registry hands out (see ``betai.adapters.__init__``).
* ``CloudbetAdapter``: the full ``BookmakerAdapter`` with ``submit``. Nothing registers it. Its ``submit``
  also refuses to run unless it was built with ``submit_armed=True``, which only tests do today.
* ``map_market``: internal ``MarketSpec`` to Cloudbet market key, only where the docs define one.

Official documentation (read 2026-11-30). Anything not confirmed there is marked UNVERIFIED.

* Trading API v4 (place, status, history): https://www.cloudbet.com/api/openapi-trading-v2.yaml
* Account API v1 (currencies, balance): https://www.cloudbet.com/api/swagger-account.yaml
* Feed API v2 (odds, markets): https://www.cloudbet.com/api/swagger.yaml
* Markets list (linked from the Trading spec): https://gist.github.com/kgravenreuth/6703e1e213aecac4d5728f2f699d34e7
* API home: https://www.cloudbet.com/api/

Safety rules enforced here (each has a test in ``tests/adapters``):

* No credentials in code, logs or errors: the key is read through an injected provider or the
  ``CLOUDBET_API_KEY`` environment variable and is redacted everywhere.
* One UUID ``referenceId`` per bet intent, derived deterministically from the intent's idempotency key.
* A submission is sent at most once per reference id per process, and NEVER retried. A timeout or any unclear
  answer is ``SubmitUnknown`` (state SUBMISSION_UNKNOWN); only a status query follows.
* Rejections and unexpected answers are handled conservatively (see ``_interpret_place``).
* Only the documented test currency ``PLAY_EUR`` is allowed until the owner changes it in code.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Literal, Protocol

import httpx
from pydantic import BaseModel, ValidationError

from betai.adapters.cloudbet_models import (
    ERROR_STATUSES,
    AccountBalance,
    AccountCurrencies,
    ApiError,
    FeedEvent,
    FeedFixtures,
    FeedLine,
    HistoryBet,
    HistoryPage,
    PlaceStraightRequest,
    PlaceStraightResponse,
    PriceChange,
    PriceSelectionRequest,
)
from betai.adapters.types import StatusResult, SubmitAccepted, SubmitRejected, SubmitResult, SubmitUnknown
from betai.core.schemas import BetIntent, Capability, CapabilityStatus, ExecutionMode, MarketSpec
from betai.providers.http import REDACTED, RateLimiter, redact_text

log = logging.getLogger("betai.adapters.cloudbet")

BASE_URL = "https://sports-api.cloudbet.com"
API_KEY_ENV = "CLOUDBET_API_KEY"
#: Documented test currency (Trading spec: "Customer support enables PLAY_EUR test funds on request").
TEST_CURRENCY = "PLAY_EUR"
#: Trading spec: place, status and history share 2 requests per second. Feed and Account limits are
#: UNVERIFIED (the specs state none), so the same budget is applied to every call, conservatively.
RATE_LIMIT_CALLS = 2
RATE_LIMIT_PERIOD_SECONDS = 1.0
DEFAULT_TIMEOUT_SECONDS = 10.0
#: Feed spec: at most 7 market keys per sport per request (otherwise 400 MALFORMED_REQUEST).
MAX_MARKET_KEYS = 7
#: Trading spec: betIds and referenceIds arrays hold at most 20 UUIDs; history limit is 1 to 50.
MAX_IDS_PER_QUERY = 20
MAX_HISTORY_LIMIT = 50
#: Stake is a decimal string with at most 16 integer and 8 fractional digits (Trading spec).
_MAX_INT_DIGITS = 16
_MAX_FRAC_DIGITS = 8

#: Namespace for the deterministic referenceId. Fixed forever: changing it would orphan open bets.
REFERENCE_NAMESPACE = uuid.UUID("6f1d3a52-9b1e-5c47-8d0a-2b7c1e9a4f10")

_JWT_RE = re.compile(r"eyJ[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]{5,}\.[A-Za-z0-9_\-]*")

SecretProvider = Callable[[], str | None]


# ---------------------------------------------------------------------------
# Secrets and errors
# ---------------------------------------------------------------------------


class ApiKey:
    """Holds the key. ``repr`` and ``str`` never show it."""

    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        self._value = value

    def reveal(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return f"ApiKey({REDACTED})"

    __str__ = __repr__


def env_secret_provider(environ: Mapping[str, str] | None = None) -> SecretProvider:
    """Provider reading ``CLOUDBET_API_KEY`` at call time (so a rotated key is picked up)."""

    def provide() -> str | None:
        value = (environ if environ is not None else os.environ).get(API_KEY_ENV, "").strip()
        return value or None

    return provide


def scrub(text: str, key: str | None = None) -> str:
    """Remove the key, JWT-shaped tokens and ``key=value`` secrets from free text."""
    out = redact_text(text, [key] if key else [])
    return _JWT_RE.sub(REDACTED, out)


class CloudbetError(Exception):
    """Base class. Messages never contain the API key."""


class CloudbetNoCredentials(CloudbetError):
    """No API key is configured (account shows PENDING_CREDENTIALS)."""


class CloudbetTransportError(CloudbetError):
    """Timeout or network failure. For a placement this means the bet MAY exist."""


class CloudbetPayloadError(CloudbetError):
    """The answer was not valid JSON or did not match the documented shape."""


class CloudbetHttpError(CloudbetError):
    def __init__(self, status: int, api_status: str | None, message: str) -> None:
        super().__init__(f"HTTP {status} {api_status or ''}: {message}".replace("  ", " "))
        self.status = status
        self.api_status = api_status


class CloudbetAuthError(CloudbetHttpError):
    """401 or 403 (bad key, or geo restriction)."""


class CloudbetRateLimited(CloudbetHttpError):
    """429. The request was not processed."""


@dataclass(frozen=True)
class RawResponse:
    status: int
    headers: Mapping[str, str]
    text: str


def _decode(text: str) -> Any:
    try:
        return json.loads(text, parse_float=Decimal)
    except ValueError:
        raise CloudbetPayloadError("response body is not valid JSON") from None


def parse_model[T: BaseModel](model: type[T], data: Any) -> T:
    """Validate ``data`` against a documented model. Raises ``CloudbetPayloadError`` on any mismatch."""
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        fields = ", ".join(sorted({".".join(str(p) for p in e["loc"]) for e in exc.errors()}))
        raise CloudbetPayloadError(f"unexpected {model.__name__} shape (fields: {fields[:200]})") from None


def wire_decimal(value: Decimal) -> str:
    """Plain decimal string (no exponent) with at most 8 fractional digits, or ``CloudbetPayloadError``."""
    if not value.is_finite():
        raise CloudbetPayloadError("number is not finite")
    text = format(value, "f")
    if "." in text and len(text.split(".")[1]) > _MAX_FRAC_DIGITS:
        raise CloudbetPayloadError("number has more than 8 fractional digits")
    return text


def reference_id_for(idempotency_key: str) -> str:
    """Deterministic UUID ``referenceId`` for a bet intent.

    The execution service looks bets up by the intent's idempotency key, and that key is unique
    per intent in the database, so deriving the UUID (version 5) from it gives one stable reference per intent
    and the same value on every call, including after a crash. Trading spec: the referenceId is a UUID, and
    resubmitting the same value returns 400.
    """
    return str(uuid.uuid5(REFERENCE_NAMESPACE, idempotency_key))


# ---------------------------------------------------------------------------
# HTTP clients
# ---------------------------------------------------------------------------


class CloudbetReadClient:
    """Feed, Account and bet status/history calls. It cannot place a bet."""

    def __init__(
        self,
        secret_provider: SecretProvider | None = None,
        *,
        base_url: str = BASE_URL,
        transport: httpx.BaseTransport | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        limiter: RateLimiter | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._secret_provider = secret_provider or env_secret_provider()
        self._base_url = base_url.rstrip("/")
        self._transport = transport
        self._timeout = httpx.Timeout(timeout, connect=min(timeout, 5.0))
        self._limiter = limiter or RateLimiter(
            RATE_LIMIT_CALLS, RATE_LIMIT_PERIOD_SECONDS, clock=clock, sleep=sleep
        )
        self._http: httpx.Client | None = None

    def __repr__(self) -> str:
        return f"{type(self).__name__}(base_url={self._base_url!r})"

    @property
    def has_credentials(self) -> bool:
        return bool(self._secret_provider())

    def close(self) -> None:
        if self._http is not None:
            self._http.close()
            self._http = None

    def _key(self) -> ApiKey:
        value = self._secret_provider()
        if not value or not value.strip():
            raise CloudbetNoCredentials(f"no Cloudbet API key configured ({API_KEY_ENV})")
        return ApiKey(value.strip())

    def _client(self) -> httpx.Client:
        if self._http is None:
            self._http = httpx.Client(
                base_url=self._base_url, timeout=self._timeout, transport=self._transport
            )
        return self._http

    def _send(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, Any] | None = None,
        json_body: Mapping[str, Any] | None = None,
    ) -> RawResponse:
        """One request, never retried. Raises only ``CloudbetNoCredentials`` or ``CloudbetTransportError``."""
        key = self._key()
        self._limiter.acquire()
        headers = {"X-API-Key": key.reveal(), "Accept": "application/json"}
        try:
            response = self._client().request(
                method, path, params=dict(params) if params else None, json=json_body, headers=headers
            )
        except httpx.HTTPError as exc:
            log.warning("cloudbet %s %s failed: %s", method, path, type(exc).__name__)
            raise CloudbetTransportError(f"{type(exc).__name__} while calling Cloudbet") from None
        log.info("cloudbet %s %s -> %d", method, path, response.status_code)
        return RawResponse(response.status_code, dict(response.headers), response.text)

    def _error_for(self, raw: RawResponse) -> CloudbetHttpError:
        api_status: str | None = None
        message = "request failed"
        try:
            body = ApiError.model_validate(_decode(raw.text))
            api_status = body.status if body.status in ERROR_STATUSES else None
            message = scrub(body.error or message, None)[:200]
        except (CloudbetPayloadError, ValidationError):
            pass
        if raw.status in (401, 403):
            return CloudbetAuthError(raw.status, api_status, message)
        if raw.status == 429:
            return CloudbetRateLimited(raw.status, api_status, message)
        return CloudbetHttpError(raw.status, api_status, message)

    def _get(self, path: str, params: Mapping[str, Any] | None = None) -> Any:
        raw = self._send("GET", path, params=params)
        if not 200 <= raw.status < 300:
            raise self._error_for(raw)
        return _decode(raw.text)

    # Account API v1 ---------------------------------------------------------

    def currencies(self) -> list[str]:
        """``GET /pub/v1/account/currencies``."""
        return parse_model(AccountCurrencies, self._get("/pub/v1/account/currencies")).currencies

    def balance(self, currency: str) -> Decimal:
        """``GET /pub/v1/account/currencies/{currency}/balance``."""
        if not re.fullmatch(r"[A-Za-z0-9_]{2,20}", currency):
            raise ValueError("invalid currency code")
        data = self._get(f"/pub/v1/account/currencies/{currency}/balance")
        return parse_model(AccountBalance, data).amount

    # Trading API v4: history and status ------------------------------------

    def bets(
        self,
        *,
        reference_ids: Sequence[str] = (),
        bet_ids: Sequence[str] = (),
        is_settled: bool | None = None,
        from_time: str | None = None,
        to_time: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> HistoryPage:
        """``GET /pub/v4/bets``. betIds and referenceIds are mutually exclusive (spec), at most 20 each."""
        if reference_ids and bet_ids:
            raise ValueError("betIds and referenceIds cannot be combined")
        if len(reference_ids) > MAX_IDS_PER_QUERY or len(bet_ids) > MAX_IDS_PER_QUERY:
            raise ValueError("at most 20 ids per query")
        if not 1 <= limit <= MAX_HISTORY_LIMIT or offset < 0:
            raise ValueError("limit must be 1 to 50 and offset not negative")
        params: dict[str, Any] = {"limit": limit, "offset": offset}
        if reference_ids:
            params["referenceIds"] = list(reference_ids)
        if bet_ids:
            params["betIds"] = list(bet_ids)
        if is_settled is not None:
            params["isSettled"] = "true" if is_settled else "false"
        if from_time:
            params["from"] = from_time
        if to_time:
            params["to"] = to_time
        return parse_model(HistoryPage, self._get("/pub/v4/bets", params))

    def bets_by_reference(self, reference_id: str) -> HistoryPage:
        """Look a bet up by referenceId (documented for recovery after a network failure; guaranteed for one
        day only, so persist ``betId``)."""
        return self.bets(reference_ids=[reference_id])

    # Feed API v2 -------------------------------------------------------------

    def event(self, event_id: str, markets: Sequence[str] = ()) -> FeedEvent:
        """``GET /pub/v2/odds/events/{id}``. At most 7 market keys."""
        if not event_id.isdigit():
            raise ValueError("event id must be numeric")
        if len(set(markets)) > MAX_MARKET_KEYS:
            raise ValueError("at most 7 market keys per request")
        params = {"markets": list(dict.fromkeys(markets))} if markets else None
        return parse_model(FeedEvent, self._get(f"/pub/v2/odds/events/{event_id}", params))

    def fixtures(self, sport: str, date: str) -> FeedFixtures:
        """``GET /pub/v2/odds/fixtures?sport=..&date=YYYY-MM-DD`` (UTC day)."""
        return parse_model(FeedFixtures, self._get("/pub/v2/odds/fixtures", {"sport": sport, "date": date}))

    def line(self, event_id: str, market_url: str) -> FeedLine:
        """``POST /pub/v2/odds/lines``: current price of one selection (read only, despite POST)."""
        raw = self._send(
            "POST", "/pub/v2/odds/lines", json_body={"eventId": event_id, "marketUrl": market_url}
        )
        if not 200 <= raw.status < 300:
            raise self._error_for(raw)
        return parse_model(FeedLine, _decode(raw.text))


class CloudbetTradingClient(CloudbetReadClient):
    """Adds bet placement. Only ``CloudbetAdapter`` holds one, and nothing registers that adapter."""

    def place_straight(self, request: PlaceStraightRequest) -> RawResponse:
        """``POST /pub/v4/bets/place/straight``. Returns the raw answer; NEVER retried here or by callers."""
        return self._send("POST", "/pub/v4/bets/place/straight", json_body=request.wire())


# ---------------------------------------------------------------------------
# Market mapping
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MarketMapping:
    """A Cloudbet market the docs define for an internal market spec."""

    market_key: str
    #: Where the outcome part of the marketUrl comes from. ``FEED`` means: copy the ``marketUrl`` of the feed
    #: selection, because the outcome key of a dynamic player outcome is not documented (UNVERIFIED).
    outcome_source: Literal["FEED"]
    note: str


@dataclass(frozen=True)
class Unsupported:
    reason: str


_UNDOCUMENTED = (
    "Cloudbet's documented soccer market list (markets gist updated 2026-09-14) has no market key for this."
)


def map_market(spec: MarketSpec) -> MarketMapping | Unsupported:
    """Internal market spec to Cloudbet market key, only where the docs define one. Never guesses.

    * ANYTIME_GOALSCORER + YES: documented key ``soccer.anytime_goalscorer`` (outcomes ``dynamic.player`` and
      ``dynamic.no_goal``). How a player outcome is spelled inside ``marketUrl`` is NOT documented, so the
      mapping says ``FEED``: the URL must be copied from the feed's selection. UNVERIFIED end to end.
    * ANYTIME_GOALSCORER + NO: the only documented "no" outcome is ``no_goal`` (nobody scores), which is a
      different bet from "this player does not score". Unsupported.
    * Shots, shots on target, assists, passes, tackles: no soccer market key in the documented list.
    """
    if spec.type == "ANYTIME_GOALSCORER":
        if spec.selection == "YES" and spec.line is None:
            return MarketMapping(
                "soccer.anytime_goalscorer",
                "FEED",
                "Player outcome key format is UNVERIFIED; take the marketUrl from the feed selection.",
            )
        return Unsupported(
            "Only the 'player scores' side is documented. The 'no_goal' outcome means nobody scores."
        )
    return Unsupported(_UNDOCUMENTED)


def market_url_from_feed(mapping: MarketMapping, feed_market_url: str) -> str | None:
    """Accept a feed-provided marketUrl only if it belongs to the mapped market key."""
    if (
        feed_market_url.startswith(mapping.market_key + "/")
        and len(feed_market_url) > len(mapping.market_key) + 1
    ):
        return feed_market_url
    return None


# ---------------------------------------------------------------------------
# Status mapping (reconciliation)
# ---------------------------------------------------------------------------


def _reason(code: str | None) -> str:
    return scrub(code or "no reason given")[:120]


def status_from_history_item(item: HistoryBet) -> StatusResult:
    """Map one history item to the adapter's status vocabulary. Conservative by design.

    ACCEPTED and COMPLETED mean the bet exists. REJECTED means it was not taken. PENDING_ACCEPTANCE,
    CANCELLED, cashout and any item without price and stake are UNKNOWN: a later poll or a human decides.
    """
    if item.state in ("ACCEPTED", "COMPLETED"):
        price = item.price if item.price is not None else (item.selection.price if item.selection else None)
        if (
            item.bet_type != "STRAIGHT"
            or price is None
            or item.stake is None
            or price <= 1
            or item.stake <= 0
        ):
            return StatusResult(
                status="UNKNOWN", reason="bet exists but is not a plain straight bet with price and stake"
            )
        try:
            return StatusResult(
                status="ACCEPTED",
                accepted_odds=wire_decimal(price),
                accepted_stake=wire_decimal(item.stake),
                platform_reference=item.bet_id,
            )
        except CloudbetPayloadError as exc:
            return StatusResult(status="UNKNOWN", reason=str(exc))
    if item.state == "REJECTED":
        return StatusResult(status="REJECTED", reason=_reason(item.rejection_code or item.status))
    if item.state == "PENDING_ACCEPTANCE":
        return StatusResult(
            status="UNKNOWN", reason="Cloudbet is still processing the bet", platform_reference=item.bet_id
        )
    return StatusResult(
        status="UNKNOWN", reason=f"unexpected bet state {item.state}", platform_reference=item.bet_id
    )


# ---------------------------------------------------------------------------
# Read adapter (the only thing the registry hands out)
# ---------------------------------------------------------------------------

_READ_CAPABILITIES: tuple[Capability, ...] = (
    "ODDS_FEED",
    "PLAYER_PROPS",
    "BALANCE",
    "BET_HISTORY",
    "STATUS_RECONCILIATION",
)


def _capabilities(has_key: bool, placement: CapabilityStatus) -> dict[Capability, CapabilityStatus]:
    """Nothing is SUPPORTED: no live verification has happened. With a key the status is UNVERIFIED."""
    status: CapabilityStatus = "UNVERIFIED" if has_key else "PENDING_CREDENTIALS"
    caps: dict[Capability, CapabilityStatus] = dict.fromkeys(_READ_CAPABILITIES, status)
    caps["BET_PLACEMENT"] = placement
    return caps


@dataclass(frozen=True)
class AccountView:
    connection: Literal["CONNECTED", "ERROR", "PENDING_CREDENTIALS"]
    currency: str
    balance: Decimal | None
    capabilities: dict[Capability, CapabilityStatus]


class CloudbetReadAdapter:
    """Read only Cloudbet access: odds, balance, history, status. There is no ``submit`` on this class."""

    key: str = "cloudbet"

    def __init__(
        self,
        client: CloudbetReadClient,
        *,
        not_found_is_definitive: bool = False,
        account_cache_seconds: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = client
        #: Whether an empty referenceIds answer proves the bet does not exist. UNVERIFIED: reference ids are
        #: guaranteed for one day only, and whether rejected bets are returned is not stated. Default: no.
        self._not_found_is_definitive = not_found_is_definitive
        self._cache_seconds = account_cache_seconds
        self._clock = clock
        self._account_cache: tuple[float, str, AccountView] | None = None
        self.capabilities: dict[Capability, CapabilityStatus] = _capabilities(
            client.has_credentials, "NOT_SUPPORTED"
        )

    def __repr__(self) -> str:
        return f"CloudbetReadAdapter(has_credentials={self._client.has_credentials})"

    # Odds -------------------------------------------------------------------

    def event_odds(self, event_id: str, markets: Sequence[str] = ()) -> FeedEvent:
        return self._client.event(event_id, markets)

    def selection_line(self, event_id: str, market_url: str) -> FeedLine:
        return self._client.line(event_id, market_url)

    def fixtures_on(self, date: str, sport: str = "soccer") -> FeedFixtures:
        return self._client.fixtures(sport, date)

    # Account ----------------------------------------------------------------

    def balance(self, currency: str) -> Decimal:
        return self._client.balance(currency)

    def history(
        self,
        *,
        is_settled: bool | None = None,
        from_time: str | None = None,
        to_time: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> HistoryPage:
        return self._client.bets(
            is_settled=is_settled, from_time=from_time, to_time=to_time, limit=limit, offset=offset
        )

    def account_view(self, currency: str) -> AccountView:
        """State of the account for the accounts page. PENDING_CREDENTIALS without a key, ERROR when a call
        fails (the reason is logged without secrets), CONNECTED with the balance otherwise. Cached briefly
        because the page may be polled and every call spends the 2 requests per second budget."""
        cached = self._account_cache
        if cached is not None and cached[1] == currency and self._clock() - cached[0] < self._cache_seconds:
            return cached[2]
        has_key = self._client.has_credentials
        caps = _capabilities(has_key, "NOT_SUPPORTED")
        if not has_key:
            return AccountView("PENDING_CREDENTIALS", currency, None, caps)
        try:
            view = AccountView("CONNECTED", currency, self._client.balance(currency), caps)
        except CloudbetError as exc:
            log.warning("cloudbet balance read failed: %s", scrub(str(exc)))
            view = AccountView("ERROR", currency, None, caps)
        self._account_cache = (self._clock(), currency, view)
        return view

    # Reconciliation ------------------------------------------------------------

    def get_status(self, client_reference: str) -> StatusResult:
        """Status of the bet whose referenceId was derived from ``client_reference`` (the idempotency key).

        Never raises: any failure is ``UNKNOWN`` so the intent stays in SUBMISSION_UNKNOWN. ``NOT_FOUND`` is
        returned only when ``not_found_is_definitive`` was switched on (default off, UNVERIFIED semantics).
        """
        reference = reference_id_for(client_reference)
        try:
            page = self._client.bets_by_reference(reference)
        except CloudbetError as exc:
            return StatusResult(status="UNKNOWN", reason=scrub(str(exc))[:200])
        except ValueError as exc:  # pragma: no cover - defensive: arguments are generated here
            return StatusResult(status="UNKNOWN", reason=scrub(str(exc))[:200])
        if not page.items:
            if self._not_found_is_definitive:
                return StatusResult(status="NOT_FOUND")
            return StatusResult(
                status="UNKNOWN",
                reason="no bet found for this reference (not proof: reference ids expire after one day)",
            )
        if len(page.items) > 1:
            return StatusResult(status="UNKNOWN", reason="more than one bet matched the reference")
        return status_from_history_item(page.items[0])


# ---------------------------------------------------------------------------
# Full adapter (LOCKED: not registered anywhere)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CloudbetSelection:
    event_id: str
    market_url: str


class SelectionResolver(Protocol):
    """Finds the Cloudbet event id and marketUrl for an intent, from feed data. The intent itself carries
    neither, so without a resolver ``submit`` refuses every bet (never guess)."""

    def __call__(self, intent: BetIntent) -> CloudbetSelection | None: ...


def _stake_wire(amount: str) -> str | None:
    try:
        d = Decimal(amount)
    except InvalidOperation:
        return None
    if not d.is_finite() or d <= 0:
        return None
    text = format(d, "f")
    whole, _, frac = text.partition(".")
    if len(whole.lstrip("-")) > _MAX_INT_DIGITS or len(frac) > _MAX_FRAC_DIGITS:
        return None
    return text


class CloudbetAdapter:
    """Implements ``BookmakerAdapter`` for Cloudbet. LOCKED: no registry returns it, LIVE_DISABLED in the
    execution service still blocks everything, and ``submit`` refuses unless ``submit_armed`` is True."""

    key: str = "cloudbet"
    mode: ExecutionMode = "LIVE"

    def __init__(
        self,
        client: CloudbetTradingClient,
        resolver: SelectionResolver | None = None,
        *,
        submit_armed: bool = False,
        allowed_currencies: frozenset[str] = frozenset({TEST_CURRENCY}),
        not_found_is_definitive: bool = False,
    ) -> None:
        self._client = client
        self._resolver = resolver
        self._submit_armed = submit_armed
        self._allowed_currencies = allowed_currencies
        self._sent_references: set[str] = set()
        self._reader = CloudbetReadAdapter(client, not_found_is_definitive=not_found_is_definitive)
        #: Implemented, never verified live: UNVERIFIED (PENDING_CREDENTIALS without a key), never SUPPORTED.
        self.capabilities: dict[Capability, CapabilityStatus] = _capabilities(
            client.has_credentials, "UNVERIFIED"
        )
        if not client.has_credentials:
            self.capabilities["BET_PLACEMENT"] = "PENDING_CREDENTIALS"

    def __repr__(self) -> str:
        return f"CloudbetAdapter(armed={self._submit_armed})"

    def get_status(self, client_reference: str) -> StatusResult:
        return self._reader.get_status(client_reference)

    def submit(self, intent: BetIntent) -> SubmitResult:
        if not self._submit_armed:
            return SubmitRejected(
                reason="Cloudbet placement is locked and not enabled.", raw={"locked": True}
            )
        if intent.stake.currency not in self._allowed_currencies:
            return SubmitRejected(
                reason=f"Only the test currency {TEST_CURRENCY} is allowed for Cloudbet for now.",
                raw={"local": True},
            )
        stake = _stake_wire(intent.stake.amount)
        if stake is None:
            return SubmitRejected(
                reason="Stake is not valid for Cloudbet (max 16 integer, 8 fractional digits).",
                raw={"local": True},
            )
        selection = self._resolver(intent) if self._resolver is not None else None
        if selection is None:
            return SubmitRejected(
                reason="No documented Cloudbet market and selection for this bet (unsupported).",
                raw={"local": True},
            )
        reference = reference_id_for(intent.idempotency_key)
        if reference in self._sent_references:
            return SubmitUnknown(
                reason="This reference was already sent once. Not sending again; check the status first.",
                raw={"referenceId": reference},
            )
        self._sent_references.add(
            reference
        )  # before the call: a crash or timeout must never allow a second send
        request = PlaceStraightRequest(
            reference_id=reference,
            currency=intent.stake.currency,
            stake=stake,
            accept_partial_stake=False,
            price_change=PriceChange(value="NONE"),
            selection=PriceSelectionRequest(
                event_id=selection.event_id, market_url=selection.market_url, price=intent.requested_odds
            ),
        )
        try:
            raw = self._client.place_straight(request)
        except CloudbetNoCredentials:
            self._sent_references.discard(reference)  # nothing was sent
            return SubmitRejected(reason="No Cloudbet API key is configured.", raw={"local": True})
        except CloudbetTransportError as exc:
            return SubmitUnknown(
                reason=f"No answer from Cloudbet ({exc}). The bet may exist.", raw={"referenceId": reference}
            )
        return _interpret_place(raw, request)


def _interpret_place(raw: RawResponse, request: PlaceStraightRequest) -> SubmitResult:
    """Map the placement answer to an adapter result. Only unambiguous answers are accepted or rejected.

    * 200 with state ACCEPTED, matching referenceId, currency, a positive stake and a price above 1: accepted.
    * 200 with state REJECTED and a code other than DUPLICATE_REQUEST or INTERNAL_SERVER_ERROR: rejected.
    * 400 with a documented error status other than DUPLICATE_REQUEST and INTERNAL_SERVER_ERROR: rejected.
      400 DUPLICATE_REQUEST: the reference was used, so the bet may exist: UNKNOWN (reconcile).
    * 401, 403, 429: the request was refused before processing: rejected.
    * Everything else (PENDING_ACCEPTANCE, COMPLETED, CANCELLED, 5xx, malformed or odd bodies): UNKNOWN.
    """
    ref = {"referenceId": request.reference_id}
    status = raw.status
    if status in (401, 403, 429):
        try:
            body = ApiError.model_validate(_decode(raw.text))
            code = body.status if body.status in ERROR_STATUSES else None
        except (CloudbetPayloadError, ValidationError):
            code = None
        label = {
            401: "authentication failed",
            403: "forbidden (geo restriction or key)",
            429: "rate limited",
        }[status]
        return SubmitRejected(
            reason=f"Cloudbet refused the request: {label}.", raw={**ref, "http": status, "code": code}
        )
    if status == 400:
        try:
            body = ApiError.model_validate(_decode(raw.text))
        except (CloudbetPayloadError, ValidationError):
            return SubmitUnknown(
                reason="Cloudbet answered 400 with an unreadable body.", raw={**ref, "http": 400}
            )
        if body.status == "DUPLICATE_REQUEST":
            return SubmitUnknown(
                reason="Cloudbet says this referenceId was already used. The bet may exist; check status.",
                raw={**ref, "http": 400, "code": body.status},
            )
        if body.status in ERROR_STATUSES and body.status != "INTERNAL_SERVER_ERROR":
            return SubmitRejected(reason=_reason(body.status), raw={**ref, "http": 400, "code": body.status})
        return SubmitUnknown(
            reason="Cloudbet answered 400 with an unexpected status.", raw={**ref, "http": 400}
        )
    if status != 200:
        return SubmitUnknown(reason=f"Unexpected HTTP {status} from Cloudbet.", raw={**ref, "http": status})
    try:
        data = _decode(raw.text)
        placed = parse_model(PlaceStraightResponse, data)
    except CloudbetPayloadError as exc:
        return SubmitUnknown(reason=f"Unexpected answer from Cloudbet: {exc}", raw=ref)
    if placed.reference_id != request.reference_id:
        return SubmitUnknown(reason="Answer carries a different referenceId.", raw=ref)
    body_raw: dict[str, Any] = {
        "referenceId": placed.reference_id,
        "betId": placed.bet_id,
        "state": placed.state,
        "rejectionCode": placed.rejection_code,
    }
    if placed.state == "REJECTED":
        if placed.rejection_code in ("DUPLICATE_REQUEST", "INTERNAL_SERVER_ERROR", "NOT_FOUND"):
            return SubmitUnknown(
                reason=f"Rejected with {placed.rejection_code}; the bet may exist.", raw=body_raw
            )
        extra = ""
        if placed.reoffer_stake is not None:
            extra = f" (reoffer stake {wire_decimal(placed.reoffer_stake)})"
        return SubmitRejected(reason=_reason(placed.rejection_code) + extra, raw=body_raw)
    if placed.state == "ACCEPTED":
        price, stake = placed.selection.price, placed.stake
        if placed.currency != request.currency or price <= 1 or stake <= 0:
            return SubmitUnknown(reason="Accepted answer does not match the request.", raw=body_raw)
        try:
            return SubmitAccepted(
                platform_reference=placed.bet_id,
                accepted_odds=wire_decimal(price),
                accepted_stake=wire_decimal(stake),
                raw=body_raw,
            )
        except CloudbetPayloadError as exc:
            return SubmitUnknown(reason=str(exc), raw=body_raw)
    return SubmitUnknown(
        reason=f"Bet state is {placed.state}: not final. Check the status; never resend.", raw=body_raw
    )


def cloudbet_read_from_env(
    environ: Mapping[str, str] | None = None, transport: httpx.BaseTransport | None = None
) -> CloudbetReadAdapter:
    """Read adapter using ``CLOUDBET_API_KEY`` (or none: PENDING_CREDENTIALS). No network call here."""
    return CloudbetReadAdapter(CloudbetReadClient(env_secret_provider(environ), transport=transport))
