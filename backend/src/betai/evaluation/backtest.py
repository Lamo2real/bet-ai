"""Backtest engine: replay history in time order through the real production logic.

For every fixture, at ``kickoff - decision_lead``, the engine

1. opens a :class:`PointInTimeView` (nothing newer than the decision time is readable);
2. builds a ``StrategyInput`` for each starter and runs the real strategy skills;
3. scores confidence with ``compute_confidence`` and decides with ``evaluate_opportunity``;
4. lets a simulated user (the user's own Settings: stake method, limits, minimum
   confidence, minimum expected value) accept or reject each recommendation;
5. settles from the recorded results (void, push, half win and half loss respected).

Nothing is dropped: NO_BET estimates, rejected recommendations, voids and losers all stay
in the dataset. Every decision becomes an immutable ``DecisionRecord`` with strategy and
model version, feature version, an inputs hash and the decision timestamp.

No parameter is fitted here (the skills use fixed priors), so the train/validation/test
split protects future fitting and gives the report a clean, later test period.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

from betai.core.confidence import ConfidenceInputs, compute_confidence
from betai.core.decimals import CTX, core_context, dec, fmt_money
from betai.core.metrics import closing_line_value
from betai.core.opportunity import (
    CompleteMarketOdds,
    OpportunityEstimate,
    OpportunityInput,
    OpportunityRecommend,
    evaluate_opportunity,
)
from betai.core.schemas import (
    FixtureSummary,
    MarketStatus,
    MatchRole,
    Money,
    OddsQuote,
    PlayerSummary,
    Settings,
)
from betai.core.settings import default_settings
from betai.core.stake import StakeInput, compute_stake
from betai.core.strategies import (
    IMPLEMENTED_SKILLS,
    StrategyAbstain,
    StrategyInput,
    is_in_play_skill,
)
from betai.core.strategies.positions import role_group_of
from betai.core.strategies.types import (
    ExpectedMinutes,
    MarketEstimate,
    OpponentContext,
    RoleGroup,
    RoleHistory,
    StrategyFeature,
    StrategySkill,
    StrategyTimestamps,
    TeamContext,
)

from .baselines import BaseRateTracker, market_baseline
from .dataset import DecisionRecord, EvaluationDataset, OutcomeKind, SettledDecision, UserAction
from .leakage import assert_clean, run_all
from .pit import HistoryStore, LeakageError, PointInTimeView
from .records import (
    FixtureRecord,
    LineupEntry,
    LineupRecord,
    OddsRecord,
    StatRecord,
    iso,
)
from .settlement import payout_for, settle_selection
from .splits import SplitPlan, make_time_splits

_OPPOSITE = {"OVER": "UNDER", "UNDER": "OVER", "YES": "NO", "NO": "YES"}
MODEL_FAMILY = "poisson-blend"


@dataclass(frozen=True)
class BacktestConfig:
    settings: Settings = field(default_factory=default_settings)
    bankroll: str = "1000.00"
    #: The decision is taken this long before kickoff.
    decision_lead: dt.timedelta = dt.timedelta(minutes=30)
    #: A bet is treated as settled this long after kickoff (bankroll and exposure timing).
    settle_delay: dt.timedelta = dt.timedelta(hours=3)
    #: Look-back window for the odds movement input of the confidence score.
    movement_window: dt.timedelta = dt.timedelta(hours=2)
    train_fraction: str = "0.6"
    validation_fraction: str = "0.2"
    purge_gap: dt.timedelta = dt.timedelta(days=7)
    #: Restrict to these skill keys (default: every IMPLEMENTED skill the user switched on).
    strategies: tuple[str, ...] | None = None
    #: At most one bet per player per match (simulates a user avoiding doubled-up exposure).
    one_bet_per_player: bool = True
    #: Use team indices that carry no timestamp (database). Off by default: not point in time.
    allow_undated_team_indices: bool = False
    #: Optional hook: return a reason to make the simulated user reject a recommendation.
    user_rejects: Callable[[DecisionRecord], str | None] | None = None
    #: Validated model Brier score fed to the confidence score (None = not validated yet).
    model_brier: str | None = None
    baseline_brier: str | None = None
    #: Fail the run (raise LeakageError) when any leakage check trips.
    fail_on_leakage: bool = True


@dataclass(frozen=True)
class BacktestResult:
    dataset: EvaluationDataset
    plan: SplitPlan
    config: BacktestConfig


_NUMERIC = re.compile(r"^-?\d+(\.\d+)?$")


def _canon(value: Any) -> Any:
    """Sort keys and write numeric strings canonically (2.10 and 2.1000 hash the same)."""
    if isinstance(value, dict):
        return {k: _canon(v) for k, v in sorted(value.items())}
    if isinstance(value, list):
        return [_canon(v) for v in value]
    if isinstance(value, str) and _NUMERIC.match(value):
        return format(Decimal(value).normalize(), "f")
    return value


def canonical_hash(*payloads: str) -> str:
    """sha256 of canonical JSON of JSON strings, for inputs hashes. Independent of key order
    and of decimal storage precision, so the same inputs hash the same in memory and from the database."""
    canon = [json.dumps(_canon(json.loads(p)), separators=(",", ":")) for p in payloads]
    return hashlib.sha256("|".join(canon).encode()).hexdigest()


def _plain(d: Decimal) -> str:
    return format(d, "f")


# ---------------------------------------------------------------------------
# Building the skill input from point-in-time data
# ---------------------------------------------------------------------------


def build_history(rows: list[StatRecord]) -> dict[RoleGroup, RoleHistory]:
    acc: dict[RoleGroup, list[int]] = defaultdict(lambda: [0, 0, 0, 0, 0, 0])
    extra: dict[RoleGroup, list[list[int | None]]] = defaultdict(lambda: [[], []])
    for r in rows:
        if r.minutes <= 0:
            continue
        g = role_group_of(r.position_played)
        a = acc[g]
        a[0] += 1
        a[1] += r.minutes
        a[2] += r.shots
        a[3] += r.shots_on_target
        a[4] += r.goals
        a[5] += r.assists
        extra[g][0].append(r.passes)
        extra[g][1].append(r.tackles)
    return {
        g: RoleHistory(
            appearances=a[0],
            minutes=Decimal(a[1]),
            shots=a[2],
            shots_on_target=a[3],
            goals=a[4],
            assists=a[5],
            # Passes and tackles only when every match has them (None = not supplied).
            passes=_total(extra[g][0]),
            tackles=_total(extra[g][1]),
        )
        for g, a in acc.items()
    }


def _total(values: list[int | None]) -> int | None:
    if not values or any(v is None for v in values):
        return None
    return sum(v for v in values if v is not None)


def build_strategy_input(
    view: PointInTimeView,
    fixture: FixtureRecord,
    lineup: LineupRecord,
    entry: LineupEntry,
    history_rows: list[StatRecord],
) -> StrategyInput | None:
    player = view.player(entry.player_id)
    if player is None:
        return None
    opponent_name = fixture.away_team if lineup.team == fixture.home_team else fixture.home_team
    team = view.team_context(lineup.team)
    opp = view.team_context(opponent_name)
    last_stats = max((r.recorded_at for r in history_rows), default=None)
    return StrategyInput(
        fixture=FixtureSummary(
            id=fixture.id,
            competition=fixture.competition,
            home_team=fixture.home_team,
            away_team=fixture.away_team,
            kickoff_utc=iso(fixture.kickoff_at),
            status="SCHEDULED",
        ),
        player=PlayerSummary(
            id=player.id, name=player.name, team=player.team, usual_position=player.usual_position
        ),
        match_role=MatchRole(
            position=entry.position,
            role_description=entry.role_description,
            certainty=entry.certainty,
            source=lineup.source,
            observed_at_utc=iso(lineup.published_at),
        ),
        lineup_status=lineup.status,
        history=build_history(history_rows),
        expected_minutes=ExpectedMinutes(
            minutes=Decimal(entry.expected_minutes or 0), certainty=entry.minutes_certainty or Decimal(0)
        ),
        team=TeamContext(name=lineup.team, attack_index=team.attack_index if team else None),
        opponent=OpponentContext(
            name=opponent_name, defence_weakness_index=opp.defence_weakness_index if opp else None
        ),
        timestamps=StrategyTimestamps(
            lineup_at_utc=iso(lineup.published_at),
            stats_at_utc=iso(last_stats) if last_stats else None,
        ),
        now=iso(view.decision_time),
    )


def _minutes(a: dt.datetime, b: dt.datetime) -> Decimal:
    return Decimal(int((b - a).total_seconds())) / 60


def latest_per_bookmaker(
    rows: list[OddsRecord], key: tuple[str, Decimal | None, str]
) -> dict[str, OddsRecord]:
    out: dict[str, OddsRecord] = {}
    for r in rows:  # rows are oldest first
        if r.key() == key:
            out[r.bookmaker] = r
    return out


@core_context
def odds_movement(
    rows: list[OddsRecord], quote: OddsRecord, now: dt.datetime, window: dt.timedelta
) -> Decimal:
    """Largest relative move of this bookmaker's price inside the window before ``now``."""
    series = [
        r.odds
        for r in rows
        if r.bookmaker == quote.bookmaker and r.key() == quote.key() and now - window <= r.captured_at <= now
    ]
    if len(series) < 2:
        return Decimal(0)
    lo, hi = min(series), max(series)
    return CTX.divide(hi - lo, lo)


