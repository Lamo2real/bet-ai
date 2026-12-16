"""Shared HTTP plumbing for provider clients (built on httpx).

* timeouts on every request,
* retries with jitter on transient errors only (transport errors, 429 and 500, 502, 503, 504),
* a per-provider rate limiter (sliding window, injectable clock and sleeper),
* a simple circuit breaker,
* secret safe logging: tokens and ``apiKey`` style query parameters are redacted everywhere,
* an injectable ``httpx`` transport, so tests use ``httpx.MockTransport`` and never touch the network.

JSON bodies are parsed with ``parse_float=Decimal`` so odds never pass through binary floats.
"""

from __future__ import annotations

import json
import logging
import random
import re
import time
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx

log = logging.getLogger("betai.providers.http")

REDACTED = "***REDACTED***"
_SECRET_PARAMS = frozenset({"apikey", "api_key", "api_token", "token", "access_token", "key", "secret"})
_SECRET_HEADERS = frozenset({"authorization", "x-api-key", "x-auth-token", "proxy-authorization"})
_PARAM_PATTERN = re.compile(r"(?i)\b(apikey|api_key|api_token|access_token|token|secret)=([^&\s\"']+)")


def redact_text(text: str, secrets: Sequence[str] = ()) -> str:
    """Remove known secret values and ``key=value`` query parameters from free text."""
    out = _PARAM_PATTERN.sub(lambda m: f"{m.group(1)}={REDACTED}", text)
    for secret in secrets:
        if secret:
            out = out.replace(secret, REDACTED)
    return out


def redact_url(url: str) -> str:
    """URL with secret query parameters replaced."""
    parts = urlsplit(url)
    if not parts.query:
        return url
    query = [(k, REDACTED if k.lower() in _SECRET_PARAMS else v) for k, v in parse_qsl(parts.query)]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query, safe="*"), parts.fragment))


def redact_headers(headers: Mapping[str, str]) -> dict[str, str]:
    return {k: (REDACTED if k.lower() in _SECRET_HEADERS else v) for k, v in headers.items()}


class RedactingFilter(logging.Filter):
    """Logging filter that scrubs secrets from message and arguments. Attach to handlers or loggers."""

    def __init__(self, secrets: Sequence[str] = ()) -> None:
        super().__init__()
        self._secrets = [s for s in secrets if s]

    def add_secret(self, secret: str) -> None:
        if secret and secret not in self._secrets:
            self._secrets.append(secret)

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = redact_text(record.getMessage(), self._secrets)
        record.args = None
        return True


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class ProviderError(Exception):
    """Base class. Messages never contain secrets."""


class ProviderHttpError(ProviderError):
    def __init__(self, status: int, message: str, body_snippet: str = "") -> None:
        super().__init__(f"HTTP {status}: {message}")
        self.status = status
        self.body_snippet = body_snippet


class ProviderAuthError(ProviderHttpError):
    """401 or 403: bad token, or the plan does not cover the resource. Never retried."""


class ProviderRateLimited(ProviderHttpError):
    """429 after retries were exhausted."""


class ProviderTransportError(ProviderError):
    """Network level failure after retries were exhausted."""


class CircuitOpenError(ProviderError):
    """The circuit breaker is open: the provider has failed repeatedly and calls are paused."""


class PayloadDecodeError(ProviderError):
    """The body was not valid JSON."""


class CreditBudgetExceeded(ProviderError):
    """A call was refused locally because it would drop the remaining credits below the reserve."""


# ---------------------------------------------------------------------------
# Rate limiter and circuit breaker
# ---------------------------------------------------------------------------


