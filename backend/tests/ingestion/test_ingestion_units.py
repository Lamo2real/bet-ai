from __future__ import annotations

import contextlib
import datetime as dt
import json
import logging
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.db import session as db_session
from betai.ingestion import __main__ as cli
from betai.ingestion.archive import InMemoryRawArchive, LocalFileRawArchive, S3RawArchive
from betai.ingestion.freshness import FreshnessPolicy, evaluate, is_stale
from betai.ingestion.handler import build_providers
from betai.ingestion.secret_providers import AwsSecretsManagerProvider, EnvSecretProvider
from betai.ingestion.service import CycleReport, IngestionService
from betai.providers.mapping import (
    IdentifierMapper,
    ensure_provider,
    match_fixture,
    resolve_player_by_name,
)
from betai.providers.models import ProviderFixture, ProviderLineup, ProviderLineupPlayer, ProviderPlayerStat
from support.providers import NOW

POLICY = FreshnessPolicy()


# freshness (pure)


def test_odds_threshold_tightens_near_kickoff() -> None:
    soon = NOW + dt.timedelta(hours=2)
    far = NOW + dt.timedelta(hours=10)
    assert POLICY.threshold("odds", soon, NOW) == dt.timedelta(minutes=5)
    assert POLICY.threshold("odds", far, NOW) == dt.timedelta(minutes=60)
    assert POLICY.threshold("odds", None, NOW) == dt.timedelta(minutes=60)


def test_lineup_threshold_tightens_in_the_last_hour() -> None:
    assert POLICY.threshold("lineups", NOW + dt.timedelta(minutes=30), NOW) == dt.timedelta(minutes=15)
    assert POLICY.threshold("lineups", NOW + dt.timedelta(hours=2), NOW) == dt.timedelta(hours=6)
    assert POLICY.threshold("player_stats", None, NOW) == dt.timedelta(days=7)


def test_is_stale_and_evaluate() -> None:
    kickoff = NOW + dt.timedelta(hours=1)
    assert not is_stale("odds", NOW - dt.timedelta(minutes=4), NOW, kickoff, POLICY)
    assert is_stale("odds", NOW - dt.timedelta(minutes=6), NOW, kickoff, POLICY)
    assert evaluate("odds", None, NOW, kickoff, POLICY) == ("NEVER", None, 300)
    assert evaluate("odds", NOW - dt.timedelta(minutes=9), NOW, kickoff, POLICY) == ("STALE", 540, 300)
    assert evaluate("odds", NOW - dt.timedelta(minutes=1), NOW, kickoff, POLICY)[0] == "FRESH"


# archives and secrets


def test_local_archive_writes_and_rejects_unsafe_keys(tmp_path: Path) -> None:
    arc = LocalFileRawArchive(tmp_path)
    ref = arc.put("dead-letters/p/e/abc.json", b'{"a": 1}')
    assert Path(ref).read_bytes() == b'{"a": 1}'
    for bad in ("../escape.json", "/abs.json", ""):
        with pytest.raises(ValueError):
            arc.put(bad, b"x")
    with pytest.raises(ValueError):
        InMemoryRawArchive().put("a/../b", b"x")


class FakeS3:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def put_object(self, **kwargs: Any) -> None:
        self.calls.append(kwargs)


def test_s3_archive_uses_injected_client_and_prefix() -> None:
    s3 = FakeS3()
    ref = S3RawArchive("my-bucket", "raw/", client=s3).put("dead-letters/x.json", b"{}")
    assert ref == "s3://my-bucket/raw/dead-letters/x.json"
    call = s3.calls[0]
    assert call["Bucket"] == "my-bucket" and call["Key"] == "raw/dead-letters/x.json"
    assert call["ServerSideEncryption"] == "AES256"


def test_secret_providers() -> None:
    assert EnvSecretProvider({"A": "x", "B": ""}).get("A") == "x"
    assert EnvSecretProvider({"B": ""}).get("B") is None

    class Client:
        def get_secret_value(self, SecretId: str) -> dict[str, str]:  # noqa: N803 - boto3 signature
            assert SecretId == "arn:x"
            return {"SecretString": json.dumps({"ODDS_API_KEY": "k"})}

    provider = AwsSecretsManagerProvider("arn:x", client=Client())
    assert provider.get("ODDS_API_KEY") == "k" and provider.get("MISSING") is None


# identifier mapping against PostgreSQL


def make_team(session: Session, name: str) -> str:
    team = m.Team(id=f"t-{name}", name=name, data_source="LIVE")
    session.add(team)
    return team.id


