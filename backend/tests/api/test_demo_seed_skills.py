"""The DEMO seed runs every pre-match strategy skill through the real engine.

Each merged skill gets its own fictional scenario in the seed (backend/src/betai/seed/demo.py), so
each one is the main strategy of at least one tip and abstains at least once. The inputs come from
the database through ``services/strategy_inputs.py``, point in time. All data is fictional DEMO data.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from apihelpers import SEED_NOW, ApiEnv
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    SPECIFICITY_ORDER,
    STRATEGY_REGISTRY,
    get_strategy_skill,
    is_in_play_skill,
)
from betai.db import models as m
from betai.services import strategy_inputs as si
from betai.services.engine import skill_label
from betai.util import parse_iso

Make = Callable[..., ApiEnv]

PRE_MATCH_SKILLS = sorted(k for k in IMPLEMENTED_SKILLS if not is_in_play_skill(k))

#: Which fictional player each scenario is about (see the seed).
SCENARIOS = {
    "defender-to-attacker": "Callum Reade",
    "position-mismatch": "Hugo Ferrant",
    "advanced-full-back": "Andre Lucas",
    "formation-change": "Felix Marsh",
    "penalty-responsibility": "Pavel Novak",
    "set-piece-responsibility": "Stefan Ilic",
    "expected-minutes-mismatch": "Rhys Calder",
    "opponent-weakness": "Eli Brook",
    "goalkeeper-change": "Marco Bellini",
    "market-lag": "Kieran Doyle",
    "odds-comparison": "Ricky Shaw",
}


def _tips(env: ApiEnv) -> list[tuple[m.Recommendation, str, m.StrategyRun]]:
    with env.session() as s:
        names = dict(s.execute(select(m.Player.id, m.Player.name)).all())
        out = []
        for rec in s.scalars(select(m.Recommendation).where(m.Recommendation.status == "AWAITING_USER")):
            run = s.get(m.StrategyRun, rec.strategy_run_id)
            assert run is not None
            out.append((rec, names[rec.player_id], run))
        s.expunge_all()
    return out


def test_every_pre_match_skill_is_the_main_strategy_of_a_seeded_tip(env_factory: Make) -> None:
    assert set(SCENARIOS) == set(PRE_MATCH_SKILLS)
    tips = _tips(env_factory(seeded=True))
    for key, player in SCENARIOS.items():
        mine = [(rec, run) for rec, name, run in tips if name == player and rec.strategies[0]["key"] == key]
        assert mine, f"no seeded tip from {key} for {player}"
        for rec, run in mine:
            assert run.strategy_key == key and run.outcome == "RECOMMENDED"
            assert rec.data_source == "DEMO" and rec.mode == "PAPER"
            assert rec.strategies[0]["version"] == IMPLEMENTED_SKILLS[key].version


def test_tips_record_the_margin_removal_method(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tips = _tips(env)
    with_margin = [(rec, run) for rec, _n, run in tips if rec.margin_adjusted_probability is not None]
    assert with_margin, "no seeded tip has a margin-adjusted probability"
    for rec, run in with_margin:
        assert rec.devig_method == "SHIN"
        assert {"key": "market.devig_method", "value": "SHIN"} in run.features
    for rec, _n, _run in tips:
        if rec.margin_adjusted_probability is None:
            assert rec.devig_method is None
    res = env.client.get("/v1/recommendations", params={"status": "AWAITING_USER"})
    assert res.status_code == 200
    body = res.json()["recommendations"]
    assert {r["devigMethod"] for r in body if r["marginAdjustedProbability"] is not None} == {"SHIN"}
    assert all(r["devigMethod"] is None for r in body if r["marginAdjustedProbability"] is None)
    # The odds-comparison tip: the generous bookmaker against the consensus of three others.
    shaw = [
        run
        for rec, name, run in tips
        if name == "Ricky Shaw" and rec.strategies[0]["key"] == "odds-comparison"
    ]
    assert shaw
    feats = {f["key"]: f["value"] for f in shaw[0].features}
    assert feats["market.consensus_bookmakers:PLAYER_SHOTS:OVER:1.5"] == 3
    assert feats["market.best_bookmaker:PLAYER_SHOTS:OVER:1.5"] == "DemoBook Alpha"


def test_every_pre_match_skill_abstains_somewhere_and_the_in_play_skill_never_runs(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        outcomes = s.execute(select(m.StrategyRun.strategy_key, m.StrategyRun.outcome)).all()
    abstained = {k for k, o in outcomes if o == "ABSTAIN"}
    assert set(PRE_MATCH_SKILLS) <= abstained
    in_play = [k for k in IMPLEMENTED_SKILLS if is_in_play_skill(k)]
    assert in_play and not any(k in in_play for k, _ in outcomes)


def test_seeded_tips_label_evidence_per_skill_and_keep_one_tip_per_bet(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    tips = _tips(env)
    seen: set[tuple[str, str]] = set()
    with env.session() as s:
        for rec, _name, run in tips:
            bet = (rec.player_id, rec.market_selection_id)
            assert bet not in seen, "the same bet was suggested twice"
            seen.add(bet)
            keys = [x["key"] for x in rec.strategies]
            assert len(keys) == len(set(keys))
            assert all(get_strategy_skill(k) for k in keys)
            # The kept estimate is the most specific skill's.
            assert keys[0] == min(keys, key=SPECIFICITY_ORDER.index)
            features = [f["key"] for f in run.features]
            assert len(features) == len(set(features))
            evidence = s.scalars(
                select(m.RecommendationEvidence)
                .where(m.RecommendationEvidence.recommendation_id == rec.id)
                .order_by(m.RecommendationEvidence.position)
            ).all()
            main = IMPLEMENTED_SKILLS[keys[0]]
            assert evidence[0].text.startswith(f"{skill_label(main)}: ")
            assert any(e.kind == "MARKET" for e in evidence)
            assert evidence[-1].text.endswith("DEMO price, not a real offer.")


def test_a_tip_backed_by_two_skills_shows_both(env_factory: Make) -> None:
    """Rhys Calder starts after weeks on the bench and faces a weak centre: two skills agree."""
    env = env_factory(seeded=True)
    calder = [(rec, run) for rec, name, run in _tips(env) if name == "Rhys Calder"]
    assert calder
    with env.session() as s:
        for rec, run in calder:
            keys = [x["key"] for x in rec.strategies]
            assert keys[:2] == ["expected-minutes-mismatch", "opponent-weakness"]
            texts = s.scalars(
                select(m.RecommendationEvidence.text).where(
                    m.RecommendationEvidence.recommendation_id == rec.id
                )
            ).all()
            for key in keys[:2]:
                label = skill_label(IMPLEMENTED_SKILLS[key])
                assert any(t.startswith(f"{label}: ") for t in texts), key
            feature_keys = {f["key"] for f in run.features}
            assert any(k.startswith("minutes.") for k in feature_keys)
            assert any(k.startswith("opponent.") for k in feature_keys)


def test_strategy_inputs_from_the_database_are_point_in_time(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        hca = s.scalars(select(m.Team).where(m.Team.name == "Harbour City Athletic")).one()
        rct = s.scalars(select(m.Team).where(m.Team.name == "Redcliff Town")).one()
        brook = s.scalars(select(m.Player).where(m.Player.name == "Eli Brook")).one()
        competition_id = s.scalars(select(m.Fixture.competition_id)).first()
        assert competition_id is not None
        now = SEED_NOW

        sp = si.set_piece_data(s, hca.id, now, "DEMO")
        penalties = {r.player_name: r.taken for r in sp.takers if r.kind == "PENALTY"}
        assert penalties == {"Dario Conti": 3, "Pavel Novak": 1}
        assert sp.volume is not None and sp.volume.matches == 10 and sp.volume.penalties_won == 4

        weak = si.zone_weakness(s, rct.id, competition_id, now, "DEMO")
        right_wing = [z for z in weak if z.zone == "RIGHT_WING" and z.metric == "SHOTS"]
        assert right_wing and right_wing[0].weakness_index >= 2
        usage = si.zone_usage(s, brook.id, brook.team_id or "", now, "DEMO")
        assert max(usage, key=lambda z: z.share).zone == "RIGHT_WING"

        # Nothing recorded after the decision time is read.
        before_last_round = s.scalars(
            select(m.Fixture.kickoff_at)
            .where(m.Fixture.status == "FINISHED")
            .order_by(m.Fixture.kickoff_at.desc())
        ).first()
        assert before_last_round is not None
        early = before_last_round + dt.timedelta(hours=1)  # kicked off, statistics not recorded yet
        for item in [
            *si.set_piece_data(s, hca.id, early, "DEMO").takers,
            *si.zone_weakness(s, rct.id, competition_id, early, "DEMO"),
            *si.zone_usage(s, brook.id, brook.team_id or "", early, "DEMO"),
            *si.minutes_history(s, brook.id, brook.team_id or "", early),
            *si.formation_history(s, rct.id, early),
        ]:
            stamp = parse_iso(item.observed_at_utc)
            assert stamp <= early, item
        assert si.set_piece_data(s, hca.id, now - dt.timedelta(days=400), "DEMO").takers == []


def test_registry_lists_every_skill_once_in_the_specificity_order() -> None:
    assert sorted(SPECIFICITY_ORDER) == sorted(meta.key for meta in STRATEGY_REGISTRY)


def _upcoming_fixture(s: Any, home: str, away: str) -> m.Fixture:
    home_t = s.scalars(select(m.Team).where(m.Team.name == home)).one()
    away_t = s.scalars(select(m.Team).where(m.Team.name == away)).one()
    return s.scalars(
        select(m.Fixture).where(
            m.Fixture.home_team_id == home_t.id,
            m.Fixture.away_team_id == away_t.id,
            m.Fixture.status == "SCHEDULED",
        )
    ).one()


def test_goalkeeper_profiles_from_the_database_are_point_in_time(env_factory: Make) -> None:
    """Harbour City's usual keeper is injured, so the stand-in starts against Northbridge."""
    env = env_factory(seeded=True)
    with env.session() as s:
        fx = _upcoming_fixture(s, "Northbridge FC", "Harbour City Athletic")
        hca = s.get(m.Team, fx.away_team_id)
        assert hca is not None
        lineup = s.scalars(
            select(m.Lineup).where(m.Lineup.fixture_id == fx.id, m.Lineup.team_id == hca.id)
        ).one()
        players = list(s.scalars(select(m.LineupPlayer).where(m.LineupPlayer.lineup_id == lineup.id)))
        keepers = {g.player_name: g for g in si.goalkeepers(s, hca.id, players, SEED_NOW, "DEMO")}
        assert set(keepers) == {"Erik Solberg", "Ansel Brightwater"}
        usual, backup = keepers["Erik Solberg"], keepers["Ansel Brightwater"]
        assert usual.is_usual_starter and not backup.is_usual_starter
        assert (usual.starts_last_10, usual.window_matches, backup.starts_last_10) == (10, 10, 0)
        assert usual.matches_in_goal == 10 and usual.shots_on_target_faced > 0
        assert backup.matches_in_goal == 0 and backup.shots_on_target_faced == 0
        # The other teams' statistics in Solberg's starts are what he faced.
        past = [
            f
            for f in s.scalars(select(m.Fixture).where(m.Fixture.status == "FINISHED"))
            if hca.id in (f.home_team_id, f.away_team_id)
        ]
        faced = sum(
            st.shots_on_target
            for st in s.scalars(
                select(m.PlayerMatchStatistic).where(
                    m.PlayerMatchStatistic.fixture_id.in_([f.id for f in past]),
                    m.PlayerMatchStatistic.team_id != hca.id,
                )
            )
        )
        assert usual.shots_on_target_faced == faced
        assert parse_iso(usual.observed_at_utc) <= SEED_NOW
        # Before the last round's statistics were recorded, that round is not counted.
        last_kickoff = max(f.kickoff_at for f in past)
        early = last_kickoff + dt.timedelta(hours=1)
        before = {g.player_name: g for g in si.goalkeepers(s, hca.id, players, early, "DEMO")}
        assert before["Erik Solberg"].matches_in_goal == 9
        assert before["Erik Solberg"].starts_last_10 == 10  # the lineup was published before kickoff
        assert parse_iso(before["Erik Solberg"].observed_at_utc) <= early
        # No lineup row for the keeper in goal: nothing to build.
        assert si.goalkeepers(s, hca.id, [], SEED_NOW, "DEMO") == []


