from __future__ import annotations

import logging
from decimal import Decimal

import httpx
import pytest
from provtest import Recorder, json_response, no_sleep

from betai.providers.http import (
    REDACTED,
    CircuitBreaker,
    CircuitOpenError,
    PayloadDecodeError,
    ProviderAuthError,
    ProviderHttpClient,
    ProviderHttpError,
    ProviderRateLimited,
    ProviderTransportError,
    RateLimiter,
    RedactingFilter,
    RetryPolicy,
    redact_headers,
    redact_text,
    redact_url,
)

SECRET = "tok_SUPERSECRET123"


def client(rec: Recorder, **kw: object) -> ProviderHttpClient:
    return ProviderHttpClient(
        provider="test",
        base_url="https://example.invalid",
        auth_header="x-api-key",
        auth_value=SECRET,
        transport=rec.transport,
        sleep=no_sleep,
        rng=lambda: 0.5,
        **kw,  # type: ignore[arg-type]
    )


def test_retries_transient_5xx_then_succeeds() -> None:
    answers = iter([503, 502, 200])
    rec = Recorder(lambda r: json_response({"ok": True}, next(answers)))
    result = client(rec).get_json("/x")
    assert result.data == {"ok": True}
    assert result.attempts == 3
    assert len(rec.requests) == 3


def test_retry_sleeps_with_jitter() -> None:
    sleeps: list[float] = []
    answers = iter([503, 200])
    rec = Recorder(lambda r: json_response({}, next(answers)))
    c = client(rec, retry=RetryPolicy(base_delay=1.0, max_delay=8.0))
    c.sleep = sleeps.append
    c.rng = lambda: 0.25
    c.get_json("/x")
    assert sleeps == [0.25]  # base 1.0 * 2**0 * jitter 0.25


def test_429_is_retried_and_honours_retry_after() -> None:
    sleeps: list[float] = []
    answers = iter([429, 200])
    rec = Recorder(
        lambda r: json_response({}, next(answers), {"retry-after": "2"} if len(rec.requests) == 1 else None)
    )
    c = client(rec)
    c.sleep = sleeps.append
    c.get_json("/x")
    assert sleeps[0] >= 2.0


def test_exhausted_429_raises_rate_limited() -> None:
    rec = Recorder(lambda r: json_response({"message": "slow down"}, 429))
    with pytest.raises(ProviderRateLimited):
        client(rec).get_json("/x")
    assert len(rec.requests) == 3


@pytest.mark.parametrize("status", [400, 404, 422])
def test_client_errors_are_not_retried(status: int) -> None:
    rec = Recorder(lambda r: json_response({"message": "bad"}, status))
    with pytest.raises(ProviderHttpError) as exc:
        client(rec).get_json("/x")
    assert exc.value.status == status
    assert len(rec.requests) == 1


@pytest.mark.parametrize("status", [401, 403])
def test_auth_errors_are_not_retried(status: int) -> None:
    rec = Recorder(lambda r: json_response({"message": "no"}, status))
    with pytest.raises(ProviderAuthError):
        client(rec).get_json("/x")
    assert len(rec.requests) == 1


def test_transport_errors_are_retried_then_raised() -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout(f"timed out for {request.url}")

    rec = Recorder(boom)
    with pytest.raises(ProviderTransportError):
        client(rec).get_json("/x")
    assert len(rec.requests) == 3


def test_invalid_json_is_a_decode_error() -> None:
    rec = Recorder(lambda r: httpx.Response(200, content="<html>not json"))
    with pytest.raises(PayloadDecodeError):
        client(rec).get_json("/x")


def test_json_numbers_parse_as_decimal_not_float() -> None:
    rec = Recorder(lambda r: httpx.Response(200, content='{"price": 1.85, "n": 3}'))
    data = client(rec).get_json("/x").data
    assert data["price"] == Decimal("1.85")
    assert isinstance(data["price"], Decimal)
    assert data["n"] == 3


