"""AWS Lambda entry point: the FastAPI app behind API Gateway (HTTP API) through Mangum.

Handler path (Terraform ``handler``): ``betai.api.lambda_handler.handler``.

The app is built on the first invocation (a cold start), so a configuration problem shows up as a
clear error in the logs. Database access uses IAM authentication (``DB_HOST DB_NAME DB_USER
DB_REGION``), see ``betai.db.session``.

Operations events: a direct ``Lambda:Invoke`` (never an HTTP request) with
``{"betaiAction": "migrate"}`` runs the Alembic migrations, and ``{"betaiAction": "seed"}`` builds
the DEMO data (refused when ``STAGE=prod``). Only principals allowed to invoke the function can
send them; API Gateway events have a different shape and are never treated as actions.

Seed options (both optional, both refused on prod like the plain seed):

* ``"authSubject": "<cognito sub>"`` seeds for that signed-in user (the user row is created with a
  new id if it does not exist yet). Without it the seed serves the local dev user plus every
  existing user with a real (non-local) sign-in subject.
* ``"refresh": true`` rebuilds a DEMO world that is out of date (no upcoming match or no open tip
  for the target users). Without it an existing complete world is left alone, unless a target user
  has no DEMO data yet.

A rebuild keeps every user who already had DEMO data, and never deletes user rows.
"""

from __future__ import annotations

import logging
import os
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


def _seed_targets(session: Any, auth_subject: str | None) -> list[str]:
    """User ids the seed serves: the user with this sign-in subject, or the local dev user plus every
    user with a real sign-in subject."""
    from sqlalchemy import select

    from betai.db import models as m
    from betai.services.basics import LOCAL_USER, ensure_user
    from betai.util import new_id

    if auth_subject is not None:
        user = ensure_user(session, user_id=new_id(), auth_subject=auth_subject, display_name="You")
        return [user.id]
    others = session.scalars(
        select(m.User.id).where(m.User.auth_subject != LOCAL_USER.id).order_by(m.User.created_at, m.User.id)
    ).all()
    return [LOCAL_USER.id, *(u for u in others if u != LOCAL_USER.id)]


def _seed(event: dict[str, Any]) -> dict[str, Any]:
    from betai.db.session import get_engine, get_session_factory
    from betai.seed.demo import demo_seed_lock, ensure_demo_data
    from betai.util import system_clock

    if os.environ.get("STAGE", "").lower() == "prod":
        return {"ok": False, "action": "seed", "error": "Refusing to seed DEMO data when STAGE=prod."}
    auth_subject = event.get("authSubject")
    if auth_subject is not None and (
        not isinstance(auth_subject, str) or not auth_subject.strip() or len(auth_subject) > 200
    ):
        return {
            "ok": False,
            "action": "seed",
            "error": "authSubject must be a non-empty text of at most 200 characters.",
        }
    refresh = event.get("refresh", False)
    if not isinstance(refresh, bool):
        return {"ok": False, "action": "seed", "error": "refresh must be true or false."}

    with demo_seed_lock(get_engine()), get_session_factory()() as session:
        targets = _seed_targets(session, auth_subject)
        summary = ensure_demo_data(
            session, system_clock(), refresh_if_stale=refresh, user_ids=targets, log=log.info
        )
    return {"ok": True, "action": "seed", "skipped": summary.skipped, "targetUsers": len(targets)}


def _operation(event: dict[str, Any]) -> dict[str, Any]:
    from betai.db.migrate import migrate
    from betai.db.session import get_engine

    action = str(event.get("betaiAction"))
    if action == "migrate":
        migrate(get_engine())
        return {"ok": True, "action": "migrate"}
    if action == "seed":
        return _seed(event)
    return {"ok": False, "error": f"Unknown action {action!r}."}


def handler(event: Any, context: Any) -> Any:
    global _mangum
    if isinstance(event, dict) and "betaiAction" in event and "requestContext" not in event:
        return _operation(event)
    if _mangum is None:
        with _lock:
            if _mangum is None:
                _mangum = _build()  # a failed start is not cached: the next request tries again
    return _mangum(event, context)
