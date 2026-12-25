"""Recommendation engine.

For each fixture with a lineup it runs the enabled IMPLEMENTED strategy skills from core, scores
confidence with core ``compute_confidence``, and lets core ``evaluate_opportunity`` decide
RECOMMEND, NO_BET or INSUFFICIENT_DATA against the actual prices.

Every evaluation is stored: strategy_runs (including NO_BET and abstains), model_predictions
(immutable), and recommendations with their evidence. Nothing here places a bet and nothing here
commits: the caller owns the transaction.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.blend import DEFAULT_BLEND, BlendOutcome, blend_estimate
from betai.core.confidence import ConfidenceInputs, ConfidenceInsufficient, ConfidenceOk, compute_confidence
from betai.core.decimals import dec, dec_to_string, round_half_up_int
from betai.core.odds import fair_probabilities, potential_return
from betai.core.opportunity import (
    CompleteMarketOdds,
    OpportunityEstimate,
    OpportunityInput,
    OpportunityRecommend,
    evaluate_opportunity,
)
from betai.core.playing_time import expected_minutes
from betai.core.schemas import (
    ConfidenceFactor,
    DevigMethod,
    Evidence,
    FixtureSummary,
    MatchRole,
    Money,
    OddsQuote,
    PlayerSummary,
    Position,
    Settings,
)
from betai.core.stake import StakeInput, StakeResult, compute_stake
from betai.core.strategies import (
    ExpectedMinutes,
    FormationObservation,
    FormationRecord,
    GoalkeeperProfile,
    MarketEstimate,
    OpponentContext,
    PlayerAvailability,
    RefereeProfile,
    RoleGroup,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignalResult,
    StrategySkill,
    StrategyTimestamps,
    TeamContext,
    TeamLineup,
    ZoneWeakness,
    get_strategy_skill,
    is_in_play_skill,
    is_market_derived_skill,
    role_group_of,
    specificity_rank,
)
from betai.db import models as m
from betai.services import strategy_inputs as si
from betai.services.basics import notify
from betai.services.bets import WalletState, latest_wallet_state, paper_wallet
from betai.services.lookups import (
    CERTAINTIES,
    LINEUP_STATUSES,
    FixtureInfo,
    PlayerInfo,
    SelectionInfo,
    as_literal,
    equivalent_selections,
    fixture_infos,
    player_infos,
    snapshot_to_quote,
)
from betai.services.settings import get_settings
from betai.util import decimal_odds, iso, new_id, parse_iso, utc

DEMO_MODEL_VERSION = "demo-baseline-0.1.0"

#: At most this many recommendations per player and fixture (the rest are closely related bets).
MAX_RECS_PER_PLAYER = 2

_MICROS_PER_MINUTE = Decimal(60_000_000)


@dataclass
class EngineSummary:
    fixtures: int = 0
    evaluations: int = 0
    recommended: int = 0
    no_bet: int = 0
    insufficient: int = 0
    no_price: int = 0
    abstained: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "fixtures": self.fixtures,
            "evaluations": self.evaluations,
            "recommended": self.recommended,
            "noBet": self.no_bet,
            "insufficient": self.insufficient,
            "noPrice": self.no_price,
            "abstained": self.abstained,
        }


@dataclass(frozen=True)
class _LineupContext:
    status: str
    source: str
    published_at: dt.datetime
    players: list[m.LineupPlayer]
    team_id: str
    row: m.Lineup


def _minutes(later: dt.datetime, earlier: dt.datetime) -> Decimal:
    """Exact minutes between two instants (no floating point)."""
    return Decimal((utc(later) - utc(earlier)) // dt.timedelta(microseconds=1)) / _MICROS_PER_MINUTE


def _decimal_or_none(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _lineups_for(session: Session, fixture_id: str, now: dt.datetime) -> list[_LineupContext]:
    """Best lineup per team (``si.lineup_rank``: CONFIRMED beats EXPECTED, then the latest
    published); only lineups published by ``now``."""
    rows = session.scalars(
        select(m.Lineup)
        .where(m.Lineup.fixture_id == fixture_id, m.Lineup.published_at <= utc(now))
        .order_by(m.Lineup.team_id, m.Lineup.status)
    ).all()
    by_team: dict[str, m.Lineup] = {}
    for lineup in rows:
        cur = by_team.get(lineup.team_id)
        if cur is None or si.lineup_rank(lineup) > si.lineup_rank(cur):
            by_team[lineup.team_id] = lineup
    out: list[_LineupContext] = []
    for lineup in by_team.values():
        lps = list(
            session.scalars(
                select(m.LineupPlayer)
                .where(m.LineupPlayer.lineup_id == lineup.id)
                .order_by(m.LineupPlayer.id)
            )
        )
        out.append(
            _LineupContext(lineup.status, lineup.source, lineup.published_at, lps, lineup.team_id, lineup)
        )
    return out


def player_history(
    session: Session, player_id: str, now: dt.datetime
) -> tuple[dict[RoleGroup, RoleHistory], dt.datetime | None, int]:
    """Player history before ``now``, split by role group. Leakage-safe.

    Only finished fixtures that kicked off before ``now`` and stats recorded by ``now`` count.
    """
    rows = session.execute(
        select(m.PlayerMatchStatistic, m.Fixture.kickoff_at, m.Fixture.status)
        .join(m.Fixture, m.Fixture.id == m.PlayerMatchStatistic.fixture_id)
        .where(m.PlayerMatchStatistic.player_id == player_id, m.PlayerMatchStatistic.recorded_at <= utc(now))
        .order_by(m.Fixture.kickoff_at, m.PlayerMatchStatistic.id)
    ).all()
    totals: dict[RoleGroup, dict[str, int]] = {}
    #: Optional totals per group; None once any match in the group did not supply the number.
    extras: dict[RoleGroup, dict[str, int | None]] = {}
    #: Expected goals totals per group (numeric); None once any match in the group lacks them.
    xgs: dict[RoleGroup, dict[str, Decimal | None]] = {}
    stats_at: dt.datetime | None = None
    matches = 0
    for s, kickoff, status in rows:
        if status != "FINISHED" or utc(kickoff) >= utc(now) or s.minutes <= 0:
            continue
        group = role_group_of(cast(Position, s.position_played))
        h = totals.setdefault(
            group,
            {"appearances": 0, "minutes": 0, "shots": 0, "shots_on_target": 0, "goals": 0, "assists": 0},
        )
        h["appearances"] += 1
        h["minutes"] += s.minutes
        h["shots"] += s.shots
        h["shots_on_target"] += s.shots_on_target
        h["goals"] += s.goals
        h["assists"] += s.assists
        x = extras.setdefault(group, {"passes": 0, "tackles": 0, "crosses": 0, "key_passes": 0})
        for name in x:
            value = cast(int | None, getattr(s, name))
            current = x[name]
            x[name] = None if value is None or current is None else current + value
        xs = xgs.setdefault(group, {"xg": Decimal(0), "npxg": Decimal(0)})
        for name in xs:
            amount = cast(Decimal | None, getattr(s, name))
            so_far = xs[name]
            xs[name] = None if amount is None or so_far is None else so_far + amount
        matches += 1
        if stats_at is None or s.recorded_at > stats_at:
            stats_at = s.recorded_at
    history = {
        g: RoleHistory(
            appearances=t["appearances"],
            minutes=Decimal(t["minutes"]),
            shots=t["shots"],
            shots_on_target=t["shots_on_target"],
            goals=t["goals"],
            assists=t["assists"],
            passes=extras[g]["passes"],
            tackles=extras[g]["tackles"],
            crosses=extras[g]["crosses"],
            key_passes=extras[g]["key_passes"],
            xg=xgs[g]["xg"],
            npxg=xgs[g]["npxg"],
        )
        for g, t in totals.items()
    }
    return history, stats_at, matches


def _snapshots_up_to(session: Session, selection_id: str, now: dt.datetime) -> list[m.OddsSnapshot]:
    return list(
        session.scalars(
            select(m.OddsSnapshot)
            .where(m.OddsSnapshot.market_selection_id == selection_id, m.OddsSnapshot.captured_at <= utc(now))
            .order_by(m.OddsSnapshot.captured_at, m.OddsSnapshot.created_at, m.OddsSnapshot.id)
        )
    )


def _market_movement(snaps: list[m.OddsSnapshot], now: dt.datetime) -> Decimal:
    """Largest relative move of a price in the last hour, compared with the latest price."""
    if not snaps:
        return Decimal(0)
    latest = snaps[-1]
    biggest = Decimal(0)
    for s in snaps:
        if utc(now) - utc(s.captured_at) > dt.timedelta(hours=1):
            continue
        change = abs((dec(latest.odds) - dec(s.odds)) / dec(s.odds))
        biggest = max(biggest, change)
    return biggest


def _ensure_model_version(session: Session) -> str:
    row = session.scalars(select(m.ModelVersion).where(m.ModelVersion.version == DEMO_MODEL_VERSION)).first()
    if row is not None:
        return row.id
    mv = m.ModelVersion(
        id=new_id(),
        version=DEMO_MODEL_VERSION,
        description=(
            "Transparent Poisson baseline from the strategy skills with illustrative priors. "
            "Not validated; DEMO only."
        ),
        status="EXPERIMENTAL",
    )
    session.add(mv)
    session.flush()
    return mv.id


@dataclass(frozen=True)
class _Priced:
    info: SelectionInfo
    quote: OddsQuote
    snapshot_id: str
    snaps: list[m.OddsSnapshot]


def _priced_selections(session: Session, infos: list[SelectionInfo], now: dt.datetime) -> list[_Priced]:
    out: list[_Priced] = []
    for info in infos:
        snaps = _snapshots_up_to(session, info.selection_id, now)
        if not snaps:
            continue
        latest = snaps[-1]
        out.append(_Priced(info, snapshot_to_quote(latest, info.bookmaker), latest.id, snaps))
    return out


def _complete_market(session: Session, best: _Priced, now: dt.datetime) -> CompleteMarketOdds | None:
    """Odds for every selection of the market at one bookmaker, if all are priced and open."""
    sels = list(
        session.scalars(
            select(m.MarketSelection)
            .where(m.MarketSelection.market_id == best.info.market_id)
            .order_by(m.MarketSelection.selection)
        )
    )
    if len(sels) < 2:
        return None
    odds: list[str] = []
    index = -1
    for i, s in enumerate(sels):
        snaps = _snapshots_up_to(session, s.id, now)
        if not snaps or snaps[-1].market_status != "OPEN":
            return None
        odds.append(decimal_odds(snaps[-1].odds))
        if s.id == best.info.selection_id:
            index = i
    return CompleteMarketOdds(odds=odds, selection_index=index) if index >= 0 else None


@dataclass(frozen=True)
class _Contribution:
    """One skill's estimate for one bet."""

    skill: StrategySkill
    result: StrategySignalResult
    estimate: MarketEstimate


