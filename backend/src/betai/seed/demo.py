"""DEMO seed. Builds a clearly labelled, fully FICTIONAL world.

2 competitions, 6 clubs, 73 players (66 regulars, 6 bench players and 1 stand-in goalkeeper) with
match history, 5 fictional referees assigned to every match, a
double round of finished matches with confirmed lineups, shot and set-piece events with pitch
zones, 5 upcoming matches (2 to 72 hours ahead), lineups with role changes, made-up odds from
"DemoBook Alpha" and "DemoBook Beta" (plus "DemoBook Gamma" and "DemoBook Delta" for the
odds-comparison scenario), a "Paper wallet" with EUR 500.00, and fictional bookmaker
accounts.

The upcoming matches hold one fictional scenario per pre-match strategy skill (a defender up
front, a midfielder at centre-back, a full-back in midfield, a new formation, a stand-in penalty
and set-piece taker, a bench player starting, a stand-in goalkeeper, a weak flank, a lagging price,
a generous bookmaker), so every one of those skills makes a tip and abstains somewhere. The in-play skill
never runs. ``tests/api/test_demo_seed_skills.py`` checks this.

Recommendations are NOT written by hand: the seed runs the real engine (core strategy skills,
confidence and ``evaluate_opportunity``). Past paper bets go through the real ACCEPT BET flow and
the paper settlement helper.

Every data row carries ``data_source = 'DEMO'``. Seeding and resetting refuse to run when the stage is
``prod`` (:class:`SeedRefused`), whoever calls them. The seed is idempotent: if the DEMO world exists
(and its completion marker is in the audit trail) it does nothing. A half-built world (the process
died midway) is detected by the missing marker and rebuilt.

The made-up matches are shared, but tips, the paper wallet, paper bets and notifications belong to
one user. One build can serve several users (``user_ids``): the first is the main user, every
other user gets the same per-user steps on the same matches. A rebuild keeps every ACTIVE user who
already had DEMO data, and user rows are never deleted (the API caches user ids per container).
A rebuild erases every user's bets, decisions, tips, notifications and accounts (TRUNCATE), so on
the shared AWS stages ``ensure_demo_data`` refuses it when people have clicked since the last build.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, cast

from sqlalchemy import Engine, select, text, update
from sqlalchemy.orm import Session

from betai.adapters import default_adapters
from betai.core.decimals import dec
from betai.core.schemas import AcceptRecommendationRequest, Money, Position, RejectRecommendationRequest
from betai.core.strategies import STRATEGY_REGISTRY
from betai.db import models as m
from betai.seed.rng import Rng, binomial, int_between, make_rng, poisson
from betai.seed.world import (
    CROSS_RATES,
    DEMO_BENCH,
    DEMO_BOOKMAKERS,
    DEMO_COMPETITIONS,
    DEMO_REFEREES,
    DEMO_RESERVE_KEEPERS,
    DEMO_TEAMS,
    LAG_AFTER_NEWS,
    LAG_PRICES,
    LEAKY_LEFT_SIDE_TEAM,
    NPXG_PER_SHOT,
    PENALTY_ROUNDS,
    PENALTY_XG,
    POSITION_RATES,
    PRICES_BENCH_PLAYER_STARTS,
    PRICES_DEFENDER_STYLE,
    PRICES_FULL_BACK_IN_MIDFIELD,
    PRICES_MIDFIELDER_AT_CENTRE_BACK,
    PRICES_NEW_SHAPE,
    PRICES_ONE_BOOKMAKER_ONLY,
    PRICES_ONE_GENEROUS_BOOKMAKER,
    PRICES_PARTLY_ADJUSTED,
    PRICES_STAND_IN_KEEPER,
    PRICES_STAND_IN_PENALTY_TAKER,
    PRICES_STAND_IN_SET_PIECE_TAKER,
    PRICES_WEAK_SIDE,
    REFEREE_LEAD_DAYS,
    SET_PIECE_TAKERS,
    SHOT_ZONE_WEIGHTS,
    USUAL_FORMATIONS,
    ZONES,
    PriceLine,
    SetPieceDuty,
)
from betai.services.basics import LOCAL_USER, audit, ensure_user, notify
from betai.services.bets import paper_wallet, recompute_wallet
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
#: Northbridge's bench player started instead of a regular in the first rounds (0 = oldest).
CALDER_SWAP = ("Rhys Calder", "Joel Marsden")
CALDER_LAST_START_ROUND = 5
#: The five upcoming matches: home, away, hours until kick-off, competition. Each has its own scenario.
UPCOMING_SLOTS = (
    ("NBR", "HCA", 2.25, "league"),
    ("EVR", "MBU", 26, "league"),
    ("MBU", "RCT", 40, "league"),
    ("RCT", "SGW", 50, "league"),
    ("SGW", "NBR", 68, "cup"),
)
SEED_DONE_ACTION = "DEMO_SEED_COMPLETED"
RNG_SEED = 20261129

#: Key of the PostgreSQL advisory lock that serialises DEMO builds (seed operation, first sign-in).
SEED_LOCK_KEY = "betai-demo-seed"

#: Tables wiped by a DEMO reset. Users, settings, risk limit history and the audit trail are kept.
#: ``users`` must never be in this list: the API keeps a per-container cache of user ids.
RESET_TABLES = (
    "bet_closing_lines",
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
    "referees",
    "player_position_history",
    "players",
    "teams",
    "seasons",
    "competitions",
    "provider_identifier_mappings",
    "data_providers",
)


class SeedRefused(RuntimeError):
    """The DEMO build was refused before anything was changed. The message is in plain words.

    Raised in prod (DEMO data must never be written to the production database) and on the shared
    AWS stages when a rebuild would erase what people did.
    """


def refuse_in_prod(stage: str | None) -> None:
    """Raise :class:`SeedRefused` when ``stage`` (default: the ``STAGE`` variable) is prod."""
    resolved = os.environ.get("STAGE", "") if stage is None else stage
    if resolved.strip().lower() == "prod":
        raise SeedRefused("Refusing to seed DEMO data when STAGE=prod.")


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


def demo_is_stale(session: Session, now: dt.datetime, user_ids: Sequence[str] | None = None) -> bool:
    """True when the DEMO world is out of date: no upcoming match left, or every tip has expired.

    With ``user_ids`` the open tip must belong to one of those users.
    """
    upcoming = session.scalars(
        select(m.Fixture.id)
        .where(m.Fixture.data_source == "DEMO", m.Fixture.status == "SCHEDULED", m.Fixture.kickoff_at > now)
        .limit(1)
    ).first()
    if upcoming is None:
        return True
    query = select(m.Recommendation.id).where(
        m.Recommendation.status == "AWAITING_USER", m.Recommendation.expires_at > now
    )
    if user_ids is not None:
        query = query.where(m.Recommendation.user_id.in_(list(user_ids)))
    open_tip = session.scalars(query.limit(1)).first()
    return open_tip is None


def has_demo_data(session: Session, user_id: str) -> bool:
    """True when this user has a DEMO paper wallet (built by the seed for that user)."""
    return paper_wallet(session, user_id) is not None


def demo_users(session: Session) -> list[str]:
    """Ids of every ACTIVE user who has a DEMO paper wallet, oldest user first.

    A turned-off (DISABLED) or REMOVED person is never rebuilt: the seed would give them new bet
    intents and notifications without any click of theirs (docs/MULTITENANCY.md).
    """
    return list(
        session.scalars(
            select(m.User.id)
            .join(m.BookmakerAccount, m.BookmakerAccount.user_id == m.User.id)
            .join(m.DataProvider, m.DataProvider.id == m.BookmakerAccount.provider_id)
            .where(
                m.DataProvider.kind == "PAPER",
                m.BookmakerAccount.mode == "PAPER",
                m.User.status == "ACTIVE",
            )
            .group_by(m.User.id, m.User.created_at)
            .order_by(m.User.created_at, m.User.id)
        ).all()
    )


def _ensure_seed_user(session: Session, user_id: str) -> None:
    """Keep an existing user row as it is (its real ``auth_subject``). Only a missing row is created,
    with ``auth_subject = user_id`` (the local dev user and tests)."""
    if session.get(m.User, user_id) is None:
        ensure_user(session, user_id=user_id, auth_subject=user_id, display_name=LOCAL_USER.display_name)


@contextmanager
def demo_seed_lock(engine: Engine) -> Iterator[None]:
    """Hold a session-level PostgreSQL advisory lock on its own connection while a DEMO build runs.

    The build commits many times, so a transaction lock would not last; a separate connection keeps
    the lock even when the build's own connections are closed (NullPool on Lambda).
    """
    with engine.connect() as conn:
        conn.execute(text("select pg_advisory_lock(hashtextextended(:k, 0))"), {"k": SEED_LOCK_KEY})
        conn.commit()
        try:
            yield
        finally:
            conn.execute(text("select pg_advisory_unlock(hashtextextended(:k, 0))"), {"k": SEED_LOCK_KEY})
            conn.commit()


def reset_demo_data(
    session: Session, now: dt.datetime, user_id: str = LOCAL_USER.id, *, stage: str | None = None
) -> None:
    """Remove the DEMO world (never in prod, see :class:`SeedRefused`). Commits.

    Row triggers do not fire on TRUNCATE, which is how the immutable tables are cleared.
    """
    refuse_in_prod(stage)
    tables = ", ".join(f'"{t}"' for t in RESET_TABLES)
    session.execute(text(f"TRUNCATE TABLE {tables} CASCADE"))
    session.commit()
    _ensure_seed_user(session, user_id)
    audit(
        session,
        user_id=user_id,
        actor="system",
        action="DEMO_DATA_RESET",
        detail="The DEMO data was removed so it can be rebuilt with fresh made-up matches.",
        at=now,
    )
    session.commit()


#: Intent states where a submission may still be in flight or is unclear. A rebuild while one exists
#: would erase an intent that is waiting for reconciliation.
UNRESOLVED_INTENT_STATES = (
    "CREATED",
    "AWAITING_USER",
    "ACCEPTED_BY_USER",
    "REVALIDATING",
    "SUBMISSION_PENDING",
    "SUBMISSION_UNKNOWN",
)


def unresolved_intents(session: Session) -> int:
    """Number of bet intents (any user) whose submission is still in flight or unclear."""
    return len(
        session.scalars(select(m.BetIntent.id).where(m.BetIntent.state.in_(UNRESOLVED_INTENT_STATES))).all()
    )


def people_history(session: Session) -> tuple[int, int]:
    """Bet intents and tip decisions (ACCEPT BET or DON'T BET) that people made after the last DEMO build.

    The seed's own past paper bets and decisions are dated before the build's completion marker, so
    everything at or after the marker came from a real click. Without a marker (no world, or a half-built
    one) nobody could have clicked on the new tips yet, so the answer is (0, 0).
    """
    provider = _paper_provider(session)
    if provider is None:
        return (0, 0)
    built_at = session.scalars(
        select(m.AuditEvent.at)
        .where(m.AuditEvent.action == SEED_DONE_ACTION, m.AuditEvent.entity_id == provider.id)
        .order_by(m.AuditEvent.at.desc())
        .limit(1)
    ).first()
    if built_at is None:
        return (0, 0)
    intents = session.scalars(select(m.BetIntent.id).where(m.BetIntent.created_at >= built_at)).all()
    decisions = session.scalars(
        select(m.RecommendationDecision.id).where(m.RecommendationDecision.decided_at >= built_at)
    ).all()
    return (len(intents), len(decisions))


def _check_rebuild_allowed(session: Session, *, protect_history: bool, allow_history_wipe: bool) -> None:
    """Refuse a rebuild that would erase what people did. Only called when ``protect_history`` is on
    (the shared AWS stages); the local stage keeps its old behaviour."""
    if not protect_history:
        return
    pending = unresolved_intents(session)
    if pending:
        raise SeedRefused(
            f"Refusing to rebuild the DEMO data: {pending} bet intent(s) are still being submitted or "
            "have an unclear answer (SUBMISSION_PENDING or SUBMISSION_UNKNOWN). Reconcile them first. "
            "Nothing was changed."
        )
    if allow_history_wipe:
        return
    intents, decisions = people_history(session)
    if intents or decisions:
        raise SeedRefused(
            f"Refusing to rebuild the DEMO data: people made {intents} paper bet intent(s) and "
            f"{decisions} tip decision(s) since the last build, and a rebuild erases every user's bets, "
            'decisions, tips, notifications and accounts. Send "reset": true to erase them on purpose. '
            "Nothing was changed."
        )


def _targets(user_id: str | None, user_ids: Sequence[str] | None) -> list[str]:
    out: list[str] = []
    for uid in [*([user_id] if user_id else []), *(user_ids or [])]:
        if uid not in out:
            out.append(uid)
    return out or [LOCAL_USER.id]


def ensure_demo_data(
    session: Session,
    now: dt.datetime,
    *,
    refresh_if_stale: bool = False,
    user_id: str | None = None,
    user_ids: Sequence[str] | None = None,
    log: Callable[[str], None] | None = None,
    protect_history: bool = False,
    allow_history_wipe: bool = False,
    skip_user_ids: Sequence[str] = (),
    max_users: int | None = None,
    stage: str | None = None,
) -> SeedSummary:
    """Seed when empty, or when a target user has no DEMO data yet. With ``refresh_if_stale``,
    also rebuild an out-of-date DEMO world.

    The targets are ``user_id`` and ``user_ids`` (the local dev user when none is given). A rebuild
    serves the targets plus every ACTIVE user who already had DEMO data (except ``skip_user_ids``), so
    nobody is left empty.

    A rebuild TRUNCATEs every user's bets, decisions, tips, notifications and accounts. With
    ``protect_history`` (the shared AWS stages) it is refused while an intent is unresolved, and when
    people clicked ACCEPT BET or DON'T BET since the last build unless ``allow_history_wipe``. With
    ``max_users`` a build that would serve more users is refused (the API Lambda has 29 s). Every
    refusal raises :class:`SeedRefused` before anything is changed, and so does a call in prod
    (``stage``, default the ``STAGE`` variable).
    """
    refuse_in_prod(stage)
    say = log or (lambda _msg: None)
    targets = _targets(user_id, user_ids)
    keep: list[str] = []

    def _check_size(users: list[str]) -> None:
        if max_users is not None and len(users) > max_users:
            raise SeedRefused(
                f"Refusing to build the DEMO data for {len(users)} users: at most {max_users} fit in "
                "one run before the API Lambda times out. Nothing was changed."
            )

    if _paper_provider(session) is not None:
        if is_demo_seeded(session):
            missing = [uid for uid in targets if not has_demo_data(session, uid)]
            stale = refresh_if_stale and demo_is_stale(session, now, targets)
            if not missing and not stale:
                say("DEMO data already exists, nothing to do.")
                return SeedSummary(skipped=True)
            if stale:
                say("DEMO data is out of date (no open tips or no upcoming matches), so it is being rebuilt.")
            else:
                say("A user has no DEMO data yet, so the DEMO world is being rebuilt for every user.")
        else:
            say("An unfinished DEMO build was found, so it is being rebuilt.")
        keep = [uid for uid in demo_users(session) if uid not in skip_user_ids]
        _check_size(_targets(None, [*targets, *keep]))
        _check_rebuild_allowed(
            session, protect_history=protect_history, allow_history_wipe=allow_history_wipe
        )
        reset_demo_data(session, now, targets[0], stage=stage)
    else:
        _check_size(targets)
    return seed_demo(session, now, user_ids=_targets(None, [*targets, *keep]), log=log, stage=stage)


def seed_demo(
    session: Session,
    now: dt.datetime,
    *,
    user_id: str | None = None,
    user_ids: Sequence[str] | None = None,
    log: Callable[[str], None] | None = None,
    stage: str | None = None,
) -> SeedSummary:
    """Build the DEMO world. Does nothing if a complete one exists. Commits when done.

    The first of the users is the main one (its numbers are in the summary); every user gets a
    paper wallet, tips, past paper bets and notifications on the same made-up matches. Raises
    :class:`SeedRefused` in prod (``stage``, default the ``STAGE`` variable).
    """
    refuse_in_prod(stage)
    if is_demo_seeded(session):
        return SeedSummary(skipped=True)
    try:
        builder = _DemoBuilder(session, now, _targets(user_id, user_ids), log or (lambda _msg: None))
        summary = builder.build()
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
    #: The usual starting eleven.
    players: list[_Player]
    #: Squad players who usually start on the bench.
    bench: list[_Player] = field(default_factory=list)
    #: A stand-in goalkeeper: an unused substitute who never plays in the past matches.
    reserve_keeper: _Player | None = None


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


def _add_expected_goals(stats: list[m.PlayerMatchStatistic], events: list[m.MatchEvent], rng: Rng) -> None:
    """Invent DEMO xG and npxG: shots times a per-position chance quality, nudged 70% to 130%.

    xG adds the fictional value of each penalty he took (npxG leaves penalties out). Decimal only.
    """
    penalties: dict[str, int] = {}
    for e in events:
        if e.event_type == "PENALTY" and e.player_id is not None:
            penalties[e.player_id] = penalties.get(e.player_id, 0) + 1
    for s in stats:
        taken = penalties.get(s.player_id, 0)
        open_play_shots = Decimal(max(s.shots - taken, 0))
        quality = Decimal(NPXG_PER_SHOT[cast(Position, s.position_played)])
        nudge = Decimal(int_between(rng, 70, 130)) / 100
        npxg = (open_play_shots * quality * nudge).quantize(Decimal("0.01"))
        s.npxg = npxg
        s.xg = npxg + Decimal(PENALTY_XG) * taken


def _floor_5min(d: dt.datetime) -> dt.datetime:
    return _EPOCH + ((d - _EPOCH) // (5 * MIN)) * (5 * MIN)


def _dec_or_none(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _capability(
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


#: Past matches (by round) where a defender played in attack. Paper bets are placed on these through the
#: real ACCEPT BET flow.
_FEATURED_ROUNDS: dict[int, dict[str, Any]] = {
    7: {
        "team": "MBU",
        "override": _Override(
            "Owen Hartley", "CF", "Centre-back moved up front as the main striker", "CONFIRMED"
        ),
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
        "fixed": {"shots": 2, "shots_on_target": 0, "goals": 0, "assists": 0},
        "decisions": ["ACCEPT", "REJECT"],
    },
    9: {
        "team": "RCT",
        "override": _Override("Felix Marsh", "LW", "Left-back pushed up to play as left winger", "CONFIRMED"),
        "fixed": {"shots": 1, "shots_on_target": 1, "goals": 0, "assists": 1},
        "decisions": ["ACCEPT", "NONE"],
    },
}


class _DemoBuilder:
    """Builds the DEMO world, one phase at a time, into an open session.

    The three generators are drawn in a fixed order, so the same ``now`` always gives the same
    world. Do not reorder the phases or the draws inside them.
    """

    def __init__(
        self, session: Session, now: dt.datetime, user_ids: list[str], log: Callable[[str], None]
    ) -> None:
        self.session = session
        self.now = now
        #: Every user gets a paper wallet, tips, past paper bets and notifications on the same
        #: made-up matches. The first is the main user (its numbers are in the summary).
        self.user_ids = user_ids
        self.user_id = user_ids[0]
        self.log = log
        self.summary = SeedSummary()
        self.rng = make_rng(RNG_SEED)
        # A second generator for everything added after the first DEMO world (bench players, events,
        # crosses), so the original match statistics, and the past paper bets built on them, stay the same.
        self.rng2 = make_rng(RNG_SEED + 1)
        # A third generator for expected goals (added later still), so every earlier number stays the same.
        self.rng3 = make_rng(RNG_SEED + 2)
        self.teams: list[_Team] = []
        self.referees: list[m.Referee] = []

    @classmethod
    def resume(cls, session: Session, now: dt.datetime, user_id: str) -> _DemoBuilder:
        """A builder on the DEMO world that is already in the database (``seed/advance.py``).

        The generators start from the minute, so every new match is different.
        """
        self = cls(session, now, [user_id], lambda _msg: None)
        minute = int((now - _EPOCH) / MIN)
        self.rng, self.rng2, self.rng3 = (make_rng(RNG_SEED + minute * 3 + i) for i in range(3))
        by_key = {p.key: p for p in session.scalars(select(m.DataProvider))}
        self.football, self.paper = by_key["demo-football"], by_key[PAPER_PROVIDER_KEY]
        self.books = [by_key[key] for key, _name in DEMO_BOOKMAKERS]
        competitions = {
            c.name: c
            for c in session.scalars(select(m.Competition).where(m.Competition.data_source == "DEMO"))
        }
        self.league = competitions[DEMO_COMPETITIONS["league"][0]]
        self.cup = competitions[DEMO_COMPETITIONS["cup"][0]]
        seasons = {
            season.competition_id: season.id
            for season in session.scalars(select(m.Season).order_by(m.Season.start_date, m.Season.id))
        }
        self.league_season, self.cup_season = seasons[self.league.id], seasons[self.cup.id]
        teams = {t.name: t for t in session.scalars(select(m.Team).where(m.Team.data_source == "DEMO"))}
        ids = {
            (p.team_id, p.name): p.id
            for p in session.scalars(select(m.Player).where(m.Player.data_source == "DEMO"))
        }
        for t in DEMO_TEAMS:
            team_id = teams[t.name].id
            bench_name, bench_pos = DEMO_BENCH[t.key]
            reserve = DEMO_RESERVE_KEEPERS.get(t.key)
            self.teams.append(
                _Team(
                    team_id,
                    t.key,
                    t.name,
                    [_Player(ids[(team_id, name)], name, pos) for name, pos in t.players],
                    [_Player(ids[(team_id, bench_name)], bench_name, bench_pos)],
                    _Player(ids[(team_id, reserve)], reserve, "GK") if reserve else None,
                )
            )
        referees = {r.name: r for r in session.scalars(select(m.Referee))}
        self.referees = [referees[name] for name in DEMO_REFEREES]
        return self

    def build(self) -> SeedSummary:
        for uid in self.user_ids:
            _ensure_seed_user(self.session, uid)
            get_settings(self.session, uid)
        self.providers()
        self.competitions()
        self.clubs_and_players()
        self.accounts()
        self.strategy_definitions()
        self.past_rounds()
        self.upcoming_scenarios(self.upcoming_fixtures())
        self.mark_complete()
        return self.summary

    def providers(self) -> None:
        """The fictional data, paper and bookmaker providers, and what each one can do."""
        self.football = m.DataProvider(
            id=new_id(),
            key="demo-football",
            name="DEMO Football Data",
            kind="FOOTBALL_DATA",
            data_source="DEMO",
            created_at=self.now,
        )
        self.paper = m.DataProvider(
            id=new_id(),
            key=PAPER_PROVIDER_KEY,
            name="Paper wallet",
            kind="PAPER",
            data_source="DEMO",
            created_at=self.now,
        )
        self.books = [
            m.DataProvider(
                id=new_id(), key=k, name=n, kind="BOOKMAKER", data_source="DEMO", created_at=self.now
            )
            for k, n in DEMO_BOOKMAKERS
        ]
        self.session.add_all([self.football, self.paper, *self.books])
        self.session.flush()

        caps: list[m.BookmakerCapability] = []
        for b in self.books:
            caps += [
                _capability(b, "ODDS_FEED", "SUPPORTED", "DEMO: made-up prices only."),
                _capability(b, "PLAYER_PROPS", "SUPPORTED", "DEMO: made-up player markets."),
                _capability(
                    b, "BALANCE", "PENDING_CREDENTIALS", "Fictional bookmaker. No real account exists."
                ),
                _capability(
                    b, "BET_HISTORY", "PENDING_CREDENTIALS", "Fictional bookmaker. No real account exists."
                ),
                _capability(
                    b,
                    "BET_PLACEMENT",
                    "PENDING_CREDENTIALS",
                    "Real-money betting stays off until a real, tested bookmaker is connected.",
                ),
                _capability(
                    b,
                    "STATUS_RECONCILIATION",
                    "UNVERIFIED",
                    "Not checked against any official documentation.",
                ),
            ]
        caps += [
            _capability(self.paper, "ODDS_FEED", "NOT_SUPPORTED", "Paper bets use the stored DEMO prices."),
            _capability(self.paper, "PLAYER_PROPS", "NOT_SUPPORTED", None),
            _capability(self.paper, "BALANCE", "SUPPORTED", "Practice, no real money."),
            _capability(self.paper, "BET_HISTORY", "SUPPORTED", None),
            _capability(
                self.paper, "BET_PLACEMENT", "SUPPORTED", "Simulated. Nothing is sent to a bookmaker."
            ),
            _capability(self.paper, "STATUS_RECONCILIATION", "SUPPORTED", None),
        ]
        self.session.add_all(caps)

    def competitions(self) -> None:
        """Two fictional competitions with one season each."""
        self.league = m.Competition(
            id=new_id(), name=DEMO_COMPETITIONS["league"][0], country=DEMO_COMPETITIONS["league"][1],
            data_source="DEMO", created_at=self.now,
        )  # fmt: skip
        self.cup = m.Competition(
            id=new_id(), name=DEMO_COMPETITIONS["cup"][0], country=DEMO_COMPETITIONS["cup"][1],
            data_source="DEMO", created_at=self.now,
        )  # fmt: skip
        self.session.add_all([self.league, self.cup])
        self.session.flush()
        self.season_start = (self.now - 120 * DAY).date()
        season_end = (self.now + 240 * DAY).date()
        self.league_season, self.cup_season = new_id(), new_id()
        self.session.add_all(
            [
                m.Season(
                    id=self.league_season,
                    competition_id=self.league.id,
                    name="Demo season",
                    start_date=self.season_start,
                    end_date=season_end,
                    data_source="DEMO",
                ),  # fmt: skip
                m.Season(
                    id=self.cup_season,
                    competition_id=self.cup.id,
                    name="Demo season",
                    start_date=self.season_start,
                    end_date=season_end,
                    data_source="DEMO",
                ),  # fmt: skip
            ]
        )

    def clubs_and_players(self) -> None:
        """The clubs with their squads, and the referees."""
        for ti, t in enumerate(DEMO_TEAMS):
            team_id = new_id()
            self.session.add(
                m.Team(
                    id=team_id,
                    name=t.name,
                    short_name=t.short_name,
                    attack_index=Decimal(t.attack_index),
                    defence_weakness_index=Decimal(t.defence_weakness_index),
                    data_source="DEMO",
                    created_at=self.now,
                )
            )
            self.session.flush()
            ps = [_Player(new_id(), name, pos) for name, pos in t.players]
            bench_name, bench_pos = DEMO_BENCH[t.key]
            bench = [_Player(new_id(), bench_name, bench_pos)]
            reserve_name = DEMO_RESERVE_KEEPERS.get(t.key)
            reserve = _Player(new_id(), reserve_name, "GK") if reserve_name else None
            squad = [*ps, *bench, *([reserve] if reserve else [])]
            self.session.add_all(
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
                        created_at=self.now,
                    )
                    for pi, p in enumerate(squad)
                ]
            )
            self.session.flush()
            self.session.add_all(
                [
                    m.PlayerPositionHistory(
                        id=new_id(),
                        player_id=p.id,
                        position=p.position,
                        from_date=self.season_start,
                        to_date=None,
                        source="DEMO squad list",
                        data_source="DEMO",
                    )  # fmt: skip
                    for p in squad
                ]
            )
            self.session.add(
                m.ProviderIdentifierMapping(
                    id=new_id(),
                    provider_id=self.football.id,
                    entity_type="team",
                    internal_id=team_id,
                    external_id=f"DEMO-T-{t.key}",
                    created_at=self.now,
                )  # fmt: skip
            )
            self.session.add_all(
                [
                    m.ProviderIdentifierMapping(
                        id=new_id(),
                        provider_id=self.football.id,
                        entity_type="player",
                        internal_id=p.id,
                        external_id=f"DEMO-P-{t.key}-{pi + 1:02d}",
                        created_at=self.now,
                    )  # fmt: skip
                    for pi, p in enumerate(squad)
                ]
            )
            self.teams.append(_Team(team_id, t.key, t.name, ps, bench, reserve))
        self.summary.teams = len(self.teams)
        self.summary.players = sum(
            len(t.players) + len(t.bench) + (1 if t.reserve_keeper else 0) for t in self.teams
        )
        self.referees = [
            m.Referee(id=new_id(), name=name, data_source="DEMO", created_at=self.now)
            for name in DEMO_REFEREES
        ]
        self.session.add_all(self.referees)
        self.session.flush()

    def team(self, key: str) -> _Team:
        return next(t for t in self.teams if t.key == key)

    def player_by_name(self, name: str) -> _Player:
        return next(
            p
            for t in self.teams
            for p in (*t.players, *t.bench, *([t.reserve_keeper] if t.reserve_keeper else []))
            if p.name == name
        )

    def accounts(self) -> None:
        """Per user: the paper wallet (EUR 500.00) and one fictional account per DEMO bookmaker."""
        self.wallet_ids: dict[str, str] = {}
        for uid in self.user_ids:
            wallet_id = new_id()
            self.session.add(
                m.BookmakerAccount(
                    id=wallet_id,
                    user_id=uid,
                    provider_id=self.paper.id,
                    display_name="Paper wallet",
                    connection="DEMO",
                    mode="PAPER",
                    currency="EUR",
                    data_source="DEMO",
                    created_at=self.now,
                )  # fmt: skip
            )
            self.session.add_all(
                [
                    m.BookmakerAccount(
                        id=new_id(),
                        user_id=uid,
                        provider_id=b.id,
                        display_name=b.name,  # every DEMO bookmaker name already starts with "Demo"
                        connection="PENDING_CREDENTIALS",
                        mode="LIVE",
                        currency="EUR",
                        data_source="DEMO",
                        created_at=self.now,
                    )  # fmt: skip
                    for b in self.books
                ]
            )
            self.session.flush()
            self.session.add(
                m.AccountBalanceSnapshot(
                    id=new_id(),
                    account_id=wallet_id,
                    balance=Decimal("500.00"),
                    available=Decimal("500.00"),
                    open_exposure=Decimal("0.00"),
                    currency="EUR",
                    captured_at=self.now - 90 * DAY,
                    reason="OPENING_BALANCE",
                    data_source="DEMO",
                )  # fmt: skip
            )
            self.wallet_ids[uid] = wallet_id

    def strategy_definitions(self) -> None:
        """One definition row per registered strategy skill."""
        self.session.add_all(
            [
                m.StrategyDefinition(
                    key=s.key,
                    version=s.version,
                    name=s.name,
                    plain_description=s.plain_description,
                    status=s.status,
                    relevant_markets=list(s.relevant_markets),
                    created_at=self.now,
                )  # fmt: skip
                for s in STRATEGY_REGISTRY
            ]
        )

    def insert_fixture(
        self,
        competition_id: str,
        season_id: str,
        home: _Team,
        away: _Team,
        kickoff: dt.datetime,
        referee: m.Referee,
    ) -> str:
        fid = new_id()
        self.session.add(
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
                referee_id=referee.id,
                referee_assigned_at=kickoff - REFEREE_LEAD_DAYS * DAY,
                data_source="DEMO",
                created_at=self.now,
                updated_at=self.now,
            )  # fmt: skip
        )
        self.session.flush()
        self.summary.fixtures += 1
        return fid

    def insert_lineup(
        self,
        fixture_id: str,
        tm: _Team,
        status: str,
        formation: str,
        published_at: dt.datetime,
        source: str,
        override: _Override | None = None,
        *,
        more_overrides: tuple[_Override, ...] = (),
        absent: tuple[str, ...] = (),
        swap: tuple[str, str] | None = None,
        keeper_out: bool = False,
    ) -> None:
        """A matchday squad: the usual eleven start and the bench player is a substitute.

        ``swap = (bench player, regular)`` starts the bench player instead of the regular (who sits on
        the bench unless he is ``absent``). ``absent`` players are not in the squad at all. The
        stand-in goalkeeper is an unused substitute, or starts in goal with ``keeper_out`` (the usual
        keeper is then not in the squad).
        """
        lineup_id = new_id()
        self.session.add(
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
        self.session.flush()
        confirmed = status == "CONFIRMED"
        overrides = {o.player_name: o for o in (*([override] if override else []), *more_overrides)}
        starters: list[_Player] = []
        subs: list[_Player] = []
        for p in tm.players:
            if p.name in absent:
                continue
            (subs if swap is not None and swap[1] == p.name else starters).append(p)
        for p in tm.bench:
            if p.name in absent:
                continue
            (starters if swap is not None and swap[0] == p.name else subs).append(p)
        reserve = tm.reserve_keeper
        if reserve is not None and keeper_out:
            starters = [p for p in starters if p.position != "GK"]
            starters.insert(0, reserve)
        elif reserve is not None:
            subs.append(reserve)
        rows = []
        for p in starters:
            o = overrides.get(p.name)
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
        for p in subs:
            rows.append(
                m.LineupPlayer(
                    id=new_id(),
                    lineup_id=lineup_id,
                    player_id=p.id,
                    position=p.position,
                    role_description=f"Substitute. Usual role: {p.position}",
                    certainty="CONFIRMED" if confirmed else "INFERRED",
                    is_starter=False,
                    expected_minutes=20,
                    minutes_certainty=Decimal("0.5000"),
                )
            )
        self.session.add_all(rows)

    def finish_fixture(
        self,
        fixture_id: str,
        home: _Team,
        away: _Team,
        kickoff: dt.datetime,
        fixed: dict[str, Any] | None = None,
        *,
        round_index: int,
        swaps: dict[str, tuple[str, str]] | None = None,
    ) -> None:
        """Made-up statistics for every player of both teams; the override player gets fixed numbers.

        The usual eleven get their numbers from the original generator, so they never change. Bench
        players, crosses, key passes and every event other than goals come from the second one.
        """
        recorded_at = kickoff + 2 * HOUR
        swaps = swaps or {}
        stats: list[m.PlayerMatchStatistic] = []
        for t in (home, away):
            for p in t.players:
                f = fixed if fixed is not None and fixed["player_name"] == p.name else None
                position: Position = f["position"] if f else p.position
                shots_rate, sot_share, assists_rate, passes_rate, tackles_rate = POSITION_RATES[position]
                minutes = 90 if (p.position in ("GK", "CB") or f) else int_between(self.rng, 62, 90)
                shots = f["shots"] if f else poisson(self.rng, (shots_rate * minutes) / 90)
                sot = f["shots_on_target"] if f else binomial(self.rng, shots, sot_share)
                goals = f["goals"] if f else binomial(self.rng, sot, 0.3)
                assists = f["assists"] if f else poisson(self.rng, (assists_rate * minutes) / 90)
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
                        passes=poisson(self.rng, (passes_rate * minutes) / 90),
                        tackles=poisson(self.rng, (tackles_rate * minutes) / 90),
                        recorded_at=recorded_at,
                        data_source="DEMO",
                    )  # fmt: skip
                )
        goal_events = [
            (
                s.player_id,
                m.MatchEvent(
                    id=new_id(),
                    fixture_id=fixture_id,
                    player_id=s.player_id,
                    team_id=s.team_id,
                    minute=int_between(self.rng, 3, 90),
                    event_type="GOAL",
                    detail="DEMO goal",
                    recorded_at=recorded_at,
                    data_source="DEMO",
                ),
            )  # fmt: skip
            for s in stats
            for _ in range(s.goals)
        ]
        # A regular who was swapped out sat on the bench: drop his invented numbers.
        names = {p.id: p.name for t in (home, away) for p in (*t.players, *t.bench)}
        benched = {swap[1] for swap in swaps.values()}
        stats = [s for s in stats if names[s.player_id] not in benched]
        events = [e for pid, e in goal_events if names[pid] not in benched]
        for t in (home, away):
            swap = swaps.get(t.key)
            for p in t.bench:
                if swap is not None and swap[0] == p.name:
                    minutes = int_between(self.rng2, 86, 90)
                elif self.rng2() < 0.5:
                    minutes = int_between(self.rng2, 8, 30)
                else:
                    continue  # an unused substitute: no statistics row
                shots_rate, sot_share, assists_rate, passes_rate, tackles_rate = POSITION_RATES[p.position]
                shots = poisson(self.rng2, (shots_rate * minutes) / 90)
                sot = binomial(self.rng2, shots, sot_share)
                goals = binomial(self.rng2, sot, 0.3)
                row = m.PlayerMatchStatistic(
                    id=new_id(), fixture_id=fixture_id, player_id=p.id, team_id=t.id,
                    position_played=p.position, minutes=minutes, shots=shots, shots_on_target=sot,
                    goals=goals, assists=poisson(self.rng2, (assists_rate * minutes) / 90),
                    passes=poisson(self.rng2, (passes_rate * minutes) / 90),
                    tackles=poisson(self.rng2, (tackles_rate * minutes) / 90),
                    recorded_at=recorded_at, data_source="DEMO",
                )  # fmt: skip
                stats.append(row)
                events += [
                    m.MatchEvent(
                        id=new_id(),
                        fixture_id=fixture_id,
                        player_id=p.id,
                        team_id=t.id,
                        minute=int_between(self.rng2, 60, 90),
                        event_type="GOAL",
                        detail="DEMO goal",
                        recorded_at=recorded_at,
                        data_source="DEMO",
                    )  # fmt: skip
                    for _ in range(goals)
                ]
        for s in stats:
            cross_rate, key_pass_rate = CROSS_RATES[cast(Position, s.position_played)]
            s.crosses = poisson(self.rng2, (cross_rate * s.minutes) / 90)
            s.key_passes = poisson(self.rng2, (key_pass_rate * s.minutes) / 90)
        events += _shot_events(fixture_id, home, away, stats, recorded_at, self.rng2)
        events += _set_piece_events(fixture_id, home, away, stats, names, round_index, recorded_at, self.rng2)
        _add_expected_goals(stats, events, self.rng3)
        self.session.add_all(stats)
        self.session.add_all(events)
        self.session.flush()
        goals_by: dict[str, int] = {}
        for s in stats:
            goals_by[s.team_id] = goals_by.get(s.team_id, 0) + s.goals
        self.session.execute(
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
        self,
        fixture_id: str,
        player_id: str,
        table: tuple[PriceLine, ...],
        decision_at: dt.datetime,
        closing_at: dt.datetime | None = None,
    ) -> None:
        """Markets, selections and price history for one player at the fictional bookmakers."""
        alpha, beta, gamma, delta = self.books
        snaps: list[m.OddsSnapshot] = []
        for line in table:
            for book, prices in (
                (alpha, line.alpha),
                (beta, line.beta),
                (gamma, line.gamma),
                (delta, line.delta),
            ):
                if prices is None:
                    continue
                market_id = new_id()
                self.session.add(
                    m.Market(
                        id=market_id,
                        fixture_id=fixture_id,
                        player_id=player_id,
                        bookmaker_provider_id=book.id,
                        market_type=line.market,
                        line=_dec_or_none(line.line),
                        settlement_rules=demo_settlement_rules(line.market),
                        data_source="DEMO",
                        created_at=self.now,
                    )  # fmt: skip
                )
                self.session.flush()
                for i, sel in enumerate(line.selections):
                    odds = prices[i]
                    if odds is None:
                        continue
                    sel_id = new_id()
                    self.session.add(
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
                        _snap(
                            sel_id, _round2(odds, "1.02") if first else odds, decision_at - 15 * MIN, self.now
                        )
                    )
                    snaps.append(_snap(sel_id, odds, decision_at - 2 * MIN, self.now))
                    if closing_at is not None:
                        closing = _round2(odds, "0.93") if first else _round2(odds, "1.03")
                        snaps.append(_snap(sel_id, closing, closing_at, self.now))
        self.session.flush()
        self.session.add_all(snaps)

    def insert_price_series(self, fixture_id: str, player_id: str, news_at: dt.datetime) -> None:
        """A price path, one snapshot a minute around the news (the official lineup).

        DemoBook Beta cuts the price a minute after the news; DemoBook Alpha keeps the old price.
        """
        alpha, beta, _gamma, _delta = self.books
        times = [news_at - MIN + i * MIN for i in range(int((self.now - news_at) / MIN) + 1)]
        snaps: list[m.OddsSnapshot] = []
        paths = ((alpha, LAG_PRICES.alpha, LAG_PRICES.alpha), (beta, LAG_PRICES.alpha, LAG_AFTER_NEWS))
        for book, before, after in paths:
            market_id = new_id()
            self.session.add(
                m.Market(
                    id=market_id,
                    fixture_id=fixture_id,
                    player_id=player_id,
                    bookmaker_provider_id=book.id,
                    market_type=LAG_PRICES.market,
                    line=_dec_or_none(LAG_PRICES.line),
                    settlement_rules=demo_settlement_rules(LAG_PRICES.market),
                    data_source="DEMO",
                    created_at=self.now,
                )  # fmt: skip
            )
            self.session.flush()
            for i, sel in enumerate(LAG_PRICES.selections):
                sel_id = new_id()
                self.session.add(
                    m.MarketSelection(
                        id=sel_id,
                        market_id=market_id,
                        selection=sel,
                        label=f"{sel} {LAG_PRICES.market} {LAG_PRICES.line or ''}".strip(),
                    )  # fmt: skip
                )
                for at in times:
                    odds = (after if at > news_at else before)[i]
                    assert odds is not None
                    snaps.append(_snap(sel_id, odds, at, self.now))
        self.session.flush()
        self.session.add_all(snaps)

    def exec_deps(self, at: dt.datetime) -> ExecutionDeps:
        return ExecutionDeps(
            session=self.session, odds_source=DemoOddsSource(), adapters=default_adapters(), now=lambda: at
        )

    def past_rounds(self) -> None:
        """A double round robin, one round a week, the last round 3 days ago."""
        order = [t.key for t in DEMO_TEAMS]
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
        last_round_day = (self.now - 3 * DAY).replace(hour=12, minute=0, second=0, microsecond=0)
        for ri, pairs in enumerate(rounds):
            round_start = last_round_day - (len(rounds) - 1 - ri) * 7 * DAY
            for mi, (hk, ak) in enumerate(pairs):
                home, away = self.team(hk), self.team(ak)
                kickoff = round_start + [1, 3.5, 6][mi] * HOUR
                fixture_id = self.insert_fixture(
                    self.league.id, self.league_season, home, away, kickoff, self.past_referee(ri, mi)
                )
                feat = _FEATURED_ROUNDS.get(ri)
                if feat is not None and feat["team"] in (hk, ak):
                    self.featured_match(fixture_id, home, away, kickoff, ri, feat)
                    continue
                # Official lineups in the usual shapes. Early in the season Northbridge's bench
                # player Rhys Calder started in central midfield instead of Joel Marsden.
                swaps = {k: CALDER_SWAP for k in (hk, ak) if k == "NBR" and ri <= CALDER_LAST_START_ROUND}
                for side in (home, away):
                    self.insert_lineup(
                        fixture_id, side, "CONFIRMED", USUAL_FORMATIONS[side.key], kickoff - 60 * MIN,
                        "DEMO official team sheet", swap=swaps.get(side.key),
                    )  # fmt: skip
                self.finish_fixture(fixture_id, home, away, kickoff, round_index=ri, swaps=swaps)

    def past_referee(self, round_index: int, match_index: int) -> m.Referee:
        """Corin Ashdale takes the first match of every round with penalties (a strict referee);
        the others share the rest in turn."""
        if round_index in PENALTY_ROUNDS and match_index == 0:
            return self.referees[0]
        return self.referees[1 + (round_index * 3 + match_index) % (len(self.referees) - 1)]

    def featured_match(
        self,
        fixture_id: str,
        home: _Team,
        away: _Team,
        kickoff: dt.datetime,
        round_index: int,
        feat: dict[str, Any],
    ) -> None:
        """Official lineups an hour before, prices, the engine, the decisions, then the result."""
        published_at = kickoff - 60 * MIN
        decision_at = kickoff - 40 * MIN
        override: _Override = feat["override"]
        for side in (home, away):
            self.insert_lineup(
                fixture_id, side, "CONFIRMED",
                USUAL_FORMATIONS[side.key],
                published_at, "DEMO official team sheet",
                override if side.key == feat["team"] else None,
            )  # fmt: skip
        featured_player = self.player_by_name(override.player_name)
        self.insert_prices(
            fixture_id, featured_player.id, PRICES_DEFENDER_STYLE, decision_at, kickoff - 2 * MIN
        )
        # The same engine run and decisions for every user, on the same made-up match.
        for uid in self.user_ids:
            past_run = run_engine(self.session, EngineOptions(uid, decision_at, [fixture_id], "DEMO"))
            if uid == self.user_id:
                self.summary.past_engine.append(past_run)
            self.past_paper_bets(uid, fixture_id, feat["decisions"], kickoff - 35 * MIN)
        self.finish_fixture(
            fixture_id, home, away, kickoff,
            {"player_name": override.player_name, "position": override.position, **feat["fixed"]},
            round_index=round_index,
        )  # fmt: skip
        for uid in self.user_ids:
            settle_paper_bets(self.session, uid, kickoff + 2 * HOUR + 5 * MIN)
        self.session.commit()

    def past_paper_bets(
        self, user_id: str, fixture_id: str, decisions: list[str], click_at: dt.datetime
    ) -> None:
        """Decide this user's tips on the match, best first, through the real ACCEPT BET and DON'T BET
        flow."""
        recs = self.session.scalars(
            select(m.Recommendation.id)
            .where(m.Recommendation.fixture_id == fixture_id, m.Recommendation.user_id == user_id)
            .order_by(m.Recommendation.expected_value.desc(), m.Recommendation.id)
        ).all()
        for i, rec_id in enumerate(recs):
            decision = decisions[i] if i < len(decisions) else "NONE"
            if decision == "ACCEPT":
                rec = get_recommendation(self.session, user_id, rec_id, click_at)
                outcome = accept_recommendation(
                    self.exec_deps(click_at),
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
                    if user_id == self.user_id:
                        self.summary.paper_bets_placed += 1
                else:
                    self.log(
                        f"Seed note: a past DEMO paper bet was not placed "
                        f"({outcome.outcome}: {outcome.reason})."
                    )
            elif decision == "REJECT":
                reject_recommendation(
                    self.exec_deps(click_at),
                    user_id,
                    rec_id,
                    RejectRecommendationRequest(
                        reason="TOO_RISKY", note="DEMO: one bet on this player is enough."
                    ),
                )

    def upcoming_fixture(self, slot: int) -> str:
        """The match of one slot of ``UPCOMING_SLOTS``, counted from now."""
        home_key, away_key, in_hours, comp = UPCOMING_SLOTS[slot]
        is_league = comp == "league"
        return self.insert_fixture(
            (self.league if is_league else self.cup).id,
            self.league_season if is_league else self.cup_season,
            self.team(home_key),
            self.team(away_key),
            _floor_5min(self.now + dt.timedelta(hours=in_hours)),
            # The first upcoming match gets the strict referee (penalty-responsibility).
            self.referees[0] if slot == 0 else self.referees[1 + slot % (len(self.referees) - 1)],
        )

    def upcoming_fixtures(self) -> list[str]:
        """Five upcoming matches, 2 to 72 hours ahead."""
        ids = [self.upcoming_fixture(slot) for slot in range(len(UPCOMING_SLOTS))]
        self.summary.upcoming_fixtures = len(ids)
        return ids

    def observe(
        self,
        fixture_id: str,
        player_name: str,
        team_key: str,
        kind: str,
        description: str,
        certainty: str,
        source: str,
        at: dt.datetime,
    ) -> None:
        self.session.add(
            m.TacticalObservation(
                id=new_id(),
                fixture_id=fixture_id,
                player_id=self.player_by_name(player_name).id,
                team_id=self.team(team_key).id,
                kind=kind,
                description=description,
                certainty=certainty,
                source=source,
                observed_at=at,
                data_source="DEMO",
            )  # fmt: skip
        )

    def scenario(self, slot: int, fixture_id: str) -> None:
        """The lineups, prices and news of one upcoming match: one fictional story per strategy skill."""
        expected_at = self.now - 25 * MIN
        expected_source = "DEMO expected lineup (made-up press reports)"
        if slot == 0:
            # 1) Official (CONFIRMED) lineups, Northbridge v Harbour City.
            official_at = self.now - 12 * MIN
            official_source = "DEMO official team sheet"
            # Northbridge: a centre-back starts as striker (defender-to-attacker), and the bench player
            # Rhys Calder starts in midfield after weeks on the bench (expected-minutes-mismatch).
            self.insert_lineup(
                fixture_id, self.team("NBR"), "CONFIRMED", "4-4-2", official_at, official_source,
                _Override(
                    "Callum Reade", "ST", "Centre-back named as striker next to Marco Bellini", "CONFIRMED"
                ),
                swap=CALDER_SWAP,
            )  # fmt: skip
            # Harbour City: the usual penalty taker is injured (penalty-responsibility for Pavel Novak, with
            # the strict referee Corin Ashdale), the holding midfielder drops into central defence
            # (position-mismatch), and the usual keeper Erik Solberg is injured, so the stand-in Ansel
            # Brightwater starts in goal (goalkeeper-change for Northbridge's striker Marco Bellini).
            self.insert_lineup(
                fixture_id, self.team("HCA"), "CONFIRMED", "4-3-3", official_at, official_source,
                _Override("Hugo Ferrant", "CB", "Holding midfielder named at centre-back", "CONFIRMED"),
                absent=("Dario Conti", "Erik Solberg"), swap=("Lewin Okafor", "Dario Conti"), keeper_out=True,
            )  # fmt: skip
            self.insert_prices(
                fixture_id, self.player_by_name("Callum Reade").id, PRICES_PARTLY_ADJUSTED, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Rhys Calder").id, PRICES_BENCH_PLAYER_STARTS, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Pavel Novak").id, PRICES_STAND_IN_PENALTY_TAKER, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Hugo Ferrant").id, PRICES_MIDFIELDER_AT_CENTRE_BACK, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Ricky Shaw").id, PRICES_ONE_GENEROUS_BOOKMAKER, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Marco Bellini").id, PRICES_STAND_IN_KEEPER, self.now
            )
            # Market lag: after the official lineup DemoBook Beta cut Kieran Doyle's price, Alpha did not.
            self.insert_price_series(fixture_id, self.player_by_name("Kieran Doyle").id, official_at)
            self.observe(
                fixture_id, "Callum Reade", "NBR", "ROLE_CHANGE",
                "Callum Reade, usually a centre-back, is named as a striker on the DEMO team sheet.",
                "CONFIRMED", official_source, official_at,
            )  # fmt: skip
            self.observe(
                fixture_id, "Dario Conti", "HCA", "AVAILABILITY_INJURED",
                "Dario Conti is out injured, says the made-up club statement.",
                "CONFIRMED", "DEMO club news", self.now - 3 * HOUR,
            )  # fmt: skip
            self.observe(
                fixture_id, "Erik Solberg", "HCA", "AVAILABILITY_INJURED",
                "Goalkeeper Erik Solberg is out injured, says the made-up club statement.",
                "CONFIRMED", "DEMO club news", self.now - 3 * HOUR,
            )  # fmt: skip
        if slot == 1:
            # 2) EXPECTED lineups, Eastvale v Millbrook: a left-back expected on the left wing
            # (defender-to-attacker), and Millbrook's right-back expected in right midfield
            # (advanced-full-back).
            self.insert_lineup(
                fixture_id, self.team("EVR"), "EXPECTED", "3-4-3", expected_at, expected_source,
                _Override(
                    "Jonah Whitlock", "LW",
                    "Left-back expected to push up as a left winger in a back three system", "INFERRED",
                ),
            )  # fmt: skip
            self.insert_lineup(
                fixture_id, self.team("MBU"), "EXPECTED", "4-2-3-1", expected_at, expected_source,
                _Override("Andre Lucas", "RM", "Right-back expected in right midfield", "INFERRED"),
            )  # fmt: skip
            self.insert_prices(
                fixture_id, self.player_by_name("Jonah Whitlock").id, PRICES_DEFENDER_STYLE, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Andre Lucas").id, PRICES_FULL_BACK_IN_MIDFIELD, self.now
            )
            self.observe(
                fixture_id, "Jonah Whitlock", "EVR", "ROLE_CHANGE",
                "Made-up press reports expect left-back Jonah Whitlock to play much higher, "
                "on the left wing.",
                "INFERRED", expected_source, expected_at,
            )  # fmt: skip
            self.observe(
                fixture_id, "Andre Lucas", "MBU", "INSTRUCTION_OVERLAPPING",
                "Made-up press reports expect Andre Lucas to push high and wide on the right.",
                "INFERRED", expected_source, expected_at,
            )  # fmt: skip
        if slot == 2:
            # 3) EXPECTED lineups, Millbrook v Redcliff: Redcliff are expected to switch to a back three
            # (formation-change), and Redcliff's leaky left side meets Millbrook's right winger
            # (opponent-weakness).
            self.insert_lineup(
                fixture_id, self.team("MBU"), "EXPECTED", "4-2-3-1", expected_at, expected_source
            )
            self.insert_lineup(
                fixture_id, self.team("RCT"), "EXPECTED", "3-5-2", expected_at, expected_source
            )
            self.insert_prices(fixture_id, self.player_by_name("Felix Marsh").id, PRICES_NEW_SHAPE, self.now)
            self.insert_prices(fixture_id, self.player_by_name("Eli Brook").id, PRICES_WEAK_SIDE, self.now)
        if slot == 4:
            # 5) Cup match: a right-back MIGHT play on the wing, but nobody is sure, so defender-to-attacker
            # abstains. Stonegate's usual corner and free-kick taker is suspended (set-piece-responsibility).
            self.insert_lineup(
                fixture_id, self.team("SGW"), "EXPECTED", "4-3-3", expected_at, expected_source,
                _Override(
                    "Danny Pryce", "RW", "Right-back rumoured to play right wing (unconfirmed)", "UNCERTAIN"
                ),
                absent=("Joe Barnaby",), swap=("Vince Harrow", "Joe Barnaby"),
            )  # fmt: skip
            self.insert_prices(
                fixture_id, self.player_by_name("Danny Pryce").id, PRICES_ONE_BOOKMAKER_ONLY, self.now
            )
            self.insert_prices(
                fixture_id, self.player_by_name("Stefan Ilic").id, PRICES_STAND_IN_SET_PIECE_TAKER, self.now
            )
            self.observe(
                fixture_id, "Joe Barnaby", "SGW", "AVAILABILITY_SUSPENDED",
                "Joe Barnaby is suspended for the cup match, says the made-up competition notice.",
                "CONFIRMED", "DEMO competition notice", self.now - 5 * HOUR,
            )  # fmt: skip
        # Slot 3, Redcliff v Stonegate, has no lineup yet: UNKNOWN. Nothing to insert.
        self.session.flush()

    def upcoming_scenarios(self, upcoming_ids: list[str]) -> None:
        """One fictional scenario per pre-match strategy skill, then the engine on the upcoming matches."""
        for slot, fixture_id in enumerate(upcoming_ids):
            self.scenario(slot, fixture_id)
        official_at, expected_at = self.now - 12 * MIN, self.now - 25 * MIN

        for uid in self.user_ids:
            upcoming_run = run_engine(self.session, EngineOptions(uid, self.now, upcoming_ids, "DEMO"))
            if uid == self.user_id:
                self.summary.upcoming_engine = upcoming_run

            if not get_settings(self.session, uid, lock_shared=True).alerts.triggers.lineup_change:
                continue
            notify(
                self.session, user_id=uid, kind="LINEUP_CHANGE",
                title="Official lineup: Callum Reade starts as striker",
                body="Northbridge FC named centre-back Callum Reade as a striker against "
                "Harbour City Athletic. DEMO data, made-up match.",
                link="/live", at=official_at,
            )  # fmt: skip
            notify(
                self.session, user_id=uid, kind="LINEUP_CHANGE",
                title="Expected lineup: Jonah Whitlock on the left wing",
                body="Eastvale Rovers are expected to play left-back Jonah Whitlock much further forward. "
                "Not official yet. DEMO data, made-up match.",
                link="/live", at=expected_at,
            )  # fmt: skip
        self.session.flush()

    def mark_complete(self) -> None:
        """Mark old notifications read, recompute the wallets and write the completion marker."""
        upcoming = self.summary.upcoming_engine
        assert upcoming is not None  # set by upcoming_scenarios
        # Old notifications are shown as already read.
        self.session.execute(
            update(m.Notification)
            .where(
                m.Notification.user_id.in_(self.user_ids), m.Notification.created_at < self.now - 12 * HOUR
            )
            .values(read_at=m.Notification.created_at)
        )

        for uid in self.user_ids:
            recompute_wallet(self.session, self.wallet_ids[uid], self.now, "RECALCULATED")
        summary = self.summary
        audit(
            self.session,
            user_id=self.user_id,
            actor="system",
            action=SEED_DONE_ACTION,
            entity_type="data_provider",
            entity_id=self.paper.id,
            detail=(
                f"DEMO data created: {summary.teams} made-up clubs, {summary.players} made-up players, "
                f"{summary.fixtures} matches, {summary.paper_bets_placed} past paper bets."
            ),
            data={"upcomingEngine": upcoming.as_dict()},
            at=self.now,
        )
        self.log(
            f"DEMO data created: {summary.fixtures} made-up matches ({summary.upcoming_fixtures} upcoming), "
            f"{upcoming.recommended} new tips from the engine, {summary.paper_bets_placed} past paper bets."
        )


def _snap(selection_id: str, odds: str, captured_at: dt.datetime, now: dt.datetime) -> m.OddsSnapshot:
    return m.OddsSnapshot(
        id=new_id(), market_selection_id=selection_id, odds=Decimal(odds), market_status="OPEN",
        captured_at=captured_at, data_source="DEMO", created_at=now,
    )  # fmt: skip


_LEFT_SIDE = frozenset({"LB", "LWB", "LM", "LW"})
_RIGHT_SIDE = frozenset({"RB", "RWB", "RM", "RW"})


def _pick(rng: Rng, weights: tuple[int, ...]) -> int:
    x = rng() * sum(weights)
    for i, w in enumerate(weights):
        if x < w:
            return i
        x -= w
    return len(weights) - 1


def _shot_events(
    fixture_id: str,
    home: _Team,
    away: _Team,
    stats: list[m.PlayerMatchStatistic],
    recorded_at: dt.datetime,
    rng: Rng,
) -> list[m.MatchEvent]:
    """One SHOT event per shot in the statistics, with the zone it came from (attacker's view)."""
    events: list[m.MatchEvent] = []
    opponent = {home.id: away, away.id: home}
    for s in stats:
        side = "CENTRAL"
        if s.position_played in _LEFT_SIDE:
            side = "LEFT"
        elif s.position_played in _RIGHT_SIDE:
            side = "RIGHT"
        leaky = opponent[s.team_id].key == LEAKY_LEFT_SIDE_TEAM
        for k in range(s.shots):
            leaked = leaky and rng() < 0.5
            zone = "RIGHT_WING" if leaked else ZONES[_pick(rng, SHOT_ZONE_WEIGHTS[side])]
            events.append(
                m.MatchEvent(
                    id=new_id(),
                    fixture_id=fixture_id,
                    player_id=s.player_id,
                    team_id=s.team_id,
                    minute=int_between(rng, 1, 90),
                    event_type="SHOT",
                    detail="ON_TARGET" if k < s.shots_on_target else "OFF_TARGET",
                    zone=zone,
                    recorded_at=recorded_at,
                    data_source="DEMO",
                )  # fmt: skip
            )
    return events


def _set_piece_events(
    fixture_id: str,
    home: _Team,
    away: _Team,
    stats: list[m.PlayerMatchStatistic],
    names: dict[str, str],
    round_index: int,
    recorded_at: dt.datetime,
    rng: Rng,
) -> list[m.MatchEvent]:
    """Penalties (scripted rounds), corners and free kicks in shooting range, with the taker."""
    played = {names[s.player_id]: s for s in stats if s.minutes > 0}
    events: list[m.MatchEvent] = []
    for t in (home, away):
        by_name = {p.name: p for p in (*t.players, *t.bench)}
        duties = SET_PIECE_TAKERS[t.key]

        def taker(kind: SetPieceDuty, first_share: float, duties: Any = duties) -> str | None:
            first, second = duties[kind]
            pick = first if rng() < first_share else second
            if pick not in played:
                pick = second if pick == first else first
            return pick if pick in played else None

        def add(kind: str, name: str, detail: str | None, team: _Team = t, by_name: Any = by_name) -> None:
            events.append(
                m.MatchEvent(
                    id=new_id(),
                    fixture_id=fixture_id,
                    player_id=by_name[name].id,
                    team_id=team.id,
                    minute=int_between(rng, 1, 90),
                    event_type=kind,
                    detail=detail,
                    zone=None,
                    recorded_at=recorded_at,
                    data_source="DEMO",
                )  # fmt: skip
            )

        choice = PENALTY_ROUNDS.get(round_index)
        if choice is not None:
            name = duties["PENALTY"][choice]
            if name in played:
                add("PENALTY", name, "SCORED" if played[name].goals > 0 else "NOT_SCORED")
        for _ in range(poisson(rng, 5)):
            name_or_none = taker("CORNER", 0.7)
            if name_or_none is not None:
                add("CORNER", name_or_none, None)
        for _ in range(poisson(rng, 1.5)):
            name_or_none = taker("FREE_KICK", 0.75)
            if name_or_none is not None:
                add("FREE_KICK", name_or_none, "NOT_SCORED")
    return events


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
    "SeedRefused",
    "SeedSummary",
    "refuse_in_prod",
    "demo_is_stale",
    "ensure_demo_data",
    "is_demo_seeded",
    "people_history",
    "reset_demo_data",
    "seed_demo",
    "upcoming_demo_fixture_ids",
]
