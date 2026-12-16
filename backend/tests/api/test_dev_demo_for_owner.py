"""The signed-in owner on the AWS dev stage gets DEMO data, it can be refreshed, and notification
links open real web pages.

* BE-1: the Lambda seed operation can target a sign-in subject, and without one it serves every
  existing user with a real sign-in subject.
* BE-2: ``{"betaiAction": "seed", "refresh": true}`` rebuilds an out-of-date world.
* F1: every notification link is a route of the web app.

All names and data are fictional DEMO data.
"""

from __future__ import annotations

import ast
import datetime as dt
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select, update

from apihelpers import SEED_NOW, ApiEnv, accept, at, awaiting_tips
from betai.api.auth import TokenClaims
from betai.api.config import CognitoConfig, make_test_config
from betai.db import models as m
from betai.seed.demo import RESET_TABLES, demo_users, has_demo_data
from betai.services.basics import LOCAL_USER, ensure_user

Make = Callable[..., ApiEnv]

SRC = Path(__file__).resolve().parents[2] / "src" / "betai"
POOL = CognitoConfig("eu-north-1_DemoPool", "demo-client")

#: Mirrors the routes in apps/web/src/app/routes.tsx. Keep both in step: a notification link that
#: matches none of these lands on "Page not found".
WEB_ROUTES = (
    r"/",
    r"/picks",
    r"/picks/[^/]+",
    r"/live",
    r"/bets",
    r"/accounts",
    r"/performance",
    r"/settings",
    r"/settings/.+",
    r"/health",
    r"/help",
)


def _is_web_route(link: str) -> bool:
    path = link.split("?", 1)[0].split("#", 1)[0]
    return any(re.fullmatch(p, path) for p in WEB_ROUTES)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


class _Clock:
    def __init__(self, now: dt.datetime) -> None:
        self.now = now

    def __call__(self) -> dt.datetime:
        return self.now


def _wire_lambda(env: ApiEnv, monkeypatch: pytest.MonkeyPatch, clock: _Clock) -> Any:
    """Point the Lambda seed operation at the test database and a fixed clock."""
    import betai.api.lambda_handler as lh
    import betai.db.session as dbs
    import betai.util as util

    monkeypatch.setattr(dbs, "get_engine", lambda *a, **k: env.engine)
    monkeypatch.setattr(dbs, "get_session_factory", lambda *a, **k: env.factory)
    monkeypatch.setattr(util, "system_clock", clock)
    monkeypatch.setenv("STAGE", "dev")
    return lh


def _user_by_subject(env: ApiEnv, subject: str) -> m.User:
    with env.session() as s:
        return s.scalars(select(m.User).where(m.User.auth_subject == subject)).one()


def _open_tips(env: ApiEnv, user_id: str, now: dt.datetime) -> int:
    with env.session() as s:
        return len(
            s.scalars(
                select(m.Recommendation.id).where(
                    m.Recommendation.user_id == user_id,
                    m.Recommendation.status == "AWAITING_USER",
                    m.Recommendation.expires_at > now,
                )
            ).all()
        )


def _has_wallet(env: ApiEnv, user_id: str) -> bool:
    with env.session() as s:
        return has_demo_data(s, user_id)


# ---------------------------------------------------------------------------
# Lambda seed operation
# ---------------------------------------------------------------------------


