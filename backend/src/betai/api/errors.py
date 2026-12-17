"""One error shape for everything: ``{"error": {"code", "message", "details"?}}``.

Messages are written for a non-expert. Internal details are logged, never sent.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from betai.core.schemas import ApiError
from betai.core.state_machine import IllegalTransitionError
from betai.db.waking import RETRY_AFTER_SECONDS, DatabaseWakingError

log = logging.getLogger("betai.api")

VALIDATION_MESSAGE = (
    "Some of the information sent is not valid, so nothing was changed. Check the details and try again."
)
UNEXPECTED_MESSAGE = "Something went wrong on our side. Please try again in a moment."
RATE_LIMITED_MESSAGE = "Too many requests. Please wait a minute and try again."
PAYLOAD_TOO_LARGE_MESSAGE = "That request is too big."
DATABASE_WAKING_MESSAGE = (
    "The server is waking up after a quiet spell. This takes about 15 seconds. Please try again in a moment."
)

_ERROR_DESCRIPTIONS = {
    400: "The request is not valid. Nothing was changed.",
    401: "Not signed in.",
    404: "Not found.",
    409: "The action conflicts with the current state.",
    429: "Too many requests.",
    500: "Something went wrong on our side.",
    503: (
        "DATABASE_WAKING: the database is waking up after an idle pause. "
        "Retry-After says how many seconds to wait."
    ),
}


def _documented(*codes: int) -> dict[int | str, dict[str, object]]:
    return {code: {"model": ApiError, "description": _ERROR_DESCRIPTIONS[code]} for code in codes}


#: Error answers documented in the OpenAPI file for routes that need a signed-in user (the sign-in
#: check reads the database, so a waking database answers 503).
ERROR_RESPONSES = _documented(400, 401, 404, 409, 429, 503, 500)
#: The same for routes anyone may call (health, app constants): no sign-in, nothing to find or conflict.
PUBLIC_ERROR_RESPONSES = _documented(400, 429, 500)


class ApiHttpError(Exception):
    """HTTP error carrying an ApiError code and a plain-language message."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Any = None,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = dict(headers) if headers else None


def not_found(what: str) -> ApiHttpError:
    return ApiHttpError(
        404,
        "NOT_FOUND",
        f"We could not find that {what}. It may have been removed. Please reload the page.",
    )


def conflict(code: str, message: str) -> ApiHttpError:
    return ApiHttpError(409, code, message)


def bad_request(message: str, details: Any = None) -> ApiHttpError:
    return ApiHttpError(400, "VALIDATION_ERROR", message, details)


def error_body(code: str, message: str, details: Any = None) -> dict[str, Any]:
    body: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        body["details"] = details
    return {"error": body}


def error_response(
    status: int,
    code: str,
    message: str,
    details: Any = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(status_code=status, content=error_body(code, message, details), headers=headers)


def _path(loc: tuple[Any, ...] | list[Any], *, drop_source: bool) -> str:
    parts = list(loc)
    if drop_source and parts and parts[0] in ("body", "query", "path", "header", "cookie"):
        parts = parts[1:]
    return ".".join(str(p) for p in parts) or "(body)"


def validation_details(exc: ValidationError) -> list[dict[str, str]]:
    return [{"path": _path(e["loc"], drop_source=False), "message": e["msg"]} for e in exc.errors()]


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiHttpError)
    async def _api_error(_req: Request, exc: ApiHttpError) -> JSONResponse:
        if exc.status_code >= 500:
            log.error("request failed: %s", exc.message)
        return error_response(exc.status_code, exc.code, exc.message, exc.details, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _request_validation(_req: Request, exc: RequestValidationError) -> JSONResponse:
        errors = exc.errors()
        if any(e.get("type") == "json_invalid" for e in errors):
            return error_response(400, "VALIDATION_ERROR", "The request body is not valid JSON.")
        details = [{"path": _path(e["loc"], drop_source=True), "message": str(e["msg"])} for e in errors]
        return error_response(400, "VALIDATION_ERROR", VALIDATION_MESSAGE, details)

    @app.exception_handler(ValidationError)
    async def _model_validation(_req: Request, exc: ValidationError) -> JSONResponse:
        return error_response(400, "VALIDATION_ERROR", VALIDATION_MESSAGE, validation_details(exc))

    @app.exception_handler(IllegalTransitionError)
    async def _illegal(_req: Request, exc: IllegalTransitionError) -> JSONResponse:
        log.error("illegal bet state transition: %s", exc)
        return error_response(
            409, "ILLEGAL_STATE_CHANGE", "This bet cannot change like that. Nothing was changed."
        )

    @app.exception_handler(DatabaseWakingError)
    async def _waking(_req: Request, exc: DatabaseWakingError) -> JSONResponse:
        # Raised while opening a connection, before that connection ran any statement.
        log.warning("database waking: %s", exc)
        return error_response(
            503,
            "DATABASE_WAKING",
            DATABASE_WAKING_MESSAGE,
            headers={"Retry-After": str(RETRY_AFTER_SECONDS), "Cache-Control": "no-store"},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http(_req: Request, exc: StarletteHTTPException) -> JSONResponse:
        status = exc.status_code
        if status == 404:
            return error_response(404, "NOT_FOUND", "There is nothing at this address.")
        if status == 405:
            return error_response(405, "METHOD_NOT_ALLOWED", "That action is not allowed here.")
        if status == 413:
            return error_response(413, "PAYLOAD_TOO_LARGE", PAYLOAD_TOO_LARGE_MESSAGE)
        if status == 415:
            return error_response(415, "UNSUPPORTED_MEDIA_TYPE", "Please send the request as JSON.")
        if status == 429:
            return error_response(429, "RATE_LIMITED", RATE_LIMITED_MESSAGE)
        if 400 <= status < 500:
            return error_response(status, "BAD_REQUEST", "The request could not be understood.")
        log.error("http error %s", status)
        return error_response(500, "INTERNAL_ERROR", UNEXPECTED_MESSAGE)

    @app.exception_handler(Exception)
    async def _unexpected(_req: Request, exc: Exception) -> JSONResponse:
        log.error("unexpected error: %s", type(exc).__name__, exc_info=exc)
        return error_response(500, "INTERNAL_ERROR", UNEXPECTED_MESSAGE)
