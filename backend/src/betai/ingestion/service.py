"""Ingestion service: one cycle pulls fixtures, lineups, player stats and odds through the provider
interfaces, validates, de-duplicates, maps identifiers and persists through ``betai.db``.

Guarantees:

* Odds go into the immutable ``odds_snapshots`` table. A side row in ``ingestion_provenance`` stores
  provider timestamp, capture timestamp, latency and the stale flag. Its unique ``content_key`` makes
  re-ingesting the same payload a no op (no duplicate snapshots).
* Payloads that fail validation are archived raw through ``RawArchive`` and recorded as dead letters.
* Every feed writes a feed health row (last success, last error, freshness status).
* One failing feed never stops the others. Errors are reported in the :class:`CycleReport`.
* Data is stored with ``data_source`` LIVE (real provider data). Nothing is ever fabricated: a missing
  statistic is skipped, never zero filled.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.db import models as m
from betai.ingestion import freshness
from betai.ingestion.archive import RawArchive
from betai.ingestion.freshness import FeedKind, FreshnessPolicy
from betai.ingestion.tables import DeadLetter, FeedHealth, Provenance
from betai.providers.base import FootballDataProvider, OddsProvider
from betai.providers.http import ProviderError, redact_text
from betai.providers.mapping import (
    IdentifierMapper,
    ensure_provider,
    match_fixture,
    resolve_player_by_name,
)
from betai.providers.models import (
    InvalidPayload,
    ProviderFixture,
    ProviderLineup,
    ProviderLineupPlayer,
    ProviderOddsEvent,
    ProviderOddsQuote,
    ProviderPlayerStat,
)

log = logging.getLogger("betai.ingestion")
DATA_SOURCE = "LIVE"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _utc_now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@dataclass
class CycleReport:
    started_at: dt.datetime
    fixtures_new: int = 0
    fixtures_updated: int = 0
    fixtures_unchanged: int = 0
    lineups_written: int = 0
    lineups_unchanged: int = 0
    stats_written: int = 0
    stats_skipped: int = 0
    events_seen: int = 0
    events_unmatched: int = 0
    snapshots_written: int = 0
    snapshots_duplicate: int = 0
    snapshots_stale: int = 0
    quotes_unmatched_player: int = 0
    dead_letters: int = 0
    errors: dict[str, str] = field(default_factory=dict)
    skipped_feeds: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = dict(self.__dict__)
        out["started_at"] = self.started_at.isoformat()
        return out


@dataclass(frozen=True)
class IngestionConfig:
    fixture_lookahead_days: int = 3
    lineup_window: dt.timedelta = dt.timedelta(hours=3)
    stats_lookback: dt.timedelta = dt.timedelta(hours=12)
    odds_window: dt.timedelta = dt.timedelta(hours=24)
    odds_sport_keys: tuple[str, ...] = ()
    odds_markets: tuple[str, ...] | None = None
    match_tolerance: dt.timedelta = dt.timedelta(minutes=30)


class IngestionService:
    def __init__(
        self,
        session: Session,
        archive: RawArchive,
        *,
        football: FootballDataProvider | None = None,
        odds: OddsProvider | None = None,
        config: IngestionConfig | None = None,
        policy: FreshnessPolicy | None = None,
        now: Callable[[], dt.datetime] = _utc_now,
    ) -> None:
        self.session = session
        self.archive = archive
        self.football = football
        self.odds = odds
        self.config = config or IngestionConfig()
        self.policy = policy or FreshnessPolicy()
        self._now = now

    # ------------------------------------------------------------------------------------------
    # Cycle
    # ------------------------------------------------------------------------------------------

    def run_cycle(self) -> CycleReport:
        report = CycleReport(started_at=self._now())
        if self.football is not None:
            fk = self.football.capabilities.provider_key
            self._guard(report, f"{fk}.fixtures", fk, self._cycle_fixtures)
            self._guard(report, f"{fk}.lineups", fk, self._cycle_lineups)
        else:
            report.skipped_feeds += ["football.fixtures", "football.lineups"]
        if self.odds is not None and self.config.odds_sport_keys:
            ok = self.odds.capabilities.provider_key
            self._guard(report, f"{ok}.odds", ok, self._cycle_odds)
        else:
            report.skipped_feeds.append("odds.odds")
        self.evaluate_freshness()
        self.session.commit()
        return report

    def _guard(
        self, report: CycleReport, feed_key: str, provider_key: str, step: Callable[[CycleReport], int]
    ) -> None:
        attempted = self._now()
        try:
            records = step(report)
        except ProviderError as exc:
            self.session.rollback()
            self._record_error(feed_key, provider_key, attempted, f"{type(exc).__name__}: {exc}")
            report.errors[feed_key] = redact_text(f"{type(exc).__name__}: {exc}")
        except Exception as exc:  # noqa: BLE001 - one broken feed must not stop the others
            self.session.rollback()
            msg = f"unexpected {type(exc).__name__}: {redact_text(str(exc))[:300]}"
            log.exception("feed %s failed", feed_key)
            self._record_error(feed_key, provider_key, attempted, msg)
            report.errors[feed_key] = msg
        else:
            self._record_success(feed_key, provider_key, attempted, records)
        self.session.commit()

    # ------------------------------------------------------------------------------------------
    # Feed health
    # ------------------------------------------------------------------------------------------

    def _health(self, feed_key: str, provider_key: str) -> FeedHealth:
        row = self.session.get(FeedHealth, feed_key)
        if row is None:
            row = FeedHealth(
                feed_key=feed_key,
                provider_key=provider_key,
                freshness_status="NEVER",
                records_last_success=0,
                updated_at=self._now(),
            )
            self.session.add(row)
        return row

    def _record_success(self, feed_key: str, provider_key: str, at: dt.datetime, records: int) -> None:
        row = self._health(feed_key, provider_key)
        row.last_attempt_at = at
        row.last_success_at = self._now()
        row.records_last_success = records
        row.updated_at = self._now()

    def _record_error(self, feed_key: str, provider_key: str, at: dt.datetime, error: str) -> None:
        row = self._health(feed_key, provider_key)
        row.last_attempt_at = at
        row.last_error_at = self._now()
        row.last_error = redact_text(error)[:500]
        row.updated_at = self._now()

    @staticmethod
    def _feed_kind(feed_key: str) -> FeedKind:
        suffix = feed_key.split(".", 1)[1]
        kinds: dict[str, FeedKind] = {
            "fixtures": "fixtures",
            "lineups": "lineups",
            "odds": "odds",
            "injuries": "injuries",
            "player_stats": "player_stats",
        }
        return kinds[suffix]

    def evaluate_freshness(self) -> dict[str, str]:
        """Update ``freshness_status`` of every feed. Returns feed key to status."""
        now = self._now()
        next_kickoff = self.session.scalar(
            select(m.Fixture.kickoff_at)
            .where(m.Fixture.kickoff_at >= now, m.Fixture.status == "SCHEDULED")
            .order_by(m.Fixture.kickoff_at)
            .limit(1)
        )
        out: dict[str, str] = {}
        for row in self.session.scalars(select(FeedHealth)):
            status, age, limit = freshness.evaluate(
                self._feed_kind(row.feed_key), row.last_success_at, now, next_kickoff, self.policy
            )
            row.freshness_status = status
            row.age_seconds = age
            row.stale_after_seconds = limit
            row.updated_at = now
            out[row.feed_key] = status
        self.session.flush()
        return out

    # ------------------------------------------------------------------------------------------
    # Dead letters and provenance
    # ------------------------------------------------------------------------------------------

    def dead_letter(self, item: InvalidPayload) -> bool:
        """Archive and record a failed payload. Returns False when this exact payload is already recorded."""
        payload = json.dumps(item.raw, default=str, sort_keys=True)
        digest = _sha(payload)
        known = self.session.scalar(
            select(DeadLetter.id).where(
                DeadLetter.provider_key == item.provider_key,
                DeadLetter.entity == item.entity,
                DeadLetter.payload_sha256 == digest,
            )
        )
        if known is not None:
            return False
        ref = self.archive.put(
            f"dead-letters/{item.provider_key}/{item.entity}/{digest}.json", payload.encode("utf-8")
        )
        self.session.add(
            DeadLetter(
                id=str(uuid.uuid4()),
                provider_key=item.provider_key,
                entity=item.entity,
                external_id=item.external_id,
                reason=redact_text(item.reason)[:500],
                raw_ref=ref,
                payload_sha256=digest,
                created_at=self._now(),
            )
        )
        self.session.flush()
        return True

    def _dead_letters(self, report: CycleReport, items: Sequence[InvalidPayload]) -> None:
        for item in items:
            if self.dead_letter(item):
                report.dead_letters += 1
        self.session.flush()

    def _seen(self, content_key: str) -> bool:
        return (
            self.session.scalar(select(Provenance.id).where(Provenance.content_key == content_key))
            is not None
        )

    def _provenance(
        self,
        provider_key: str,
        entity_type: str,
        internal_id: str,
        external_id: str,
        content_key: str,
        captured_at: dt.datetime,
        *,
        provider_timestamp: dt.datetime | None = None,
        latency_ms: int | None = None,
        is_stale: bool = False,
    ) -> None:
        self.session.add(
            Provenance(
                id=str(uuid.uuid4()),
                provider_key=provider_key,
                entity_type=entity_type,
                internal_id=internal_id,
                external_id=external_id,
                content_key=content_key,
                provider_timestamp=provider_timestamp,
                captured_at=captured_at,
                latency_ms=latency_ms,
                is_stale=is_stale,
            )
        )

    # ------------------------------------------------------------------------------------------
    # Fixtures
    # ------------------------------------------------------------------------------------------

    def _cycle_fixtures(self, report: CycleReport) -> int:
        assert self.football is not None
        today = self._now().date()
        result = self.football.fixtures_between(
            today, today + dt.timedelta(days=self.config.fixture_lookahead_days)
        )
        self._dead_letters(report, result.invalid)
        self.persist_fixtures(result.items, report)
        return len(result.items)

    def persist_fixtures(self, fixtures: Sequence[ProviderFixture], report: CycleReport) -> None:
        seen: set[tuple[str, str]] = set()
        for fx in fixtures:
            if (fx.provider_key, fx.external_id) in seen:  # de-duplicate within one payload
                continue
            seen.add((fx.provider_key, fx.external_id))
            self._persist_fixture(fx, report)
        self.session.flush()

    def _persist_fixture(self, fx: ProviderFixture, report: CycleReport) -> str:
        provider_id = ensure_provider(self.session, fx.provider_key, fx.provider_key, "FOOTBALL_DATA")
        mapper = IdentifierMapper(self.session, provider_id)
        content_key = _sha(f"fixture|{fx.provider_key}|{fx.model_dump_json()}")
        internal = mapper.resolve("fixture", fx.external_id)
        if internal is not None and self._seen(content_key):
            report.fixtures_unchanged += 1
            return internal

        def team(external_id: str, name: str) -> str:
            tid, _ = mapper.get_or_create(
                "team",
                external_id,
                lambda new_id: self.session.add(m.Team(id=new_id, name=name, data_source=DATA_SOURCE)),
            )
            return tid

        if internal is None:
            existing = match_fixture(
                self.session,
                fx.home_team_name,
                fx.away_team_name,
                fx.kickoff_utc,
                self.config.match_tolerance,
            )
            if existing is not None:  # same match already known from another provider: link, do not duplicate
                mapper.link("fixture", fx.external_id, existing)
                internal = existing
                created = False
            else:
                comp = self._competition(mapper, fx)
                home_id = team(fx.home_team_external_id, fx.home_team_name)
                away_id = team(fx.away_team_external_id, fx.away_team_name)
                internal = str(uuid.uuid4())
                self.session.add(
                    m.Fixture(
                        id=internal,
                        competition_id=comp,
                        home_team_id=home_id,
                        away_team_id=away_id,
                        kickoff_at=fx.kickoff_utc,
                        status=fx.status,
                        home_goals=fx.home_goals,
                        away_goals=fx.away_goals,
                        data_source=DATA_SOURCE,
                    )
                )
                self.session.flush()
                mapper.link("fixture", fx.external_id, internal)
                created = True
        else:
            created = False
        if created:
            report.fixtures_new += 1
        else:
            row = self.session.get(m.Fixture, internal)
            assert row is not None
            row.kickoff_at = fx.kickoff_utc
            row.status = fx.status
            if fx.home_goals is not None:
                row.home_goals, row.away_goals = fx.home_goals, fx.away_goals
            row.updated_at = self._now()
            report.fixtures_updated += 1
        self._provenance(fx.provider_key, "fixture", internal, fx.external_id, content_key, self._now())
        return internal

    def _competition(self, mapper: IdentifierMapper, fx: ProviderFixture) -> str:
        ext = fx.competition_external_id or "unknown"
        name = fx.competition_name or f"{fx.provider_key} league {ext} (name not fetched)"
        cid, _ = mapper.get_or_create(
            "competition",
            ext,
            lambda new_id: self.session.add(m.Competition(id=new_id, name=name, data_source=DATA_SOURCE)),
        )
        return cid

    # ------------------------------------------------------------------------------------------
    # Lineups and player stats
    # ------------------------------------------------------------------------------------------

    def _cycle_lineups(self, report: CycleReport) -> int:
        assert self.football is not None
        now = self._now()
        pk = self.football.capabilities.provider_key
        provider_id = ensure_provider(self.session, pk, pk, "FOOTBALL_DATA")
        mapper = IdentifierMapper(self.session, provider_id)
        rows = self.session.execute(
            select(m.ProviderIdentifierMapping.external_id)
            .join(m.Fixture, m.Fixture.id == m.ProviderIdentifierMapping.internal_id)
            .where(
                m.ProviderIdentifierMapping.provider_id == provider_id,
                m.ProviderIdentifierMapping.entity_type == "fixture",
                m.Fixture.kickoff_at >= now - self.config.stats_lookback,
                m.Fixture.kickoff_at <= now + self.config.lineup_window,
            )
        ).all()
        count = 0
        for (ext,) in rows:
            lineups, stats = self.football.lineups_and_stats(ext)
            self._dead_letters(report, [*lineups.invalid, *stats.invalid])
            for lineup in lineups.items:
                self.persist_lineup(mapper, lineup, report)
                count += 1
            self.persist_stats(mapper, stats.items, report)
            self.session.commit()
        return count

    def persist_lineup(self, mapper: IdentifierMapper, lineup: ProviderLineup, report: CycleReport) -> None:
        fixture_id = mapper.resolve("fixture", lineup.fixture_external_id)
        team_id = mapper.resolve("team", lineup.team_external_id)
        if fixture_id is None or team_id is None:
            return
        content = lineup.model_dump_json(exclude={"captured_at"})
        content_key = _sha(f"lineup|{lineup.provider_key}|{content}")
        if self._seen(content_key):
            report.lineups_unchanged += 1
            return
        existing = self.session.scalar(
            select(m.Lineup).where(
                m.Lineup.fixture_id == fixture_id,
                m.Lineup.team_id == team_id,
                m.Lineup.status == lineup.status,
            )
        )
        if existing is None:
            existing = m.Lineup(
                id=str(uuid.uuid4()),
                fixture_id=fixture_id,
                team_id=team_id,
                status=lineup.status,
                formation=lineup.formation,
                published_at=lineup.captured_at,
                source=lineup.provider_key,
                data_source=DATA_SOURCE,
            )
            self.session.add(existing)
        else:
            existing.formation = lineup.formation
            existing.published_at = lineup.captured_at
            for old in self.session.scalars(
                select(m.LineupPlayer).where(m.LineupPlayer.lineup_id == existing.id)
            ):
                self.session.delete(old)
        self.session.flush()
        for p in lineup.players:
            if p.position is None:  # the database needs a position and we never invent one
                continue
            player_id, _ = mapper.get_or_create("player", p.player_external_id, self._new_player(p, team_id))
            self.session.add(
                m.LineupPlayer(
                    id=str(uuid.uuid4()),
                    lineup_id=existing.id,
                    player_id=player_id,
                    position=p.position,
                    role_description=p.position_label or p.position,
                    certainty=p.position_certainty,
                    is_starter=p.is_starter,
                )
            )
        self.session.flush()
        self._provenance(
            lineup.provider_key,
            "lineup",
            existing.id,
            lineup.fixture_external_id,
            content_key,
            lineup.captured_at,
        )
        report.lineups_written += 1

    def _new_player(self, p: ProviderLineupPlayer, team_id: str) -> Callable[[str], None]:
        def create(new_id: str) -> None:
            self.session.add(
                m.Player(
                    id=new_id,
                    name=p.name,
                    team_id=team_id,
                    usual_position=p.position or "CM",
                    data_source=DATA_SOURCE,
                )
            )

        return create

    def persist_stats(
        self, mapper: IdentifierMapper, stats: Sequence[ProviderPlayerStat], report: CycleReport
    ) -> None:
        for s in stats:
            fixture_id = mapper.resolve("fixture", s.fixture_external_id)
            team_id = mapper.resolve("team", s.team_external_id)
            player_id = mapper.resolve("player", s.player_external_id)
            fixture = None if fixture_id is None else self.session.get(m.Fixture, fixture_id)
            if (
                fixture is None
                or team_id is None
                or player_id is None
                or fixture.status != "FINISHED"
                or not s.is_complete()
                or s.position is None
            ):
                report.stats_skipped += 1
                continue
            content_key = _sha(f"stat|{s.provider_key}|{s.model_dump_json(exclude={'captured_at'})}")
            if self._seen(content_key):
                report.stats_skipped += 1
                continue
            assert s.minutes is not None and s.shots is not None and s.shots_on_target is not None
            assert s.goals is not None and s.assists is not None
            row = self.session.scalar(
                select(m.PlayerMatchStatistic).where(
                    m.PlayerMatchStatistic.fixture_id == fixture_id,
                    m.PlayerMatchStatistic.player_id == player_id,
                )
            )
            if row is None:
                row = m.PlayerMatchStatistic(
                    id=str(uuid.uuid4()),
                    fixture_id=fixture_id,
                    player_id=player_id,
                    team_id=team_id,
                    data_source=DATA_SOURCE,
                    position_played=s.position,
                    minutes=s.minutes,
                    shots=s.shots,
                    shots_on_target=s.shots_on_target,
                    goals=s.goals,
                    assists=s.assists,
                    recorded_at=s.captured_at,
                )
                self.session.add(row)
            row.position_played = s.position
            row.minutes, row.shots, row.shots_on_target = s.minutes, s.shots, s.shots_on_target
            row.goals, row.assists = s.goals, s.assists
            row.passes, row.tackles = s.passes, s.tackles
            row.recorded_at = s.captured_at
            self.session.flush()
            self._provenance(
                s.provider_key, "player_stat", row.id, s.player_external_id, content_key, s.captured_at
            )
            report.stats_written += 1

    # ------------------------------------------------------------------------------------------
    # Odds
    # ------------------------------------------------------------------------------------------

    def _cycle_odds(self, report: CycleReport) -> int:
        assert self.odds is not None
        now = self._now()
        total = 0
        for sport in self.config.odds_sport_keys:
            events = self.odds.events(sport, now, now + self.config.odds_window)
            self._dead_letters(report, events.invalid)
            for event in events.items:
                report.events_seen += 1
                fixture_id = match_fixture(
                    self.session,
                    event.home_team,
                    event.away_team,
                    event.commence_time_utc,
                    self.config.match_tolerance,
                )
                if fixture_id is None:
                    report.events_unmatched += 1
                    continue
                quotes = self.odds.player_prop_quotes(sport, event.external_id, self.config.odds_markets)
                self._dead_letters(report, quotes.invalid)
                total += self.persist_quotes(event, fixture_id, quotes.items, report)
                self.session.commit()
        return total

    def persist_quotes(
        self,
        event: ProviderOddsEvent,
        fixture_id: str,
        quotes: Sequence[ProviderOddsQuote],
        report: CycleReport,
    ) -> int:
        now = self._now()
        written = 0
        feed_provider = event.provider_key
        ensure_provider(self.session, feed_provider, feed_provider, "ODDS_FEED")
        player_cache: dict[str, str | None] = {}
        for q in quotes:
            if q.market_type is None or q.player_name is None:
                continue
            if q.player_name not in player_cache:
                player_cache[q.player_name] = resolve_player_by_name(self.session, fixture_id, q.player_name)
            player_id = player_cache[q.player_name]
            if player_id is None:
                report.quotes_unmatched_player += 1
                continue
            observed = q.provider_timestamp or q.captured_at
            key = "|".join(
                [
                    "odds",
                    q.provider_key,
                    q.event_external_id,
                    q.bookmaker_key,
                    q.provider_market_key,
                    player_id,
                    "" if q.line is None else str(q.line.normalize()),
                    q.selection,
                    str(q.odds.normalize()),
                    q.market_status,
                    observed.isoformat() if q.provider_timestamp else f"captured:{q.captured_at.isoformat()}",
                ]
            )
            content_key = _sha(key)
            if self._seen(content_key):
                report.snapshots_duplicate += 1
                continue
            bookmaker_id = ensure_provider(
                self.session, f"{q.provider_key}:{q.bookmaker_key}", q.bookmaker_key, "BOOKMAKER"
            )
            selection_id = self._selection(fixture_id, player_id, bookmaker_id, q)
            stale = freshness.is_stale("odds", observed, now, event.commence_time_utc, self.policy)
            snapshot_id = str(uuid.uuid4())
            self.session.add(
                m.OddsSnapshot(
                    id=snapshot_id,
                    market_selection_id=selection_id,
                    odds=q.odds,
                    market_status=q.market_status,
                    captured_at=q.captured_at,
                    data_source=DATA_SOURCE,
                )
            )
            self.session.flush()
            self._provenance(
                q.provider_key,
                "odds_snapshot",
                snapshot_id,
                q.event_external_id,
                content_key,
                q.captured_at,
                provider_timestamp=q.provider_timestamp,
                latency_ms=q.latency_ms,
                is_stale=stale,
            )
            written += 1
            report.snapshots_written += 1
            if stale:
                report.snapshots_stale += 1
        self.session.flush()
        return written

    def _selection(self, fixture_id: str, player_id: str, bookmaker_id: str, q: ProviderOddsQuote) -> str:
        assert q.market_type is not None
        line: Decimal | None = q.line
        stmt = select(m.Market).where(
            m.Market.fixture_id == fixture_id,
            m.Market.player_id == player_id,
            m.Market.bookmaker_provider_id == bookmaker_id,
            m.Market.market_type == q.market_type,
            m.Market.line.is_(None) if line is None else m.Market.line == line,
        )
        market = self.session.scalar(stmt)
        if market is None:
            market = m.Market(
                id=str(uuid.uuid4()),
                fixture_id=fixture_id,
                player_id=player_id,
                bookmaker_provider_id=bookmaker_id,
                market_type=q.market_type,
                line=line,
                settlement_rules=q.settlement_rules or f"UNDOCUMENTED by {q.provider_key}",
                data_source=DATA_SOURCE,
            )
            self.session.add(market)
            self.session.flush()
        selection = self.session.scalar(
            select(m.MarketSelection).where(
                m.MarketSelection.market_id == market.id, m.MarketSelection.selection == q.selection
            )
        )
        if selection is None:
            label = q.selection.title() if line is None else f"{q.selection.title()} {line.normalize():f}"
            selection = m.MarketSelection(
                id=str(uuid.uuid4()), market_id=market.id, selection=q.selection, label=label
            )
            self.session.add(selection)
            self.session.flush()
        return selection.id