_BetKey = tuple[str, str | None, str]


@dataclass(frozen=True)
class _PrimaryRun:
    """The run and prediction ids of the estimate kept for one bet, and how to record its outcome."""

    recorder: _RunRecorder
    skill: StrategySkill
    estimate: MarketEstimate
    run_id: str
    prediction_id: str
    #: Shared with the candidate: margin removal and blend notes added later are recorded too.
    features: list[StrategyFeature]

    def record(self, outcome: str, reasons: list[str]) -> None:
        self.recorder.record_estimate(
            self.skill, self.estimate, self.run_id, self.prediction_id, outcome, reasons, self.features
        )


@dataclass
class _Candidate:
    run: _PrimaryRun
    best: _Priced
    comparable: list[OddsQuote]
    opp: OpportunityRecommend
    factors: list[ConfidenceFactor]
    #: Every skill that estimated this bet, most specific first. The first one's estimate is used.
    contributions: list[_Contribution]
    #: Model, market and blended probability; ``blend.probability`` is the one EV, value gates and
    #: stake use, and it is stored as the recommendation's ``estimated_probability``.
    blend: BlendOutcome


def _bet_key(e: MarketEstimate) -> _BetKey:
    """One bet: market, normalised line ("0.50" equals "0.5") and selection."""
    line = None if e.line is None else dec_to_string(dec(e.line))
    return (e.market, line, e.selection)


