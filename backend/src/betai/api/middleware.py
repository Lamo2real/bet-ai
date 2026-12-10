"""Hardening middleware (pure ASGI): security headers, request size limit and rate limiting."""

from __future__ import annotations

import math
import threading
import time
from collections import defaultdict, deque
from collections.abc import Callable, MutableMapping, Sequence
from typing import Any

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from betai.api.errors import error_body

BODY_LIMIT_BYTES = 64 * 1024

_DOC_PATHS = ("/docs", "/redoc", "/openapi.json")

SECURITY_HEADERS: dict[bytes, bytes] = {
    b"x-content-type-options": b"nosniff",
    b"x-frame-options": b"DENY",
    b"content-security-policy": b"default-src 'none'; frame-ancestors 'none'",
    b"referrer-policy": b"no-referrer",
    b"strict-transport-security": b"max-age=15552000; includeSubDomains",
    b"cross-origin-resource-policy": b"same-site",
    b"cache-control": b"no-store",
}


def _json_bytes(status_code: int, code: str, message: str) -> tuple[bytes, list[tuple[bytes, bytes]]]:
    import json

    body = json.dumps(error_body(code, message)).encode()
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    return body, headers


async def _reject(
    send: Send, status: int, code: str, message: str, extra_headers: list[tuple[bytes, bytes]] | None = None
) -> None:
    body, headers = _json_bytes(status, code, message)
    headers.extend(extra_headers or [])
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class SecurityHeadersMiddleware:
    """Adds the usual hardening headers (a small version of helmet). Docs pages are left alone."""

    def __init__(self, app: ASGIApp, *, skip_docs: bool = False) -> None:
        self.app = app
        self.skip_docs = skip_docs

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or (self.skip_docs and scope["path"].startswith(_DOC_PATHS)):
            await self.app(scope, receive, send)
            return

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers: list[tuple[bytes, bytes]] = list(message.get("headers", []))
                present = {k.lower() for k, _ in headers}
                headers += [(k, v) for k, v in SECURITY_HEADERS.items() if k not in present]
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_wrapper)


class BodyLimitMiddleware:
    """Rejects bodies over the limit with a plain 413, even when the client does not say the size."""

    def __init__(self, app: ASGIApp, *, limit: int = BODY_LIMIT_BYTES) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = dict(scope["headers"]).get(b"content-length")
        too_big = "That request is too big."
        if declared is not None and declared.isdigit() and int(declared) > self.limit:
            await _reject(send, 413, "PAYLOAD_TOO_LARGE", too_big)
            return

        seen = 0
        exceeded = False
        responded = False

        async def limited_receive() -> Message:
            nonlocal seen, exceeded
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > self.limit:
                    exceeded = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        async def guarded_send(message: Message) -> None:
            nonlocal responded
            if exceeded and not responded:
                responded = True
                await _reject(send, 413, "PAYLOAD_TOO_LARGE", too_big)
                return
            if not responded:
                await send(message)

        await self.app(scope, limited_receive, guarded_send)


class RateLimiter:
    """Sliding window limiter kept in memory.

    On AWS every Lambda instance has its own memory, so this is a best-effort guard against a
    runaway client. The hard throttle is API Gateway (see docs/SECURITY.md).
    """

    def __init__(self, window_seconds: float = 60.0, clock: Callable[[], float] = time.monotonic) -> None:
        self.window = window_seconds
        self.clock = clock
        self._hits: MutableMapping[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str, limit: int) -> bool:
        return self.acquire([(key, limit)]) is None

    def acquire(self, checks: Sequence[tuple[str, int]]) -> float | None:
        """Count one hit in every bucket, or in none of them.

        Returns ``None`` when every bucket has room (the hit is then recorded in all of them).
        Otherwise nothing is recorded and the answer is the number of seconds until every full
        bucket has room again, for a ``Retry-After`` header. A refused request never uses up
        any bucket, so a client that keeps hammering does not extend its own wait.
        """
        now = self.clock()
        with self._lock:
            wait = 0.0
            refused = False
            for key, limit in checks:
                hits = self._hits[key]
                while hits and now - hits[0] >= self.window:
                    hits.popleft()
                if len(hits) >= limit:
                    refused = True
                    # The bucket has room again once its oldest counted hit leaves the window.
                    oldest = hits[len(hits) - limit] if limit > 0 else now
                    wait = max(wait, self.window - (now - oldest))
            if refused:
                return max(wait, 0.0)
            for key, _limit in checks:
                self._hits[key].append(now)
            return None


class RateLimitMiddleware:
    """Global limit per client address."""

    def __init__(self, app: ASGIApp, *, limiter_getter: Callable[[], tuple[RateLimiter, int]]) -> None:
        self.app = app
        self.limiter_getter = limiter_getter

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] == "OPTIONS":
            await self.app(scope, receive, send)
            return
        limiter, limit = self.limiter_getter()
        client: Any = scope.get("client")
        host = client[0] if client else "unknown"
        wait = limiter.acquire([(f"global:{host}", limit)])
        if wait is not None:
            retry_after = str(max(1, math.ceil(wait))).encode()
            message = "Too many requests. Please wait a minute and try again."
            await _reject(send, 429, "RATE_LIMITED", message, [(b"retry-after", retry_after)])
            return
        await self.app(scope, receive, send)
