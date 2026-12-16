"""The backtest builds the optional strategy inputs point in time, like the live engine.

All data is fictional DEMO data from the synthetic league. Passing these tests shows the pipeline
runs every pre-match skill without leaking future data. It says nothing about real profit.
"""

from __future__ import annotations

import dataclasses
import datetime as dt
import json
from collections import Counter
from collections.abc import Iterator
from functools import cache
from typing import Any

import pytest
from dbload import load_into_db
from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.strategies import IMPLEMENTED_SKILLS, StrategyInput, is_in_play_skill
from betai.core.strategies.types import LiveMatchState, input_observation_times
from betai.db import models as m
from betai.evaluation import backtest as backtest_module
from betai.evaluation.backtest import (
    BacktestConfig,
    BacktestResult,
    build_strategy_input,
    canonical_json,
    input_stamps,
    refuse_in_play,
    run_backtest,
)
from betai.evaluation.baselines import market_pick, scored
from betai.evaluation.db_store import DbHistoryStore
from betai.evaluation.inputs import FixtureInputs
from betai.evaluation.leakage import check_inputs_predate_decision
from betai.evaluation.pit import InMemoryHistoryStore, LeakageError, PointInTimeView
from betai.evaluation.records import FixtureRecord, MatchEventRecord, ObservationRecord, parse_iso
from betai.evaluation.report import SYNTHETIC_NOTE, Thresholds, build_report
from betai.evaluation.synthetic import SyntheticConfig, generate
from betai.services import engine as engine_lineups
from betai.services import strategy_inputs as si
from betai.util import utc
from support.evaluation import T0, decision

SMALL = SyntheticConfig(seed=1, n_teams=8, n_seasons=1)
PRE_MATCH = sorted(k for k in IMPLEMENTED_SKILLS if not is_in_play_skill(k))
LEAD = BacktestConfig().decision_lead
FAR = dt.datetime(2100, 1, 1, tzinfo=dt.UTC)


@cache
def _store() -> InMemoryHistoryStore:
    return generate(SMALL)


@cache
def _result() -> BacktestResult:
    return run_backtest(_store())


def _inputs_at(store: InMemoryHistoryStore, fx: FixtureRecord) -> Iterator[StrategyInput]:
    """Every starter's input for one fixture, built the way the backtest builds it."""
    view = PointInTimeView(store, fx.kickoff_at - LEAD)
    extras = FixtureInputs(view, fx, store.data_source)
    for team in (fx.home_team, fx.away_team):
        lineup = view.lineup(fx.id, team)
        if lineup is None:
            continue
        for entry in sorted(lineup.entries, key=lambda e: e.player_id):
            if entry.is_starter:
                history = view.stats_history(entry.player_id, exclude_fixture=fx.id)
                inp = build_strategy_input(view, fx, lineup, entry, history, extras)
                assert inp is not None
                yield inp


def _late_fixtures(store: InMemoryHistoryStore, n: int = 3) -> list[FixtureRecord]:
    played = sorted(
        (f for f in store.fixtures() if f.status == "FINISHED"), key=lambda f: (f.kickoff_at, f.id)
    )
    return played[-n:]


# ---------------------------------------------------------------------------
# Every pre-match skill runs, fires and abstains
# ---------------------------------------------------------------------------


def test_every_pre_match_skill_runs_gives_estimates_and_abstains_in_the_backtest() -> None:
    ds = _result().dataset
    assert sorted(ds.skill_runs) == PRE_MATCH  # in-play skills never run
    decided = Counter(d.record.strategy_key for d in ds.decisions)
    for key in PRE_MATCH:
        runs = ds.skill_runs[key]
        assert runs["signals"] > 0, f"{key} never gave an estimate"
        assert runs["abstained"] > 0, f"{key} never abstained"
        assert runs["evaluated"] == runs["signals"] + runs["abstained"]
        assert decided[key] > 0, f"{key} has no decision record"
    assert ds.meta["leakage_findings"] == "0"