#: Reason recorded when a more specific skill also estimates the same bet for the same player.
SAME_BET_REASON = (
    "Another strategy with a more specific reason estimates this exact bet. Only its estimate is "
    "checked against the price, so the same bet is never suggested twice. If it becomes a pick, "
    "this strategy's evidence is shown with it."
)
#: Reason recorded when a skill finds a signal but has no probability to check against the price.
SIGNAL_WITHOUT_ESTIMATE_REASON = (
    "The strategy found a signal but could not estimate a fair chance, so there is nothing to "
    "compare with the price and no pick is made."
)


def _dump(items: list[Any]) -> list[dict[str, Any]]:
    return [i.model_dump(by_alias=True, mode="json") for i in items]


def _merge_features(contributions: list[_Contribution]) -> list[StrategyFeature]:
    """Features of every skill on the bet, each key counted once (the most specific skill's value wins)."""
    seen: set[str] = set()
    merged: list[StrategyFeature] = []
    for c in contributions:
        for feat in c.result.features:
            if feat.key not in seen:
                seen.add(feat.key)
                merged.append(feat)
    return merged


#: Feature key that records the margin removal method behind a fair probability.
DEVIG_METHOD_FEATURE = "market.devig_method"


def _note_devig_method(features: list[StrategyFeature], method: DevigMethod) -> None:
    """Add the margin removal method to the run's features (once; a skill may already name it)."""
    if not any(f.key == DEVIG_METHOD_FEATURE for f in features):
        features.append(StrategyFeature(key=DEVIG_METHOD_FEATURE, value=method))


#: Feature keys that record the Benter-style blend of model and market (docs/STRATEGY_SKILLS.md).
BLEND_FEATURES = (
    "blend.kind",
    "blend.version",
    "blend.model_probability",
    "blend.market_probability",
    "blend.probability",
)


def _note_blend(features: list[StrategyFeature], blend: BlendOutcome) -> None:
    """Record how the decision probability was made, with the run's features (once)."""
    values = (
        blend.kind,
        blend.version,
        blend.model_probability,
        blend.market_probability,
        blend.probability,
    )
    have = {f.key for f in features}
    for key, value in zip(BLEND_FEATURES, values, strict=True):
        if key not in have and value is not None:
            features.append(StrategyFeature(key=key, value=value))


def _market_probability(complete: CompleteMarketOdds | None, method: DevigMethod) -> str | None:
    """Fair probability of our selection, worked out exactly as ``evaluate_opportunity`` does."""
    if complete is None or len(complete.odds) < 2 or not 0 <= complete.selection_index < len(complete.odds):
        return None
    return fair_probabilities(complete.odds, method)[complete.selection_index]


def _sensitivity(features: list[StrategyFeature]) -> Decimal:
    for feat in features:
        if feat.key == "model.assumption_sensitivity":
            return Decimal(str(feat.value))
    return Decimal("0.3")


