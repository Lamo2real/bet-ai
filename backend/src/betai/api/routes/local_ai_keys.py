"""Stand-in for the "AI keys" function, for local development only.

On AWS ``/v1/admin/ai-keys`` is served by a separate Lambda that writes to Secrets Manager
(``betai.ai.keys_admin``). Locally the key is kept in memory for the in-process analyst
(``AI_MODE=inline``) and is gone when the server stops. Same answers, same rules: only the
administrator may call, a key is never shown again (only "set" and the last 4 characters).
This router is registered only when ``STAGE=local`` (see ``create_app``).
"""

from __future__ import annotations

import datetime as dt
from typing import Any

from fastapi import APIRouter, Body, Depends, Path
from fastapi.responses import JSONResponse

from betai.ai.keys_admin import Refused, check_key, key_view, provider_from_slug
from betai.api.auth import require_admin
from betai.api.deps import AppContext, get_ctx
from betai.core.ai_models import AI_PROVIDER_KEYS, AiProvider

router = APIRouter(dependencies=[Depends(require_admin)], include_in_schema=False)

_status: dict[AiProvider, tuple[str, str]] = {}


def _view(provider: AiProvider) -> dict[str, Any]:
    hit = _status.get(provider)
    return key_view(provider, hit is not None, hit[0] if hit else None, hit[1] if hit else None)


def _refused(e: Refused) -> JSONResponse:
    return JSONResponse({"error": {"code": e.code, "message": e.message}}, status_code=e.status)


@router.get("/v1/admin/ai-keys")
def status() -> dict[str, Any]:
    return {"keys": [_view(p) for p in AI_PROVIDER_KEYS]}


@router.post("/v1/admin/ai-keys/{provider}", response_model=None)
def put(
    provider: str = Path(max_length=32),
    body: dict[str, Any] = Body(default_factory=dict),
    ctx: AppContext = Depends(get_ctx),
) -> dict[str, Any] | JSONResponse:
    try:
        p = provider_from_slug(provider)
        key = check_key(body.get("key"))
    except Refused as e:
        return _refused(e)
    if ctx.ai_local_keys is not None:
        ctx.ai_local_keys.set(p, key)
    _status[p] = (key[-4:], ctx.now().astimezone(dt.UTC).isoformat())
    return _view(p)


@router.delete("/v1/admin/ai-keys/{provider}", response_model=None)
def clear(
    provider: str = Path(max_length=32), ctx: AppContext = Depends(get_ctx)
) -> dict[str, Any] | JSONResponse:
    try:
        p = provider_from_slug(provider)
    except Refused as e:
        return _refused(e)
    if ctx.ai_local_keys is not None:
        ctx.ai_local_keys.set(p, None)
    _status.pop(p, None)
    return _view(p)
