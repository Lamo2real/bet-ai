"""Stand-in for the identity function, for local development only.

On AWS ``/v1/admin/identity/...`` is served by a separate Lambda that talks to Cognito
(``betai.admin_identity``). Locally there is no Cognito, so the sign-ins are the users table: the
admin screens and the end-to-end tests work the same way, with nothing sent anywhere. This router is
registered only when ``STAGE=local`` (see ``create_app``).
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.admin_identity.validate import InvalidInput, clean_email, clean_name
from betai.api.auth import require_admin
from betai.api.deps import get_session
from betai.api.errors import bad_request, conflict, not_found
from betai.core.schemas import CamelModel
from betai.db import models as m
from betai.services.basics import ensure_user
from betai.util import iso, new_id

SubPath = Annotated[str, Path(min_length=1, max_length=128)]

router = APIRouter(dependencies=[Depends(require_admin)], include_in_schema=False)


class Invite(CamelModel):
    email: str
    name: str


class Rename(CamelModel):
    name: str


def _view(row: m.User) -> dict[str, object]:
    return {
        "sub": row.auth_subject,
        "email": row.email,
        "name": row.display_name,
        "enabled": row.status == "ACTIVE",
        "status": "CONFIRMED" if row.last_seen_at else "FORCE_CHANGE_PASSWORD",
        "createdAtUtc": iso(row.created_at),
        "isAdmin": row.role == "ADMIN",
    }


@router.get("/v1/admin/identity/users")
def list_sign_ins(session: Session = Depends(get_session)) -> dict[str, object]:
    rows = session.scalars(select(m.User).where(m.User.status != "REMOVED")).all()
    return {"users": [_view(r) for r in rows]}


@router.post("/v1/admin/identity/users", status_code=201)
def invite(body: Invite, session: Session = Depends(get_session)) -> dict[str, object]:
    try:
        email, name = clean_email(body.email), clean_name(body.name)
    except InvalidInput as e:
        raise bad_request(str(e)) from None
    if session.scalars(select(m.User).where(m.User.email == email)).first() is not None:
        raise conflict("ALREADY_EXISTS", "Someone with this email already has a sign-in.")
    ensure_user(session, user_id=new_id(), auth_subject=f"local-{new_id()}", display_name=name, email=email)
    return _view(session.scalars(select(m.User).where(m.User.email == email)).one())


@router.patch("/v1/admin/identity/users/{sub}")
def rename(sub: SubPath, body: Rename, session: Session = Depends(get_session)) -> dict[str, object]:
    try:
        name = clean_name(body.name)
    except InvalidInput as e:
        raise bad_request(str(e)) from None
    row = session.scalars(select(m.User).where(m.User.auth_subject == sub)).first()
    if row is None:
        raise not_found("sign-in")
    row.display_name = name
    session.commit()
    return {"sub": sub, "name": name}


@router.post("/v1/admin/identity/users/{sub}/{action}", status_code=204)
def change(sub: SubPath, action: Literal["enable", "disable", "resend"]) -> Response:
    # Turning off or on is done by the API route; nothing else to do without Cognito.
    return Response(status_code=204)


@router.delete("/v1/admin/identity/users/{sub}", status_code=204)
def delete(sub: SubPath) -> Response:
    return Response(status_code=204)