def skill_label(skill: StrategySkill) -> str:
    """How evidence names the skill that produced it, for example "Penalty responsibility v1.0.0"."""
    return f"{skill.name} v{skill.version}"


def merged_evidence(contributions: list[_Contribution]) -> list[Evidence]:
    """Evidence of every skill on the bet, most specific first, each item labelled with its skill and
    version. The same item from two skills is shown once, under the first skill."""
    seen: set[tuple[str, str, str, str]] = set()
    out: list[Evidence] = []
    done: set[str] = set()
    for c in contributions:
        if c.skill.key in done:
            continue
        done.add(c.skill.key)
        for e in c.result.evidence:
            key = (e.kind, e.text, e.source, e.observed_at_utc)
            if key in seen:
                continue
            seen.add(key)
            out.append(e.model_copy(update={"text": f"{skill_label(c.skill)}: {e.text}"}))
    return out


@dataclass
class EngineOptions:
    user_id: str
    now: dt.datetime
    fixture_ids: list[str]
    data_source: str = "DEMO"
    #: (fixture, player) pairs to leave out, for example players this person already decided on.
    skip_players: frozenset[tuple[str, str]] = frozenset()
    #: False: write the recommendations without a notification.
    notify: bool = True


@dataclass
class _TeamData:
    """Team-level input fields, built once per team and fixture."""

    lineup: TeamLineup | None
    formation: FormationObservation | None
    formation_history: list[FormationRecord]
    availability: list[PlayerAvailability]
    set_pieces: si.SetPieceData
    #: How weak this team is per zone, read by the other team's players.
    zone_weakness: list[ZoneWeakness]
    #: This team's keeper in goal and usual starter, read by the other team's players.
    goalkeepers: list[GoalkeeperProfile]


def _team_data(
    session: Session,
    *,
    fixture_id: str,
    competition_id: str,
    team_id: str,
    lineup: _LineupContext | None,
    now: dt.datetime,
    data_source: str,
) -> _TeamData:
    return _TeamData(
        lineup=si.team_lineup(lineup.row, lineup.players) if lineup else None,
        formation=si.formation_observation(lineup.row) if lineup else None,
        formation_history=si.formation_history(session, team_id, now),
        availability=si.availability(session, fixture_id, team_id, now),
        set_pieces=si.set_piece_data(session, team_id, now, data_source),
        zone_weakness=si.zone_weakness(session, team_id, competition_id, now, data_source),
        goalkeepers=si.goalkeepers(session, team_id, lineup.players, now, data_source) if lineup else [],
    )


@dataclass(frozen=True)
class _Fixture:
    """One SCHEDULED fixture with its lineups and the team-level inputs, loaded once."""

    id: str
    info: FixtureInfo
    team_by_id: dict[str, m.Team]
    starters: list[tuple[m.LineupPlayer, _LineupContext]]
    people: dict[str, PlayerInfo]
    team_data: dict[str, _TeamData]
    referee: RefereeProfile | None

    def opponent_of(self, team_id: str) -> str:
        return self.info.away_team_id if team_id == self.info.home_team_id else self.info.home_team_id


def _load_fixture(
    session: Session, fixture_id: str, info: FixtureInfo, now: dt.datetime, data_source: str
) -> _Fixture:
    fixture_row = session.get(m.Fixture, fixture_id)
    assert fixture_row is not None
    team_rows = session.scalars(
        select(m.Team).where(m.Team.id.in_([info.home_team_id, info.away_team_id]))
    ).all()
    lineups = _lineups_for(session, fixture_id, now)
    starters = [(lp, lu) for lu in lineups for lp in lu.players if lp.is_starter]
    people = player_infos(session, [lp.player_id for lp, _ in starters])
    lineup_by_team = {lu.team_id: lu for lu in lineups}
    team_data = {
        team_id: _team_data(
            session,
            fixture_id=fixture_id,
            competition_id=fixture_row.competition_id,
            team_id=team_id,
            lineup=lineup_by_team.get(team_id),
            now=now,
            data_source=data_source,
        )
        for team_id in ((info.home_team_id, info.away_team_id) if starters else ())
    }
    referee = si.referee_profile(session, fixture_row, now, data_source) if starters else None
    return _Fixture(
        id=fixture_id,
        info=info,
        team_by_id={t.id: t for t in team_rows},
        starters=starters,
        people=people,
        team_data=team_data,
        referee=referee,
    )


@dataclass(frozen=True)
class _Player:
    """One starter of one fixture: what the skills read and what pricing needs besides."""

    lp: m.LineupPlayer
    lineup: _LineupContext
    summary: PlayerSummary
    match_role: MatchRole
    #: Plays a different position from his usual one (only then are abstains recorded).
    role_changed: bool
    stats_at: dt.datetime | None
    matches: int
    expected_minutes: ExpectedMinutes
    inp: StrategyInput