def test_the_backtest_fills_the_optional_fields_the_newer_skills_read() -> None:
    seen: Counter[str] = Counter()
    for fx in _late_fixtures(_store(), 8):
        for inp in _inputs_at(_store(), fx):
            assert inp.live is None
            seen.update(
                name
                for name, filled in (
                    ("formation", inp.team.formation is not None),
                    ("formation_history", bool(inp.team.formation_history)),
                    ("lineup", inp.team.lineup is not None),
                    ("availability", bool(inp.team.availability)),
                    ("set_piece_takers", bool(inp.team.set_piece_takers)),
                    ("set_piece_volume", inp.team.set_piece_volume is not None),
                    ("zone_weakness", bool(inp.opponent.zone_weakness)),
                    ("role_instructions", bool(inp.role_instructions)),
                    ("minutes_history", bool(inp.minutes_history)),
                    ("zone_usage", bool(inp.zone_usage)),
                    ("odds_snapshots", bool(inp.odds_snapshots)),
                    ("opponent_lineup", inp.opponent.lineup is not None),
                    ("goalkeepers", bool(inp.opponent.goalkeepers)),
                    ("referee", inp.referee is not None),
                )
                if filled
            )
    expected = {
        "formation", "formation_history", "lineup", "availability", "set_piece_takers", "set_piece_volume",
        "zone_weakness", "role_instructions", "minutes_history", "zone_usage", "odds_snapshots",
        "opponent_lineup", "goalkeepers", "referee",
    }  # fmt: skip
    assert expected <= set(seen), expected - set(seen)


def test_report_lists_sample_sizes_per_skill_and_says_synthetic_data_proves_nothing() -> None:
    rep = build_report(_result().dataset, thresholds=Thresholds(resamples=20), headline_split="TEST")
    rows = {r["strategy"]: r for r in rep.data["coverage"]["by_skill"]}
    assert sorted(rows) == PRE_MATCH
    for key, row in rows.items():
        assert row["evaluated"] == _result().dataset.skill_runs[key]["evaluated"]
        assert row["decisions"] >= row["recommended"] >= row["accepted_bets"] >= row["settled_bets"]
    md = rep.to_markdown()
    assert "Sample size per skill" in md and SYNTHETIC_NOTE in md
    assert "Synthetic data proves nothing about real profit." in md


# ---------------------------------------------------------------------------
# Point in time: nothing observed after the decision is used
# ---------------------------------------------------------------------------


def _truncated(store: InMemoryHistoryStore, t: dt.datetime) -> InMemoryHistoryStore:
    """Only what was known at ``t`` (plus the fixture list). The future is simply not there."""
    s: Any = store
    return InMemoryHistoryStore(
        fixtures=store.fixtures(),
        players=s._players.values(),  # noqa: SLF001
        teams=[t_ for recs in s._teams.values() for t_ in recs],  # noqa: SLF001
        lineups=[lu for rows in s._lineups.values() for lu in rows if lu.published_at <= t],  # noqa: SLF001
        stats=[r for r in s._all_stats if r.recorded_at <= t],  # noqa: SLF001
        odds=[o for rows in s._odds.values() for o in rows if o.captured_at <= t],  # noqa: SLF001
        events=[e for rows in s._events.values() for e in rows if e.recorded_at <= t],  # noqa: SLF001
        observations=[o for rows in s._observations.values() for o in rows if o.observed_at <= t],  # noqa: SLF001
        data_source=store.data_source,
    )


def test_inputs_do_not_change_when_everything_after_the_decision_is_deleted() -> None:
    store = _store()
    for fx in _late_fixtures(store):
        cut = _truncated(store, fx.kickoff_at - LEAD)
        full = [i.model_dump_json(by_alias=True) for i in _inputs_at(store, fx)]
        past = [i.model_dump_json(by_alias=True) for i in _inputs_at(cut, fx)]
        assert full and full == past


