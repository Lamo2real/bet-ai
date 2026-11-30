"""Sportmonks Football API v3 client.

Only behaviour found in the official documentation (read 2026-11-30) is implemented:

* Base URL ``https://api.sportmonks.com/v3/football`` and the ``Authorization`` header carrying the
  raw token, no ``Bearer`` prefix (https://docs.sportmonks.com/v3/welcome/authentication).
  The token is sent in the header so it never appears in a URL or a log line.
* Envelope ``data``, ``pagination``, ``rate_limit``, ``subscription``, ``timezone``
  (https://docs.sportmonks.com/v3/api/error-codes, https://docs.sportmonks.com/v3/api/rate-limit).
* Cursor pagination: ``per_page`` (1 to 50, default 25) on the first call, then ``cursor`` taken from
  ``pagination.next_cursor``, never both
  (https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/introduction/pagination).
  The legacy ``page``/``next_page`` form is honoured when a response carries ``next_page`` and no cursor.
* Endpoints ``GET /fixtures/between/{start}/{end}`` (max 100 days) and ``GET /fixtures/{id}``
  (https://docs.sportmonks.com/v3/endpoints-and-entities/endpoints/fixtures), ``GET /teams/{id}`` with
  ``include=sidelined`` (https://docs.sportmonks.com/v3/endpoints-and-entities/entities/team-player-squad-coach-and-referee.md).
* Includes joined with ``;`` and nested with ``.`` (https://docs.sportmonks.com/v3/api/syntax):
  ``participants``, ``formations``, ``lineups.detailedposition``, ``lineups.details``.
* Lineup rows: ``type_id`` 11 starting XI and 12 bench, ``formation_field``, ``formation_position``,
  ``position_id``, ``detailed_position_id``, ``player_name``
  (https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/lineups-and-formations).
* Player statistic type ids from https://docs.sportmonks.com/v3/definitions/types/statistics/player-statistics:
  42 shots, 86 shots on target, 52 goals, 79 assists, 119 minutes, 80 passes, 116 accurate passes,
  78 tackles, 118 rating. ``lineups.details`` rows are ``{type_id, data: {value}}``.
* Rate limit: per entity per hour (plan dependent). The limiter defaults to the lowest paid figure
  (2,000 per hour, https://docs.sportmonks.com/v3/api/rate-limit).

NOT documented on the pages read, so handled defensively and flagged for a live check:

* ``participants[].meta.location`` ("home" or "away"). A fixture without it is dead-lettered, never guessed.
* The meaning of fixture ``state_id`` values other than 5, 7 and 8 (documented as the finished states on
  the date range page). Other states are mapped by INFERENCE from kickoff time (see ``_status``).
* The 429 body and a ``Retry-After`` header. ``Retry-After`` is honoured only if the server sends it.
* Premium Expected Lineups: not used. This client never produces EXPECTED lineups.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Callable, Mapping
from decimal import Decimal
from typing import Any

import httpx

from betai.core.schemas import Certainty, FixtureStatus, Position
from betai.providers.base import FootballDataProvider
from betai.providers.http import (
    CircuitBreaker,
    ProviderHttpClient,
    RateLimiter,
    RetryPolicy,
)
from betai.providers.models import (
    Capability,
    FetchResult,
    InvalidPayload,
    ProviderCapabilities,
    ProviderFixture,
    ProviderInjury,
    ProviderLineup,
    ProviderLineupPlayer,
    ProviderPlayerStat,
)

PROVIDER_KEY = "sportmonks"
BASE_URL = "https://api.sportmonks.com/v3/football"
MAX_PER_PAGE = 50
MAX_RANGE_DAYS = 100
MAX_PAGES = 200

#: Finished states, documented on the "fixtures between" page ("retain finished states 5, 7 and 8").
FINISHED_STATE_IDS = frozenset({5, 7, 8})
LIVE_WINDOW = dt.timedelta(hours=3)

TYPE_STARTING = 11
TYPE_BENCH = 12

STAT_TYPES: Mapping[str, int] = {
    "shots": 42,
    "shots_on_target": 86,
    "goals": 52,
    "assists": 79,
    "minutes": 119,
    "passes": 80,
    "accurate_passes": 116,
    "tackles": 78,
    "rating": 118,
}
_STAT_BY_TYPE = {v: k for k, v in STAT_TYPES.items()}

#: ``detailed_position_id`` values that appear in the documentation examples (lineups tutorial).
#: 150 (Attacking Midfield) appears only in a summary of that page, so it is the least certain entry.
DETAILED_POSITION: Mapping[int, tuple[Position, str]] = {
    24: ("GK", "Goalkeeper"),
    27: ("ST", "Attacker"),
    148: ("CB", "Centre Back"),
    149: ("DM", "Defensive Midfield"),
    150: ("AM", "Attacking Midfield"),
    153: ("CM", "Central Midfield"),
    154: ("RB", "Right Back"),
    155: ("LB", "Left Back"),
    157: ("LM", "Left Midfield"),
    158: ("RM", "Right Midfield"),
}
#: Coarse ``position_id`` groups seen on lineup rows: 24 goalkeeper, 25 defender, 26 midfielder, 27 attacker.
#: Used only when no detailed position is present, and then the certainty is INFERRED.
POSITION_GROUP: Mapping[int, tuple[Position, str]] = {
    24: ("GK", "Goalkeeper"),
    25: ("CB", "Defender"),
    26: ("CM", "Midfielder"),
    27: ("ST", "Attacker"),
}

CAPABILITIES = ProviderCapabilities(
    provider_key=PROVIDER_KEY,
    kind="FOOTBALL_DATA",
    supports=frozenset(
        {
            Capability.FIXTURES,
            Capability.LINEUPS,
            Capability.FORMATIONS,
            Capability.POSITIONS,
            Capability.PLAYER_STATS,
            Capability.INJURIES,
            Capability.HISTORICAL_STATS,
        }
    ),
    granularity={
        "fixtures": "by date range (max 100 days), cursor paginated, per page 1 to 50",
        "lineups": "starting XI (type 11) and bench (type 12), official lineups only",
        "formations": "formation string per team, formation_field and formation_position per player",
        "positions": "detailed position (for example Central Midfield) with coarse group fallback",
        "player_stats": "per fixture via lineups.details: shots, shots on target, goals, assists, minutes, "
        "passes, accurate passes, tackles, rating. A missing stat is None, never zero",
        "injuries": "team level sidelined include (injury or suspension), no standalone endpoint",
        "historical_stats": "fixtures between dates with lineups.details; depth depends on the plan",
    },
    rate_limits="per entity per hour: Free 3,000, Starter 2,000, Growth 2,500, Pro 3,000, Enterprise 5,000",
    credit_notes="Each page of a paginated response is one call against the entity bucket.",
    verified_on=dt.date(2026, 11, 30),
    doc_urls=(
        "https://docs.sportmonks.com/v3/welcome/authentication",
        "https://docs.sportmonks.com/v3/api/rate-limit",
        "https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/introduction/pagination",
        "https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/lineups-and-formations",
        "https://docs.sportmonks.com/v3/endpoints-and-entities/endpoints/fixtures",
        "https://docs.sportmonks.com/v3/definitions/types/statistics/player-statistics",
    ),
    unverified=(
        "participants[].meta.location is not on the pages read",
        "numeric state_id meanings other than 5, 7, 8",
        "429 response body and Retry-After header",
        "whether goals (type 52) is a plain number in lineups.details or split by open play and penalty",
    ),
)


class SportmonksError(ValueError):
    """A single payload item did not match the documented shape."""


def _int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, Decimal) and value == value.to_integral_value():
        return int(value)
    if isinstance(value, str) and value.isdigit():
        return int(value)
    return None


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, Decimal)):
        return Decimal(value)
    return None


class SportmonksClient(FootballDataProvider):
    def __init__(
        self,
        token: str,
        *,
        base_url: str = BASE_URL,
        transport: httpx.BaseTransport | None = None,
        calls_per_hour: int = 2000,
        per_page: int = MAX_PER_PAGE,
        now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
        sleep: Callable[[float], None] | None = None,
        rate_limiter: RateLimiter | None = None,
        retry: RetryPolicy | None = None,
        breaker: CircuitBreaker | None = None,
    ) -> None:
        if not 1 <= per_page <= MAX_PER_PAGE:
            raise ValueError(f"per_page must be between 1 and {MAX_PER_PAGE}")
        if not token:
            raise ValueError("a Sportmonks API token is required")
        self._per_page = per_page
        self._now = now
        kwargs: dict[str, Any] = {}
        if sleep is not None:
            kwargs["sleep"] = sleep
        self.http = ProviderHttpClient(
            provider=PROVIDER_KEY,
            base_url=base_url,
            auth_header="Authorization",
            auth_value=token,
            transport=transport,
            rate_limiter=rate_limiter or RateLimiter(calls_per_hour, 3600.0),
            retry=retry or RetryPolicy(),
            breaker=breaker or CircuitBreaker(),
            **kwargs,
        )
        self.last_rate_limit: Mapping[str, Any] | None = None

    @property
    def capabilities(self) -> ProviderCapabilities:
        return CAPABILITIES

    # -- transport -------------------------------------------------------------------------------

    def _get_pages(self, path: str, params: dict[str, str]) -> tuple[list[Any], str, int]:
        """Follow pagination. Returns (items, envelope timezone, requests made)."""
        items: list[Any] = []
        timezone = "UTC"
        requests = 0
        query = dict(params)
        query["per_page"] = str(self._per_page)
        for _ in range(MAX_PAGES):
            result = self.http.get_json(path, query)
            requests += 1
            body = result.data
            if not isinstance(body, dict) or "data" not in body:
                raise SportmonksError("response has no data envelope")
            timezone = str(body.get("timezone", timezone))
            if isinstance(body.get("rate_limit"), dict):
                self.last_rate_limit = body["rate_limit"]
            data = body["data"]
            if isinstance(data, list):
                items.extend(data)
            else:
                items.append(data)
            page = body.get("pagination")
            if not isinstance(page, dict) or not page.get("has_more"):
                break
            if page.get("next_cursor"):
                query = {k: v for k, v in params.items()}
                query["cursor"] = str(page["next_cursor"])  # never sent together with per_page
            elif page.get("next_page"):
                query = dict(params)
                query["per_page"] = str(self._per_page)
                query["page"] = str(page["next_page"])
            else:
                break
        return items, timezone, requests

    # -- fixtures --------------------------------------------------------------------------------

    def fixtures_between(self, start: dt.date, end: dt.date) -> FetchResult[ProviderFixture]:
        return self._fixtures(start, end, include="participants")

    def _fixtures(self, start: dt.date, end: dt.date, include: str) -> FetchResult[ProviderFixture]:
        if end < start:
            raise ValueError("end must not be before start")
        if (end - start).days > MAX_RANGE_DAYS:
            raise ValueError(f"the fixtures between endpoint allows at most {MAX_RANGE_DAYS} days")
        items, tz, requests = self._get_pages(
            f"/fixtures/between/{start.isoformat()}/{end.isoformat()}", {"include": include}
        )
        now = self._now()
        valid: list[ProviderFixture] = []
        invalid: list[InvalidPayload] = []
        for raw in items:
            try:
                valid.append(self._parse_fixture(raw, tz, now))
            except (SportmonksError, ValueError, TypeError, KeyError) as exc:
                invalid.append(self._invalid("fixture", raw, str(exc)))
        return FetchResult[ProviderFixture](
            items=tuple(valid), invalid=tuple(invalid), requests_made=requests, fetched_at=now
        )

    @staticmethod
    def _invalid(entity: str, raw: Any, reason: str) -> InvalidPayload:
        ext = raw.get("id") if isinstance(raw, dict) else None
        return InvalidPayload(
            provider_key=PROVIDER_KEY,
            entity=entity,
            reason=reason[:500],
            raw=raw,
            external_id=None if ext is None else str(ext),
        )

    @staticmethod
    def _kickoff(raw: Mapping[str, Any], tz: str) -> dt.datetime:
        stamp = _int(raw.get("starting_at_timestamp"))
        if stamp is not None:
            return dt.datetime.fromtimestamp(stamp, dt.UTC)
        text = raw.get("starting_at")
        if not isinstance(text, str):
            raise SportmonksError("fixture has neither starting_at_timestamp nor starting_at")
        if tz != "UTC":
            raise SportmonksError(f"starting_at is in timezone {tz!r}, only UTC is accepted")
        return dt.datetime.strptime(text, "%Y-%m-%d %H:%M:%S").replace(tzinfo=dt.UTC)

    @staticmethod
    def _status(state_id: int | None, kickoff: dt.datetime, now: dt.datetime) -> FixtureStatus:
        """FACT: state ids 5, 7 and 8 are finished. INFERENCE: otherwise by kickoff time versus now.

        Postponed and cancelled states cannot be told apart from the documentation read, so a fixture in
        such a state is reported as SCHEDULED or LIVE by time only. Re-verify with ``include=state``.
        """
        if state_id in FINISHED_STATE_IDS:
            return "FINISHED"
        if kickoff > now:
            return "SCHEDULED"
        if now - kickoff <= LIVE_WINDOW:
            return "LIVE"
        return "SCHEDULED"

    def _parse_fixture(self, raw: Any, tz: str, now: dt.datetime) -> ProviderFixture:
        if not isinstance(raw, dict):
            raise SportmonksError("fixture is not an object")
        ext = _int(raw.get("id"))
        if ext is None:
            raise SportmonksError("fixture has no id")
        home: dict[str, Any] | None = None
        away: dict[str, Any] | None = None
        for p in raw.get("participants") or []:
            location = (p.get("meta") or {}).get("location")
            if location == "home":
                home = p
            elif location == "away":
                away = p
        if home is None or away is None:
            raise SportmonksError("participants with meta.location home and away are missing")
        for team in (home, away):
            if _int(team.get("id")) is None or not isinstance(team.get("name"), str):
                raise SportmonksError("participant without id or name")
        kickoff = self._kickoff(raw, tz)
        league = _int(raw.get("league_id"))
        return ProviderFixture(
            provider_key=PROVIDER_KEY,
            external_id=str(ext),
            competition_external_id=None if league is None else str(league),
            home_team_external_id=str(home["id"]),
            home_team_name=home["name"],
            away_team_external_id=str(away["id"]),
            away_team_name=away["name"],
            kickoff_utc=kickoff,
            status=self._status(_int(raw.get("state_id")), kickoff, now),
        )

    # -- lineups and player stats ----------------------------------------------------------------

    def lineups_and_stats(
        self, fixture_external_id: str
    ) -> tuple[FetchResult[ProviderLineup], FetchResult[ProviderPlayerStat]]:
        result = self.http.get_json(
            f"/fixtures/{fixture_external_id}",
            {"include": "participants;formations;lineups.detailedposition;lineups.details"},
        )
        now = self._now()
        body = result.data
        if not isinstance(body, dict) or not isinstance(body.get("data"), dict):
            bad = self._invalid("fixture_bundle", body, "response has no data object")
            empty_l = FetchResult[ProviderLineup](invalid=(bad,), requests_made=1, fetched_at=now)
            empty_s = FetchResult[ProviderPlayerStat](requests_made=1, fetched_at=now)
            return empty_l, empty_s
        if isinstance(body.get("rate_limit"), dict):
            self.last_rate_limit = body["rate_limit"]
        lineups, stats = self._parse_bundle(body["data"], fixture_external_id, now)
        return (
            FetchResult[ProviderLineup](
                items=tuple(lineups[0]), invalid=tuple(lineups[1]), requests_made=1, fetched_at=now
            ),
            FetchResult[ProviderPlayerStat](
                items=tuple(stats[0]), invalid=tuple(stats[1]), requests_made=0, fetched_at=now
            ),
        )

    def _parse_bundle(
        self, fixture: dict[str, Any], fixture_id: str, now: dt.datetime
    ) -> tuple[
        tuple[list[ProviderLineup], list[InvalidPayload]],
        tuple[list[ProviderPlayerStat], list[InvalidPayload]],
    ]:
        formations: dict[str, str] = {}
        for f in fixture.get("formations") or []:
            team = _int(f.get("participant_id"))
            if team is not None and isinstance(f.get("formation"), str):
                formations[str(team)] = f["formation"]
        by_team: dict[str, list[dict[str, Any]]] = {}
        invalid_l: list[InvalidPayload] = []
        for row in fixture.get("lineups") or []:
            team = _int(row.get("team_id")) if isinstance(row, dict) else None
            if team is None:
                invalid_l.append(self._invalid("lineup_row", row, "lineup row without team_id"))
                continue
            by_team.setdefault(str(team), []).append(row)
        lineups: list[ProviderLineup] = []
        stats: list[ProviderPlayerStat] = []
        invalid_s: list[InvalidPayload] = []
        for team_id, rows in by_team.items():
            players: list[ProviderLineupPlayer] = []
            for row in rows:
                try:
                    player = self._parse_lineup_player(row)
                except (SportmonksError, ValueError, TypeError) as exc:
                    invalid_l.append(self._invalid("lineup_row", row, str(exc)))
                    continue
                if player is None:
                    continue
                players.append(player)
                details = row.get("details")
                if isinstance(details, list) and details:
                    stats.append(self._parse_stat(row, details, fixture_id, team_id, player, now))
            if any(p.is_starter for p in players):
                lineups.append(
                    ProviderLineup(
                        provider_key=PROVIDER_KEY,
                        fixture_external_id=fixture_id,
                        team_external_id=team_id,
                        formation=formations.get(team_id),
                        players=tuple(players),
                        captured_at=now,
                    )
                )
        return (lineups, invalid_l), (stats, invalid_s)

    @staticmethod
    def _parse_lineup_player(row: Mapping[str, Any]) -> ProviderLineupPlayer | None:
        type_id = _int(row.get("type_id"))
        if type_id not in (TYPE_STARTING, TYPE_BENCH):
            raise SportmonksError(f"unknown lineup type_id {type_id!r}")
        pid = _int(row.get("player_id"))
        name = row.get("player_name")
        if pid is None or not isinstance(name, str) or not name:
            raise SportmonksError("lineup row without player_id or player_name")
        position: Position | None = None
        label: str | None = None
        certainty: Certainty = "CONFIRMED"
        detailed_id = _int(row.get("detailed_position_id"))
        detailed = row.get("detailedposition")
        if detailed_id is None and isinstance(detailed, dict):
            detailed_id = _int(detailed.get("id"))
        if detailed_id is not None and detailed_id in DETAILED_POSITION:
            position, label = DETAILED_POSITION[detailed_id]
        else:
            group = _int(row.get("position_id"))
            if group is not None and group in POSITION_GROUP:
                position, label = POSITION_GROUP[group]
                certainty = "INFERRED"
            elif isinstance(detailed, dict) and isinstance(detailed.get("name"), str):
                label = detailed["name"]
        field_ = row.get("formation_field")
        return ProviderLineupPlayer(
            player_external_id=str(pid),
            name=name,
            is_starter=type_id == TYPE_STARTING,
            position=position,
            position_label=label,
            position_certainty=certainty,
            formation_field=field_ if isinstance(field_, str) else None,
            formation_position=_int(row.get("formation_position")),
            jersey_number=_int(row.get("jersey_number")),
        )

    @staticmethod
    def _parse_stat(
        row: Mapping[str, Any],
        details: list[Any],
        fixture_id: str,
        team_id: str,
        player: ProviderLineupPlayer,
        now: dt.datetime,
    ) -> ProviderPlayerStat:
        values: dict[str, Any] = {}
        for d in details:
            if not isinstance(d, dict):
                continue
            key = _STAT_BY_TYPE.get(_int(d.get("type_id")) or -1)
            if key is None:
                continue
            raw_value = (d.get("data") or {}).get("value") if isinstance(d.get("data"), dict) else None
            values[key] = _decimal(raw_value) if key == "rating" else _int(raw_value)
        return ProviderPlayerStat(
            provider_key=PROVIDER_KEY,
            fixture_external_id=fixture_id,
            team_external_id=team_id,
            player_external_id=player.player_external_id,
            player_name=player.name,
            position=player.position,
            captured_at=now,
            **values,
        )

    # -- injuries ----------------------------------------------------------------------------------

    def injuries(self, team_external_id: str) -> FetchResult[ProviderInjury]:
        result = self.http.get_json(f"/teams/{team_external_id}", {"include": "sidelined"})
        now = self._now()
        body = result.data
        data = body.get("data") if isinstance(body, dict) else None
        rows = data.get("sidelined") if isinstance(data, dict) else None
        valid: list[ProviderInjury] = []
        invalid: list[InvalidPayload] = []
        for raw in rows or []:
            try:
                player = _int(raw.get("player_id"))
                category = raw.get("category")
                if player is None or not isinstance(category, str):
                    raise SportmonksError("sidelined row without player_id or category")
                type_id = _int(raw.get("type_id"))
                valid.append(
                    ProviderInjury(
                        provider_key=PROVIDER_KEY,
                        player_external_id=str(player),
                        team_external_id=str(_int(raw.get("team_id")) or team_external_id),
                        category=category,
                        type_external_id=None if type_id is None else str(type_id),
                        start_date=_date(raw.get("start_date")),
                        end_date=_date(raw.get("end_date")),
                        completed=raw.get("completed") if isinstance(raw.get("completed"), bool) else None,
                        captured_at=now,
                    )
                )
            except (SportmonksError, ValueError, TypeError, AttributeError) as exc:
                invalid.append(self._invalid("injury", raw, str(exc)))
        return FetchResult[ProviderInjury](
            items=tuple(valid), invalid=tuple(invalid), requests_made=1, fetched_at=now
        )

    # -- history -----------------------------------------------------------------------------------

    def historical_player_stats(self, start: dt.date, end: dt.date) -> FetchResult[ProviderPlayerStat]:
        """Stats of finished fixtures between two dates (range at most 100 days, plan depth applies)."""
        if end < start:
            raise ValueError("end must not be before start")
        if (end - start).days > MAX_RANGE_DAYS:
            raise ValueError(f"the fixtures between endpoint allows at most {MAX_RANGE_DAYS} days")
        items, _tz, requests = self._get_pages(
            f"/fixtures/between/{start.isoformat()}/{end.isoformat()}",
            {"include": "formations;lineups.detailedposition;lineups.details"},
        )
        now = self._now()
        stats: list[ProviderPlayerStat] = []
        invalid: list[InvalidPayload] = []
        for raw in items:
            if not isinstance(raw, dict) or _int(raw.get("state_id")) not in FINISHED_STATE_IDS:
                continue
            (_, inv_l), (st, inv_s) = self._parse_bundle(raw, str(raw.get("id")), now)
            stats.extend(st)
            invalid.extend(inv_l)
            invalid.extend(inv_s)
        return FetchResult[ProviderPlayerStat](
            items=tuple(stats), invalid=tuple(invalid), requests_made=requests, fetched_at=now
        )


def _date(value: Any) -> dt.date | None:
    if isinstance(value, str) and value:
        return dt.date.fromisoformat(value[:10])
    return None