def _strategy_input(
    session: Session,
    fixture: _Fixture,
    lp: m.LineupPlayer,
    lineup: _LineupContext,
    player: PlayerSummary,
    settings: Settings,
    now: dt.datetime,
    data_source: str,
) -> _Player:
    """Build the skills' input for one starter (leakage-safe: only data known by ``now``)."""
    match_role = MatchRole.model_validate(
        {
            "position": lp.position,
            "roleDescription": lp.role_description,
            "certainty": lp.certainty,
            "source": lineup.source,
            "observedAtUtc": iso(lineup.published_at),
        }
    )
    history, stats_at, matches = player_history(session, player.id, now)
    own = fixture.team_by_id.get(lineup.team_id)
    opp_id = fixture.opponent_of(lineup.team_id)
    opponent = fixture.team_by_id.get(opp_id)
    mine, theirs = fixture.team_data[lineup.team_id], fixture.team_data[opp_id]
    minutes_history = si.minutes_history(session, player.id, lineup.team_id, now)
    minutes = expected_minutes(lp.expected_minutes, lp.minutes_certainty, minutes_history, iso(now))
    inp = StrategyInput(
        fixture=fixture.info.summary,
        player=player,
        match_role=match_role,
        lineup_status=as_literal(LINEUP_STATUSES, lineup.status),
        history=history,
        expected_minutes=minutes,
        team=TeamContext(
            name=own.name if own else player.team,
            attack_index=own.attack_index if own and own.attack_index else None,
            formation=mine.formation,
            formation_history=mine.formation_history,
            lineup=mine.lineup,
            availability=mine.availability,
            set_piece_takers=mine.set_pieces.takers,
            set_piece_volume=mine.set_pieces.volume,
        ),
        opponent=OpponentContext(
            name=opponent.name if opponent else "Opponent",
            defence_weakness_index=(
                opponent.defence_weakness_index if opponent and opponent.defence_weakness_index else None
            ),
            zone_weakness=theirs.zone_weakness,
            lineup=theirs.lineup,
            goalkeepers=theirs.goalkeepers,
        ),
        timestamps=StrategyTimestamps(
            lineup_at_utc=iso(lineup.published_at),
            stats_at_utc=iso(stats_at) if stats_at else None,
        ),
        now=iso(now),
        role_instructions=si.role_instructions(session, fixture.id, player.id, now),
        minutes_history=minutes_history,
        zone_usage=si.zone_usage(session, player.id, lineup.team_id, now, data_source),
        odds_snapshots=si.odds_snapshots(session, fixture.id, player.id, now),
        devig_method=settings.picks.devig_method,
        referee=fixture.referee,
    )
    return _Player(
        lp=lp,
        lineup=lineup,
        summary=player,
        match_role=match_role,
        role_changed=lp.position != player.usual_position,
        stats_at=stats_at,
        matches=matches,
        expected_minutes=minutes,
        inp=inp,
    )


@dataclass(frozen=True)
class _RunRecorder:
    """Writes strategy runs (and model predictions) for one player in one fixture."""

    session: Session
    user_id: str
    now: dt.datetime
    data_source: str
    model_version_id: str
    fixture_id: str
    player_id: str

    def _run_fields(self, skill: StrategySkill) -> dict[str, Any]:
        return {
            "user_id": self.user_id,
            "strategy_key": skill.key,
            "strategy_version": skill.version,
            "fixture_id": self.fixture_id,
            "player_id": self.player_id,
            "ran_at": self.now,
            "data_source": self.data_source,
        }

    def record_abstain(
        self, skill: StrategySkill, outcome: str, reasons: list[str], features: list[StrategyFeature]
    ) -> None:
        """A run without an estimate (ABSTAIN, or a signal with no probability)."""
        self.session.add(
            m.StrategyRun(
                id=new_id(),
                **self._run_fields(skill),
                outcome=outcome,
                market_type=None,
                line=None,
                selection=None,
                reasons=reasons,
                features=_dump(features),
            )
        )

    def record_estimate(
        self,
        skill: StrategySkill,
        estimate: MarketEstimate,
        run_id: str,
        prediction_id: str,
        outcome: str,
        reasons: list[str],
        features: list[StrategyFeature],
    ) -> None:
        """A run for one estimated bet and its immutable model prediction."""
        self.session.add(
            m.StrategyRun(
                id=run_id,
                **self._run_fields(skill),
                outcome=outcome,
                market_type=estimate.market,
                line=_decimal_or_none(estimate.line),
                selection=estimate.selection,
                reasons=reasons,
                features=_dump(features),
            )
        )
        self.session.flush()
        self.session.add(
            m.ModelPrediction(
                id=prediction_id,
                model_version_id=self.model_version_id,
                strategy_run_id=run_id,
                fixture_id=self.fixture_id,
                player_id=self.player_id,
                market_type=estimate.market,
                line=_decimal_or_none(estimate.line),
                selection=estimate.selection,
                probability=Decimal(estimate.probability),
                predicted_at=self.now,
                data_source=self.data_source,
            )
        )


def _enabled_skills(settings: Settings) -> list[StrategySkill]:
    skills: list[StrategySkill] = []
    for key, on in settings.picks.strategies.items():
        skill = get_strategy_skill(key) if on else None
        # In-play skills need a live feed and fresh in-play prices. This engine decides before
        # kickoff and prices with any OPEN quote, so it never runs them (see IN_PLAY_SKILL_KEYS).
        if skill is not None and not is_in_play_skill(key):
            skills.append(skill)
    return skills