# ---------------------------------------------------------------------------
# The engine
# ---------------------------------------------------------------------------


@dataclass
class _Ledger:
    """Bankroll, open exposure and daily counters for the simulated user."""

    bankroll: Decimal
    open_bets: list[tuple[dt.datetime, Decimal, Decimal]] = field(
        default_factory=list
    )  # settle_at, stake, profit
    bets_per_day: dict[dt.date, int] = field(default_factory=lambda: defaultdict(int))
    loss_per_day: dict[dt.date, Decimal] = field(default_factory=lambda: defaultdict(Decimal))
    #: Stakes accepted for the fixture being processed (not yet in ``open_bets``).
    reserved: Decimal = Decimal(0)

    def advance(self, now: dt.datetime) -> None:
        still: list[tuple[dt.datetime, Decimal, Decimal]] = []
        for settle_at, stake, profit in sorted(self.open_bets):
            if settle_at <= now:
                self.bankroll += profit
                if profit < 0:
                    self.loss_per_day[settle_at.date()] += -profit
            else:
                still.append((settle_at, stake, profit))
        self.open_bets = still

    def exposure(self) -> Decimal:
        return sum((s for _, s, _ in self.open_bets), Decimal(0)) + self.reserved


def run_backtest(store: HistoryStore, config: BacktestConfig | None = None) -> BacktestResult:
    cfg = config or BacktestConfig()
    settings = cfg.settings
    if settings.money.mode != "PAPER":
        raise ValueError("Backtests only run in PAPER mode. LIVE mode is disabled.")
    currency = settings.money.currency
    skills = _select_skills(cfg)
    fixtures = sorted(store.fixtures(), key=lambda f: (f.kickoff_at, f.id))
    plan = make_time_splits(
        fixtures,
        train_fraction=cfg.train_fraction,
        validation_fraction=cfg.validation_fraction,
        purge_gap=cfg.purge_gap,
    )
    ledger = _Ledger(bankroll=dec(cfg.bankroll, "bankroll"))
    tracker = BaseRateTracker()
    tracker_cursor: dt.datetime | None = None
    decisions: list[SettledDecision] = []
    abstentions: dict[str, int] = defaultdict(int)
    n_abstained = 0
    feature_keys: set[str] = set()

    for fx in fixtures:
        decided_at = fx.kickoff_at - cfg.decision_lead
        view = PointInTimeView(store, decided_at, allow_undated_team_indices=cfg.allow_undated_team_indices)
        ledger.advance(decided_at)
        new_stats = view.league_stats_between(tracker_cursor)
        tracker.update(new_stats)
        if new_stats:
            tracker_cursor = new_stats[-1].recorded_at
        fixture_pending: list[_Pending] = []
        for team in (fx.home_team, fx.away_team):
            lineup = view.lineup(fx.id, team)
            if lineup is None:
                continue
            for entry in lineup.entries:
                if not entry.is_starter:
                    continue
                history = view.stats_history(entry.player_id, exclude_fixture=fx.id)
                inp = build_strategy_input(view, fx, lineup, entry, history)
                if inp is None:
                    continue
                for skill in skills:
                    result = skill.evaluate(inp)
                    if isinstance(result, StrategyAbstain):
                        n_abstained += 1
                        for reason in result.reasons:
                            abstentions[reason] += 1
                        continue
                    feats = tuple(f.key for f in result.features)
                    feature_keys.update(feats)
                    fixture_pending.extend(
                        _evaluate_estimates(
                            view,
                            fx,
                            inp,
                            entry,
                            skill,
                            result.estimates,
                            result.features,
                            history,
                            tracker,
                            plan,
                            cfg,
                            feats,
                        )
                    )
        decisions.extend(_decide_and_settle(store, fx, decided_at, fixture_pending, ledger, cfg, currency))

    findings = run_all(decisions, plan, feature_keys)
    if findings and cfg.fail_on_leakage:
        assert_clean(findings)
    dataset = EvaluationDataset(
        decisions=tuple(decisions),
        data_source=store.data_source,
        mode="BACKTEST",
        currency=currency,
        n_fixtures=len(fixtures),
        abstentions=dict(sorted(abstentions.items())),
        n_abstained=n_abstained,
        meta={
            "strategies": ", ".join(f"{s.key}@{s.version}" for s in skills),
            "bankroll": cfg.bankroll,
            "decision_lead_minutes": str(int(cfg.decision_lead.total_seconds() // 60)),
            "leakage_findings": str(len(findings)),
        },
    )
    return BacktestResult(dataset=dataset, plan=plan, config=cfg)


def _select_skills(cfg: BacktestConfig) -> list[StrategySkill]:
    chosen: list[StrategySkill] = []
    for key, skill in IMPLEMENTED_SKILLS.items():
        # The backtest decides before kickoff with no live feed, so in-play skills would only
        # abstain and inflate the abstention statistics.
        if is_in_play_skill(key):
            continue
        wanted = (
            key in cfg.strategies
            if cfg.strategies is not None
            else cfg.settings.picks.strategies.get(key, False)
        )
        if wanted:
            chosen.append(skill)
    return chosen


@dataclass
class _Pending:
    record: DecisionRecord
    quote: OddsRecord | None
    probability: Decimal | None
    odds: Decimal | None


def _evaluate_estimates(
    view: PointInTimeView,
    fx: FixtureRecord,
    inp: StrategyInput,
    entry: LineupEntry,
    skill: StrategySkill,
    estimates: Sequence[MarketEstimate],
    features: Sequence[StrategyFeature],
    history: list[StatRecord],
    tracker: BaseRateTracker,
    plan: SplitPlan,
    cfg: BacktestConfig,
    feature_keys: tuple[str, ...],
) -> list[_Pending]:
    settings = cfg.settings
    odds_rows = view.odds(fx.id, entry.player_id)
    sensitivity = Decimal(1)
    for f in features:
        if f.key == "model.assumption_sensitivity":
            sensitivity = dec(str(f.value))
    feature_version = "f-" + hashlib.sha256(",".join(sorted(feature_keys)).encode()).hexdigest()[:8]
    input_json = inp.model_dump_json(by_alias=True)
    out: list[_Pending] = []
    for est in estimates:
        line = dec(est.line) if est.line is not None else None
        key = (est.market, line, est.selection)
        quotes = latest_per_bookmaker(odds_rows, key)
        if settings.picks.bookmakers:
            quotes = {b: q for b, q in quotes.items() if b in settings.picks.bookmakers}
        open_quotes = [q for q in quotes.values() if q.market_status == "OPEN"]
        pool = open_quotes or list(quotes.values())
        best = max(pool, key=lambda q: (q.odds, q.captured_at)) if pool else None
        base_rate = tracker.probability(est.market, line, est.selection, entry.position)
        common = {
            "fixture_id": fx.id,
            "player_id": entry.player_id,
            "competition": fx.competition,
            "split": plan.split_of(fx.id),
            "strategy_key": skill.key,
            "strategy_version": skill.version,
            "model_version": f"{MODEL_FAMILY}/{skill.key}@{skill.version}",
            "feature_version": feature_version,
            "decided_at": view.decision_time,
            "kickoff_at": fx.kickoff_at,
            "market": est.market,
            "line": line,
            "selection": est.selection,
            "probability": dec(est.probability),
            "base_rate_probability": base_rate,
            "feature_keys": feature_keys,
            "currency": settings.money.currency,
            "data_source": fx.data_source,
        }
        stamps = (
            ("lineup", _parse(inp.timestamps.lineup_at_utc)),
            ("role", _parse(inp.match_role.observed_at_utc)),
        )
        stats_at = _parse(inp.timestamps.stats_at_utc) if inp.timestamps.stats_at_utc else None
        base_stamps = tuple(s for s in (*stamps, ("stats", stats_at)) if s[1] is not None)
        if best is None:
            rid = _record_id(fx.id, entry.player_id, skill, est, None)
            out.append(
                _Pending(
                    _make_record(
                        common,
                        rid,
                        canonical_hash(input_json),
                        "NO_PRICE",
                        None,
                        None,
                        "NONE",
                        None,
                        "NONE",
                        None,
                        ("No price available at decision time.",),
                        base_stamps,
                    ),
                    None,
                    dec(est.probability),
                    None,
                )
            )
            continue
        opposite = quotes_for(odds_rows, key, best.bookmaker)
        mkt_p, mkt_kind = market_baseline(best.odds, opposite.odds if opposite else None)
        oq = OddsQuote(
            bookmaker=best.bookmaker,
            odds=_plain(best.odds),
            captured_at_utc=iso(best.captured_at),
            market_status=_status(best.market_status),
            data_source=best.data_source,
        )
        comparable = [
            OddsQuote(
                bookmaker=q.bookmaker,
                odds=_plain(q.odds),
                captured_at_utc=iso(q.captured_at),
                market_status=_status(q.market_status),
                data_source=q.data_source,
            )
            for q in quotes.values()
            if q.bookmaker != best.bookmaker
        ]
        history_n = sum(1 for r in history if r.minutes > 0)
        stats_age = _minutes(stats_at, view.decision_time) if stats_at else None
        conf_inputs = ConfidenceInputs(
            lineup_status=inp.lineup_status,
            role_certainty=inp.match_role.certainty,
            odds_available=True,
            odds_age_minutes=_minutes(best.captured_at, view.decision_time),
            lineup_age_minutes=_minutes(_parse(inp.timestamps.lineup_at_utc), view.decision_time),
            stats_age_minutes=stats_age,
            stats_completeness=Decimal(1),
            minutes_certainty=inp.expected_minutes.certainty,
            sample_size=history_n,
            model_brier=dec(cfg.model_brier) if cfg.model_brier else None,
            baseline_brier=dec(cfg.baseline_brier) if cfg.baseline_brier else None,
            market_movement=odds_movement(odds_rows, best, view.decision_time, cfg.movement_window),
            model_spread=None,
            sensitivity=sensitivity,
        )
        confidence = compute_confidence(conf_inputs)
        opp_input = OpportunityInput(
            estimate=OpportunityEstimate(
                market=est.market, line=est.line, selection=est.selection, probability=est.probability
            ),
            quote=oq,
            comparable_quotes=comparable,
            complete_market_odds=(
                CompleteMarketOdds(odds=[_plain(best.odds), _plain(opposite.odds)], selection_index=0)
                if opposite
                else None
            ),
            confidence=confidence,
            settings=settings,
        )
        decision = evaluate_opportunity(opp_input)
        kind: OutcomeKind = decision.kind
        ev = dec(decision.expected_value) if isinstance(decision, OpportunityRecommend) else None
        conf_score = None if confidence.insufficient else confidence.score
        rid = _record_id(fx.id, entry.player_id, skill, est, best)
        stamps_q = (*base_stamps, ("quote", best.captured_at))
        rec = _make_record(
            common,
            rid,
            canonical_hash(input_json, oq.model_dump_json(by_alias=True)),
            kind,
            best,
            mkt_p,
            mkt_kind,
            conf_score,
            "NONE",
            None,
            tuple(decision.reasons),
            stamps_q,
            ev=ev,
        )
        out.append(_Pending(rec, best, dec(est.probability), best.odds))
    return out


def _parse(value: str | None) -> dt.datetime:
    if value is None:
        raise ValueError("A required timestamp is missing.")
    from .records import parse_iso

    return parse_iso(value)


def _status(s: str) -> MarketStatus:
    if s == "OPEN":
        return "OPEN"
    return "SUSPENDED" if s == "SUSPENDED" else "CLOSED"


def quotes_for(
    rows: list[OddsRecord], key: tuple[str, Decimal | None, str], bookmaker: str
) -> OddsRecord | None:
    """Latest price of the OPPOSITE selection at the same bookmaker (to build the complete market)."""
    market, line, selection = key
    opp = _OPPOSITE.get(selection)
    if opp is None:
        return None
    found: OddsRecord | None = None
    for r in rows:
        if r.bookmaker == bookmaker and r.key() == (market, line, opp) and r.market_status == "OPEN":
            found = r
    return found


def _record_id(
    fixture_id: str, player_id: str, skill: StrategySkill, est: object, quote: OddsRecord | None
) -> str:
    from betai.core.strategies.types import MarketEstimate

    assert isinstance(est, MarketEstimate)
    raw = "|".join(
        [
            fixture_id,
            player_id,
            skill.key,
            skill.version,
            est.market,
            str(est.line),
            est.selection,
            quote.bookmaker if quote else "-",
        ]
    )
    return "rec-" + hashlib.sha256(raw.encode()).hexdigest()[:20]


def _make_record(
    common: dict[str, object],
    record_id: str,
    inputs_hash: str,
    kind: OutcomeKind,
    quote: OddsRecord | None,
    market_probability: Decimal | None,
    market_kind: Literal["MARGIN_ADJUSTED", "RAW_IMPLIED", "NONE"],
    confidence: int | None,
    user_action: UserAction,
    reject_reason: str | None,
    reasons: tuple[str, ...],
    stamps: tuple[tuple[str, dt.datetime | None], ...],
    *,
    ev: Decimal | None = None,
    stake: Decimal = Decimal(0),
) -> DecisionRecord:
    return DecisionRecord(
        record_id=record_id,
        inputs_hash=inputs_hash,
        outcome_kind=kind,
        bookmaker=quote.bookmaker if quote else None,
        odds=quote.odds if quote else None,
        quote_captured_at=quote.captured_at if quote else None,
        market_probability=market_probability,
        market_probability_kind=market_kind,
        confidence=confidence,
        expected_value=ev,
        input_timestamps=tuple((n, t) for n, t in stamps if t is not None),
        reasons=reasons,
        user_action=user_action,
        reject_reason=reject_reason,
        stake=stake,
        **common,  # type: ignore[arg-type]
    )


def _decide_and_settle(
    store: HistoryStore,
    fx: FixtureRecord,
    decided_at: dt.datetime,
    pending: list[_Pending],
    ledger: _Ledger,
    cfg: BacktestConfig,
    currency: str,
) -> list[SettledDecision]:
    """Simulated user decisions for one fixture, then settlement from the recorded result."""
    settings = cfg.settings
    limits = settings.money.limits
    order = sorted(
        range(len(pending)),
        key=lambda i: (
            0 if pending[i].record.outcome_kind == "RECOMMEND" else 1,
            -(pending[i].record.expected_value or Decimal(0)),
            pending[i].record.record_id,
        ),
    )
    bet_players: set[str] = set()
    final: dict[int, tuple[DecisionRecord, Decimal]] = {}
    day = decided_at.date()
    for i in order:
        p = pending[i]
        rec = p.record
        action: UserAction = "NONE"
        reason: str | None = None
        stake = Decimal(0)
        if rec.outcome_kind == "RECOMMEND":
            reason = _reject_reason(cfg, rec, ledger, limits, settings, bet_players, day)
            if reason is None:
                stake = _stake_for(cfg, ledger, rec, settings, currency)
                if stake <= 0:
                    reason = "STAKE_ZERO_OR_NO_FUNDS"
            if reason is None:
                action = "ACCEPT"
                ledger.reserved += stake
                ledger.bets_per_day[day] += 1
                bet_players.add(rec.player_id)
            else:
                action = "REJECT"
        updated = _replace(rec, action, reason, stake)
        final[i] = (updated, stake)
    ledger.reserved = Decimal(0)
    out: list[SettledDecision] = []
    for i in range(len(pending)):
        rec, stake = final[i]
        out.append(_settle(store, fx, pending[i], rec, stake, ledger, cfg))
    return out


def _reject_reason(
    cfg: BacktestConfig,
    rec: DecisionRecord,
    ledger: _Ledger,
    limits: object,
    settings: Settings,
    bet_players: set[str],
    day: dt.date,
) -> str | None:
    if settings.money.global_stop:
        return "GLOBAL_STOP"
    lim = settings.money.limits
    if cfg.one_bet_per_player and rec.player_id in bet_players:
        return "ALREADY_BET_ON_PLAYER"
    if ledger.bets_per_day[day] >= lim.max_bets_per_day:
        return "DAILY_BET_LIMIT"
    if ledger.loss_per_day[day] >= dec(lim.max_daily_loss):
        return "DAILY_LOSS_LIMIT"
    if cfg.user_rejects is not None:
        return cfg.user_rejects(rec)
    return None


def _stake_for(
    cfg: BacktestConfig, ledger: _Ledger, rec: DecisionRecord, settings: Settings, currency: str
) -> Decimal:
    assert rec.probability is not None and rec.odds is not None
    max_open = dec(settings.money.limits.max_open_exposure)
    free = min(ledger.bankroll - ledger.exposure(), max_open - ledger.exposure())
    free = max(free, Decimal(0))
    result = compute_stake(
        StakeInput(
            settings=settings,
            bankroll=Money(amount=fmt_money(max(ledger.bankroll, Decimal(0))), currency=currency),
            available=Money(amount=fmt_money(free), currency=currency),
            probability=rec.probability,
            odds=rec.odds,
        )
    )
    return dec(result.stake.amount)


def _replace(rec: DecisionRecord, action: UserAction, reason: str | None, stake: Decimal) -> DecisionRecord:
    import dataclasses

    return dataclasses.replace(rec, user_action=action, reject_reason=reason, stake=stake)


def _settle(
    store: HistoryStore,
    fx: FixtureRecord,
    p: _Pending,
    rec: DecisionRecord,
    stake: Decimal,
    ledger: _Ledger,
    cfg: BacktestConfig,
) -> SettledDecision:
    stat = store.result(rec.fixture_id, rec.player_id)
    s = settle_selection(rec.market, rec.line, rec.selection, stat, fx.status)
    payout = Decimal(0)
    profit = Decimal(0)
    if rec.user_action == "ACCEPT" and rec.odds is not None:
        payout = payout_for(stake, rec.odds, s.result)
        profit = payout - stake
        ledger.open_bets.append((fx.kickoff_at + cfg.settle_delay, stake, profit))
    closing, closing_at = None, None
    if p.quote is not None:
        c = store.closing_odds(rec.fixture_id, rec.player_id, p.quote, rec.decided_at)
        if c is not None and c.captured_at > p.quote.captured_at:
            closing, closing_at = c.odds, c.captured_at
    return SettledDecision(
        record=rec,
        result=s.result,
        outcome=s.outcome,
        payout=payout,
        profit=profit,
        closing_odds=closing,
        closing_captured_at=closing_at,
        settle_note=s.reason,
    )


def clv_of(d: SettledDecision) -> Decimal | None:
    """Closing line value of the taken price (core formula), if a comparable closing price exists."""
    if d.record.odds is None or d.closing_odds is None:
        return None
    return Decimal(closing_line_value(d.record.odds, d.closing_odds))


__all__ = [
    "BacktestConfig",
    "BacktestResult",
    "LeakageError",
    "build_strategy_input",
    "canonical_hash",
    "clv_of",
    "run_backtest",
]