def test_every_input_timestamp_is_at_or_before_the_decision() -> None:
    store = _store()
    for fx in _late_fixtures(store):
        now = fx.kickoff_at - LEAD
        for inp in _inputs_at(store, fx):
            assert all(parse_iso(s) <= now for s in input_observation_times(inp))
            assert all(stamp <= now for _, stamp in input_stamps(inp))


def test_decision_records_carry_a_timestamp_for_every_new_field() -> None:
    names = {n for d in _result().dataset.decisions for n, _ in d.record.input_timestamps}
    for field_name in (
        "formation", "formation_history", "team_lineup", "availability", "set_piece_takers",
        "set_piece_volume", "zone_weakness", "role_instructions", "minutes_history", "zone_usage",
        "odds_snapshots", "lineup", "stats", "quote", "opponent_lineup", "goalkeepers", "referee",
        "referee.assigned",
    ):  # fmt: skip
        assert field_name in names, field_name
    assert not any(n.startswith("live") for n in names)
    for d in _result().dataset.decisions:
        assert all(stamp <= d.record.decided_at for _, stamp in d.record.input_timestamps)


@pytest.mark.parametrize(
    "field_name",
    [
        "zone_usage",
        "minutes_history",
        "set_piece_takers",
        "availability",
        "odds_snapshots",
        "formation",
        "goalkeepers",
        "referee",
    ],  # fmt: skip
)
def test_a_new_field_observed_after_the_decision_is_a_leakage_finding(field_name: str) -> None:
    d = decision(1)
    late = d.record.decided_at + dt.timedelta(minutes=1)
    rec = dataclasses.replace(d.record, input_timestamps=(*d.record.input_timestamps, (field_name, late)))
    found = check_inputs_predate_decision([dataclasses.replace(d, record=rec)])
    assert [f.check for f in found] == ["input-after-decision"] and field_name in found[0].detail


def test_in_play_input_is_refused_by_the_leakage_check_and_named_live() -> None:
    inp = next(_inputs_at(_store(), _late_fixtures(_store())[0]))
    now = parse_iso(inp.now)
    live = LiveMatchState.model_validate(
        {
            "matchMinute": 10,
            "feedDelaySeconds": "2",
            "events": [],
            "source": "DEMO live feed",
            "observedAtUtc": inp.now,
        }
    )
    stamps = input_stamps(inp.model_copy(update={"live": live}))
    assert ("live", now) in stamps
    d = decision(1)
    rec = dataclasses.replace(
        d.record, input_timestamps=(("live", d.record.decided_at - dt.timedelta(minutes=1)),)
    )
    found = check_inputs_predate_decision([dataclasses.replace(d, record=rec)])
    assert [f.check for f in found] == ["in-play-input"]


def test_the_backtest_run_fails_when_an_input_carries_in_play_data(monkeypatch: pytest.MonkeyPatch) -> None:
    fixtures = _late_fixtures(_store())
    inp = next(i for fx in fixtures for i in _inputs_at(_store(), fx) if i.odds_snapshots)
    refuse_in_play(inp)  # a normal pre-match input passes
    live = LiveMatchState.model_validate(
        {
            "matchMinute": 10,
            "feedDelaySeconds": "2",
            "events": [],
            "source": "DEMO live feed",
            "observedAtUtc": inp.now,
        }
    )
    with pytest.raises(LeakageError):
        refuse_in_play(inp.model_copy(update={"live": live}))
    in_play_odds = [inp.odds_snapshots[0].model_copy(update={"in_play": True}), *inp.odds_snapshots[1:]]
    with pytest.raises(LeakageError):
        refuse_in_play(inp.model_copy(update={"odds_snapshots": in_play_odds}))

    real = backtest_module.build_strategy_input

    def with_live(*args: Any, **kwargs: Any) -> StrategyInput | None:
        built = real(*args, **kwargs)
        return None if built is None else built.model_copy(update={"live": live})

    monkeypatch.setattr(backtest_module, "build_strategy_input", with_live)
    with pytest.raises(LeakageError, match="in-play"):
        run_backtest(_store())