def test_seed_with_an_auth_subject_builds_demo_data_for_that_user(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    lh = _wire_lambda(env, monkeypatch, _Clock(at(1)))
    with env.session() as s:
        users_before = {u.id: u.auth_subject for u in s.scalars(select(m.User)).all()}

    out = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-1"}, None)
    assert out == {"ok": True, "action": "seed", "skipped": False, "targetUsers": 1}

    owner = _user_by_subject(env, "demo-owner-sub-1")
    assert owner.id != owner.auth_subject  # a real new id, the subject is kept as it is
    assert _has_wallet(env, owner.id) and _open_tips(env, owner.id, at(1)) > 0
    # Nobody can sign in as the local dev user on AWS, so a dev rebuild does not serve it any more.
    # Every existing user row is unchanged.
    assert not _has_wallet(env, LOCAL_USER.id)
    with env.session() as s:
        users_after = {u.id: u.auth_subject for u in s.scalars(select(m.User)).all()}
    assert users_before.items() <= users_after.items()

    # Seeding the same user again does nothing.
    again = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-1"}, None)
    assert again["ok"] is True and again["skipped"] is True


def test_seed_without_a_target_covers_every_existing_signed_in_user(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    lh = _wire_lambda(env, monkeypatch, _Clock(at(1)))
    with env.session() as s:
        cognito_user = ensure_user(
            s, user_id="demo-row-2", auth_subject="demo-cognito-sub-2", display_name="Casey"
        )
    assert not _has_wallet(env, cognito_user.id)

    out = lh.handler({"betaiAction": "seed"}, None)
    assert out["ok"] is True and out["skipped"] is False and out["targetUsers"] == 1

    assert _user_by_subject(env, "demo-cognito-sub-2").id == "demo-row-2"
    assert _has_wallet(env, "demo-row-2") and _open_tips(env, "demo-row-2", at(1)) > 0
    with env.session() as s:
        assert demo_users(s) == ["demo-row-2"]
        # Past paper bets are built through the real flow.
        assert s.scalars(
            select(m.Bet.id).join(m.BetIntent).where(m.BetIntent.user_id == "demo-row-2")
        ).first()


def test_refresh_rebuilds_an_out_of_date_world_with_fresh_tips_and_a_wallet(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory()
    clock = _Clock(SEED_NOW)
    lh = _wire_lambda(env, monkeypatch, clock)
    first = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-3"}, None)
    assert first["ok"] is True and first["skipped"] is False
    owner = _user_by_subject(env, "demo-owner-sub-3")
    assert _open_tips(env, owner.id, SEED_NOW) > 0

    clock.now = SEED_NOW + dt.timedelta(days=4)
    assert _open_tips(env, owner.id, clock.now) == 0
    # Without refresh a complete world is left alone, even when it is out of date.
    stale = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-3"}, None)
    assert stale["ok"] is True and stale["skipped"] is True

    out = lh.handler({"betaiAction": "seed", "refresh": True}, None)
    assert out["ok"] is True and out["skipped"] is False
    assert _user_by_subject(env, "demo-owner-sub-3").id == owner.id
    assert _open_tips(env, owner.id, clock.now) > 0
    assert not _has_wallet(env, LOCAL_USER.id)
    with env.session() as s:
        wallet = s.scalars(
            select(m.BookmakerAccount).where(
                m.BookmakerAccount.user_id == owner.id, m.BookmakerAccount.mode == "PAPER"
            )
        ).one()
        assert wallet.currency == "EUR"
        upcoming = s.scalars(
            select(m.Fixture.id).where(m.Fixture.status == "SCHEDULED", m.Fixture.kickoff_at > clock.now)
        ).all()
        assert upcoming


@pytest.mark.parametrize(
    "event",
    [
        {"betaiAction": "seed"},
        {"betaiAction": "seed", "authSubject": "demo-owner-sub-4"},
        {"betaiAction": "seed", "refresh": True},
        {"betaiAction": "seed", "authSubject": "demo-owner-sub-4", "refresh": True},
    ],
)
def test_every_seed_form_is_refused_on_prod(event: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    import betai.api.lambda_handler as lh

    def _no_database(*_a: Any, **_k: Any) -> Any:
        raise AssertionError("the database must not be touched on prod")

    import betai.db.session as dbs

    monkeypatch.setattr(dbs, "get_engine", _no_database)
    monkeypatch.setattr(dbs, "get_session_factory", _no_database)
    monkeypatch.setenv("STAGE", "prod")
    out = lh.handler(event, None)
    assert out["ok"] is False and "prod" in out["error"]


@pytest.mark.parametrize(
    "event",
    [
        {"betaiAction": "seed", "authSubject": ""},
        {"betaiAction": "seed", "authSubject": 42},
        {"betaiAction": "seed", "authSubject": "x" * 201},
        {"betaiAction": "seed", "refresh": "yes"},
        {"betaiAction": "seed", "reset": 1},
    ],
)
def test_seed_options_are_checked(event: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    import betai.api.lambda_handler as lh

    monkeypatch.setenv("STAGE", "dev")
    assert lh.handler(event, None)["ok"] is False


def test_a_reset_never_deletes_users() -> None:
    assert "users" not in RESET_TABLES and "user_settings" not in RESET_TABLES


# ---------------------------------------------------------------------------
# Who is served, and what a rebuild may erase
# ---------------------------------------------------------------------------


def _set_status(env: ApiEnv, user_id: str, status: str) -> None:
    with env.session() as s:
        s.execute(update(m.User).where(m.User.id == user_id).values(status=status))
        s.commit()


def _rows_of(env: ApiEnv, user_id: str) -> dict[str, int]:
    with env.session() as s:
        return {
            "wallets": len(
                s.scalars(select(m.BookmakerAccount.id).where(m.BookmakerAccount.user_id == user_id)).all()
            ),
            "notifications": len(
                s.scalars(select(m.Notification.id).where(m.Notification.user_id == user_id)).all()
            ),
            "intents": len(s.scalars(select(m.BetIntent.id).where(m.BetIntent.user_id == user_id)).all()),
            "tips": len(
                s.scalars(select(m.Recommendation.id).where(m.Recommendation.user_id == user_id)).all()
            ),
        }


NOTHING = {"wallets": 0, "notifications": 0, "intents": 0, "tips": 0}


def test_the_target_list_on_dev_leaves_out_the_local_dev_user(env_factory: Make) -> None:
    import betai.api.lambda_handler as lh

    env = env_factory(seeded=True)
    with env.session() as s:
        ensure_user(s, user_id="demo-row-6", auth_subject="demo-cognito-sub-6", display_name="Robin")
        assert lh._seed_targets(s, None, local=False) == ["demo-row-6"]
        assert lh._seed_targets(s, None, local=True) == [LOCAL_USER.id, "demo-row-6"]


@pytest.mark.parametrize("status", ["DISABLED", "REMOVED"])
def test_a_turned_off_or_removed_user_gets_no_demo_data(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    """docs/MULTITENANCY.md: a turned-off account gets no new bet intents without its owner's click,
    and a removed person gets no notifications again."""
    env = env_factory(seeded=True)
    lh = _wire_lambda(env, monkeypatch, _Clock(at(1)))
    with env.session() as s:
        ensure_user(s, user_id="demo-row-7", auth_subject="demo-cognito-sub-7", display_name="Sam")
        ensure_user(s, user_id="demo-row-8", auth_subject="demo-cognito-sub-8", display_name="Alex")
    _set_status(env, "demo-row-8", status)

    out = lh.handler({"betaiAction": "seed"}, None)
    assert out["ok"] is True and out["skipped"] is False and out["targetUsers"] == 1
    assert _has_wallet(env, "demo-row-7")
    assert _rows_of(env, "demo-row-8") == NOTHING

    # A user who had DEMO data and was turned off afterwards is not rebuilt either.
    _set_status(env, "demo-row-7", status)
    with env.session() as s:
        ensure_user(s, user_id="demo-row-9", auth_subject="demo-cognito-sub-9", display_name="Jo")
    again = lh.handler({"betaiAction": "seed"}, None)
    assert again["ok"] is True and again["skipped"] is False and again["targetUsers"] == 1
    assert _has_wallet(env, "demo-row-9")
    assert _rows_of(env, "demo-row-7") == NOTHING
    assert _rows_of(env, "demo-row-8") == NOTHING
    with env.session() as s:
        assert demo_users(s) == ["demo-row-9"]

    # Naming a turned-off user is refused.
    named = lh.handler({"betaiAction": "seed", "authSubject": "demo-cognito-sub-8"}, None)
    assert named["ok"] is False and status in named["error"]
    assert _rows_of(env, "demo-row-8") == NOTHING


def test_a_rebuild_never_erases_what_people_did_unless_asked(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    lh = _wire_lambda(env, monkeypatch, _Clock(at(2)))
    tips = awaiting_tips(env)
    status, body = accept(env, tips[0])  # a real ACCEPT BET click after the build
    assert status == 200 and body["outcome"] == "SUBMITTED", body
    assert (
        env.client.post(f"/v1/recommendations/{tips[1].id}/reject", json={"reason": "TOO_RISKY"}).status_code
        == 200
    )  # a real DON'T BET
    before = _rows_of(env, LOCAL_USER.id)

    # A new person has no DEMO data, which would need a rebuild: refused, nothing changed.
    out = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-10"}, None)
    assert out["ok"] is False and "reset" in out["error"] and "Nothing was changed" in out["error"]
    assert _rows_of(env, LOCAL_USER.id) == before
    assert not _has_wallet(env, _user_by_subject(env, "demo-owner-sub-10").id)
    stale = lh.handler({"betaiAction": "seed", "refresh": True}, None)
    assert stale["ok"] is False and _rows_of(env, LOCAL_USER.id) == before

    # An intent with an unclear answer blocks even a reset: it must be reconciled first.
    with env.session() as s:
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.recommendation_id == tips[0].id)
            .values(state="SUBMISSION_UNKNOWN")
        )
        s.commit()
    unclear = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-10", "reset": True}, None)
    assert unclear["ok"] is False and "SUBMISSION_UNKNOWN" in unclear["error"]
    assert _rows_of(env, LOCAL_USER.id) == before
    with env.session() as s:
        s.execute(
            update(m.BetIntent)
            .where(m.BetIntent.recommendation_id == tips[0].id)
            .values(state="BOOKMAKER_ACCEPTED")
        )
        s.commit()

    # With "reset": true the owner asks for the erase on purpose.
    done = lh.handler({"betaiAction": "seed", "authSubject": "demo-owner-sub-10", "reset": True}, None)
    assert done["ok"] is True and done["skipped"] is False
    assert _has_wallet(env, _user_by_subject(env, "demo-owner-sub-10").id)
    with env.session() as s:
        assert (
            s.scalars(select(m.BetIntent.id).where(m.BetIntent.recommendation_id == tips[0].id)).first()
            is None
        )


def test_a_build_for_too_many_users_is_refused_before_anything_is_erased(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = env_factory(seeded=True)
    lh = _wire_lambda(env, monkeypatch, _Clock(at(1)))
    with env.session() as s:
        for i in range(lh.AWS_SEED_MAX_USERS + 1):
            ensure_user(
                s, user_id=f"demo-row-1{i}", auth_subject=f"demo-cognito-sub-1{i}", display_name="Kim"
            )
    before = _rows_of(env, LOCAL_USER.id)
    out = lh.handler({"betaiAction": "seed"}, None)
    assert out["ok"] is False and "at most" in out["error"]
    assert _rows_of(env, LOCAL_USER.id) == before
    assert not _has_wallet(env, "demo-row-10")


# ---------------------------------------------------------------------------
# A Cognito user on dev
# ---------------------------------------------------------------------------


class _FakeVerifier:
    def __init__(self, sub: str) -> None:
        self.sub = sub

    def verify(self, token: str) -> TokenClaims:
        if token != "demo-token":
            raise ValueError("bad token")
        return TokenClaims(sub=self.sub, username="casey")


AUTH = {"authorization": "Bearer demo-token"}


def test_a_new_cognito_user_on_dev_sees_tips_a_paper_wallet_and_notifications_after_the_seed(
    env_factory: Make, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The sign-in itself builds nothing (a rebuild is too slow for the request path, see
    docs/DEPLOYMENT.md). The seed operation that follows (as the pipeline runs it after a dev
    apply) covers the new user."""
    cfg = make_test_config(stage="dev", auth_mode="cognito", cognito=POOL)
    env = env_factory(seeded=True, config=cfg, verifier=_FakeVerifier("demo-new-sub-5"))

    first = env.client.get("/v1/recommendations", headers=AUTH)
    assert first.status_code == 200 and first.json()["recommendations"] == []

    lh = _wire_lambda(env, monkeypatch, _Clock(at(1)))
    out = lh.handler({"betaiAction": "seed", "refresh": True}, None)
    assert out["ok"] is True and out["skipped"] is False

    # The resolver cached the user id at the first request; it is still the same row.
    tips = env.client.get("/v1/recommendations", params={"status": "AWAITING_USER"}, headers=AUTH)
    assert tips.status_code == 200, tips.text
    assert len(tips.json()["recommendations"]) > 0

    accounts = env.client.get("/v1/accounts", headers=AUTH).json()["accounts"]
    paper = [a for a in accounts if a["displayName"] == "Paper wallet"]
    assert len(paper) == 1 and paper[0]["dataSource"] == "DEMO"
    assert paper[0]["balance"]["currency"] == "EUR"

    notes = env.client.get("/v1/notifications", headers=AUTH).json()["notifications"]
    assert notes and all(_is_web_route(n["link"]) for n in notes if n.get("link"))

    # The local dev user is not served on dev (nobody can sign in as it there).
    assert not _has_wallet(env, LOCAL_USER.id)


# ---------------------------------------------------------------------------
# F1: notification links
# ---------------------------------------------------------------------------


def test_every_notification_link_opens_a_web_page(env_factory: Make) -> None:
    from betai.services.settlement import settle_paper_bets

    env = env_factory(seeded=True)
    tip = awaiting_tips(env)[0]
    status, body = accept(env, tip)
    assert status == 200, body
    with env.session() as s:
        settle_paper_bets(s, LOCAL_USER.id, at(60 * 24 * 4))
        s.commit()
        rows = s.scalars(select(m.Notification)).all()
    kinds = {n.kind for n in rows}
    assert {"NEW_RECOMMENDATION", "BET_ACCEPTED", "LINEUP_CHANGE"} <= kinds
    links = {n.link for n in rows if n.link}
    assert links
    bad = sorted(link for link in links if not _is_web_route(link))
    assert bad == []


def test_every_notification_link_in_the_code_is_a_web_route() -> None:
    """Scan every ``notify(..., link=...)`` in the backend, so links on rare paths are checked too."""
    found: list[str] = []
    for path in SRC.rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            for kw in node.keywords:
                if kw.arg != "link":
                    continue
                if isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                    found.append(kw.value.value)
                elif isinstance(kw.value, ast.JoinedStr):
                    found.append(
                        "".join(
                            v.value if isinstance(v, ast.Constant) else "demo-id" for v in kw.value.values
                        )
                    )
    assert found, "expected notify calls with a link"
    assert sorted(link for link in found if not _is_web_route(link)) == []
