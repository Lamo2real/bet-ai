"""Person A can never read or change person B's data, through any route a normal person uses.

Both people have a DEMO paper wallet, tips, past paper bets, notifications and one AI analysis. Every
list holds only the caller's own rows, every lookup by another person's id is a plain 404, and
nothing Bob does changes what Alice sees.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

from mangum import Mangum
from sqlalchemy import func, select

from apihelpers import SEED_NOW, ApiEnv, accept_body, at, parse
from betai.api.app import create_app
from betai.api.config import CognitoConfig, make_test_config
from betai.core.schemas import Recommendation
from betai.db import models as m
from betai.seed.demo import seed_demo
from betai.util import new_id

Make = Callable[..., ApiEnv]
POOL = CognitoConfig("eu-north-1_TestPool", "client-123")
CFG = make_test_config(stage="dev", auth_mode="cognito-gateway", cognito=POOL)


def _claims(sub: str, name: str) -> dict[str, str]:
    return {
        "sub": sub,
        "iss": POOL.issuer,
        "client_id": POOL.client_id,
        "token_use": "access",
        "username": name,
        "exp": str(int(time.time()) + 600),
    }


ALICE, BOB = _claims("alice-sub", "alice"), _claims("bob-sub", "bob")


def _call(env: ApiEnv, who: dict[str, str], method: str, path: str, body: Any = None) -> tuple[int, Any]:
    route, _, query = path.partition("?")
    event = {
        "version": "2.0",
        "routeKey": f"{method} {route}",
        "rawPath": route,
        "rawQueryString": query,
        "headers": {"host": "api.example.com", "content-type": "application/json"},
        "requestContext": {
            "http": {"method": method, "path": route, "sourceIp": "203.0.113.9", "protocol": "HTTP/1.1"},
            "stage": "$default",
            "authorizer": {"jwt": {"claims": who, "scopes": None}},
        },
        "body": json.dumps(body) if body is not None else None,
        "isBase64Encoded": False,
    }
    app = create_app(CFG, session_factory=lambda: env.factory, now=lambda: at(1))
    res = Mangum(app, lifespan="off")(event, None)
    raw = res["body"]
    return res["statusCode"], (json.loads(raw) if raw else None)


class World:
    """Alice and Bob, each with a full DEMO world and one stored AI analysis."""

    def __init__(self, env: ApiEnv) -> None:
        self.env = env
        self.id = {c["sub"]: _call(env, c, "GET", "/v1/me")[1]["id"] for c in (ALICE, BOB)}
        with env.session() as s:
            seed_demo(s, SEED_NOW, user_ids=[self.id["alice-sub"], self.id["bob-sub"]])
        with env.session() as s:
            for sub in ("alice-sub", "bob-sub"):
                rec = s.scalars(
                    select(m.Recommendation).where(m.Recommendation.user_id == self.id[sub])
                ).first()
                assert rec is not None
                s.add(
                    m.AiAnalysis(
                        id=new_id(),
                        user_id=self.id[sub],
                        recommendation_id=rec.id,
                        kind="READ",
                        provider="ANTHROPIC",
                        model_id="test-model",
                        status="DONE",
                        created_at=SEED_NOW,
                        result={"answer": f"private to {sub}"},
                    )
                )
            s.commit()

    def get(self, who: dict[str, str], path: str) -> Any:
        status, body = _call(self.env, who, "GET", path)
        assert status == 200, (path, status, body)
        return body

    def picks(self, who: dict[str, str]) -> list[Recommendation]:
        body = self.get(who, "/v1/recommendations?status=AWAITING_USER")
        return [parse(Recommendation, r) for r in body["recommendations"]]

    def ids(self, table: Any, sub: str) -> set[str]:
        with self.env.session() as s:
            return set(s.scalars(select(table.id).where(table.user_id == self.id[sub])))


def _world(env_factory: Make) -> World:
    return World(env_factory())


def test_every_list_holds_only_the_callers_own_rows(env_factory: Make) -> None:
    w = _world(env_factory)
    lists = (
        ("/v1/bets", "bets", m.BetIntent),
        ("/v1/notifications", "notifications", m.Notification),
        ("/v1/accounts", "accounts", m.BookmakerAccount),
    )
    for who, mine, theirs in ((ALICE, "alice-sub", "bob-sub"), (BOB, "bob-sub", "alice-sub")):
        for path, key, table in lists:
            got = {row["id"] for row in w.get(who, path)[key]}
            got.discard("cloudbet-read-only")  # a fixed read-only feed entry, not anybody's row
            assert got, f"{path} should not be empty for {mine}"
            own = w.ids(table, mine)
            other = w.ids(table, theirs)
            assert got <= own and not (got & other), (path, mine)
        recs = {r.id for r in w.picks(who)}
        assert recs and recs <= w.ids(m.Recommendation, mine)
        assert not recs & w.ids(m.Recommendation, theirs)


def test_another_persons_id_is_a_plain_404_on_every_lookup(env_factory: Make) -> None:
    w = _world(env_factory)
    bob_pick = w.picks(BOB)[0]
    with w.env.session() as s:
        bob_bet = s.scalars(select(m.BetIntent.id).where(m.BetIntent.user_id == w.id["bob-sub"])).first()
        bob_note = s.scalars(
            select(m.Notification.id).where(m.Notification.user_id == w.id["bob-sub"])
        ).first()
        bob_analysis = s.scalars(select(m.AiAnalysis).where(m.AiAnalysis.user_id == w.id["bob-sub"])).one()
        alice_pick_id = s.scalars(
            select(m.Recommendation.id).where(m.Recommendation.user_id == w.id["alice-sub"])
        ).first()
    assert bob_bet and bob_note and alice_pick_id
    reads = (
        f"/v1/bets/{bob_bet}",
        f"/v1/recommendations/{bob_pick.id}",
        f"/v1/recommendations/{bob_pick.id}/analysis/{bob_analysis.id}",
        # Bob's analysis id under Alice's own pick.
        f"/v1/recommendations/{alice_pick_id}/analysis/{bob_analysis.id}",
    )
    for path in reads:
        status, body = _call(w.env, ALICE, "GET", path)
        assert status == 404, (path, status)
        assert "private to bob-sub" not in json.dumps(body)
    # Her list of analyses of Bob's pick is empty. Asking is covered in tests/ai (the analyst is off here).
    status, body = _call(w.env, ALICE, "GET", f"/v1/recommendations/{bob_pick.id}/analysis")
    assert (status, body) == (200, {"analyses": []})
    assert _call(w.env, ALICE, "POST", f"/v1/notifications/{bob_note}/read")[0] == 404
    assert _call(w.env, ALICE, "POST", f"/v1/recommendations/{bob_pick.id}/reject", {})[0] == 404
    status, _ = _call(
        w.env, ALICE, "POST", f"/v1/recommendations/{bob_pick.id}/accept", accept_body(bob_pick)
    )
    assert status == 404
    with w.env.session() as s:
        assert s.get(m.Notification, bob_note).read_at is None  # type: ignore[union-attr]
        assert s.get(m.Recommendation, bob_pick.id).status == "AWAITING_USER"  # type: ignore[union-attr]
        assert not s.scalars(select(m.BetIntent.id).where(m.BetIntent.recommendation_id == bob_pick.id)).all()


def test_nothing_bob_does_changes_what_alice_sees(env_factory: Make) -> None:
    w = _world(env_factory)
    paths = (
        "/v1/overview",
        "/v1/performance",
        "/v1/bets",
        "/v1/notifications",
        "/v1/accounts",
        "/v1/settings",
        "/v1/recommendations",
        "/v1/ai/usage",
    )
    before = {p: w.get(ALICE, p) for p in paths}
    picks = w.picks(BOB)
    status, _ = _call(w.env, BOB, "POST", f"/v1/recommendations/{picks[0].id}/accept", accept_body(picks[0]))
    assert status == 200
    assert _call(w.env, BOB, "POST", f"/v1/recommendations/{picks[1].id}/reject", {})[0] == 200
    bob_before = w.get(BOB, "/v1/settings")
    assert _call(w.env, BOB, "POST", "/v1/stop", {"stopped": True})[0] == 200
    assert w.get(BOB, "/v1/settings") != bob_before  # the stop took effect for Bob only
    assert _call(w.env, BOB, "PATCH", "/v1/settings", {"appearance": {"textScale": 130}})[0] == 200
    with w.env.session() as s:
        assert (
            s.scalar(
                select(func.count()).select_from(m.BetIntent).where(m.BetIntent.user_id == w.id["bob-sub"])
            )
            > 0
        )
    after = {p: w.get(ALICE, p) for p in paths}
    assert after == before
    # And the other way: Bob's own settings really did change, so the test is not vacuous.
    assert w.get(BOB, "/v1/settings")["appearance"]["textScale"] == 130
    assert w.get(ALICE, "/v1/settings")["appearance"]["textScale"] != 130
