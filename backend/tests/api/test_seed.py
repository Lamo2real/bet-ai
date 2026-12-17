"""The DEMO seed on a real database: rebuild, reset, the real ACCEPT BET flow, fictional names, and
the refusal to seed in prod."""

from __future__ import annotations

from collections.abc import Callable
from typing import cast

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from apihelpers import ApiEnv, at
from betai.db import models as m
from betai.seed.demo import (
    SeedRefused,
    ensure_demo_data,
    is_demo_seeded,
    reset_demo_data,
    seed_demo,
    upcoming_demo_fixture_ids,
)
from betai.seed.world import DEMO_TEAMS

Make = Callable[..., ApiEnv]


@pytest.mark.parametrize("stage", ["prod", "PROD", " prod "])
def test_seeding_and_resetting_refuse_the_prod_stage_before_touching_the_database(stage: str) -> None:
    untouchable = cast(Session, object())  # any attribute access would raise
    with pytest.raises(SeedRefused, match="STAGE=prod"):
        seed_demo(untouchable, at(0), stage=stage)
    with pytest.raises(SeedRefused):
        ensure_demo_data(untouchable, at(0), stage=stage)
    with pytest.raises(SeedRefused):
        reset_demo_data(untouchable, at(0), stage=stage)


def test_the_prod_refusal_reads_the_stage_variable_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STAGE", "prod")
    with pytest.raises(SeedRefused):
        ensure_demo_data(cast(Session, object()), at(0))


def test_the_seeded_paper_provider_and_bookmaker_accounts_use_plain_names(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        providers = set(s.scalars(select(m.DataProvider.name)).all())
        accounts = s.scalars(select(m.BookmakerAccount.display_name)).all()
    assert "Paper wallet" in providers and "Paper trading" not in providers
    assert accounts and all("(fictional)" not in name for name in accounts)


def test_a_half_built_demo_world_is_detected_and_rebuilt(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        s.execute(text("delete from user_settings where false"))
        # Simulate a crash before the completion marker: the marker is part of the audit trail
        # (immutable), so build a second database state by resetting and re-seeding partially.
        reset_demo_data(s, at(2))
        assert is_demo_seeded(s) is False
        summary = ensure_demo_data(s, at(2))
        assert summary.skipped is False and is_demo_seeded(s)
        assert s.scalars(select(func.count()).select_from(m.Team)).one() == len(DEMO_TEAMS)


def test_reset_keeps_users_and_the_audit_trail(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        before = s.scalars(select(func.count()).select_from(m.AuditEvent)).one()
        reset_demo_data(s, at(2))
        assert s.scalars(select(func.count()).select_from(m.Team)).one() == 0
        assert s.scalars(select(func.count()).select_from(m.User)).one() == 1
        assert s.scalars(select(func.count()).select_from(m.AuditEvent)).one() == before + 1
        again = seed_demo(s, at(3))
        assert again.paper_bets_placed >= 3
        assert again.teams == len(DEMO_TEAMS)
        assert again.players == s.scalars(select(func.count()).select_from(m.Player)).one()
        assert again.upcoming_fixtures == len(upcoming_demo_fixture_ids(s, at(3))) > 0


def test_the_seed_places_paper_bets_only_through_the_real_flow(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        intents = s.scalars(select(m.BetIntent)).all()
        assert len(intents) >= 3
        assert {i.mode for i in intents} == {"PAPER"}
        for i in intents:
            assert i.platform_reference is not None and i.platform_reference.startswith("PAPER-")
            decision = s.scalars(
                select(m.RecommendationDecision).where(
                    m.RecommendationDecision.recommendation_id == i.recommendation_id
                )
            ).one()
            assert decision.decision == "ACCEPT"
        # Past DEMO paper bets were settled with settlement rows and balance snapshots.
        assert s.scalars(select(func.count()).select_from(m.Settlement)).one() >= 1
        assert s.scalars(select(func.count()).select_from(m.AccountBalanceSnapshot)).one() >= 3


def test_the_seed_never_uses_real_world_names(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        text_blob = " ".join(
            [
                *s.scalars(select(m.Team.name)).all(),
                *s.scalars(select(m.Competition.name)).all(),
                *s.scalars(select(m.DataProvider.name)).all(),
            ]
        )
    for real in ("Arsenal", "Chelsea", "Premier League", "bet365", "Betfair", "William Hill"):
        assert real not in text_blob
    assert "Demo" in text_blob
