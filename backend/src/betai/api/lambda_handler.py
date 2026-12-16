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

Seed options (all optional, all refused on prod like the plain seed):

* ``"authSubject": "<cognito sub>"`` seeds for that signed-in user (the user row is created with a
  new id if it does not exist yet; an existing DISABLED or REMOVED user is refused). Without it the
  seed serves every ACTIVE user with a real (non-local) sign-in subject. The local dev user is only
  served when ``STAGE=local``: nobody can sign in as it on AWS.
* ``"refresh": true`` rebuilds a DEMO world that is out of date (no upcoming match or no open tip
  for the target users). Without it an existing complete world is left alone, unless a target user
  has no DEMO data yet.
* ``"reset": true`` allows a rebuild to erase what people did since the last build.

A rebuild keeps every ACTIVE user who already had DEMO data and never deletes user rows, but it
erases every user's bets, decisions, tips, notifications and accounts. So outside ``STAGE=local`` it
is refused (nothing changed, ``ok`` false) while a bet intent is unresolved, when people clicked
ACCEPT BET or DON'T BET since the last build (unless ``reset``), and when it would serve more than
``AWS_SEED_MAX_USERS`` users (the function has 29 s).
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

#: Most users one seed run may build for outside STAGE=local. Measured locally (2026-12-16): about
#: 6 s for one user, 17 s for two, 26 s for three; the API Lambda has 29 s and an Aurora resume adds
#: 13 to 15 s. A larger build is refused before anything is erased.
AWS_SEED_MAX_USERS = 2


class _Refused(Exception):
    pass


def _is_local() -> bool:
    return os.environ.get("STAGE", "").lower() == "local"


def _build() -> Any:
    from mangum import Mangum

    from betai.api.app import create_app

    # lifespan="off": migrations and seeding are explicit operations on AWS, not cold-start work.
    return Mangum(create_app(), lifespan="off")


def _seed_targets(session: Any, auth_subject: str | None, *, local: bool) -> list[str]:
    """User ids the seed serves: the user with this sign-in subject, or every ACTIVE user with a real
    sign-in subject (plus the local dev user, on STAGE=local only). Raises ``_Refused`` for a target
    that is turned off or removed."""
    from sqlalchemy import select

    from betai.db import models as m
    from betai.services.basics import LOCAL_USER, ensure_user
    from betai.util import new_id

    if auth_subject is not None:
        existing = session.scalars(select(m.User).where(m.User.auth_subject == auth_subject)).first()
        if existing is not None and existing.status != "ACTIVE":
            raise _Refused(f"That user is {existing.status}; DEMO data is only built for ACTIVE users.")
        user = ensure_user(session, user_id=new_id(), auth_subject=auth_subject, display_name="You")
        return [user.id]
    others = session.scalars(
        select(m.User.id)
        .where(m.User.auth_subject != LOCAL_USER.id, m.User.id != LOCAL_USER.id, m.User.status == "ACTIVE")
        .order_by(m.User.created_at, m.User.id)
    ).all()
    return [*([LOCAL_USER.id] if local else []), *others]


def _seed(event: dict[str, Any]) -> dict[str, Any]:
    from betai.db.session import get_engine, get_session_factory
    from betai.seed.demo import SeedRefused, demo_seed_lock, ensure_demo_data, refuse_in_prod
    from betai.util import system_clock

    try:
        refuse_in_prod(None)  # before a database connection is set up
    except SeedRefused as refused:
        return {"ok": False, "action": "seed", "error": str(refused)}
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
    reset = event.get("reset", False)
    if not isinstance(reset, bool):
        return {"ok": False, "action": "seed", "error": "reset must be true or false."}

    from betai.services.basics import LOCAL_USER

    local = _is_local()
    with demo_seed_lock(get_engine()), get_session_factory()() as session:
        try:
            targets = _seed_targets(session, auth_subject, local=local)
        except _Refused as exc:
            return {"ok": False, "action": "seed", "error": str(exc)}
        if not targets:
            log.info("No signed-in users yet, so there is nobody to build DEMO data for.")
            return {"ok": True, "action": "seed", "skipped": True, "targetUsers": 0}
        try:
            summary = ensure_demo_data(
                session,
                system_clock(),
                refresh_if_stale=refresh,
                user_ids=targets,
                log=log.info,
                protect_history=not local,
                allow_history_wipe=reset,
                skip_user_ids=() if local else (LOCAL_USER.id,),
                max_users=None if local else AWS_SEED_MAX_USERS,
            )
        except SeedRefused as exc:
            log.warning(str(exc))
            return {"ok": False, "action": "seed", "error": str(exc), "targetUsers": len(targets)}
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
        return _operation(event)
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