def make_fixture(session: Session, home: str, away: str, kickoff: dt.datetime) -> str:
    comp = m.Competition(id=f"c-{home}", name="Test league", data_source="LIVE")
    session.add(comp)
    home_id, away_id = make_team(session, home), make_team(session, away)
    session.flush()
    fx = m.Fixture(
        id=f"f-{home}-{kickoff.isoformat()}",
        competition_id=comp.id,
        home_team_id=home_id,
        away_team_id=away_id,
        kickoff_at=kickoff,
        status="SCHEDULED",
        data_source="LIVE",
    )
    session.add(fx)
    session.flush()
    return fx.id


def test_identifier_mapper_is_idempotent_and_conflict_safe(session: Session) -> None:
    pid = ensure_provider(session, "unit-provider", "Unit", "FOOTBALL_DATA")
    assert ensure_provider(session, "unit-provider", "Unit", "FOOTBALL_DATA") == pid
    mapper = IdentifierMapper(session, pid)
    created: list[str] = []

    def create(new_id: str) -> None:
        created.append(new_id)
        session.add(m.Team(id=new_id, name="X", data_source="LIVE"))

    first, was_new = mapper.get_or_create("team", "ext-1", create)
    again, was_new_again = mapper.get_or_create("team", "ext-1", create)
    assert (was_new, was_new_again) == (True, False) and first == again and len(created) == 1
    assert mapper.resolve("team", "ext-1") == first and mapper.resolve("team", "nope") is None
    mapper.link("team", "ext-1", first)  # same link again is fine
    with pytest.raises(ValueError):
        mapper.link("team", "ext-1", "another-internal-id")


def test_match_fixture_by_normalised_names_and_kickoff(session: Session) -> None:
    kickoff = dt.datetime(2026, 12, 5, 15, 0, tzinfo=dt.UTC)
    fid = make_fixture(session, "Northvale Rovers", "Eastbridge United", kickoff)
    near = kickoff + dt.timedelta(minutes=10)
    assert match_fixture(session, "northvale rovers fc", "EASTBRIDGE UNITED", near) == fid
    assert match_fixture(session, "Eastbridge United", "Northvale Rovers", kickoff) is None  # swapped
    assert (
        match_fixture(session, "Northvale Rovers", "Eastbridge United", kickoff + dt.timedelta(hours=3))
        is None
    )


def test_match_fixture_refuses_ambiguity(session: Session) -> None:
    kickoff = dt.datetime(2026, 12, 6, 15, 0, tzinfo=dt.UTC)
    make_fixture(session, "Dup Town", "Dup City", kickoff)
    comp = session.scalars(select(m.Competition)).first()
    assert comp is not None
    session.add(
        m.Fixture(
            id="f-dup-2",
            competition_id=comp.id,
            home_team_id="t-Dup Town",
            away_team_id="t-Dup City",
            kickoff_at=kickoff + dt.timedelta(minutes=5),
            status="SCHEDULED",
            data_source="LIVE",
        )
    )
    session.flush()
    assert match_fixture(session, "Dup Town", "Dup City", kickoff) is None


def test_resolve_player_by_name_accent_insensitive_and_ambiguity_safe(session: Session) -> None:
    fid = make_fixture(session, "Alpha", "Beta", dt.datetime(2026, 12, 7, 15, 0, tzinfo=dt.UTC))
    session.add_all(
        [
            m.Player(id="p1", name="José Müller", team_id="t-Alpha", usual_position="ST", data_source="LIVE"),
            m.Player(id="p2", name="Sam Twin", team_id="t-Alpha", usual_position="CM", data_source="LIVE"),
            m.Player(id="p3", name="sam  twin", team_id="t-Beta", usual_position="CM", data_source="LIVE"),
        ]
    )
    session.flush()
    assert resolve_player_by_name(session, fid, "Jose Muller") == "p1"
    assert resolve_player_by_name(session, fid, "Sam Twin") is None  # two players: never guess
    assert resolve_player_by_name(session, fid, "Nobody") is None


# statistics persistence


def lineup_for(fixture_ext: str, team_ext: str) -> ProviderLineup:
    return ProviderLineup(
        provider_key="sportmonks",
        fixture_external_id=fixture_ext,
        team_external_id=team_ext,
        formation="4-4-2",
        captured_at=NOW,
        players=(
            ProviderLineupPlayer(
                player_external_id="p-full", name="Full Stats", is_starter=True, position="ST"
            ),
            ProviderLineupPlayer(
                player_external_id="p-part", name="Part Stats", is_starter=True, position="GK"
            ),
        ),
    )