def test_circuit_breaker_opens_then_half_opens() -> None:
    clock = {"t": 0.0}
    breaker = CircuitBreaker(failure_threshold=2, reset_after=30.0, clock=lambda: clock["t"])
    rec = Recorder(lambda r: json_response({}, 503))
    c = client(rec, breaker=breaker, retry=RetryPolicy(max_attempts=1))
    for _ in range(2):
        with pytest.raises(ProviderHttpError):
            c.get_json("/x")
    assert breaker.state == "OPEN"
    before = len(rec.requests)
    with pytest.raises(CircuitOpenError):
        c.get_json("/x")
    assert len(rec.requests) == before  # no call was made while open
    clock["t"] = 31.0
    assert breaker.state == "HALF_OPEN"
    rec._answer = lambda r: json_response({"ok": 1})
    assert c.get_json("/x").data == {"ok": 1}
    assert breaker.state == "CLOSED"


def test_4xx_does_not_trip_the_breaker() -> None:
    breaker = CircuitBreaker(failure_threshold=1)
    rec = Recorder(lambda r: json_response({}, 404))
    c = client(rec, breaker=breaker)
    for _ in range(3):
        with pytest.raises(ProviderHttpError):
            c.get_json("/x")
    assert breaker.state == "CLOSED"


def test_rate_limiter_waits_for_the_window() -> None:
    clock = {"t": 0.0}
    slept: list[float] = []

    def sleep(seconds: float) -> None:
        slept.append(seconds)
        clock["t"] += seconds

    limiter = RateLimiter(2, 10.0, clock=lambda: clock["t"], sleep=sleep)
    assert limiter.acquire() == 0.0
    assert limiter.acquire() == 0.0
    waited = limiter.acquire()  # third call must wait for the first to leave the window
    assert waited == pytest.approx(10.0)
    assert slept == [pytest.approx(10.0)]


def test_rate_limiter_is_used_by_the_client() -> None:
    clock = {"t": 0.0}
    limiter = RateLimiter(1, 5.0, clock=lambda: clock["t"], sleep=lambda s: clock.update(t=clock["t"] + s))
    rec = Recorder(lambda r: json_response({}))
    c = client(rec, rate_limiter=limiter)
    c.get_json("/a")
    c.get_json("/b")
    assert clock["t"] == pytest.approx(5.0)


# -- redaction ---------------------------------------------------------------------------------


def test_redact_url_hides_secret_params_only() -> None:
    url = "https://api.invalid/v4/odds?apiKey=abc123&regions=us&api_token=zzz"
    out = redact_url(url)
    assert "abc123" not in out and "zzz" not in out
    assert "regions=us" in out
    assert REDACTED in out


def test_redact_text_and_headers() -> None:
    assert SECRET not in redact_text(f"failed with {SECRET} and apiKey=hello&x=1", [SECRET])
    assert "hello" not in redact_text("GET /x?apiKey=hello&x=1")
    headers = redact_headers({"Authorization": SECRET, "x-api-key": SECRET, "Accept": "json"})
    assert headers["Authorization"] == REDACTED and headers["x-api-key"] == REDACTED
    assert headers["Accept"] == "json"


def test_client_never_logs_or_raises_the_token(caplog: pytest.LogCaptureFixture) -> None:
    rec = Recorder(lambda r: json_response({"echo": f"your key {SECRET}"}, 500))
    c = client(rec, retry=RetryPolicy(max_attempts=2))
    with (
        caplog.at_level(logging.DEBUG, logger="betai.providers.http"),
        pytest.raises(ProviderHttpError) as exc,
    ):
        c.get_json("/x", {"apiKey": SECRET})
    assert SECRET not in caplog.text
    assert SECRET not in str(exc.value)
    assert SECRET not in exc.value.body_snippet
    assert SECRET not in repr(c)


def test_redacting_filter_scrubs_other_loggers(caplog: pytest.LogCaptureFixture) -> None:
    flt = RedactingFilter([SECRET])
    logger = logging.getLogger("betai.test.redaction")
    logger.addFilter(flt)
    try:
        with caplog.at_level(logging.INFO, logger="betai.test.redaction"):
            logger.info("calling with %s and apiKey=%s", SECRET, "other")
    finally:
        logger.removeFilter(flt)
    assert SECRET not in caplog.text and "apiKey=other" not in caplog.text