class _LeakyEvents(InMemoryHistoryStore):
    """Broken store that ignores ``as_of`` for match events and observations."""

    def match_events(self, fixture_ids, event_types, as_of):  # type: ignore[no-untyped-def]
        return super().match_events(fixture_ids, event_types, FAR)

    def observations(self, fixture_id, kind_prefix, as_of):  # type: ignore[no-untyped-def]
        return super().observations(fixture_id, kind_prefix, FAR)

    def team_stats(self, fixture_ids, team, as_of):  # type: ignore[no-untyped-def]
        return super().team_stats(fixture_ids, team, FAR)


def _tiny(leaky: bool) -> InMemoryHistoryStore:
    past = FixtureRecord(
        "fx-past", "Demo League (fictional)", "Home DEMO", "Away DEMO", T0 - dt.timedelta(days=7), "FINISHED"
    )
    late_event = MatchEventRecord(
        "fx-past", "Home DEMO", "pl", 30, "CORNER", None, None, T0 + dt.timedelta(hours=1)
    )
    late_news = ObservationRecord(
        "fx-now",
        "Home DEMO",
        "pl",
        "AVAILABILITY_INJURED",
        "DEMO news.",
        "CONFIRMED",
        "DEMO",
        T0 + dt.timedelta(hours=1),
    )
    cls = _LeakyEvents if leaky else InMemoryHistoryStore
    return cls(
        fixtures=[past],
        players=[],
        teams=[],
        lineups=[],
        stats=[],
        odds=[],
        events=[late_event],
        observations=[late_news],
    )


def test_events_and_news_recorded_after_the_decision_are_dropped_by_an_honest_store() -> None:
    view = PointInTimeView(_tiny(leaky=False), T0)
    assert view.match_events(["fx-past"], ("CORNER",)) == []
    assert view.observations("fx-now", "AVAILABILITY_") == []
    assert PointInTimeView(_tiny(leaky=False), T0 + dt.timedelta(hours=2)).match_events(
        ["fx-past"], ("CORNER",)
    )


def test_events_and_news_after_the_decision_from_a_leaky_store_are_refused() -> None:
    view = PointInTimeView(_tiny(leaky=True), T0)
    with pytest.raises(LeakageError):
        view.match_events(["fx-past"], ("CORNER",))
    with pytest.raises(LeakageError):
        view.observations("fx-now", "AVAILABILITY_")


def test_backtest_on_a_store_that_leaks_events_fails_the_run() -> None:
    clean = generate(SyntheticConfig(seed=1, n_teams=6, n_seasons=1))
    leaky = _LeakyEvents.__new__(_LeakyEvents)
    leaky.__dict__.update(clean.__dict__)
    with pytest.raises(LeakageError):
        run_backtest(leaky)


# ---------------------------------------------------------------------------
# Determinism
# ---------------------------------------------------------------------------


def test_same_seed_gives_the_same_inputs_estimates_and_dataset() -> None:
    a = run_backtest(generate(SMALL)).dataset
    b = _result().dataset
    assert a.fingerprint() == b.fingerprint()
    assert a.skill_runs == b.skill_runs
    assert [d.record.inputs_hash for d in a.decisions] == [d.record.inputs_hash for d in b.decisions]
    other = run_backtest(generate(dataclasses.replace(SMALL, seed=2))).dataset
    assert other.fingerprint() != a.fingerprint()


# ---------------------------------------------------------------------------
# Parity with the live engine's builders (betai.services.strategy_inputs)
# ---------------------------------------------------------------------------


def _norm(items: list[Any]) -> list[str]:
    """Order and decimal-precision independent form of a list of pydantic models."""
    return sorted(canonical_json(json.dumps(i.model_dump(mode="json", by_alias=True))) for i in items)