def _run_skills(
    skills: list[StrategySkill], player: _Player, recorder: _RunRecorder, summary: EngineSummary
) -> dict[_BetKey, list[_Contribution]]:
    """1. Every skill runs on its own. Estimates are grouped per bet."""
    by_bet: dict[_BetKey, list[_Contribution]] = {}
    for skill in skills:
        result = skill.evaluate(player.inp)
        if isinstance(result, StrategyAbstain):
            # Only record abstains for players whose role changed; the rest is noise.
            if player.role_changed:
                recorder.record_abstain(skill, "ABSTAIN", list(result.reasons), [])
                summary.abstained += 1
            continue
        assert isinstance(result, StrategySignalResult)
        if not result.estimates:
            # A signal without an estimate never becomes a pick, but it stays auditable.
            recorder.record_abstain(
                skill,
                "INSUFFICIENT_DATA",
                [*(g.headline for g in result.signals), SIGNAL_WITHOUT_ESTIMATE_REASON],
                list(result.features),
            )
            summary.insufficient += 1
            continue
        for estimate in result.estimates:
            by_bet.setdefault(_bet_key(estimate), []).append(_Contribution(skill, result, estimate))
    return by_bet


def _price_candidate(
    session: Session,
    contributions: list[_Contribution],
    player: _Player,
    recorder: _RunRecorder,
    settings: Settings,
    now: dt.datetime,
    summary: EngineSummary,
) -> _Candidate | None:
    """2. One estimate per bet: the most specific skill's (docs/STRATEGY_SKILLS.md, "Combining
    skills"). The others are recorded as NO_BET; their evidence and features join the kept one.
    The kept estimate is then priced, scored for confidence, blended and gated. None unless it
    passes every gate (its run is recorded with the reason)."""
    contributions.sort(key=lambda c: (specificity_rank(c.skill.key), c.skill.key))
    primary = contributions[0]
    for other in contributions[1:]:
        recorder.record_estimate(
            other.skill,
            other.estimate,
            new_id(),
            new_id(),
            "NO_BET",
            [SAME_BET_REASON],
            list(other.result.features),
        )
        summary.no_bet += 1
    features = _merge_features(contributions)
    estimate = primary.estimate
    summary.evaluations += 1
    run = _PrimaryRun(recorder, primary.skill, estimate, new_id(), new_id(), features)

    infos = equivalent_selections(
        session,
        fixture_id=recorder.fixture_id,
        player_id=recorder.player_id,
        market_type=estimate.market,
        line=estimate.line,
        selection=estimate.selection,
    )
    priced = _priced_selections(session, infos, now)
    # Only an allowed bookmaker can be the pick's price (core/risk.py rule). The others still
    # count as comparable quotes below.
    allowed = settings.picks.bookmakers
    best: _Priced | None = None
    for p in priced:
        if p.quote.market_status != "OPEN" or (allowed and p.quote.bookmaker not in allowed):
            continue
        if best is None or dec(p.quote.odds) > dec(best.quote.odds):
            best = p
    if best is None:
        run.record(
            "NO_PRICE",
            [
                "None of the bookmakers you chose offers this bet right now."
                if allowed
                else "No bookmaker offers this bet right now, so there is nothing to compare with."
            ],
        )
        summary.no_price += 1
        return None
    comparable = [p.quote for p in priced if p is not best]
    conf_inputs = ConfidenceInputs(
        lineup_status=as_literal(LINEUP_STATUSES, player.lineup.status),
        role_certainty=as_literal(CERTAINTIES, player.lp.certainty),
        odds_available=True,
        odds_age_minutes=_minutes(now, parse_iso(best.quote.captured_at_utc)),
        lineup_age_minutes=_minutes(now, player.lineup.published_at),
        stats_age_minutes=_minutes(now, player.stats_at) if player.stats_at else None,
        stats_completeness=Decimal(1 if player.matches > 0 else 0),
        minutes_certainty=player.expected_minutes.certainty,
        sample_size=player.matches,
        model_brier=None,
        baseline_brier=None,
        market_movement=_market_movement(best.snaps, now),
        model_spread=None,
        sensitivity=_sensitivity(features),
    )
    confidence = compute_confidence(conf_inputs)
    complete_market = _complete_market(session, best, now)
    if complete_market is not None:
        # The fair probability below uses the user's margin removal method; record it
        # with the run so the evidence says how it was worked out.
        _note_devig_method(features, settings.picks.devig_method)
    # Benter-style blend (research report, "The Benter method"): for skills built on our
    # own model, the probability checked against the price is our model combined with
    # the fair market probability. Skills that read the prices are not blended again.
    blend = blend_estimate(
        estimate.probability,
        _market_probability(complete_market, settings.picks.devig_method),
        market_derived=is_market_derived_skill(primary.skill.key),
        params=DEFAULT_BLEND,
    )
    _note_blend(features, blend)
    opp = evaluate_opportunity(
        OpportunityInput(
            estimate=OpportunityEstimate(
                market=estimate.market,
                line=estimate.line,
                selection=estimate.selection,
                probability=blend.probability,
            ),
            quote=best.quote,
            comparable_quotes=comparable,
            complete_market_odds=complete_market,
            confidence=confidence,
            settings=settings,
            # The primary skill's EV floor applies (model skills need more cushion).
            strategy_key=primary.skill.key,
        )
    )
    if opp.kind == "NO_BET":
        run.record("NO_BET", list(opp.reasons))
        summary.no_bet += 1
        return None
    if opp.kind == "INSUFFICIENT_DATA" or isinstance(confidence, ConfidenceInsufficient):
        run.record("INSUFFICIENT_DATA", list(opp.reasons))
        summary.insufficient += 1
        return None
    assert isinstance(opp, OpportunityRecommend) and isinstance(confidence, ConfidenceOk)
    return _Candidate(
        run=run,
        best=best,
        comparable=comparable,
        opp=opp,
        factors=confidence.factors,
        contributions=list(contributions),
        blend=blend,
    )


