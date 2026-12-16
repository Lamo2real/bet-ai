"""AWS Lambda entry point: the FastAPI app behind API Gateway (HTTP API) through Mangum.

Handler path (Terraform ``handler``): ``betai.api.lambda_handler.handler``.

The app is built on the first invocation (a cold start), so a configuration problem shows up as a
clear error in the logs. Database access uses IAM authentication (``DB_HOST DB_NAME DB_USER
DB_REGION``), see ``betai.db.session``.

Each API invocation sets a request deadline from ``context.get_remaining_time_in_millis()``, so
connecting to an Aurora cluster that is waking up after an auto-pause gives up a few seconds before
the Lambda timeout (29 s) and answers 503 ``DATABASE_WAKING`` instead of being cut off (which API
Gateway reports as a bare 500, and which also throws the warm Lambda instance away). See
``betai.db.waking``.

Operations events: a direct ``Lambda:Invoke`` (never an HTTP request) with
``{"betaiAction": "migrate"}`` runs the Alembic migrations, and ``{"betaiAction": "seed"}`` builds
the DEMO data (refused when ``STAGE=prod``). Only principals allowed to invoke the function can
send them; API Gateway events have a different shape and are never treated as actions.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

log = logging.getLogger("betai.api")

_lock = threading.Lock()
_mangum: Any = None


def _build() -> Any:
    from mangum import Mangum

    from betai.api.app import create_app

    # lifespan="off": migrations and seeding are explicit operations on AWS, not cold-start work.
    return Mangum(create_app(), lifespan="off")


def _operation(action: str) -> dict[str, Any]:
    from betai.db.migrate import migrate
    from betai.db.session import get_engine, get_session_factory
    from betai.util import system_clock

    if action == "migrate":
        migrate(get_engine())
        return {"ok": True, "action": "migrate"}
    if action == "seed":
        if os.environ.get("STAGE", "").lower() == "prod":
            return {"ok": False, "action": "seed", "error": "Refusing to seed DEMO data when STAGE=prod."}
        from betai.seed.demo import ensure_demo_data

        with get_session_factory()() as session:
            summary = ensure_demo_data(session, system_clock(), log=log.info)
        return {"ok": True, "action": "seed", "skipped": summary.skipped}
    return {"ok": False, "error": f"Unknown action {action!r}."}


def deadline_from_context(context: Any, clock: Any = time.monotonic) -> float | None:
    """The ``clock()`` moment this invocation must end by, or None outside Lambda."""
    remaining = getattr(context, "get_remaining_time_in_millis", None)
    if not callable(remaining):
        return None
    try:
        millis = float(remaining())
    except (TypeError, ValueError):
        return None
    return float(clock()) + millis / 1000.0


def handler(event: Any, context: Any) -> Any:
    global _mangum
    if isinstance(event, dict) and "betaiAction" in event and "requestContext" not in event:
        return _operation(str(event["betaiAction"]))
    from betai.db.waking import set_request_deadline

    set_request_deadline(deadline_from_context(context))
    try:
        if _mangum is None:
            with _lock:
                if _mangum is None:
                    _mangum = _build()  # a failed start is not cached: the next request tries again
        return _mangum(event, context)
    finally:
        set_request_deadline(None)