def test_backtest_inputs_match_the_live_engine_builders_on_the_same_data(session: Session) -> None:
    mem = generate(SyntheticConfig(seed=1, n_teams=6, n_seasons=1))
    load_into_db(session, mem)
    db = DbHistoryStore(session)
    team_id = dict(session.execute(select(m.Team.name, m.Team.id)).all())
    competition_id = session.scalars(select(m.Competition.id)).one()
    checked: Counter[str] = Counter()
    for fx in _late_fixtures(mem, 4):
        now = fx.kickoff_at - LEAD
        for store in (mem, db):
            view = PointInTimeView(store, now)
            extras = FixtureInputs(view, fx, "DEMO")
            for team in (fx.home_team, fx.away_team):
                tid = team_id[team]
                mine = extras.team(team)
                live_sp = si.set_piece_data(session, tid, now, "DEMO")
                pairs: list[tuple[str, list[Any], list[Any]]] = [
                    ("formation_history", mine.formation_history, si.formation_history(session, tid, now)),
                    ("availability", mine.availability, si.availability(session, fx.id, tid, now)),
                    ("set_piece_takers", mine.set_pieces.takers, live_sp.takers),
                    ("set_piece_volume", [mine.set_pieces.volume], [live_sp.volume]),
                    (
                        "zone_weakness",
                        mine.zone_weakness,
                        si.zone_weakness(session, tid, competition_id, now, "DEMO"),
                    ),
                ]
                lineup = view.lineup(fx.id, team)
                assert lineup is not None
                # team.lineup and team.formation of the match itself: the same row the engine picks.
                live_lu = next(
                    c for c in engine_lineups._lineups_for(session, fx.id, now) if c.team_id == tid
                )
                assert (lineup.status, lineup.formation, lineup.published_at) == (
                    live_lu.status,
                    live_lu.row.formation,
                    utc(live_lu.published_at),
                )
                assert sorted((e.player_id, e.position, e.is_starter) for e in lineup.entries) == sorted(
                    (p.player_id, p.position, p.is_starter) for p in live_lu.players
                )
                checked["lineup"] += 1
                pairs.append(
                    (
                        "goalkeepers",
                        mine.goalkeepers,
                        si.goalkeepers(session, tid, live_lu.players, now, "DEMO"),
                    )
                )
                for entry in lineup.entries:
                    pid = entry.player_id
                    fields = extras.player_fields(team, pid)
                    pairs += [
                        (
                            "role_instructions",
                            fields["role_instructions"],
                            si.role_instructions(session, fx.id, pid, now),
                        ),
                        (
                            "minutes_history",
                            fields["minutes_history"],
                            si.minutes_history(session, pid, tid, now),
                        ),
                        ("zone_usage", fields["zone_usage"], si.zone_usage(session, pid, tid, now, "DEMO")),
                        (
                            "odds_snapshots",
                            fields["odds_snapshots"],
                            si.odds_snapshots(session, fx.id, pid, now),
                        ),
                    ]
                fixture_row = session.get(m.Fixture, fx.id)
                assert fixture_row is not None
                pairs.append(
                    ("referee", [extras.referee()], [si.referee_profile(session, fixture_row, now, "DEMO")])
                )
                for name, ours, live in pairs:
                    assert _norm([x for x in ours if x is not None]) == _norm(
                        [x for x in live if x is not None]
                    ), name
                    if any(x is not None for x in ours):
                        checked[name] += 1
    assert set(checked) >= {
        "lineup", "formation_history", "set_piece_takers", "set_piece_volume", "zone_weakness",
        "minutes_history", "zone_usage", "odds_snapshots", "goalkeepers", "referee",
    }  # fmt: skip


def test_live_and_backtest_prefer_the_same_lineup() -> None:
    """One rule everywhere: CONFIRMED beats EXPECTED, then the latest published, then the id."""
    t = dt.datetime(2026, 1, 1, tzinfo=dt.UTC)

    def row(lid: str, status: str, minutes: int) -> m.Lineup:
        return m.Lineup(
            id=lid,
            fixture_id="f",
            team_id="t",
            status=status,
            formation=None,
            published_at=t + dt.timedelta(minutes=minutes),
            source="DEMO",
            data_source="DEMO",
        )

    expected_late = row("a", "EXPECTED", 30)
    confirmed_old = row("z", "CONFIRMED", 0)
    confirmed_new = row("b", "CONFIRMED", 10)
    best = max([expected_late, confirmed_old, confirmed_new], key=si.lineup_rank)
    assert best is confirmed_new
    assert max([expected_late, row("e2", "EXPECTED", 5)], key=si.lineup_rank) is expected_late