def _finalise_player(
    session: Session,
    candidates: list[_Candidate],
    *,
    fixture: _Fixture,
    player: _Player,
    opts: EngineOptions,
    settings: Settings,
    wallet_state: WalletState | None,
    now: dt.datetime,
    summary: EngineSummary,
) -> None:
    """3. Correlated bets on the same player, across all skills: keep the strongest few, record
    the rest as NO_BET. Each kept one is staked and written as a recommendation."""
    finalists = sorted(candidates, key=lambda c: dec(c.opp.expected_value), reverse=True)
    for i, c in enumerate(finalists):
        if i >= MAX_RECS_PER_PLAYER:
            c.run.record(
                "NO_BET",
                [
                    "We already suggest a closely related bet on this player. "
                    "Taking both would double the same risk."
                ],
            )
            summary.no_bet += 1
            continue
        stake = _stake_for(settings, wallet_state, c)
        if dec(stake.stake.amount) <= 0:
            # Rounding, a cap or an empty wallet left no stake: a pick with nothing to bet
            # could only fail at ACCEPT BET, so it ends here as NO_BET with the plain reason.
            c.run.record("NO_BET", [stake.explanation])
            summary.no_bet += 1
            continue
        c.run.record("RECOMMENDED", list(c.opp.reasons))
        _write_recommendation(
            session,
            opts=opts,
            settings=settings,
            stake=stake,
            now=now,
            fixture=fixture.info.summary,
            player_id=player.summary.id,
            player_name=player.summary.name,
            match_role=player.match_role,
            lineup=player.lineup,
            stats_at=player.stats_at,
            c=c,
        )
        summary.recommended += 1


def run_engine(session: Session, opts: EngineOptions) -> EngineSummary:
    user_id, now = opts.user_id, utc(opts.now)
    settings: Settings = get_settings(session, user_id)
    model_version_id = _ensure_model_version(session)
    summary = EngineSummary()
    skills = _enabled_skills(settings)
    fx = fixture_infos(session, opts.fixture_ids)
    wallet = paper_wallet(session, user_id)
    wallet_state = latest_wallet_state(session, wallet.id) if wallet else None

    for fixture_id in opts.fixture_ids:
        info = fx.get(fixture_id)
        if info is None or info.summary.status != "SCHEDULED":
            continue
        # The same rule as core/risk.py (ACCEPT BET): by name, and an empty list allows all.
        if settings.picks.competitions and info.summary.competition not in settings.picks.competitions:
            continue
        summary.fixtures += 1
        fixture = _load_fixture(session, fixture_id, info, now, opts.data_source)
        for lp, lineup in fixture.starters:
            person = fixture.people.get(lp.player_id)
            if person is None or (fixture_id, lp.player_id) in opts.skip_players:
                continue
            player = _strategy_input(
                session, fixture, lp, lineup, person.summary, settings, now, opts.data_source
            )
            recorder = _RunRecorder(
                session, user_id, now, opts.data_source, model_version_id, fixture_id, player.summary.id
            )
            by_bet = _run_skills(skills, player, recorder, summary)
            candidates = [
                c
                for contributions in by_bet.values()
                if (c := _price_candidate(session, contributions, player, recorder, settings, now, summary))
                is not None
            ]
            _finalise_player(
                session,
                candidates,
                fixture=fixture,
                player=player,
                opts=opts,
                settings=settings,
                wallet_state=wallet_state,
                now=now,
                summary=summary,
            )
    return summary


def _stake_for(settings: Settings, wallet_state: WalletState | None, c: _Candidate) -> StakeResult:
    """Size the stake for one candidate from the practice wallet, if there is a usable one."""
    cur = settings.money.currency
    wallet = wallet_state if wallet_state is not None and wallet_state.currency == cur else None
    # No usable practice wallet: the bankroll is unknown. compute_stake then falls back to the fixed
    # amount (with a plain reason) instead of sizing a share or Kelly from an invented bankroll.
    bankroll = Money(amount=wallet.balance, currency=cur) if wallet else None
    available = Money(amount=wallet.available, currency=cur) if wallet else None
    return compute_stake(
        StakeInput(
            settings=settings,
            bankroll=bankroll,
            available=available,
            # The same probability the value check used (blended when a fair market exists).
            probability=c.blend.probability,
            odds=c.best.quote.odds,
        )
    )