def stat(player: str, **kw: Any) -> ProviderPlayerStat:
    return ProviderPlayerStat(
        provider_key="sportmonks",
        fixture_external_id="fx-fin",
        team_external_id="tm",
        player_external_id=player,
        position="ST",
        captured_at=NOW,
        **kw,
    )


def test_stats_persist_only_complete_rows_for_finished_fixtures(session: Session) -> None:
    pid = ensure_provider(session, "sportmonks", "sportmonks", "FOOTBALL_DATA")
    service = IngestionService(session, InMemoryRawArchive(), now=lambda: NOW)
    report = CycleReport(started_at=NOW)
    fx = ProviderFixture(
        provider_key="sportmonks",
        external_id="fx-fin",
        competition_external_id="1",
        home_team_external_id="tm",
        home_team_name="Stat Home",
        away_team_external_id="ta",
        away_team_name="Stat Away",
        kickoff_utc=NOW - dt.timedelta(days=1),
        status="FINISHED",
        home_goals=1,
        away_goals=0,
    )
    service.persist_fixtures([fx], report)
    mapper = IdentifierMapper(session, pid)
    service.persist_lineup(mapper, lineup_for("fx-fin", "tm"), report)
    stats = [
        stat("p-full", minutes=90, shots=3, shots_on_target=1, goals=1, assists=0, passes=20, tackles=2),
        stat("p-part", minutes=90, passes=40),  # shots and goals missing: must NOT become zeros
    ]
    service.persist_stats(mapper, stats, report)
    service.persist_stats(mapper, stats, report)  # idempotent
    assert report.stats_written == 1
    rows = session.scalars(select(m.PlayerMatchStatistic)).all()
    assert len(rows) == 1 and (rows[0].shots, rows[0].passes, rows[0].tackles) == (3, 20, 2)


def test_stats_of_unfinished_fixture_are_skipped(session: Session) -> None:
    pid = ensure_provider(session, "sportmonks", "sportmonks", "FOOTBALL_DATA")
    service = IngestionService(session, InMemoryRawArchive(), now=lambda: NOW)
    report = CycleReport(started_at=NOW)
    fx = ProviderFixture(
        provider_key="sportmonks",
        external_id="fx-fin",
        competition_external_id="1",
        home_team_external_id="tm",
        home_team_name="Open Home",
        away_team_external_id="ta",
        away_team_name="Open Away",
        kickoff_utc=NOW + dt.timedelta(hours=2),
        status="SCHEDULED",
    )
    service.persist_fixtures([fx], report)
    mapper = IdentifierMapper(session, pid)
    service.persist_lineup(mapper, lineup_for("fx-fin", "tm"), report)
    service.persist_stats(
        mapper, [stat("p-full", minutes=1, shots=0, shots_on_target=0, goals=0, assists=0)], report
    )
    assert report.stats_written == 0 and report.stats_skipped == 1


# the CLI keeps tokens out of its log


def test_the_cli_scrubs_provider_tokens_from_every_log_line(
    monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    token = "sm_CLI_TOKEN_789"
    root, betai = logging.getLogger(), logging.getLogger("betai")
    # Start from no handlers, as a fresh CLI process does, so basicConfig installs its own.
    monkeypatch.setattr(root, "handlers", [])
    monkeypatch.setattr(betai, "handlers", [])
    monkeypatch.setattr(betai, "propagate", True)
    monkeypatch.setenv("SPORTMONKS_API_TOKEN", token)
    monkeypatch.delenv("ODDS_API_KEY", raising=False)
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    monkeypatch.setattr(db_session, "get_engine", lambda: None)
    monkeypatch.setattr(db_session, "get_session_factory", lambda engine: contextlib.nullcontext)

    def run_once(session: Any, env: Any, secrets: Any, archive: Any = None) -> dict[str, Any]:
        build_providers(env, secrets)  # registers the token with the redaction filter
        logging.getLogger("betai.ingestion").info("calling with %s", token)
        logging.getLogger("httpx").info("HTTP Request: GET https://example.test/?api_token=%s", token)
        return {"errors": []}

    monkeypatch.setattr(cli, "run_once", run_once)
    levels = root.level, betai.level
    try:
        assert cli.main(["run", "--once"]) == 0
    finally:
        root.setLevel(levels[0])
        betai.setLevel(levels[1])
    out, err = capfd.readouterr()
    assert "calling with" in err and "HTTP Request" in err
    assert token not in out + err
