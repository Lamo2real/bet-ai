"""The HTTP API end to end: health, errors, sign-in, settings, tips, read pages and the DEMO seed."""

from __future__ import annotations

import datetime as dt
import re
from collections.abc import Callable
from typing import Any

from sqlalchemy import event, func, select

from apihelpers import ApiEnv, at, awaiting_tips, parse
from betai.api.auth import TokenClaims
from betai.api.config import CognitoConfig, make_test_config
from betai.core.schemas import (
    ApiError,
    BetIntent,
    HealthReport,
    Notification,
    Overview,
    Recommendation,
    Settings,
)
from betai.core.strategies import get_strategy_skill
from betai.db import models as m
from betai.seed.demo import demo_is_stale, ensure_demo_data, is_demo_seeded, seed_demo
from betai.seed.world import DEMO_TEAMS

Make = Callable[..., ApiEnv]


class RejectAll:
    def verify(self, token: str) -> TokenClaims:
        raise ValueError("no")


class GoodTokenOnly:
    def verify(self, token: str) -> TokenClaims:
        if token != "good-token":
            raise ValueError("invalid")
        return TokenClaims(sub="sub-123", username="tester")


COGNITO = make_test_config(stage="dev", auth_mode="cognito", cognito=CognitoConfig("eu-north-1_x", "client"))