def _write_recommendation(
    session: Session,
    *,
    opts: EngineOptions,
    settings: Settings,
    stake: StakeResult,
    now: dt.datetime,
    fixture: FixtureSummary,
    player_id: str,
    player_name: str,
    match_role: MatchRole,
    lineup: _LineupContext,
    stats_at: dt.datetime | None,
    c: _Candidate,
) -> None:
    primary = c.contributions[0]
    signals_headline = " ".join(s.headline for s in primary.result.signals)
    strategies: list[dict[str, str]] = []
    for contribution in c.contributions:
        ref = {"key": contribution.skill.key, "version": contribution.skill.version}
        if ref not in strategies:
            strategies.append(ref)
    ret = potential_return(stake.stake, c.best.quote.odds)
    kickoff = parse_iso(fixture.kickoff_utc)
    expires = min(kickoff, now + dt.timedelta(minutes=settings.picks.max_recommendation_age_minutes))
    rec_id = new_id()
    session.add(
        m.Recommendation(
            id=rec_id,
            user_id=opts.user_id,
            status="AWAITING_USER",
            mode=settings.money.mode,
            data_source=opts.data_source,
            fixture_id=fixture.id,
            player_id=player_id,
            market_selection_id=c.best.info.selection_id,
            odds_snapshot_id=c.best.snapshot_id,
            model_prediction_id=c.run.prediction_id,
            strategy_run_id=c.run.run_id,
            model_version=DEMO_MODEL_VERSION,
            match_role=match_role.model_dump(by_alias=True, mode="json"),
            tactical_headline=signals_headline,
            comparable_prices=_dump(c.comparable),
            # The decision probability. ACCEPT BET re-checks value and stake with this exact number.
            estimated_probability=Decimal(c.blend.probability),
            model_probability=Decimal(c.blend.model_probability),
            market_probability=_decimal_or_none(c.blend.market_probability),
            blended_probability=_decimal_or_none(c.blend.blended_probability),
            blend_version=c.blend.version,
            implied_probability=Decimal(c.opp.implied_probability),
            margin_adjusted_probability=_decimal_or_none(c.opp.margin_adjusted_probability),
            devig_method=(
                settings.picks.devig_method if c.opp.margin_adjusted_probability is not None else None
            ),
            expected_value=Decimal(c.opp.expected_value),
            confidence=c.opp.confidence,
            confidence_factors=_dump(c.factors),
            proposed_stake=Decimal(stake.stake.amount),
            stake_explanation=stake.summary,
            stake_capped_by=stake.capped_by,
            potential_return=Decimal(ret.amount),
            currency=stake.stake.currency,
            reasons=[*c.opp.reasons, c.blend.note, stake.explanation],
            risks=list(c.opp.risks),
            strategies=strategies,
            lineup_at=lineup.published_at,
            stats_at=stats_at,
            odds_checked_at=parse_iso(c.best.quote.captured_at_utc),
            created_at=now,
            expires_at=expires,
            updated_at=now,
        )
    )
    session.flush()
    q = c.best.quote
    implied_pct = _round_pct(c.opp.implied_probability)
    est_pct = _round_pct(c.blend.probability)
    evidence: list[Evidence] = [
        *merged_evidence(c.contributions),
        Evidence.model_validate(
            {
                "kind": "MARKET",
                "text": (
                    f'{q.bookmaker} offers {q.odds} for "{c.best.info.market.label}". '
                    f"That price needs about {implied_pct} in 100; we estimate {est_pct} in 100."
                    + (" DEMO price, not a real offer." if q.data_source == "DEMO" else "")
                ),
                "source": q.bookmaker,
                "observedAtUtc": q.captured_at_utc,
            }
        ),
    ]
    for position, e in enumerate(evidence):
        session.add(
            m.RecommendationEvidence(
                id=new_id(),
                recommendation_id=rec_id,
                position=position,
                kind=e.kind,
                text=e.text,
                source=e.source,
                observed_at=parse_iso(e.observed_at_utc),
            )
        )
    if (
        opts.notify
        and settings.alerts.triggers.new_recommendation
        and c.opp.confidence >= settings.alerts.min_confidence_to_notify
    ):
        notify(
            session,
            user_id=opts.user_id,
            kind="NEW_RECOMMENDATION",
            title=f"New pick: {player_name}",
            body=(
                f"{c.best.info.market.label} at {q.odds}, {q.bookmaker}. "
                f"Confidence {c.opp.confidence}/100." + (" DEMO data." if opts.data_source == "DEMO" else "")
            ),
            link=f"/picks/{rec_id}",
            at=now,
        )


def _round_pct(probability: str) -> int:
    """Whole percent of a probability, with halves rounded up (0.125 is 13)."""
    return round_half_up_int(dec(probability) * 100)