def test_both_sides_of_one_market_are_scored_once_and_market_skills_skip_the_market_baseline() -> None:
    decisions = _result().dataset.decisions
    raw = [d for d in decisions if d.record.probability is not None and d.outcome is not None]
    kept = scored(decisions)
    pairs: Counter[tuple[object, ...]] = Counter(
        (d.record.fixture_id, d.record.player_id, d.record.strategy_key, d.record.market, d.record.line)
        for d in kept
    )
    assert pairs and max(pairs.values()) == 1
    # odds-comparison prices both sides of every market it reads; only one of each pair is kept.
    mirrored = [d for d in raw if d.record.strategy_key == "odds-comparison"]
    assert mirrored and len([d for d in kept if d.record.strategy_key == "odds-comparison"]) < len(mirrored)
    assert all(market_pick(d) is None for d in mirrored)


def test_the_backtest_passes_the_users_margin_removal_method_to_the_skills(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The live engine hands settings.picks.devig_method to every skill input; the backtest must
    # too, so the market skills and the value check remove the margin the same way.
    base = BacktestConfig().settings
    settings = base.model_copy(update={"picks": base.picks.model_copy(update={"devig_method": "POWER"})})
    real = backtest_module.build_strategy_input
    seen: Counter[str] = Counter()

    def spy(*args: Any, **kwargs: Any) -> StrategyInput | None:
        built = real(*args, **kwargs)
        if built is not None:
            seen[built.devig_method] += 1
        return built

    monkeypatch.setattr(backtest_module, "build_strategy_input", spy)
    small = generate(SyntheticConfig(seed=2, n_teams=4, n_seasons=1))
    result = run_backtest(small, BacktestConfig(settings=settings, strategies=("odds-comparison",)))
    assert seen and set(seen) == {"POWER"}
    assert result.dataset.skill_runs["odds-comparison"]["evaluated"] == sum(seen.values())


def test_the_referee_is_unknown_before_his_assignment_and_his_record_is_point_in_time() -> None:
    store = _store()
    fx = _late_fixtures(store, 1)[0]
    assert fx.referee_assigned_at is not None
    before = PointInTimeView(store, fx.referee_assigned_at - dt.timedelta(minutes=1))
    assert FixtureInputs(before, fx, "DEMO").referee() is None
    at = fx.kickoff_at - LEAD
    ref = FixtureInputs(PointInTimeView(store, at), fx, "DEMO").referee()
    assert ref is not None and ref.referee_id == fx.referee_id and ref.matches > 0
    assert parse_iso(ref.observed_at_utc) <= at and ref.league_matches > ref.matches
    # Deleting everything after the decision does not change it.
    cut = FixtureInputs(PointInTimeView(_truncated(store, at), at), fx, "DEMO").referee()
    assert cut == ref


def test_a_stand_in_keeper_start_reaches_the_other_teams_attackers() -> None:
    store = _store()
    found = 0
    for fx in sorted(store.fixtures(), key=lambda f: f.kickoff_at)[-40:]:
        if fx.status != "FINISHED":
            continue
        for inp in _inputs_at(store, fx):
            backups = [g for g in inp.opponent.goalkeepers if not g.is_usual_starter]
            if backups and inp.opponent.lineup is not None and inp.opponent.lineup.status == "CONFIRMED":
                assert any(g.is_usual_starter for g in inp.opponent.goalkeepers)
                assert backups[0].player_id in inp.opponent.lineup.starter_ids
                found += 1
    assert found > 0