def test_health_is_public_and_reports_the_database(env_factory: Make) -> None:
    env = env_factory(config=COGNITO, verifier=RejectAll())
    res = env.client.get("/v1/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "OK" and body["database"] == "OK"
    assert set(body) == {"status", "database", "version", "modelVersion", "timeUtc"}
    assert res.headers["x-content-type-options"] == "nosniff"


def test_unknown_routes_give_a_plain_404_api_error(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.get("/v1/nope")
    assert res.status_code == 404
    assert ApiError.model_validate(res.json()).error.code == "NOT_FOUND"


def test_bad_query_values_give_validation_error_with_details(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.get("/v1/recommendations?minConfidence=abc")
    assert res.status_code == 400
    body = ApiError.model_validate(res.json())
    assert body.error.code == "VALIDATION_ERROR"
    assert isinstance(body.error.details, list)
    assert body.error.details[0]["path"] == "minConfidence"


def test_invalid_json_gives_a_plain_400(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", content="{bad", headers={"content-type": "application/json"})
    assert res.status_code == 400
    body = ApiError.model_validate(res.json())
    assert body.error.code == "VALIDATION_ERROR"
    assert "JSON" in body.error.message


def test_cors_only_allows_the_configured_web_origin(env_factory: Make) -> None:
    env = env_factory()
    ok = env.client.get("/v1/health", headers={"origin": "http://localhost:5173"})
    assert ok.headers["access-control-allow-origin"] == "http://localhost:5173"
    bad = env.client.get("/v1/health", headers={"origin": "https://evil.example"})
    assert "access-control-allow-origin" not in bad.headers
    pre = env.client.options(
        "/v1/settings",
        headers={
            "origin": "http://localhost:5173",
            "access-control-request-method": "PATCH",
            "access-control-request-headers": "content-type,authorization",
        },
    )
    assert pre.status_code == 200
    assert "PATCH" in pre.headers["access-control-allow-methods"]


def test_dev_mode_signs_in_the_single_local_user(env_factory: Make) -> None:
    env = env_factory()
    body = env.client.get("/v1/me").json()
    assert body == {
        "id": "local-user",
        "displayName": "You",
        "email": None,
        "authMode": "dev",
        "role": "ADMIN",
    }


def test_cognito_mode_needs_a_valid_bearer_token_and_maps_sub_to_a_user(env_factory: Make) -> None:
    env = env_factory(config=COGNITO, verifier=GoodTokenOnly())
    none = env.client.get("/v1/me")
    assert none.status_code == 401
    assert ApiError.model_validate(none.json()).error.code == "UNAUTHORIZED"
    bad = env.client.get("/v1/me", headers={"authorization": "Bearer nope"})
    assert bad.status_code == 401
    malformed = env.client.get("/v1/me", headers={"authorization": "Token good-token"})
    assert malformed.status_code == 401
    good = env.client.get("/v1/me", headers={"authorization": "Bearer good-token"})
    assert good.status_code == 200
    assert good.json()["displayName"] == "tester" and good.json()["authMode"] == "cognito"
    with env.session() as s:
        row = s.scalars(select(m.User).where(m.User.auth_subject == "sub-123")).one()
        assert row.display_name == "tester"


def test_every_route_except_health_needs_sign_in(env_factory: Make) -> None:
    env = env_factory(config=COGNITO, verifier=RejectAll())
    paths = [
        ("GET", "/v1/me"),
        ("GET", "/v1/overview"),
        ("GET", "/v1/recommendations"),
        ("GET", "/v1/recommendations/x"),
        ("GET", "/v1/bets"),
        ("GET", "/v1/fixtures"),
        ("GET", "/v1/accounts"),
        ("GET", "/v1/performance"),
        ("GET", "/v1/notifications"),
        ("GET", "/v1/settings"),
        ("GET", "/v1/system/health"),
        ("PATCH", "/v1/settings"),
        ("POST", "/v1/stop"),
        ("POST", "/v1/settings/reset"),
        ("POST", "/v1/notifications/x/read"),
        ("POST", "/v1/recommendations/x/accept"),
        ("POST", "/v1/recommendations/x/reject"),
    ]
    for method, path in paths:
        res = env.client.request(method, path, json={})
        assert res.status_code == 401, (method, path, res.status_code)


def test_settings_get_returns_safe_defaults(env_factory: Make) -> None:
    env = env_factory()
    s = Settings.model_validate(env.client.get("/v1/settings").json())
    assert s.money.mode == "PAPER" and s.money.global_stop is False


def test_settings_patch_deep_merges_and_validates_the_whole_result(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"picks": {"minConfidence": 70}})
    assert res.status_code == 200
    s = Settings.model_validate(res.json())
    assert s.picks.min_confidence == 70
    assert s.picks.min_expected_value == "0.05"
    again = Settings.model_validate(env.client.get("/v1/settings").json())
    assert again.picks.min_confidence == 70


def test_settings_patch_with_an_invalid_value_changes_nothing_and_explains_why(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"picks": {"minConfidence": 0}})
    assert res.status_code == 400
    body = ApiError.model_validate(res.json())
    assert body.error.code == "VALIDATION_ERROR"
    assert "picks.minConfidence" in str(body.error.details)
    assert Settings.model_validate(env.client.get("/v1/settings").json()).picks.min_confidence == 60


def test_settings_patch_rejects_a_body_that_is_not_an_object(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json=[1, 2])
    assert res.status_code == 400
    assert ApiError.model_validate(res.json()).error.code == "VALIDATION_ERROR"


def test_settings_patch_reports_risky_values_in_a_header(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"money": {"limits": {"maxStakePerBet": "80.00"}}})
    assert res.status_code == 200
    assert "x-settings-warnings" in res.headers
    assert (
        "maxStakePerBet" in res.headers["x-settings-warnings"]
        or "%22maxStakePerBet%22" in (res.headers["x-settings-warnings"])
    )


def test_live_mode_cannot_be_switched_on_yet(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"money": {"mode": "LIVE"}})
    assert res.status_code == 400
    body = ApiError.model_validate(res.json())
    assert body.error.code == "VALIDATION_ERROR"
    assert re.search("LIVE", body.error.message)
    assert Settings.model_validate(env.client.get("/v1/settings").json()).money.mode == "PAPER"


def test_settings_reset_restores_safe_values_for_one_section(env_factory: Make) -> None:
    env = env_factory()
    env.client.patch(
        "/v1/settings", json={"picks": {"minConfidence": 90}, "appearance": {"backgroundDim": 50}}
    )
    res = env.client.post("/v1/settings/reset", json={"section": "picks"})
    s = Settings.model_validate(res.json())
    assert s.picks.min_confidence == 60
    assert s.appearance.background_dim == 50
    assert env.client.post("/v1/settings/reset", json={"section": "everything"}).status_code == 400


def test_stop_switches_stop_betting_and_records_an_audit_event_and_a_notification(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.post("/v1/stop", json={"stopped": True})
    assert res.status_code == 200
    assert res.json()["stopped"] is True
    assert Settings.model_validate(env.client.get("/v1/settings").json()).money.global_stop is True
    with env.session() as s:
        assert (
            s.scalars(
                select(func.count()).select_from(m.AuditEvent).where(m.AuditEvent.action == "GLOBAL_STOP_ON")
            ).one()
            == 1
        )
        assert (
            s.scalars(
                select(func.count()).select_from(m.Notification).where(m.Notification.kind == "RISK_LIMIT")
            ).one()
            > 0
        )
    # A reset of Money & Safety never switches STOP BETTING off.
    reset = Settings.model_validate(env.client.post("/v1/settings/reset", json={"section": "money"}).json())
    assert reset.money.global_stop is True
    off = env.client.post("/v1/stop", json={"stopped": False})
    assert off.json()["stopped"] is False and off.json()["settings"]["money"]["globalStop"] is False


def test_settings_changes_to_limits_are_recorded_in_the_limit_history(env_factory: Make) -> None:
    env = env_factory()
    env.client.patch("/v1/settings", json={"money": {"limits": {"maxStakePerBet": "7.00"}}})
    with env.session() as s:
        rows = s.scalars(select(m.RiskLimit).where(m.RiskLimit.limit_key == "maxStakePerBet")).all()
        assert len(rows) == 1 and str(rows[0].value) == "7.00000000"


def test_bankroll_percent_cap_changes_are_recorded_without_a_currency(env_factory: Make) -> None:
    env = env_factory()
    res = env.client.patch("/v1/settings", json={"money": {"limits": {"maxStakePercentOfBankroll": "2.00"}}})
    assert res.status_code == 200, res.text
    with env.session() as s:
        rows = s.scalars(
            select(m.RiskLimit).where(m.RiskLimit.limit_key == "maxStakePercentOfBankroll")
        ).all()
        assert len(rows) == 1
        assert str(rows[0].value) == "2.00000000" and rows[0].currency is None


def _recs(env: ApiEnv, query: str = "") -> list[Recommendation]:
    res = env.client.get(f"/v1/recommendations?{query}")
    assert res.status_code == 200, res.text
    return [parse(Recommendation, r) for r in res.json()["recommendations"]]


def test_lists_engine_made_tips_all_labelled_demo(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    recs = _recs(env)
    assert len(recs) >= 3
    assert all(r.data_source == "DEMO" for r in recs)
    waiting = [r for r in recs if r.status == "AWAITING_USER"]
    assert len(waiting) >= 2
    # Every tip names the strategy whose estimate was checked first, then any others on the same bet.
    assert all(r.strategies and get_strategy_skill(r.strategies[0].key) for r in waiting)
    assert any(r.strategies[0].key == "defender-to-attacker" for r in waiting)
    assert any(r.status == "ACCEPTED" for r in recs)
    assert any(r.status == "REJECTED" for r in recs)


def test_tips_are_sorted_with_awaiting_first(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    order = {"AWAITING_USER": 0, "ACCEPTED": 1, "REJECTED": 2, "EXPIRED": 3, "INVALIDATED": 4}
    ranks = [order[r.status] for r in _recs(env)]
    assert ranks == sorted(ranks)


def test_filters_by_status_market_bookmaker_and_confidence(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    waiting = _recs(env, "status=AWAITING_USER")
    assert waiting and all(r.status == "AWAITING_USER" for r in waiting)
    tackles = _recs(env, "market=PLAYER_TACKLES")
    assert tackles and all(r.market.type == "PLAYER_TACKLES" for r in tackles)
    alpha = _recs(env, "bookmaker=DemoBook%20Alpha")
    assert all(r.quote.bookmaker == "DemoBook Alpha" for r in alpha)
    assert _recs(env, "minConfidence=100") == []
    assert len(_recs(env, "strategy=defender-to-attacker")) > 0
    first = waiting[0]
    assert _recs(env, f"competition={first.fixture.competition}")


def test_detail_includes_evidence_confidence_factors_and_a_demo_risk(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tip = awaiting_tips(env)[0]
    res = env.client.get(f"/v1/recommendations/{tip.id}")
    rec = parse(Recommendation, res.json())
    assert len(rec.tactical_change.evidence) > 2
    assert any(e.kind == "MARKET" for e in rec.tactical_change.evidence)
    assert len(rec.confidence_factors) == 10
    assert re.search("DEMO", " ".join(rec.risks))
    assert env.client.get("/v1/recommendations/does-not-exist").status_code == 404


def test_money_and_odds_are_decimal_strings_on_the_wire(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    raw = env.client.get("/v1/recommendations?status=AWAITING_USER").json()["recommendations"][0]
    assert isinstance(raw["quote"]["odds"], str) and re.fullmatch(r"\d+\.\d{2,}", raw["quote"]["odds"])
    assert isinstance(raw["proposedStake"]["amount"], str)
    assert isinstance(raw["estimatedProbability"], str) and isinstance(raw["expectedValue"], str)
    assert isinstance(raw["confidence"], int)


def test_tips_past_their_expiry_time_come_back_as_expired(env_factory: Make) -> None:
    env = env_factory(seeded=True, now=lambda: at(45))
    recs = _recs(env)
    assert not any(r.status == "AWAITING_USER" for r in recs)
    assert len([r for r in recs if r.status == "EXPIRED"]) >= 2


def test_status_filter_gives_the_same_tips_as_filtering_the_full_list(env_factory: Make) -> None:
    # The status filter runs in the database (services/recommendations._status_prefilter). It must
    # give exactly the tips the full list shows with that status, also once tips have run out of time.
    for now in (None, lambda: at(45)):
        env = env_factory(seeded=True) if now is None else env_factory(seeded=True, now=now)
        everything = _recs(env)
        for status in ("AWAITING_USER", "ACCEPTED", "REJECTED", "EXPIRED", "INVALIDATED"):
            expected = [r.id for r in everything if r.status == status]
            assert [r.id for r in _recs(env, f"status={status}")] == expected, status


def test_status_filter_loads_only_matching_rows(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    statements: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        statements.append(statement.lower())

    event.listen(env.engine, "before_cursor_execute", record)
    try:
        assert _recs(env, "status=AWAITING_USER")
    finally:
        event.remove(env.engine, "before_cursor_execute", record)
    listing = [s for s in statements if "from recommendations" in s and "recommendations.user_id" in s]
    assert listing, statements
    assert "recommendations.status" in listing[0] and "recommendations.expires_at" in listing[0]


def test_status_filter_sends_now_as_utc_even_when_it_is_naive() -> None:
    # effective_status reads a naive `now` as UTC; the SQL filter must do the same, or PostgreSQL
    # would read it in the session time zone.
    from betai.services.recommendations import _status_prefilter

    naive = dt.datetime(2026, 12, 17, 12, 0)
    cond = _status_prefilter("AWAITING_USER", naive)
    sent = [v for v in cond.compile().params.values() if isinstance(v, dt.datetime)]
    assert sent == [dt.datetime(2026, 12, 17, 12, 0, tzinfo=dt.UTC)]


def test_fixtures_show_confirmed_expected_and_unknown_lineups_with_role_changes(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    fixtures: list[dict[str, Any]] = env.client.get("/v1/fixtures").json()["fixtures"]
    assert len(fixtures) == 5
    assert all(f["dataSource"] == "DEMO" for f in fixtures)
    confirmed = next(f for f in fixtures if f["lineupStatus"] == "CONFIRMED")
    assert any(
        c["player"]["usualPosition"] == "CB" and c["matchRole"]["position"] == "ST"
        for c in confirmed["roleChanges"]
    )
    expected = [f for f in fixtures if f["lineupStatus"] == "EXPECTED"]
    assert any(any(c["player"]["usualPosition"] == "LB" for c in f["roleChanges"]) for f in expected)
    assert any(f["lineupStatus"] == "UNKNOWN" and f["formationHome"] is None for f in fixtures)
    hours = [
        (dt.datetime.fromisoformat(f["fixture"]["kickoffUtc"].replace("Z", "+00:00")) - at(1)).total_seconds()
        / 3600
        for f in fixtures
    ]
    assert min(hours) >= 1.9 and max(hours) <= 72


def test_overview_matches_the_contract(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    overview = Overview.model_validate(env.client.get("/v1/overview").json())
    assert overview.mode == "PAPER" and overview.data_source == "DEMO"
    assert overview.settled_bets > 0 and overview.awaiting_recommendations > 0
    assert overview.bankroll.currency == "EUR"


def test_bets_list_shows_paper_bets_and_filters_by_mode_and_state(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    bets = env.client.get("/v1/bets?mode=PAPER").json()["bets"]
    assert bets
    assert all(b["mode"] == "PAPER" and b["platformReference"].startswith("PAPER-") for b in bets)
    one = parse(BetIntent, env.client.get(f"/v1/bets/{bets[0]['id']}").json())
    assert one.history[0].from_state is None and one.history[0].to == "CREATED"
    assert env.client.get("/v1/bets?state=SETTLED").json()["bets"]
    assert env.client.get("/v1/bets?mode=LIVE").json()["bets"] == []
    assert env.client.get("/v1/bets?state=BOGUS").status_code == 400


def test_an_unknown_bet_is_a_404(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    assert env.client.get("/v1/bets/nope").status_code == 404


def test_accounts_show_the_paper_wallet_and_locked_demo_bookmakers(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    accounts = env.client.get("/v1/accounts").json()["accounts"]
    wallet = next(a for a in accounts if a["displayName"] == "Paper wallet")
    assert wallet["currency"] == "EUR" and wallet["balance"] is not None
    alpha = next(a for a in accounts if a["provider"] == "DemoBook Alpha")
    placement = next(c for c in alpha["capabilities"] if c["capability"] == "BET_PLACEMENT")
    assert placement["status"] == "PENDING_CREDENTIALS"


def test_performance_warns_about_small_samples(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    perf = env.client.get("/v1/performance").json()
    dta = next(s for s in perf["strategies"] if s["strategyKey"] == "defender-to-attacker")
    assert dta["settled"] > 0 and dta["sampleSizeWarning"] is True
    assert len(perf["calibration"]) == 10


def test_a_notification_can_be_marked_read(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    notes = env.client.get("/v1/notifications").json()["notifications"]
    unread = next(n for n in notes if not n["read"])
    read = Notification.model_validate(env.client.post(f"/v1/notifications/{unread['id']}/read").json())
    assert read.read is True
    assert env.client.post("/v1/notifications/nope/read").status_code == 404


def test_system_health_reports_the_database_integrations_and_feeds(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    health = HealthReport.model_validate(env.client.get("/v1/system/health").json())
    assert health.database == "OK" and len(health.integrations) >= 3
    assert any(f.status == "NOT_CONFIGURED" for f in health.feeds)


def test_seed_is_idempotent_and_rebuilds_only_when_stale(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        assert is_demo_seeded(s)
        again = seed_demo(s, at(1))
        assert again.skipped is True
        assert demo_is_stale(s, at(1)) is False
        assert demo_is_stale(s, at(45)) is True
        rebuilt = ensure_demo_data(s, at(45), refresh_if_stale=True)
        assert rebuilt.skipped is False
        assert rebuilt.upcoming_engine is not None and rebuilt.upcoming_engine.recommended > 0
        assert demo_is_stale(s, at(46)) is False


def test_seed_uses_only_fictional_demo_data(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        for model in (m.Team, m.Player, m.Competition, m.Fixture, m.Market, m.DataProvider, m.OddsSnapshot):
            rows = s.scalars(select(model.data_source)).all()  # type: ignore[attr-defined]
            assert rows and set(rows) == {"DEMO"}, model
        assert s.scalars(select(func.count()).select_from(m.Team)).one() == len(DEMO_TEAMS)
        runs = s.scalars(select(m.StrategyRun.outcome)).all()
        assert {"RECOMMENDED", "NO_BET"} <= set(runs)
    tips = awaiting_tips(env)
    assert tips and all(t.data_source == "DEMO" for t in tips)


def test_seeded_recommendations_come_from_the_engine_not_from_hardcoded_text(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        rec = s.scalars(select(m.Recommendation).where(m.Recommendation.status == "AWAITING_USER")).first()
        assert rec is not None
        run = s.get(m.StrategyRun, rec.strategy_run_id)
        pred = s.get(m.ModelPrediction, rec.model_prediction_id)
        assert run is not None and run.outcome == "RECOMMENDED"
        assert run.strategy_key == rec.strategies[0]["key"]
        # The prediction is the skill's own estimate; the tip may use its blend with the market.
        assert pred is not None and pred.probability == rec.model_probability
        assert rec.estimated_probability == (
            rec.blended_probability if rec.blended_probability is not None else rec.model_probability
        )
        assert rec.model_version == "demo-baseline-0.1.0"


def test_cognito_token_expired_or_wrong_is_never_leaked_to_the_client(env_factory: Make) -> None:
    env = env_factory(config=COGNITO, verifier=RejectAll())
    res = env.client.get("/v1/me", headers={"authorization": "Bearer SECRET-TOKEN-VALUE"})
    assert res.status_code == 401
    assert "SECRET" not in res.text