def test_referee_profile_from_the_database_is_point_in_time(env_factory: Make) -> None:
    env = env_factory(seeded=True)
    with env.session() as s:
        fx = _upcoming_fixture(s, "Northbridge FC", "Harbour City Athletic")
        ref = si.referee_profile(s, fx, SEED_NOW, "DEMO")
        assert ref is not None and ref.name == "Corin Ashdale"
        # He took the first match of each of the 4 rounds in which every club had a penalty.
        assert (ref.matches, ref.penalties_awarded) == (4, 8)
        assert (ref.league_matches, ref.league_penalties_per_match) == (30, Decimal("0.8000"))
        assert parse_iso(ref.assigned_at_utc) <= SEED_NOW
        assert parse_iso(ref.observed_at_utc) <= SEED_NOW
        # Not assigned yet at that time: unknown.
        assert fx.referee_assigned_at is not None
        assert si.referee_profile(s, fx, fx.referee_assigned_at - dt.timedelta(minutes=1), "DEMO") is None
        # Before the season: an assigned referee with no past matches.
        first = min(f.kickoff_at for f in s.scalars(select(m.Fixture).where(m.Fixture.status == "FINISHED")))
        any_fixture = s.scalars(
            select(m.Fixture).where(m.Fixture.status == "FINISHED", m.Fixture.kickoff_at == first)
        ).first()
        assert any_fixture is not None and any_fixture.referee_assigned_at is not None
        early = si.referee_profile(s, any_fixture, any_fixture.kickoff_at - dt.timedelta(hours=1), "DEMO")
        assert early is not None and early.matches == 0 and early.league_matches == 0
        assert early.window_end_utc is None


def test_the_seeded_penalty_tip_reads_the_strict_referee(env_factory: Make) -> None:
    tips = _tips(env_factory(seeded=True))
    novak = [run for rec, name, run in tips if name == "Pavel Novak"]
    assert novak
    feats = {f["key"]: f["value"] for f in novak[0].features}
    assert feats["referee.used"] is True and feats["referee.penalty_factor"] == "1.2500"
