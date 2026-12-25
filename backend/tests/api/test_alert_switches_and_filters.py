"""The alert switches and the competition and bookmaker filters in Settings are obeyed.

All data is fictional DEMO data.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from sqlalchemy import delete, select, update

from apihelpers import ApiEnv, accept, at, awaiting_tips
from betai.db import models as m
from betai.seed.advance import advance_demo
from betai.seed.demo import _DemoBuilder, upcoming_demo_fixture_ids
from betai.services.engine import EngineOptions, run_engine
from betai.services.settlement import settle_paper_bets

Make = Callable[..., ApiEnv]


def _patch(env: ApiEnv, patch: dict[str, Any]) -> None:
    res = env.client.patch("/v1/settings", json=patch)
    assert res.status_code == 200, res.text


def _switch(env: ApiEnv, name: str, on: bool) -> None:
    _patch(env, {"alerts": {"triggers": {name: on}}})


def _notes(env: ApiEnv, kind: str) -> list[str]:
    with env.session() as s:
        return list(s.scalars(select(m.Notification.title).where(m.Notification.kind == kind)))


@pytest.mark.parametrize("on", [True, False])
def test_the_bet_result_switch(env_factory: Make, on: bool) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    assert accept(env, rec)[1]["outcome"] == "SUBMITTED"
    _switch(env, "betResult", on)
    with env.session() as s:
        row = s.get(m.Recommendation, rec.id)
        assert row is not None
        s.execute(update(m.Fixture).where(m.Fixture.id == row.fixture_id).values(status="FINISHED"))
        before = len(list(s.scalars(select(m.Notification.id))))
        assert settle_paper_bets(s, row.user_id, at(200)).settled == 1
        s.flush()
        assert len(list(s.scalars(select(m.Notification.id)))) == before + int(on)


@pytest.mark.parametrize("on", [True, False])
def test_the_safety_limit_switch(env_factory: Make, on: bool) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _switch(env, "riskLimit", on)
    _patch(env, {"money": {"limits": {"maxBetsPerDay": 1}}})
    other = next(t for t in awaiting_tips(env) if t.id != rec.id)
    assert accept(env, rec)[1]["outcome"] == "SUBMITTED"
    before = len(_notes(env, "RISK_LIMIT"))
    out = accept(env, other)[1]
    assert (out["outcome"], out["code"]) == ("BLOCKED", "MAX_BETS_PER_DAY")
    assert len(_notes(env, "RISK_LIMIT")) == before + int(on)


def test_a_stop_betting_refusal_is_told_with_the_limit_switch_off(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _switch(env, "riskLimit", False)
    _patch(env, {"money": {"globalStop": True}})
    before = len(_notes(env, "RISK_LIMIT"))
    out = accept(env, rec)[1]
    assert (out["outcome"], out["code"]) == ("BLOCKED", "GLOBAL_STOP"), out
    assert len(_notes(env, "RISK_LIMIT")) == before + 1


@pytest.mark.parametrize("on", [True, False])
def test_the_price_moved_switch(env_factory: Make, on: bool) -> None:
    env = env_factory(seeded=True)
    rec = awaiting_tips(env)[0]
    _switch(env, "oddsMoved", on)
    # The user saw a different price from the one on offer now.
    out = accept(env, rec, odds="99.00")[1]
    assert out["outcome"] == "NEEDS_REAPPROVAL", out
    assert len(_notes(env, "ODDS_MOVED")) == int(on)


@pytest.mark.parametrize("on", [True, False])
def test_the_lineup_switch(env_factory: Make, on: bool) -> None:
    env = env_factory(seeded=True)
    _switch(env, "lineupChange", on)
    with env.session() as s:
        user_id = s.scalars(select(m.Recommendation.user_id).limit(1)).one()
        s.execute(delete(m.Notification))
        builder = _DemoBuilder.resume(s, at(1), user_id)
        # Only the messages at the end of the scenarios are under test.
        builder.user_ids, builder.scenario = [user_id], lambda *_: None  # type: ignore[method-assign]
        builder.upcoming_scenarios([])
        kinds = list(s.scalars(select(m.Notification.kind)))
        assert kinds.count("LINEUP_CHANGE") == (2 if on else 0)


def _run_again(env: ApiEnv) -> list[m.Recommendation]:
    """The engine's picks for the upcoming DEMO matches under the settings saved now."""
    with env.session() as s:
        user_id = s.scalars(select(m.Recommendation.user_id).limit(1)).one()
        before = set(s.scalars(select(m.Recommendation.id)))
        ids = upcoming_demo_fixture_ids(s, at(1))
        run_engine(s, EngineOptions(user_id, at(1), ids, "DEMO"))
        s.flush()
        new = [r for r in s.scalars(select(m.Recommendation)) if r.id not in before]
        s.expunge_all()
        s.rollback()
        return new


def test_picks_keep_to_the_chosen_competitions(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    name = awaiting_tips(env)[0].fixture.competition
    _patch(env, {"picks": {"competitions": ["No such cup"]}})
    assert _run_again(env) == []
    _patch(env, {"picks": {"competitions": [name]}})
    new = _run_again(env)
    assert new
    with env.session() as s:
        for rec in new:
            fixture = s.get(m.Fixture, rec.fixture_id)
            assert fixture is not None
            competition = s.get(m.Competition, fixture.competition_id)
            assert competition is not None and competition.name == name


def test_picks_are_priced_only_at_the_chosen_bookmakers(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tips = awaiting_tips(env)
    chosen = sorted({q.bookmaker for t in tips for q in t.comparable_prices})[0]
    _patch(env, {"picks": {"bookmakers": [chosen]}})
    new = _run_again(env)
    assert new
    with env.session() as s:
        for rec in new:
            selection = s.get(m.MarketSelection, rec.market_selection_id)
            assert selection is not None
            market = s.get(m.Market, selection.market_id)
            assert market is not None
            book = s.get(m.DataProvider, market.bookmaker_provider_id)
            assert book is not None and book.name == chosen
    # Other bookmakers' prices are still there to compare with.
    assert any(rec.comparable_prices for rec in new)


def test_a_filter_that_leaves_nothing_is_fresh_not_an_endless_update(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    _patch(env, {"picks": {"competitions": ["No such cup"]}})
    with env.session() as s:
        user_id = s.scalars(select(m.Recommendation.user_id).limit(1)).one()
        assert advance_demo(s, at(45), user_id, stage="local") == "FRESH"