class RateLimiter:
    """Sliding window limiter: at most ``max_calls`` calls in any ``period`` seconds."""

    def __init__(
        self,
        max_calls: int,
        period: float,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if max_calls < 1 or period <= 0:
            raise ValueError("max_calls must be at least 1 and period positive")
        self.max_calls = max_calls
        self.period = period
        self._clock = clock
        self._sleep = sleep
        self._calls: deque[float] = deque()

    def acquire(self) -> float:
        """Block until a call is allowed. Returns the total seconds waited."""
        waited = 0.0
        while True:
            now = self._clock()
            while self._calls and now - self._calls[0] >= self.period:
                self._calls.popleft()
            if len(self._calls) < self.max_calls:
                self._calls.append(now)
                return waited
            delay = self.period - (now - self._calls[0])
            self._sleep(delay)
            waited += delay


class CircuitBreaker:
    """CLOSED, OPEN after ``failure_threshold`` consecutive failures, HALF_OPEN after ``reset_after``."""

    def __init__(
        self,
        failure_threshold: int = 5,
        reset_after: float = 60.0,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.failure_threshold = failure_threshold
        self.reset_after = reset_after
        self._clock = clock
        self._failures = 0
        self._opened_at: float | None = None

    @property
    def state(self) -> str:
        if self._opened_at is None:
            return "CLOSED"
        if self._clock() - self._opened_at >= self.reset_after:
            return "HALF_OPEN"
        return "OPEN"

    def before_call(self) -> None:
        if self.state == "OPEN":
            raise CircuitOpenError("circuit breaker is open, skipping the call")

    def record_success(self) -> None:
        self._failures = 0
        self._opened_at = None

    def record_failure(self) -> None:
        self._failures += 1
        if self._failures >= self.failure_threshold or self._opened_at is not None:
            self._opened_at = self._clock()


@dataclass(frozen=True)
class RetryPolicy:
    max_attempts: int = 3
    base_delay: float = 0.5
    max_delay: float = 8.0
    retry_statuses: frozenset[int] = frozenset({429, 500, 502, 503, 504})

    def delay(self, attempt: int, rng: Callable[[], float] = random.random) -> float:
        """Exponential backoff with full jitter. ``attempt`` starts at 1."""
        ceiling = min(self.max_delay, self.base_delay * (2 ** (attempt - 1)))
        return float(ceiling * rng())


# ---------------------------------------------------------------------------
# Client
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class HttpResult:
    status: int
    data: Any
    headers: Mapping[str, str]
    elapsed_seconds: float
    url: str  # redacted
    attempts: int


@dataclass
class ProviderHttpClient:
    """GET only JSON client. The token is sent in a header, never in the URL."""

    provider: str
    base_url: str
    auth_header: str
    auth_value: str
    timeout: float = 20.0
    transport: httpx.BaseTransport | None = None
    rate_limiter: RateLimiter | None = None
    breaker: CircuitBreaker = field(default_factory=CircuitBreaker)
    retry: RetryPolicy = field(default_factory=RetryPolicy)
    sleep: Callable[[float], None] = time.sleep
    rng: Callable[[], float] = random.random
    clock: Callable[[], float] = time.monotonic
    extra_secrets: Sequence[str] = ()
    _client: httpx.Client | None = field(default=None, init=False, repr=False)

    def __repr__(self) -> str:  # never show the secret
        return f"ProviderHttpClient(provider={self.provider!r}, base_url={self.base_url!r})"

    def _http(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(
                base_url=self.base_url,
                timeout=self.timeout,
                transport=self.transport,
                headers={self.auth_header: self.auth_value, "Accept": "application/json"},
            )
        return self._client

    def close(self) -> None:
        if self._client is not None:
            self._client.close()
            self._client = None

    def _secrets(self) -> list[str]:
        return [self.auth_value, *self.extra_secrets]

    def get_json(self, path: str, params: Mapping[str, str] | None = None) -> HttpResult:
        """GET ``path`` and decode JSON. Raises a :class:`ProviderError` subclass on failure."""
        self.breaker.before_call()
        secrets = self._secrets()
        last_error: ProviderError | None = None
        for attempt in range(1, self.retry.max_attempts + 1):
            if self.rate_limiter is not None:
                self.rate_limiter.acquire()
            started = self.clock()
            retry_after: float | None = None
            try:
                response = self._http().get(path, params=dict(params or {}))
            except httpx.TransportError as exc:  # timeouts and connection errors are transient
                last_error = ProviderTransportError(redact_text(f"{type(exc).__name__}: {exc}", secrets))
                log.warning("%s transport error on %s (attempt %d)", self.provider, path, attempt)
            else:
                elapsed = self.clock() - started
                url = redact_url(str(response.url))
                status = response.status_code
                log.info("%s GET %s -> %d (%.0f ms)", self.provider, url, status, elapsed * 1000)
                if 200 <= status < 300:
                    self.breaker.record_success()
                    return HttpResult(
                        status, _decode(response.text), dict(response.headers), elapsed, url, attempt
                    )
                snippet = redact_text(response.text[:300], secrets)
                if status in (401, 403):
                    raise ProviderAuthError(status, "authentication or plan problem", snippet)
                if status not in self.retry.retry_statuses:
                    raise ProviderHttpError(status, "request rejected", snippet)
                cls = ProviderRateLimited if status == 429 else ProviderHttpError
                last_error = cls(status, "transient provider error", snippet)
                retry_after = _retry_after(response.headers.get("retry-after"))
            if attempt < self.retry.max_attempts:
                self.sleep(max(retry_after or 0.0, self.retry.delay(attempt, self.rng)))
        assert last_error is not None
        self.breaker.record_failure()
        raise last_error


def _retry_after(value: str | None) -> float | None:
    if value is None:
        return None
    try:
        return min(float(value), 60.0)
    except ValueError:
        return None


def _decode(text: str) -> Any:
    try:
        return json.loads(text, parse_float=Decimal)
    except ValueError as exc:
        raise PayloadDecodeError("response body is not valid JSON") from exc
