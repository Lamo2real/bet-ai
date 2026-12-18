from __future__ import annotations

import datetime as dt
from decimal import Decimal

import httpx
import pytest

from betai.providers.http import ProviderAuthError
from betai.providers.models import Capability
from betai.providers.sportmonks import SportmonksClient
from support.http import Recorder, json_response
from support.providers import NOW, load, no_sleep, now

TOKEN = "sm_TOKEN_abc"


def make(rec: Recorder, **kw: object) -> SportmonksClient:
    return SportmonksClient(TOKEN, transport=rec.transport, now=now, sleep=no_sleep, **kw)  # type: ignore[arg-type]


def paged(request: httpx.Request) -> httpx.Response:
    if "cursor" in request.url.params:
        return json_response(load("sportmonks_fixtures_page2.json"))
    return json_response(load("sportmonks_fixtures_page1.json"))


def test_fixtures_follow_cursor_pagination_and_normalise() -> None:
    rec = Recorder(paged)
    result = make(rec).fixtures_between(dt.date(2026, 11, 29), dt.date(2026, 12, 2))
    assert result.requests_made == 2
    first, second = rec.requests
    assert first.url.path == "/v3/football/fixtures/between/2026-11-29/2026-12-02"
    assert first.url.params["per_page"] == "50"
    assert first.url.params["include"] == "participants"
    assert second.url.params["cursor"] == "cur_page2"
    assert "per_page" not in second.url.params  # documented: never send both
    ids = [f.external_id for f in result.items]
    assert ids == ["1001", "1003"]
    f = result.items[0]
    assert (f.home_team_name, f.away_team_name) == ("Northvale Rovers", "Eastbridge United")
    assert f.kickoff_utc == dt.datetime(2026, 11, 30, 15, 0, tzinfo=dt.UTC)
    assert f.status == "SCHEDULED"
    assert f.competition_external_id == "271"
    assert result.items[1].status == "FINISHED"  # state 5 is a documented finished state


def test_fixture_without_home_away_location_is_reported_invalid_not_guessed() -> None:
    result = make(Recorder(paged)).fixtures_between(dt.date(2026, 11, 29), dt.date(2026, 12, 2))
    assert [i.external_id for i in result.invalid] == ["1004"]
    assert "meta.location" in result.invalid[0].reason
    assert result.invalid[0].raw["id"] == 1004


def test_token_goes_in_header_never_in_url() -> None:
    rec = Recorder(paged)
    make(rec).fixtures_between(dt.date(2026, 11, 29), dt.date(2026, 12, 2))
    for request in rec.requests:
        assert request.headers["Authorization"] == TOKEN  # raw token, no Bearer prefix
        assert TOKEN not in str(request.url)
        assert "api_token" not in request.url.params


def test_date_range_limit_is_enforced_locally() -> None:
    rec = Recorder(paged)
    with pytest.raises(ValueError, match="at most 100"):
        make(rec).fixtures_between(dt.date(2026, 1, 1), dt.date(2026, 6, 1))
    assert rec.requests == []


def test_status_is_live_shortly_after_kickoff_and_finished_by_state() -> None:
    payload = load("sportmonks_fixtures_page2.json")
    payload["data"][0]["state_id"] = 2
    payload["data"][0]["starting_at"] = "2026-11-30 11:00:00"
    payload["pagination"] = {"has_more": False}
    result = make(Recorder(lambda r: json_response(payload))).fixtures_between(
        dt.date(2026, 11, 30), dt.date(2026, 11, 30)
    )
    assert result.items[0].status == "LIVE"


def test_non_utc_timezone_without_timestamp_is_invalid() -> None:
    payload = load("sportmonks_fixtures_page2.json")
    payload["timezone"] = "Europe/Stockholm"
    payload["pagination"] = {"has_more": False}
    result = make(Recorder(lambda r: json_response(payload))).fixtures_between(
        dt.date(2026, 11, 30), dt.date(2026, 11, 30)
    )
    assert result.items == ()
    assert "timezone" in result.invalid[0].reason


