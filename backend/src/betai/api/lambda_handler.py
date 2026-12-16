"""AWS Lambda entry point: the FastAPI app behind API Gateway (HTTP API) through Mangum.

Handler path (Terraform ``handler``): ``betai.api.lambda_handler.handler``.

The app is built on the first invocation (a cold start), so a configuration problem shows up as a
clear error in the logs. Database access uses IAM authentication (``DB_HOST DB_NAME DB_USER
DB_REGION``), see ``betai.db.session``.

Operations events: a direct ``Lambda:Invoke`` (never an HTTP request) with
``{"betaiAction": "migrate"}`` runs the Alembic migrations, and ``{"betaiAction": "seed"}`` builds
the DEMO data (refused when ``STAGE=prod``). Only principals allowed to invoke the function can
send them; API Gateway events have a different shape and are never treated as actions.
"""

from __future__ import annotations

import logging
import threading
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
        from betai.seed.demo import SeedRefused, ensure_demo_data, refuse_in_prod

        try:
            refuse_in_prod(None)  # before a database connection is set up
            with get_session_factory()() as session:
                summary = ensure_demo_data(session, system_clock(), log=log.info)
        except SeedRefused as refused:
            return {"ok": False, "action": "seed", "error": str(refused)}
        return {"ok": True, "action": "seed", "skipped": summary.skipped}
    return {"ok": False, "error": f"Unknown action {action!r}."}


def handler(event: Any, context: Any) -> Any:
    global _mangum
    if isinstance(event, dict) and "betaiAction" in event and "requestContext" not in event:
        return _operation(str(event["betaiAction"]))
    if _mangum is None:
        with _lock:
            if _mangum is None:
                _mangum = _build()  # a failed start is not cached: the next request tries again
    return _mangum(event, context)
