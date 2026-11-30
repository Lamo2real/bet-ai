"""DEMO seed. Builds a clearly labelled, fully FICTIONAL world.

2 competitions, 6 clubs, 66 players with match history, a double round of finished matches,
5 upcoming matches (2 to 72 hours ahead), lineups with role changes, made-up odds from
"DemoBook Alpha" and "DemoBook Beta", a "Paper wallet" with EUR 500.00, and fictional bookmaker
accounts.

Recommendations are NOT written by hand: the seed runs the real engine (core strategy skills,
confidence and ``evaluate_opportunity``). Past paper bets go through the real ACCEPT BET flow and
the paper settlement helper.

Every data row carries ``data_source = 'DEMO'``. The seed is idempotent: if the DEMO world exists
(and its completion marker is in the audit trail) it does nothing. A half-built world (the process
died midway) is detected by the missing marker and rebuilt.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, cast

from sqlalchemy import select, text, update
from sqlalchemy.orm import Session

from betai.adapters import default_adapters
from betai.core.decimals import dec
from betai.core.schemas import AcceptRecommendationRequest, Money, Position, RejectRecommendationRequest
from betai.core.strategies import STRATEGY_REGISTRY
from betai.db import models as m
from betai.seed.rng import binomial, int_between, make_rng, poisson
from betai.seed.world import (
    DEMO_BOOKMAKERS,
    DEMO_COMPETITIONS,
    DEMO_TEAMS,
    POSITION_RATES,
    PRICES_DEFENDER_STYLE,
    PRICES_PARTLY_ADJUSTED,
    PriceLine,
)
from betai.services.basics import LOCAL_USER, audit, ensure_user, notify
from betai.services.bets import recompute_wallet
from betai.services.engine import EngineOptions, EngineSummary, run_engine
from betai.services.execution import ExecutionDeps, accept_recommendation, reject_recommendation
from betai.services.markets import demo_settlement_rules
from betai.services.oddssource import DemoOddsSource
from betai.services.recommendations import get_recommendation
from betai.services.settings import get_settings
from betai.services.settlement import settle_paper_bets
from betai.util import new_id

MIN = dt.timedelta(minutes=1)
HOUR = dt.timedelta(hours=1)
DAY = dt.timedelta(days=1)
_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)

PAPER_PROVIDER_KEY = "paper"
SEED_DONE_ACTION = "DEMO_SEED_COMPLETED"
RNG_SEED = 20261129

#: Tables wiped by a DEMO reset. Users, settings, risk limit history and the audit trail are kept.
RESET_TABLES = (
    "settlements",
    "bet_status_events",
    "bets",
    "bet_intents",
    "recommendation_decisions",
    "recommendation_evidence",
    "recommendations",
    "model_predictions",
    "model_versions",
    "strategy_runs",
    "strategy_definitions",
    "odds_snapshots",
    "market_selections",
    "markets",
    "account_balance_snapshots",
    "bookmaker_capabilities",
    "bookmaker_accounts",
    "notifications",
    "player_match_statistics",
    "match_events",
    "tactical_observations",
    "lineup_players",
    "lineups",
    "fixtures",
    "player_position_history",
    "players",
    "teams",
    "seasons",
    "competitions",
    "provider_identifier_mappings",
    "data_providers",
)


@dataclass
class SeedSummary:
    skipped: bool = False
    teams: int = 0
    players: int = 0
    fixtures: int = 0
    upcoming_fixtures: int = 0
    past_engine: list[EngineSummary] = field(default_factory=list)
    upcoming_engine: EngineSummary | None = None
    paper_bets_placed: int = 0


def _paper_provider(session: Session) -> m.DataProvider | None:
    return session.scalars(select(m.DataProvider).where(m.DataProvider.key == PAPER_PROVIDER_KEY)).first()


def is_demo_seeded(session: Session) -> bool:
    """True when a COMPLETE DEMO world exists (the provider row and the completion marker)."""
    provider = _paper_provider(session)
    if provider is None:
        return False
    marker = session.scalars(
        select(m.AuditEvent.id).where(
            m.AuditEvent.action == SEED_DONE_ACTION, m.AuditEvent.entity_id == provider.id
        )
    ).first()
    return marker is not None


def demo_is_stale(session: Session, now: dt.datetime) -> bool:
    """True when the DEMO world is out of date: no upcoming match left, or every tip has expired."""
    upcoming = session.scalars(
        select(m.Fixture.id)
        .where(m.Fixture.data_source == "DEMO", m.Fixture.status == "SCHEDULED", m.Fixture.kickoff_at > now)
        .limit(1)
    ).first()
    if upcoming is None:
        return True
    open_tip = session.scalars(
        select(m.Recommendation.id)
        .where(m.Recommendation.status == "AWAITING_USER", m.Recommendation.expires_at > now)
        .limit(1)
    ).first()
    return open_tip is None


def reset_demo_data(session: Session, now: dt.datetime, user_id: str = LOCAL_USER.id) -> None:
    """Remove the DEMO world (local development and test stages only). Commits.

    Row triggers do not fire on TRUNCATE, which is how the immutable tables are cleared.
    """
    tables = ", ".join(f'"{t}"' for t in RESET_TABLES)
    session.execute(text(f"TRUNCATE TABLE {tables} CASCADE"))
    session.commit()
    ensure_user(session, user_id=user_id, auth_subject=user_id, display_name=LOCAL_USER.display_name)
    audit(
        session,
        user_id=user_id,
        actor="system",
        action="DEMO_DATA_RESET",
        detail="The DEMO data was removed so it can be rebuilt with fresh made-up matches.",
        at=now,
    )
    session.commit()


def ensure_demo_data(
    session: Session,
    now: dt.datetime,
    *,
    refresh_if_stale: bool = False,
    user_id: str | None = None,
    log: Callable[[str], None] | None = None,
) -> SeedSummary:
    """Seed when empty. With ``refresh_if_stale``, rebuild an out-of-date DEMO world."""
    say = log or (lambda _msg: None)
    if _paper_provider(session) is not None:
        if is_demo_seeded(session):
            if not refresh_if_stale or not demo_is_stale(session, now):
                say("DEMO data already exists, nothing to do.")
                return SeedSummary(skipped=True)
            say("DEMO data is out of date (no open tips or no upcoming matches), so it is being rebuilt.")
        else:
            say("An unfinished DEMO build was found, so it is being rebuilt.")
        reset_demo_data(session, now, user_id or LOCAL_USER.id)
    return seed_demo(session, now, user_id=user_id, log=log)


def seed_demo(
    session: Session,
    now: dt.datetime,
    *,
    user_id: str | None = None,
    log: Callable[[str], None] | None = None,
) -> SeedSummary:
    """Build the DEMO world. Does nothing if a complete one exists. Commits when done."""
    if is_demo_seeded(session):
        return SeedSummary(skipped=True)
    try:
        summary = _seed_into(session, now, user_id or LOCAL_USER.id, log or (lambda _msg: None))
    except Exception:
        session.rollback()
        raise
    session.commit()
    return summary


@dataclass
class _Team:
    id: str
    key: str
    name: str
    players: list[_Player]


@dataclass
class _Player:
    id: str
    name: str
    position: Position


@dataclass(frozen=True)
class _Override:
    player_name: str
    position: Position
    role_description: str
    certainty: str


def _round2(value: str, factor: str) -> str:
    x = (dec(value) * dec(factor)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return format(max(x, Decimal("1.01")), ".2f")


def _floor_5min(d: dt.datetime) -> dt.datetime:
    return _EPOCH + ((d - _EPOCH) // (5 * MIN)) * (5 * MIN)


def _dec_or_none(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _seed_into(session: Session, now: dt.datetime, user_id: str, log: Callable[[str], None]) -> SeedSummary:
    summary = SeedSummary()
    rng = make_rng(RNG_SEED)

    ensure_user(session, user_id=user_id, auth_subject=user_id, display_name=LOCAL_USER.display_name)
    get_settings(session, user_id)

    # Providers (all fictional).
    football = m.DataProvider(
        id=new_id(),
        key="demo-football",
        name="DEMO Football Data",
        kind="FOOTBALL_DATA",
        data_source="DEMO",
        created_at=now,
    )
    paper = m.DataProvider(
        id=new_id(),
        key=PAPER_PROVIDER_KEY,
        name="Paper trading",
        kind="PAPER",
        data_source="DEMO",
        created_at=now,
    )
    books = [
        m.DataProvider(id=new_id(), key=k, name=n, kind="BOOKMAKER", data_source="DEMO", created_at=now)
        for k, n in DEMO_BOOKMAKERS
    ]
    session.add_all([football, paper, *books])
    session.flush()
    alpha, beta = books

    def cap(
        provider: m.DataProvider, capability: str, status: str, notes: str | None
    ) -> m.BookmakerCapability:
        return m.BookmakerCapability(
            id=new_id(),
            provider_id=provider.id,
            capability=capability,
            status=status,
            notes=notes,
            verified_at=None,
        )

    caps: list[m.BookmakerCapability] = []
    for b in books:
        caps += [
            cap(b, "ODDS_FEED", "SUPPORTED", "DEMO: made-up prices only."),
            cap(b, "PLAYER_PROPS", "SUPPORTED", "DEMO: made-up player markets."),
            cap(b, "BALANCE", "PENDING_CREDENTIALS", "Fictional bookmaker. No real account exists."),
            cap(b, "BET_HISTORY", "PENDING_CREDENTIALS", "Fictional bookmaker. No real account exists."),
            cap(
                b,
                "BET_PLACEMENT",
                "PENDING_CREDENTIALS",
                "Real-money betting stays off until a real, tested bookmaker is connected.",
            ),
            cap(b, "STATUS_RECONCILIATION", "UNVERIFIED", "Not checked against any official documentation."),
        ]
    caps += [
        cap(paper, "ODDS_FEED", "NOT_SUPPORTED", "Paper trading uses the stored DEMO prices."),
        cap(paper, "PLAYER_PROPS", "NOT_SUPPORTED", None),
        cap(paper, "BALANCE", "SUPPORTED", "Practice money only."),
        cap(paper, "BET_HISTORY", "SUPPORTED", None),
        cap(paper, "BET_PLACEMENT", "SUPPORTED", "Simulated. Nothing is sent to a bookmaker."),
        cap(paper, "STATUS_RECONCILIATION", "SUPPORTED", None),
    ]
    session.add_all(caps)

    # Competitions and seasons.
    league = m.Competition(
        id=new_id(), name=DEMO_COMPETITIONS["league"][0], country=DEMO_COMPETITIONS["league"][1],
        data_source="DEMO", created_at=now,
    )  # fmt: skip
    cup = m.Competition(
        id=new_id(), name=DEMO_COMPETITIONS["cup"][0], country=DEMO_COMPETITIONS["cup"][1],
        data_source="DEMO", created_at=now,
    )  # fmt: skip
    session.add_all([league, cup])
    session.flush()
    season_start = (now - 120 * DAY).date()
    season_end = (now + 240 * DAY).date()
    league_season, cup_season = new_id(), new_id()
    session.add_all(
        [
            m.Season(
                id=league_season,
                competition_id=league.id,
                name="Demo season",
                start_date=season_start,
                end_date=season_end,
                data_source="DEMO",
            ),  # fmt: skip
            m.Season(
                id=cup_season,
                competition_id=cup.id,
                name="Demo season",
                start_date=season_start,
                end_date=season_end,
                data_source="DEMO",
            ),  # fmt: skip
        ]
    )

    # Teams and players.
    teams: list[_Team] = []
    for ti, t in enumerate(DEMO_TEAMS):
        team_id = new_id()
        session.add(
            m.Team(
                id=team_id,
                name=t.name,
                short_name=t.short_name,
                attack_index=Decimal(t.attack_index),
                defence_weakness_index=Decimal(t.defence_weakness_index),
                data_source="DEMO",
                created_at=now,
            )
        )
        session.flush()
        ps = [_Player(new_id(), name, pos) for name, pos in t.players]
        session.add_all(
            [
                m.Player(
                    id=p.id,
                    name=p.name,
                    team_id=team_id,
                    usual_position=p.position,
                    date_of_birth=dt.date.fromisoformat(
                        f"{1994 + ((ti * 3 + pi) % 10)}-0{1 + (pi % 9)}-1{pi % 10}"
                    ),
                    data_source="DEMO",
                    created_at=now,
                )
                for pi, p in enumerate(ps)
            ]
        )
        session.flush()
        session.add_all(
            [
                m.PlayerPositionHistory(
                    id=new_id(),
                    player_id=p.id,
                    position=p.position,
                    from_date=season_start,
                    to_date=None,
                    source="DEMO squad list",
                    data_source="DEMO",
                )  # fmt: skip
                for p in ps
            ]
        )
        session.add(
            m.ProviderIdentifierMapping(
                id=new_id(),
                provider_id=football.id,
                entity_type="team",
                internal_id=team_id,
                external_id=f"DEMO-T-{t.key}",
                created_at=now,
            )  # fmt: skip
        )
        session.add_all(
            [
                m.ProviderIdentifierMapping(
                    id=new_id(),
                    provider_id=football.id,
                    entity_type="player",
                    internal_id=p.id,
                    external_id=f"DEMO-P-{t.key}-{pi + 1:02d}",
                    created_at=now,
                )  # fmt: skip
                for pi, p in enumerate(ps)
            ]
        )
        teams.append(_Team(team_id, t.key, t.name, ps))
    summary.teams = len(teams)
    summary.players = sum(len(t.players) for t in teams)

    def team(key: str) -> _Team:
        return next(t for t in teams if t.key == key)

    def player_by_name(name: str) -> _Player:
        return next(p for t in teams for p in t.players if p.name == name)

    # Accounts: the paper wallet (EUR 500.00 practice money) and two fictional bookmaker accounts.
    wallet_id = new_id()
    session.add(
        m.BookmakerAccount(
            id=wallet_id,
            user_id=user_id,
            provider_id=paper.id,
            display_name="Paper wallet",
            connection="DEMO",
            mode="PAPER",
            currency="EUR",
            data_source="DEMO",
            created_at=now,
        )  # fmt: skip
    )
    session.add_all(
        [
            m.BookmakerAccount(
                id=new_id(),
                user_id=user_id,
                provider_id=b.id,
                display_name=f"{b.name} (fictional)",
                connection="PENDING_CREDENTIALS",
                mode="LIVE",
                currency="EUR",
                data_source="DEMO",
                created_at=now,
            )  # fmt: skip
            for b in books
        ]
    )
    session.flush()
    session.add(
        m.AccountBalanceSnapshot(
            id=new_id(),
            account_id=wallet_id,
            balance=Decimal("500.00"),
            available=Decimal("500.00"),
            open_exposure=Decimal("0.00"),
            currency="EUR",
            captured_at=now - 90 * DAY,
            reason="OPENING_BALANCE",
            data_source="DEMO",
        )  # fmt: skip
    )
    session.add_all(
        [
            m.StrategyDefinition(
                key=s.key,
                version=s.version,
                name=s.name,
                plain_description=s.plain_description,
                status=s.status,
                relevant_markets=list(s.relevant_markets),
                created_at=now,
            )  # fmt: skip
            for s in STRATEGY_REGISTRY
        ]
    )

    # -----------------------------------------------------------------
    # Helpers
    # -----------------------------------------------------------------

    def insert_fixture(
        competition_id: str, season_id: str, home: _Team, away: _Team, kickoff: dt.datetime
    ) -> str:
        fid = new_id()
        session.add(
            m.Fixture(
                id=fid,
                competition_id=competition_id,
                season_id=season_id,
                home_team_id=home.id,
                away_team_id=away.id,
                kickoff_at=kickoff,
                status="SCHEDULED",
                home_goals=None,
                away_goals=None,
                data_source="DEMO",
                created_at=now,
                updated_at=now,
            )  # fmt: skip
        )
        session.flush()
        summary.fixtures += 1
        return fid

    def insert_lineup(
        fixture_id: str,
        tm: _Team,
        status: str,
        formation: str,
        published_at: dt.datetime,
        source: str,
        override: _Override | None = None,
    ) -> None:
        lineup_id = new_id()
        session.add(
            m.Lineup(
                id=lineup_id,
                fixture_id=fixture_id,
                team_id=tm.id,
                status=status,
                formation=formation,
                published_at=published_at,
                source=source,
                data_source="DEMO",
            )  # fmt: skip
        )
        session.flush()
        confirmed = status == "CONFIRMED"
        rows = []
        for p in tm.players:
            o = override if override is not None and override.player_name == p.name else None
            rows.append(
                m.LineupPlayer(
                    id=new_id(),
                    lineup_id=lineup_id,
                    player_id=p.id,
                    position=o.position if o else p.position,
                    role_description=o.role_description if o else f"Usual role: {p.position}",
                    certainty=o.certainty if o else ("CONFIRMED" if confirmed else "INFERRED"),
                    is_starter=True,
                    expected_minutes=80 if o else (90 if p.position in ("GK", "CB") else 85),
                    minutes_certainty=Decimal("0.9000") if confirmed else Decimal("0.7000"),
                )
            )
        session.add_all(rows)

    def finish_fixture(
        fixture_id: str,
        home: _Team,
        away: _Team,
        kickoff: dt.datetime,
        fixed: dict[str, Any] | None = None,
    ) -> None:
        """Made-up statistics for every player of both teams; the override player gets fixed numbers."""
        recorded_at = kickoff + 2 * HOUR
        goals_by: dict[str, int] = {}
        stats: list[m.PlayerMatchStatistic] = []
        for t in (home, away):
            for p in t.players:
                f = fixed if fixed is not None and fixed["player_name"] == p.name else None
                position: Position = f["position"] if f else p.position
                shots_rate, sot_share, assists_rate, passes_rate, tackles_rate = POSITION_RATES[position]
                minutes = 90 if (p.position in ("GK", "CB") or f) else int_between(rng, 62, 90)
                shots = f["shots"] if f else poisson(rng, (shots_rate * minutes) / 90)
                sot = f["shots_on_target"] if f else binomial(rng, shots, sot_share)
                goals = f["goals"] if f else binomial(rng, sot, 0.3)
                assists = f["assists"] if f else poisson(rng, (assists_rate * minutes) / 90)
                goals_by[t.id] = goals_by.get(t.id, 0) + goals
                stats.append(
                    m.PlayerMatchStatistic(
                        id=new_id(),
                        fixture_id=fixture_id,
                        player_id=p.id,
                        team_id=t.id,
                        position_played=position,
                        minutes=minutes,
                        shots=shots,
                        shots_on_target=sot,
                        goals=goals,
                        assists=assists,
                        passes=poisson(rng, (passes_rate * minutes) / 90),
                        tackles=poisson(rng, (tackles_rate * minutes) / 90),
                        recorded_at=recorded_at,
                        data_source="DEMO",
                    )  # fmt: skip
                )
        session.add_all(stats)
        events = [
            m.MatchEvent(
                id=new_id(),
                fixture_id=fixture_id,
                player_id=s.player_id,
                team_id=s.team_id,
                minute=int_between(rng, 3, 90),
                event_type="GOAL",
                detail="DEMO goal",
                data_source="DEMO",
            )  # fmt: skip
            for s in stats
            for _ in range(s.goals)
        ]
        session.add_all(events)
        session.flush()
        session.execute(
            update(m.Fixture)
            .where(m.Fixture.id == fixture_id)
            .values(
                status="FINISHED",
                home_goals=goals_by.get(home.id, 0),
                away_goals=goals_by.get(away.id, 0),
                updated_at=recorded_at,
            )
        )

    def insert_prices(
        fixture_id: str,
        player_id: str,
        table: tuple[PriceLine, ...],
        decision_at: dt.datetime,
        closing_at: dt.datetime | None = None,
    ) -> None:
        """Markets, selections and price history for one player at both fictional bookmakers."""
        snaps: list[m.OddsSnapshot] = []
        for line in table:
            for book, prices in ((alpha, line.alpha), (beta, line.beta)):
                if prices is None:
                    continue
                market_id = new_id()
                session.add(
                    m.Market(
                        id=market_id,
                        fixture_id=fixture_id,
                        player_id=player_id,
                        bookmaker_provider_id=book.id,
                        market_type=line.market,
                        line=_dec_or_none(line.line),
                        settlement_rules=demo_settlement_rules(line.market),
                        data_source="DEMO",
                        created_at=now,
                    )  # fmt: skip
                )
                session.flush()
                for i, sel in enumerate(line.selections):
                    odds = prices[i]
                    if odds is None:
                        continue
                    sel_id = new_id()
                    session.add(
                        m.MarketSelection(
                            id=sel_id,
                            market_id=market_id,
                            selection=sel,
                            label=f"{sel} {line.market} {line.line or ''}".strip(),
                        )  # fmt: skip
                    )
                    # OVER / YES prices drift slightly down before the decision (small, steady market),
                    # and further down by kick-off (the made-up market catches up).
                    first = i == 0
                    snaps.append(
                        _snap(sel_id, _round2(odds, "1.02") if first else odds, decision_at - 15 * MIN, now)
                    )
                    snaps.append(_snap(sel_id, odds, decision_at - 2 * MIN, now))
                    if closing_at is not None:
                        closing = _round2(odds, "0.93") if first else _round2(odds, "1.03")
                        snaps.append(_snap(sel_id, closing, closing_at, now))
        session.flush()
        session.add_all(snaps)

    def exec_deps(at: dt.datetime) -> ExecutionDeps:
        return ExecutionDeps(
            session=session, odds_source=DemoOddsSource(), adapters=default_adapters(), now=lambda: at
        )

    # -----------------------------------------------------------------
    # Past matches: double round robin, one round a week, last round 3 days ago.
    # -----------------------------------------------------------------
    order = ["NBR", "EVR", "HCA", "MBU", "RCT", "SGW"]
    first_leg: list[list[tuple[str, str]]] = []
    rot = list(order)
    for r in range(5):
        pairs: list[tuple[str, str]] = []
        for i in range(3):
            ka, kb = rot[i], rot[5 - i]
            pairs.append((ka, kb) if r % 2 == 0 else (kb, ka))
        first_leg.append(pairs)
        rot = [rot[0], rot[5], rot[1], rot[2], rot[3], rot[4]]
    rounds = [*first_leg, *[[(a, h) for h, a in ps] for ps in first_leg]]
    last_round_day = (now - 3 * DAY).replace(hour=12, minute=0, second=0, microsecond=0)

    # Past matches where a defender played in attack. Paper bets are placed on these through the real flow.
    featured: dict[int, dict[str, Any]] = {
        7: {
            "team": "MBU",
            "override": _Override(
                "Owen Hartley", "CF", "Centre-back moved up front as the main striker", "CONFIRMED"
            ),
            "formation": "4-4-2",
            "fixed": {"shots": 3, "shots_on_target": 2, "goals": 1, "assists": 0},
            "decisions": ["ACCEPT", "ACCEPT"],
        },
        8: {
            "team": "NBR",
            "override": _Override(
                "Callum Reade",
                "ST",
                "Centre-back used as a striker because of injuries up front",
                "CONFIRMED",
            ),
            "formation": "4-4-2",
            "fixed": {"shots": 2, "shots_on_target": 0, "goals": 0, "assists": 0},
            "decisions": ["ACCEPT", "REJECT"],
        },
        9: {
            "team": "RCT",
            "override": _Override(
                "Felix Marsh", "LW", "Left-back pushed up to play as left winger", "CONFIRMED"
            ),
            "formation": "4-3-3",
            "fixed": {"shots": 1, "shots_on_target": 1, "goals": 0, "assists": 1},
            "decisions": ["ACCEPT", "NONE"],
        },
    }

    for ri, pairs in enumerate(rounds):
        round_start = last_round_day - (len(rounds) - 1 - ri) * 7 * DAY
        for mi, (hk, ak) in enumerate(pairs):
            home, away = team(hk), team(ak)
            kickoff = round_start + [1, 3.5, 6][mi] * HOUR
            fixture_id = insert_fixture(league.id, league_season, home, away, kickoff)
            feat = featured.get(ri)
            if feat is None or feat["team"] not in (hk, ak):
                finish_fixture(fixture_id, home, away, kickoff)
                continue

            # A featured match: official lineups an hour before, prices, the engine, then decisions.
            published_at = kickoff - 60 * MIN
            decision_at = kickoff - 40 * MIN
            click_at = kickoff - 35 * MIN
            override: _Override = feat["override"]
            for side in (home, away):
                insert_lineup(
                    fixture_id, side, "CONFIRMED",
                    feat["formation"] if side.key == feat["team"] else "4-3-3",
                    published_at, "DEMO official team sheet",
                    override if side.key == feat["team"] else None,
                )  # fmt: skip
            featured_player = player_by_name(override.player_name)
            insert_prices(
                fixture_id, featured_player.id, PRICES_DEFENDER_STYLE, decision_at, kickoff - 2 * MIN
            )
            summary.past_engine.append(
                run_engine(session, EngineOptions(user_id, decision_at, [fixture_id], "DEMO"))
            )

            recs = session.scalars(
                select(m.Recommendation.id)
                .where(m.Recommendation.fixture_id == fixture_id)
                .order_by(m.Recommendation.expected_value.desc(), m.Recommendation.id)
            ).all()
            for i, rec_id in enumerate(recs):
                decision = feat["decisions"][i] if i < len(feat["decisions"]) else "NONE"
                if decision == "ACCEPT":
                    rec = get_recommendation(session, user_id, rec_id, click_at)
                    outcome = accept_recommendation(
                        exec_deps(click_at),
                        user_id,
                        rec_id,
                        AcceptRecommendationRequest(
                            idempotency_key=str(uuid.uuid4()),
                            seen_odds=rec.quote.odds,
                            seen_stake=Money(
                                amount=rec.proposed_stake.amount, currency=rec.proposed_stake.currency
                            ),
                        ),
                    )
                    if outcome.outcome == "SUBMITTED":
                        summary.paper_bets_placed += 1
                    else:
                        log(
                            f"Seed note: a past DEMO paper bet was not placed "
                            f"({outcome.outcome}: {outcome.reason})."
                        )
                elif decision == "REJECT":
                    reject_recommendation(
                        exec_deps(click_at),
                        user_id,
                        rec_id,
                        RejectRecommendationRequest(
                            reason="TOO_RISKY", note="DEMO: one bet on this player is enough."
                        ),
                    )

            finish_fixture(
                fixture_id, home, away, kickoff,
                {"player_name": override.player_name, "position": override.position, **feat["fixed"]},
            )  # fmt: skip
            settle_paper_bets(session, user_id, kickoff + 2 * HOUR + 5 * MIN)
            session.commit()

    # -----------------------------------------------------------------
    # Upcoming matches (2 to 72 hours ahead).
    # -----------------------------------------------------------------
    upcoming = [
        ("NBR", "HCA", 2.25, "league"),
        ("EVR", "MBU", 26, "league"),
        ("MBU", "RCT", 40, "league"),
        ("RCT", "SGW", 50, "league"),
        ("SGW", "NBR", 68, "cup"),
    ]
    upcoming_ids: list[str] = []
    for home_key, away_key, in_hours, comp in upcoming:
        kickoff = _floor_5min(now + dt.timedelta(hours=in_hours))
        is_league = comp == "league"
        upcoming_ids.append(
            insert_fixture(
                (league if is_league else cup).id,
                league_season if is_league else cup_season,
                team(home_key),
                team(away_key),
                kickoff,
            )
        )
    summary.upcoming_fixtures = len(upcoming_ids)
    u1, u2, u_quiet, _u_unknown, u_cup = upcoming_ids

    # 1) Official (CONFIRMED) lineups: a centre-back starts as striker.
    official_at = now - 12 * MIN
    insert_lineup(
        u1, team("NBR"), "CONFIRMED", "4-4-2", official_at, "DEMO official team sheet",
        _Override("Callum Reade", "ST", "Centre-back named as striker next to Marco Bellini", "CONFIRMED"),
    )  # fmt: skip
    insert_lineup(u1, team("HCA"), "CONFIRMED", "4-3-3", official_at, "DEMO official team sheet")
    insert_prices(u1, player_by_name("Callum Reade").id, PRICES_PARTLY_ADJUSTED, now)
    session.add(
        m.TacticalObservation(
            id=new_id(),
            fixture_id=u1,
            player_id=player_by_name("Callum Reade").id,
            team_id=team("NBR").id,
            kind="ROLE_CHANGE",
            description="Callum Reade, usually a centre-back, is named as a striker on the DEMO team sheet.",
            certainty="CONFIRMED",
            source="DEMO official team sheet",
            observed_at=official_at,
            data_source="DEMO",
        )  # fmt: skip
    )

    # 2) EXPECTED lineups: an advanced full-back (left-back expected on the left wing).
    expected_at = now - 25 * MIN
    expected_source = "DEMO expected lineup (made-up press reports)"
    insert_lineup(
        u2, team("EVR"), "EXPECTED", "3-4-3", expected_at, expected_source,
        _Override(
            "Jonah Whitlock", "LW",
            "Left-back expected to push up as a left winger in a back three system", "INFERRED",
        ),
    )  # fmt: skip
    insert_lineup(u2, team("MBU"), "EXPECTED", "4-2-3-1", expected_at, expected_source)
    insert_prices(u2, player_by_name("Jonah Whitlock").id, PRICES_DEFENDER_STYLE, now)
    session.add(
        m.TacticalObservation(
            id=new_id(),
            fixture_id=u2,
            player_id=player_by_name("Jonah Whitlock").id,
            team_id=team("EVR").id,
            kind="ROLE_CHANGE",
            description=(
                "Made-up press reports expect left-back Jonah Whitlock to play much higher, on the left wing."
            ),
            certainty="INFERRED",
            source=expected_source,
            observed_at=expected_at,
            data_source="DEMO",
        )  # fmt: skip
    )

    # 3) EXPECTED lineups with no role change.
    insert_lineup(u_quiet, team("MBU"), "EXPECTED", "4-4-2", expected_at, expected_source)
    insert_lineup(u_quiet, team("RCT"), "EXPECTED", "4-3-3", expected_at, expected_source)

    # 4) Redcliff v Stonegate has no lineup yet: UNKNOWN. Nothing to insert.

    # 5) Cup match: a right-back MIGHT play on the wing, but nobody is sure. The skill abstains.
    insert_lineup(
        u_cup, team("SGW"), "EXPECTED", "4-3-3", expected_at, expected_source,
        _Override("Danny Pryce", "RW", "Right-back rumoured to play right wing (unconfirmed)", "UNCERTAIN"),
    )  # fmt: skip
    insert_prices(u_cup, player_by_name("Danny Pryce").id, PRICES_DEFENDER_STYLE, now)

    summary.upcoming_engine = run_engine(session, EngineOptions(user_id, now, upcoming_ids, "DEMO"))

    notify(
        session, user_id=user_id, kind="LINEUP_CHANGE",
        title="Official lineup: Callum Reade starts as striker",
        body="Northbridge FC named centre-back Callum Reade as a striker against Harbour City Athletic. "
        "DEMO data, made-up match.",
        link="/fixtures", at=official_at,
    )  # fmt: skip
    notify(
        session, user_id=user_id, kind="LINEUP_CHANGE",
        title="Expected lineup: Jonah Whitlock on the left wing",
        body="Eastvale Rovers are expected to play left-back Jonah Whitlock much further forward. "
        "Not official yet. DEMO data, made-up match.",
        link="/fixtures", at=expected_at,
    )  # fmt: skip
    session.flush()

    # Old notifications are shown as already read.
    session.execute(
        update(m.Notification)
        .where(m.Notification.user_id == user_id, m.Notification.created_at < now - 12 * HOUR)
        .values(read_at=m.Notification.created_at)
    )

    recompute_wallet(session, wallet_id, now, "RECALCULATED")
    audit(
        session,
        user_id=user_id,
        actor="system",
        action=SEED_DONE_ACTION,
        entity_type="data_provider",
        entity_id=paper.id,
        detail=(
            f"DEMO data created: {summary.teams} made-up clubs, {summary.players} made-up players, "
            f"{summary.fixtures} matches, {summary.paper_bets_placed} past paper bets."
        ),
        data={"upcomingEngine": summary.upcoming_engine.as_dict()},
        at=now,
    )
    recommended = summary.upcoming_engine.recommended
    log(
        f"DEMO data created: {summary.fixtures} made-up matches ({summary.upcoming_fixtures} upcoming), "
        f"{recommended} new tips from the engine, {summary.paper_bets_placed} past paper bets."
    )
    return summary


def _snap(selection_id: str, odds: str, captured_at: dt.datetime, now: dt.datetime) -> m.OddsSnapshot:
    return m.OddsSnapshot(
        id=new_id(), market_selection_id=selection_id, odds=Decimal(odds), market_status="OPEN",
        captured_at=captured_at, data_source="DEMO", created_at=now,
    )  # fmt: skip


def upcoming_demo_fixture_ids(session: Session, now: dt.datetime) -> list[str]:
    """Ids of the upcoming DEMO fixtures, soonest first (used by tests)."""
    return list(
        session.scalars(
            select(m.Fixture.id)
            .where(
                m.Fixture.status == "SCHEDULED", m.Fixture.kickoff_at > now, m.Fixture.data_source == "DEMO"
            )
            .order_by(m.Fixture.kickoff_at)
        )
    )


__all__ = [
    "PAPER_PROVIDER_KEY",
    "SeedSummary",
    "cast",
    "demo_is_stale",
    "ensure_demo_data",
    "is_demo_seeded",
    "reset_demo_data",
    "seed_demo",
    "upcoming_demo_fixture_ids",
]