def test_lineups_formations_positions_and_stats() -> None:
    rec = Recorder(lambda r: json_response(load("sportmonks_fixture_bundle.json")))
    lineups, stats = make(rec).lineups_and_stats("1001")
    request = rec.requests[0]
    assert request.url.path == "/v3/football/fixtures/1001"
    assert request.url.params["include"] == "participants;formations;lineups.detailedposition;lineups.details"
    by_team = {lu.team_external_id: lu for lu in lineups.items}
    home = by_team["501"]
    assert home.formation == "4-4-2"
    assert by_team["502"].formation == "4-1-4-1"
    players = {p.player_external_id: p for p in home.players}
    assert players["9001"].position == "GK" and players["9001"].formation_field == "1:1"
    assert players["9002"].position == "CB" and players["9002"].position_label == "Centre Back"
    assert players["9003"].position == "CM" and players["9003"].formation_position == 6
    assert players["9005"].is_starter is False and players["9005"].position_certainty == "INFERRED"
    # no detailed position: coarse group fallback, flagged INFERRED
    assert players["9006"].position == "CM" and players["9006"].position_certainty == "INFERRED"
    assert players["9001"].position_certainty == "CONFIRMED"

    by_player = {s.player_external_id: s for s in stats.items}
    s = by_player["9003"]
    assert (s.minutes, s.shots, s.shots_on_target, s.goals, s.assists) == (90, 2, 1, 0, 1)
    assert (s.passes, s.accurate_passes, s.tackles) == (34, 30, 3)
    assert s.rating == Decimal("7.75") and isinstance(s.rating, Decimal)
    assert s.is_complete()
    # keeper row has no shots statistics: missing means None, never zero
    keeper = by_player["9001"]
    assert keeper.shots is None and keeper.goals is None and not keeper.is_complete()
    assert "9005" not in by_player  # bench player without details has no stat row


def test_unknown_lineup_type_is_invalid() -> None:
    payload = load("sportmonks_fixture_bundle.json")
    payload["data"]["lineups"][0]["type_id"] = 99
    lineups, _ = make(Recorder(lambda r: json_response(payload))).lineups_and_stats("1001")
    assert len(lineups.invalid) == 1 and "type_id" in lineups.invalid[0].reason


def test_injuries_from_team_sidelined_include() -> None:
    rec = Recorder(lambda r: json_response(load("sportmonks_team_sidelined.json")))
    result = make(rec).injuries("501")
    assert rec.requests[0].url.path == "/v3/football/teams/501"
    assert rec.requests[0].url.params["include"] == "sidelined"
    assert len(result.items) == 1 and len(result.invalid) == 1
    inj = result.items[0]
    assert inj.category == "suspension" and inj.start_date == dt.date(2026, 11, 1) and inj.end_date is None
    assert inj.completed is False and inj.type_external_id == "561"


def test_historical_stats_only_from_finished_fixtures() -> None:
    bundle = load("sportmonks_fixture_bundle.json")["data"]
    finished = dict(bundle, id=2001, state_id=5)
    scheduled = dict(bundle, id=2002, state_id=1)
    payload = {"data": [finished, scheduled], "pagination": {"has_more": False}, "timezone": "UTC"}
    result = make(Recorder(lambda r: json_response(payload))).historical_player_stats(
        dt.date(2026, 11, 1), dt.date(2026, 11, 20)
    )
    assert {s.fixture_external_id for s in result.items} == {"2001"}


def test_auth_failure_surfaces_without_token() -> None:
    rec = Recorder(lambda r: json_response({"error": "Unauthenticated.", "message": TOKEN}, 401))
    with pytest.raises(ProviderAuthError) as exc:
        make(rec).fixtures_between(dt.date(2026, 11, 29), dt.date(2026, 11, 30))
    assert TOKEN not in str(exc.value) and TOKEN not in exc.value.body_snippet


def test_capabilities_descriptor() -> None:
    caps = make(Recorder(paged)).capabilities
    assert {
        Capability.FIXTURES,
        Capability.LINEUPS,
        Capability.FORMATIONS,
        Capability.PLAYER_STATS,
    } <= caps.supports
    assert caps.verified_on == dt.date(2026, 11, 30)
    assert all(url.startswith("https://docs.sportmonks.com/") for url in caps.doc_urls)
    assert caps.unverified


def test_constructor_validation() -> None:
    with pytest.raises(ValueError):
        SportmonksClient("")
    with pytest.raises(ValueError):
        SportmonksClient("x", per_page=51)
    assert NOW.tzinfo is dt.UTC
