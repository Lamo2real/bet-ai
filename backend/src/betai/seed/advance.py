"""Keeps the DEMO world going after it was built: results, settled paper bets, new matches, fresh tips.

``seed/demo.py`` builds the world once. Its tips expire after about half an hour and its matches kick
off within three days, and a rebuild erases what people did. ``advance_demo`` moves the same world
forward instead. It never deletes anything, and it is safe to call as often as you like:

1. matches that ended get made-up statistics, drawn for the positions in their lineup;
2. the slot of a finished match gets its next match;
3. the caller's PAPER bets on finished matches are settled (``services/settlement.py``);
4. lineups and prices of the matches still to
   come are published again;
5. the caller gets a paper wallet if they have none, and new tips when none is open. A player they
   already decided on in that match, or with an unclear bet on them there, is not suggested again.

Nothing here calls a bookmaker adapter or places a bet. Never in prod. Commits after every step, so a
run that is cut short is simply finished by the next one.
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, cast

from sqlalchemy import Engine, func, select, text
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session, aliased

from betai.core.schemas import Position
from betai.db import models as m
from betai.seed.demo import (
    DAY,
    HOUR,
    MIN,
    SEED_LOCK_KEY,
    UPCOMING_SLOTS,
    _DemoBuilder,
    _Player,
    _snap,
    _Team,
    has_demo_data,
    is_demo_seeded,
    refuse_in_prod,
)
from betai.seed.rng import int_between
from betai.seed.world import DEMO_TEAMS, PENALTY_ROUNDS, USUAL_FORMATIONS
from betai.services.engine import EngineOptions, run_engine
from betai.services.execution import blocking_intents, lock_user
from betai.services.settlement import settle_paper_bets
from betai.services.strategy_inputs import lineup_rank
from betai.util import new_id, utc

#: UPDATED: something changed, read the pages again and ask once more (the results of the matches and the
#: new tips are two calls). FRESH: nothing to do. BUSY: another request is
#: already moving the world forward. OFF: there is no DEMO world here.
DemoStatus = Literal["UPDATED", "FRESH", "BUSY", "OFF"]

MATCH_LENGTH = 2 * HOUR
#: New tips at most this often per person, so a page load never runs the engine for nothing.
TIPS_EVERY = 20 * MIN
#: Ordinary matches added to the history with every finished match of the programme.
ORDINARY_MATCHES = 3
#: Lineups become official this long before kick-off.
OFFICIAL_LINEUP_LEAD = 75 * MIN
#: A lineup older than this is published again (the strategies ignore old ones).
LINEUP_MAX_AGE = 30 * MIN


@contextmanager
def _try_seed_lock(engine: Engine) -> Iterator[bool]:
    """The lock of ``demo_seed_lock``, without waiting for it."""
    with engine.connect() as conn:
        got = bool(
            conn.execute(
                text("select pg_try_advisory_lock(hashtextextended(:k, 0))"), {"k": SEED_LOCK_KEY}
            ).scalar_one()
        )
        conn.commit()
        try:
            yield got
        finally:
            if got:
                conn.execute(text("select pg_advisory_unlock(hashtextextended(:k, 0))"), {"k": SEED_LOCK_KEY})
                conn.commit()


def _ended_fixtures(session: Session, now: dt.datetime) -> list[m.Fixture]:
    return list(
        session.scalars(
            select(m.Fixture)
            .where(
                m.Fixture.data_source == "DEMO",
                m.Fixture.status == "SCHEDULED",
                m.Fixture.kickoff_at <= now - MATCH_LENGTH,
            )
            .order_by(m.Fixture.kickoff_at, m.Fixture.id)
        )
    )


def _upcoming_ids(session: Session, now: dt.datetime) -> list[str]:
    return list(
        session.scalars(
            select(m.Fixture.id)
            .where(
                m.Fixture.data_source == "DEMO", m.Fixture.status == "SCHEDULED", m.Fixture.kickoff_at > now
            )
            .order_by(m.Fixture.kickoff_at, m.Fixture.id)
        )
    )


def _has_bets_to_settle(session: Session, user_id: str) -> bool:
    return (
        session.scalars(
            select(m.BetIntent.id)
            .join(m.Recommendation, m.Recommendation.id == m.BetIntent.recommendation_id)
            .join(m.Fixture, m.Fixture.id == m.Recommendation.fixture_id)
            .where(
                m.BetIntent.user_id == user_id,
                m.BetIntent.mode == "PAPER",
                m.BetIntent.state == "BOOKMAKER_ACCEPTED",
                m.Fixture.status == "FINISHED",
                m.Fixture.data_source == "DEMO",
            )
            .limit(1)
        ).first()
        is not None
    )


def _needs_tips(session: Session, user_id: str, now: dt.datetime) -> bool:
    open_tip = session.scalars(
        select(m.Recommendation.id)
        .where(
            m.Recommendation.user_id == user_id,
            m.Recommendation.status == "AWAITING_USER",
            m.Recommendation.expires_at > now,
        )
        .limit(1)
    ).first()
    if open_tip is not None:
        return False
    last_run = session.scalar(select(func.max(m.StrategyRun.ran_at)).where(m.StrategyRun.user_id == user_id))
    return last_run is None or utc(last_run) <= now - TIPS_EVERY


def _latest_lineup(session: Session, fixture_id: str, team_id: str) -> m.Lineup | None:
    rows = session.scalars(
        select(m.Lineup).where(m.Lineup.fixture_id == fixture_id, m.Lineup.team_id == team_id)
    ).all()
    return max(rows, key=lineup_rank, default=None)


def _lineup_players(session: Session, lineup_id: str) -> list[m.LineupPlayer]:
    return list(
        session.scalars(
            select(m.LineupPlayer)
            .where(m.LineupPlayer.lineup_id == lineup_id)
            .order_by(m.LineupPlayer.player_id)
        )
    )


def _publish_again(session: Session, old: m.Lineup, status: str, at: dt.datetime) -> None:
    """The same squad, published now. There is one row per match, team and status (like the import in
    ``ingestion/service.py``): the same status gets the new time, an official lineup is a new row."""
    if old.status == status:
        old.published_at = at
        return
    official = status == "CONFIRMED"
    lineup = m.Lineup(
        id=new_id(), fixture_id=old.fixture_id, team_id=old.team_id, status=status, formation=old.formation,
        published_at=at, source="DEMO official team sheet" if official else old.source, data_source="DEMO",
    )  # fmt: skip
    session.add(lineup)
    session.flush()
    session.add_all(
        [
            m.LineupPlayer(
                id=new_id(), lineup_id=lineup.id, player_id=p.player_id, position=p.position,
                role_description=p.role_description, certainty="CONFIRMED" if official else p.certainty,
                is_starter=p.is_starter, expected_minutes=p.expected_minutes,
                minutes_certainty=p.minutes_certainty,
            )
            for p in _lineup_players(session, old.id)
        ]
    )  # fmt: skip


def _team_as_played(session: Session, team: _Team, lineup: m.Lineup) -> _Team:
    """The club with the eleven and the positions of its lineup. A spare goalkeeper never comes on."""
    names = {p.id: p.name for p in (*team.players, *team.bench)}
    if team.reserve_keeper is not None:
        names[team.reserve_keeper.id] = team.reserve_keeper.name
    squad = _lineup_players(session, lineup.id)

    def players(starters: bool) -> list[_Player]:
        return [
            _Player(p.player_id, names[p.player_id], cast(Position, p.position))
            for p in squad
            if p.is_starter is starters and (starters or p.position != "GK")
        ]

    return _Team(team.id, team.key, team.name, players(True), players(False))


def _finish(builder: _DemoBuilder, fixture: m.Fixture) -> None:
    session, kickoff = builder.session, utc(fixture.kickoff_at)
    sides: list[_Team] = []
    for team_id in (fixture.home_team_id, fixture.away_team_id):
        team = next(t for t in builder.teams if t.id == team_id)
        lineup = _latest_lineup(session, fixture.id, team_id)
        if lineup is None:
            builder.insert_lineup(
                fixture.id, team, "CONFIRMED", USUAL_FORMATIONS[team.key], kickoff - 60 * MIN,
                "DEMO official team sheet",
            )  # fmt: skip
            session.flush()
            lineup = _latest_lineup(session, fixture.id, team_id)
            assert lineup is not None
        elif lineup.status != "CONFIRMED":
            _publish_again(session, lineup, "CONFIRMED", kickoff - 60 * MIN)
        sides.append(_team_as_played(session, team, lineup))
    _closing_prices(builder, fixture.id, kickoff)
    strict = fixture.referee_id == builder.referees[0].id
    builder.finish_fixture(fixture.id, sides[0], sides[1], kickoff, round_index=_round(builder, strict))
    _ordinary_matches(builder, sides[0], sides[1], kickoff)


def _round(builder: _DemoBuilder, strict: bool) -> int:
    """A round of the first season to take the penalties from: only the strict referee gives them."""
    rounds = [r for r in range(10) if (r in PENALTY_ROUNDS) is strict]
    return rounds[int_between(builder.rng, 0, len(rounds) - 1)]


def _ordinary_matches(builder: _DemoBuilder, home: _Team, away: _Team, kickoff: dt.datetime) -> None:
    """Every match of the programme has an unusual lineup. Without ordinary matches in between, the
    unusual would soon be the usual one, and the strategies would (rightly) stop suggesting anything."""
    clubs = [next(t for t in builder.teams if t.id == side.id) for side in (home, away)]
    for i in range(ORDINARY_MATCHES):
        clubs.reverse()
        at = kickoff - (i + 1) * DAY
        referee = builder.referees[0] if i == 0 else builder.referees[i]
        fixture_id = builder.insert_fixture(
            builder.league.id, builder.league_season, clubs[0], clubs[1], at, referee
        )
        for team in clubs:
            builder.insert_lineup(
                fixture_id, team, "CONFIRMED", USUAL_FORMATIONS[team.key], at - 60 * MIN,
                "DEMO official team sheet",
            )  # fmt: skip
        builder.finish_fixture(fixture_id, clubs[0], clubs[1], at, round_index=_round(builder, i == 0))


def _last_prices(session: Session, fixture_ids: list[str]) -> list[tuple[m.OddsSnapshot, str, str]]:
    """The newest price of every selection of these matches, with its market and side."""
    newest = (
        select(m.OddsSnapshot.id)
        .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .where(m.Market.fixture_id.in_(fixture_ids))
        .ext(distinct_on(m.OddsSnapshot.market_selection_id))
        .order_by(m.OddsSnapshot.market_selection_id, m.OddsSnapshot.captured_at.desc(), m.OddsSnapshot.id)
    )
    rows = session.execute(
        select(m.OddsSnapshot, m.MarketSelection.market_id, m.MarketSelection.selection)
        .join(m.MarketSelection, m.MarketSelection.id == m.OddsSnapshot.market_selection_id)
        .where(m.OddsSnapshot.id.in_(newest))
        .order_by(m.OddsSnapshot.market_selection_id)
    ).all()
    return [(r[0], r[1], r[2]) for r in rows]


def _closing_prices(builder: _DemoBuilder, fixture_id: str, kickoff: dt.datetime) -> None:
    """The last price before kick-off: the made-up market moves 8% down to 5% up, the other side the
    opposite way. So a bet does not always beat the final price."""
    moves: dict[str, Decimal] = {}
    for old, market_id, side in _last_prices(builder.session, [fixture_id]):
        if utc(old.captured_at) >= kickoff - 2 * MIN:
            continue
        move = moves.setdefault(market_id, Decimal(int_between(builder.rng, 92, 105)) / 100)
        odds = old.odds * move if side in ("OVER", "YES") else old.odds / move
        price = max(odds.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP), Decimal("1.01"))
        builder.session.add(
            _snap(old.market_selection_id, format(price, "f"), kickoff - 2 * MIN, builder.now)
        )
    builder.session.flush()


def _finish_ended(builder: _DemoBuilder) -> bool:
    ended = _ended_fixtures(builder.session, builder.now)
    for fixture in ended:
        _finish(builder, fixture)
    return bool(ended)


def _missing_slots(session: Session) -> list[int]:
    """The matches of the DEMO programme without an edition that is still to be played."""
    home, away = aliased(m.Team), aliased(m.Team)
    waiting = {
        (h, a)
        for h, a in session.execute(
            select(home.name, away.name)
            .select_from(m.Fixture)
            .join(home, home.id == m.Fixture.home_team_id)
            .join(away, away.id == m.Fixture.away_team_id)
            .where(m.Fixture.data_source == "DEMO", m.Fixture.status == "SCHEDULED")
        )
    }
    names = {t.key: t.name for t in DEMO_TEAMS}
    return [i for i, slot in enumerate(UPCOMING_SLOTS) if (names[slot[0]], names[slot[1]]) not in waiting]


def _publish_news(builder: _DemoBuilder, fixture_ids: list[str]) -> None:
    """Current lineups and prices for the matches still to come."""
    session, now = builder.session, builder.now
    for fixture in session.scalars(select(m.Fixture).where(m.Fixture.id.in_(fixture_ids))).all():
        official = utc(fixture.kickoff_at) - now <= OFFICIAL_LINEUP_LEAD
        for team_id in (fixture.home_team_id, fixture.away_team_id):
            lineup = _latest_lineup(session, fixture.id, team_id)
            if lineup is None:
                continue
            becomes_official = official and lineup.status != "CONFIRMED"
            if becomes_official or utc(lineup.published_at) < now - LINEUP_MAX_AGE:
                status = "CONFIRMED" if official else lineup.status
                _publish_again(session, lineup, status, now - 5 * MIN)
    for old, _market, _side in _last_prices(session, fixture_ids):
        if utc(old.captured_at) < now - 3 * MIN:
            session.add(_snap(old.market_selection_id, format(old.odds, "f"), now - 2 * MIN, now))
    session.flush()


def _decided_players(session: Session, user_id: str, fixture_ids: list[str]) -> frozenset[tuple[str, str]]:
    """(match, player) pairs this person already said ACCEPT BET or DON'T BET to, and those with a bet
    that may still be placed: such a tip stays AWAITING_USER, and a new id for it could be bet again."""
    recs = session.execute(
        select(
            m.Recommendation.id,
            m.Recommendation.fixture_id,
            m.Recommendation.player_id,
            m.Recommendation.status,
        ).where(m.Recommendation.user_id == user_id, m.Recommendation.fixture_id.in_(fixture_ids))
    ).all()
    intents = session.scalars(
        select(m.BetIntent).where(m.BetIntent.recommendation_id.in_([r.id for r in recs]))
    ).all()
    blocked = {i.recommendation_id for i in blocking_intents(session, intents)}
    return frozenset(
        (r.fixture_id, r.player_id) for r in recs if r.status in ("ACCEPTED", "REJECTED") or r.id in blocked
    )


def _new_tips(builder: _DemoBuilder, user_id: str) -> None:
    session, now = builder.session, builder.now
    upcoming = _upcoming_ids(session, now)
    if not upcoming:
        return
    _publish_news(builder, upcoming)
    seen = set(
        session.scalars(
            select(m.Recommendation.fixture_id)
            .where(m.Recommendation.user_id == user_id, m.Recommendation.fixture_id.in_(upcoming))
            .distinct()
        )
    )
    decided = _decided_players(session, user_id, upcoming)
    # A tip on a match they had tips on before is a repeat: it is shown, without another notification.
    for ids, notify in (
        ([f for f in upcoming if f not in seen], True),
        ([f for f in upcoming if f in seen], False),
    ):
        if ids:
            run_engine(session, EngineOptions(user_id, now, ids, "DEMO", skip_players=decided, notify=notify))


def advance_demo(session: Session, now: dt.datetime, user_id: str, *, stage: str | None = None) -> DemoStatus:
    """Bring the DEMO world up to date for this person (see the module text). Commits."""
    refuse_in_prod(stage)
    now = utc(now)
    if not is_demo_seeded(session):
        return "OFF"

    def world_moved_on() -> bool:
        return (
            bool(_ended_fixtures(session, now))
            or bool(_missing_slots(session))  # an earlier call was cut short
            or _has_bets_to_settle(session, user_id)
            or not has_demo_data(session, user_id)
        )

    if not world_moved_on() and not _needs_tips(session, user_id, now):
        return "FRESH"
    session.rollback()  # end the read before waiting for anything
    with _try_seed_lock(cast(Engine, session.get_bind())) as got:
        if not got:
            return "BUSY"
        # Asked again under the lock: another request may have done it in between.
        if world_moved_on():
            builder = _DemoBuilder.resume(session, now, user_id)
            _finish_ended(builder)
            session.commit()

            # Before the settlement: a problem with one person's bets never keeps the matches from everyone.
            for slot in _missing_slots(session):
                builder.scenario(slot, builder.upcoming_fixture(slot))
            session.commit()

            lock_user(session, user_id)
            settle_paper_bets(session, user_id, now)
            if not has_demo_data(session, user_id):
                builder.accounts()
            session.commit()
            # The tips are the next call: together they could outlast the API's 29 seconds.
            return "UPDATED"
        if _needs_tips(session, user_id, now):
            _new_tips(_DemoBuilder.resume(session, now, user_id), user_id)
            if not _needs_tips(session, user_id, now):
                session.commit()
                return "UPDATED"
            session.rollback()  # no strategy ran (all switched off, or no match): nothing new to show
    return "FRESH"
