"""Strategy skill: substitution-tactical-change, v1.0.0 (in play).

Plain idea: during a match a player comes on as a substitute, or is moved to a
different part of the pitch. His job changes, so his chance to shoot or score
for the rest of the match changes too. Bookmakers update in-play prices fast,
so this only makes sense with a very fast live feed and very fresh prices.

There is no live feed today. Without ``inp.live`` this skill always abstains,
which is the correct answer.

Model (same shrinkage method as position mismatch, scaled by remaining minutes)::

    rate90    = w * playerRate90InNewRoleGroup + (1 - w) * positionalPrior[newPosition]
    w         = roleGroupMinutes / (roleGroupMinutes + PRIOR_STRENGTH_MINUTES)
    remaining = max(0, 90 - matchMinute)
    lambda    = rate90 * remaining / 90 * contextMultiplier
    P(X >= k) from a Poisson distribution with mean lambda.

Goals: lambda_goals = lambda_shots * conversion, where conversion blends the
player's own goals per shot with the prior of the new position.

The estimates count only what happens from now on. The live feed does not
carry the player's shot count in this match, so shot markets are only priced
for a substitute who has just come on (his count is zero), never after a
position change. The priors are illustrative starting values, NOT fitted on
licensed data yet. A role change alone is never enough for a bet: the value
check compares these estimates with the price.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from types import MappingProxyType
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, max_dec, min_dec, to_places
from ..schemas import Evidence, MarketType, Position
from ..timeutil import minutes_between, parse_ms
from .poisson import over_line_threshold, poisson_at_least
from .positions import POSITION_NAMES, position_group_of, role_group_of
from .types import (
    MODEL_DERIVED_EV_FLOOR,
    LiveEvent,
    LiveMatchState,
    MarketEstimate,
    OddsSnapshot,
    RoleHistory,
    StrategyAbstain,
    StrategyFeature,
    StrategyInput,
    StrategySignal,
    StrategySignalResult,
    StrategySkill,
    input_observation_times,
)

SUBSTITUTION_TACTICAL_CHANGE_KEY = "substitution-tactical-change"
SUBSTITUTION_TACTICAL_CHANGE_VERSION = "1.0.0"


class _Thresholds(NamedTuple):
    #: Latency hard gate: the feed delay must be UNDER this many seconds (equal or more abstains).
    max_feed_delay_seconds: Decimal
    #: The live match state must have been observed at most this many seconds before now.
    max_live_state_age_seconds: int
    #: Delivery delay of the triggering event (observed minus occurred) must be under this.
    max_event_delivery_seconds: int
    #: The signal is short lived: the change must have happened at most this long ago.
    max_event_age_seconds: int
    #: An in-play price older than this is stale.
    max_live_odds_age_seconds: int
    #: Statistics older than this are stale.
    max_stats_age_days: int
    #: Total career minutes in the history (all roles) needed to trust anything.
    min_history_minutes: int
    #: Below this many remaining minutes we abstain.
    min_remaining_minutes: int
    #: Regulation length used for remaining minutes.
    regulation_minutes: int
    #: Minutes in the new role group at which player history and prior get equal weight.
    prior_strength_minutes: int
    #: Shots at which the player's own conversion and the prior get equal weight.
    conversion_prior_strength_shots: int
    #: Limits for the team and opponent context multiplier.
    context_min: Decimal
    context_max: Decimal


STC_THRESHOLDS = _Thresholds(
    max_feed_delay_seconds=Decimal(10),
    max_live_state_age_seconds=10,
    max_event_delivery_seconds=10,
    max_event_age_seconds=120,
    max_live_odds_age_seconds=10,
    max_stats_age_days=14,
    min_history_minutes=450,
    min_remaining_minutes=10,
    regulation_minutes=90,
    prior_strength_minutes=900,
    conversion_prior_strength_shots=30,
    context_min=Decimal("0.6"),
    context_max=Decimal("1.6"),
)


class _Prior(NamedTuple):
    shots: Decimal
    shots_on_target: Decimal
    conversion: Decimal


def _prior(shots: str, sot: str, conversion: str) -> _Prior:
    return _Prior(Decimal(shots), Decimal(sot), Decimal(conversion))


#: Per-90 positional priors for every outfield position (illustrative, to be re-fitted).
#: Attacking rows match the defender-to-attacker priors.
OUTFIELD_ROLE_PRIORS: MappingProxyType[Position, _Prior] = MappingProxyType(
    {
        "CB": _prior("0.55", "0.18", "0.09"),
        "LB": _prior("0.45", "0.14", "0.05"),
        "RB": _prior("0.45", "0.14", "0.05"),
        "LWB": _prior("0.6", "0.2", "0.06"),
        "RWB": _prior("0.6", "0.2", "0.06"),
        "DM": _prior("0.7", "0.22", "0.06"),
        "CM": _prior("1.0", "0.33", "0.08"),
        "LM": _prior("1.2", "0.4", "0.08"),
        "RM": _prior("1.2", "0.4", "0.08"),
        "AM": _prior("1.7", "0.6", "0.09"),
        "LW": _prior("1.9", "0.65", "0.1"),
        "RW": _prior("1.9", "0.65", "0.1"),
        "SS": _prior("2.1", "0.75", "0.12"),
        "CF": _prior("2.5", "0.9", "0.13"),
        "ST": _prior("2.6", "0.95", "0.13"),
    }
)

_MARKET_ORDER: tuple[MarketType, ...] = ("PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER")
_SHOT_MARKETS: frozenset[MarketType] = frozenset({"PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET"})

_NO_LIVE = (
    "There is no live match data. This skill only works during a match with a fast live feed, "
    "and none is connected."
)
_LEAKAGE = "Some data is dated after the decision time. We never use information from the future."

TriggerKind = Literal["SUBSTITUTION", "POSITION_CHANGE"]


class _Trigger(NamedTuple):
    kind: TriggerKind
    event: LiveEvent
    previous_position: Position
    new_position: Position


class _Rates(NamedTuple):
    shots: Decimal
    shots_on_target: Decimal
    conversion: Decimal


class _PriceKey(NamedTuple):
    market: MarketType
    line: str | None
    selection: Literal["OVER", "YES"]


def _seconds_between(from_iso: str, to_iso: str) -> Decimal | None:
    minutes = minutes_between(from_iso, to_iso)
    return None if minutes is None else minutes * 60


def _iso_plus_seconds(iso: str, seconds: int) -> str:
    ms = parse_ms(iso)
    base = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=ms or 0)
    return (base + timedelta(seconds=seconds)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sorted_events(live: LiveMatchState) -> list[LiveEvent]:
    return sorted(live.events, key=lambda e: (e.match_minute, parse_ms(e.occurred_at_utc) or 0))


def find_trigger(inp: StrategyInput) -> _Trigger | None:
    """Latest substitution (coming on) or position change for this player that changes his role group.

    Returns None when the live feed reports no such event. A move within the same role group
    (for example CB to LB) is not a trigger.
    """
    if inp.live is None:
        return None
    pid = inp.player.id
    # Where he is on the pitch now: the pre-match role until the feed says otherwise.
    current: Position = inp.match_role.position
    trigger: _Trigger | None = None
    for e in _sorted_events(inp.live):
        if e.kind == "SUBSTITUTION" and e.player_in_id == pid and e.new_position is not None:
            # He was not on the pitch: compare the new role with his usual one.
            kind: TriggerKind = "SUBSTITUTION"
            previous = inp.player.usual_position
        elif e.kind == "POSITION_CHANGE" and e.player_id == pid and e.new_position is not None:
            kind = "POSITION_CHANGE"
            previous = current
        else:
            continue
        new = e.new_position
        trigger = (
            _Trigger(kind, e, previous, new)
            if role_group_of(new) != role_group_of(previous) and new != "GK" and previous != "GK"
            else None
        )
        current = new
    return trigger


def substitution_tactical_change_triggers(inp: StrategyInput) -> bool:
    """True when the live feed reports a role-changing substitution or position change for the player."""
    return find_trigger(inp) is not None


def _empty_history() -> RoleHistory:
    return RoleHistory(appearances=0, minutes=Decimal(0), shots=0, shots_on_target=0, goals=0, assists=0)


def _sum_history(inp: StrategyInput) -> RoleHistory:
    histories = list(inp.history.values())
    return RoleHistory(
        appearances=sum(h.appearances for h in histories),
        minutes=sum((h.minutes for h in histories), Decimal(0)),
        shots=sum(h.shots for h in histories),
        shots_on_target=sum(h.shots_on_target for h in histories),
        goals=sum(h.goals for h in histories),
        assists=sum(h.assists for h in histories),
    )


def _remaining_minutes(live: LiveMatchState) -> Decimal:
    t = STC_THRESHOLDS
    return max_dec(Decimal(0), Decimal(t.regulation_minutes - live.match_minute))


def _allowed_markets(trigger: _Trigger) -> tuple[MarketType, ...]:
    # After a position change we do not know how many shots he already had in this match.
    if trigger.kind == "POSITION_CHANGE":
        return ("ANYTIME_GOALSCORER",)
    return _MARKET_ORDER


def _price_key(s: OddsSnapshot) -> _PriceKey | None:
    if s.market in _SHOT_MARKETS and s.selection == "OVER" and s.line is not None:
        return _PriceKey(s.market, s.line, "OVER")
    if s.market == "ANYTIME_GOALSCORER" and s.selection == "YES" and s.line is None:
        return _PriceKey(s.market, None, "YES")
    return None


class _Prices(NamedTuple):
    keys: list[_PriceKey]
    bookmakers: list[str]
    latest_at: str | None
    reason: str | None


def _newer_or_safer(candidate: OddsSnapshot, current: OddsSnapshot) -> bool:
    """True when ``candidate`` should replace ``current`` as the latest snapshot of a slot.

    The later capture time wins. On the same capture time a non-OPEN status wins (the safe
    choice), and after that the higher odds, so the result never depends on
    the order of the snapshots.
    """
    c_ms = parse_ms(candidate.captured_at_utc) or 0
    p_ms = parse_ms(current.captured_at_utc) or 0
    if c_ms != p_ms:
        return c_ms > p_ms
    c_open = candidate.market_status == "OPEN"
    p_open = current.market_status == "OPEN"
    if c_open != p_open:
        return not c_open
    return (candidate.market_status, dec(candidate.odds)) > (current.market_status, dec(current.odds))


def _in_play_prices(inp: StrategyInput, allowed: tuple[MarketType, ...]) -> _Prices:
    """Fresh, open in-play prices this skill can estimate, or the reason there are none."""
    t = STC_THRESHOLDS
    latest: dict[tuple[str, _PriceKey], OddsSnapshot] = {}
    for s in inp.odds_snapshots:
        key = _price_key(s)
        if not s.in_play or key is None or key.market not in allowed:
            continue
        slot = (s.bookmaker, key)
        prev = latest.get(slot)
        if prev is None or _newer_or_safer(s, prev):
            latest[slot] = s
    if not latest:
        return _Prices(
            [], [], None, "No bookmaker offers in-play prices for this player's shots or goal markets."
        )
    fresh = {}
    for slot, s in latest.items():
        age = _seconds_between(s.captured_at_utc, inp.now)
        if age is not None and 0 <= age <= t.max_live_odds_age_seconds:
            fresh[slot] = s
    if not fresh:
        return _Prices(
            [],
            [],
            None,
            f"The in-play prices are too old (older than {t.max_live_odds_age_seconds} seconds).",
        )
    open_ = {slot: s for slot, s in fresh.items() if s.market_status == "OPEN"}
    if not open_:
        return _Prices([], [], None, "The in-play markets for this player are suspended or closed.")
    keys = sorted(
        {k for _, k in open_},
        key=lambda k: (_MARKET_ORDER.index(k.market), dec(k.line) if k.line is not None else Decimal(0)),
    )
    bookmakers = sorted({b for b, _ in open_})
    latest_at = max(open_.values(), key=lambda s: parse_ms(s.captured_at_utc) or 0).captured_at_utc
    return _Prices(keys, bookmakers, latest_at, None)


def _abstain_reasons(
    inp: StrategyInput, live: LiveMatchState, trigger: _Trigger, total: RoleHistory
) -> list[str]:
    t = STC_THRESHOLDS
    reasons: list[str] = []
    e = trigger.event
    if live.feed_delay_seconds >= t.max_feed_delay_seconds:
        reasons.append(
            f"The live feed is too slow ({dec_to_string(live.feed_delay_seconds)} seconds behind; "
            f"it must be under {dec_to_string(t.max_feed_delay_seconds)})."
        )
    state_age = _seconds_between(live.observed_at_utc, inp.now)
    if state_age is None or state_age > t.max_live_state_age_seconds:
        reasons.append(f"The live match data is too old (older than {t.max_live_state_age_seconds} seconds).")
    delivery = _seconds_between(e.occurred_at_utc, e.observed_at_utc)
    if delivery is None or delivery < 0 or delivery >= t.max_event_delivery_seconds:
        reasons.append(
            f"The live feed reported the change too late (it must arrive within "
            f"{t.max_event_delivery_seconds} seconds)."
        )
    event_age = _seconds_between(e.occurred_at_utc, inp.now)
    if event_age is None or event_age > t.max_event_age_seconds:
        reasons.append(
            f"The change happened too long ago (more than {t.max_event_age_seconds} seconds). "
            "In-play prices have probably caught up."
        )
    ordered = _sorted_events(live)
    later = ordered[ordered.index(e) + 1 :]
    pid = inp.player.id
    if any(x.kind == "SUBSTITUTION" and x.player_out_id == pid for x in later):
        reasons.append("He has been taken off again.")
    if any(x.kind == "RED_CARD" for x in live.events):
        reasons.append("There has been a red card in this match. Our model does not adjust for it.")
    if any(x.kind == "GOAL" and x.player_id == pid for x in live.events):
        reasons.append(
            "He has already scored in this match, so goal and shot markets are partly settled "
            "and we do not know his shot count."
        )
    remaining = _remaining_minutes(live)
    if remaining < t.min_remaining_minutes:
        reasons.append(f"Fewer than {t.min_remaining_minutes} minutes of normal time are left.")
    if not inp.timestamps.stats_at_utc:
        reasons.append("We have no player statistics with a known date.")
    else:
        stats_age = minutes_between(inp.timestamps.stats_at_utc, inp.now)
        if stats_age is None or stats_age > t.max_stats_age_days * 24 * 60:
            reasons.append(f"The player statistics are too old (older than {t.max_stats_age_days} days).")
    if total.minutes < t.min_history_minutes:
        reasons.append(
            f"Not enough past playing time to judge him ({dec_to_string(total.minutes)} minutes, "
            f"we need {t.min_history_minutes})."
        )
    return reasons


def _blended_rates(
    inp: StrategyInput, position: Position, total: RoleHistory, scale: Decimal = Decimal(1)
) -> tuple[_Rates, Decimal]:
    t = STC_THRESHOLDS
    prior = OUTFIELD_ROLE_PRIORS[position]
    hist = inp.history.get(role_group_of(position)) or _empty_history()
    m = hist.minutes
    weight = m / (m + t.prior_strength_minutes)

    def per90(count: int) -> Decimal:
        return dec(count) / m * 90 if m > 0 else Decimal(0)

    def blend(own: Decimal, prior_rate: Decimal) -> Decimal:
        return weight * own + (1 - weight) * prior_rate * scale

    shots = blend(per90(hist.shots), prior.shots)
    shots_on_target = min_dec(blend(per90(hist.shots_on_target), prior.shots_on_target), shots)
    s = dec(total.shots)
    cw = s / (s + t.conversion_prior_strength_shots)
    own_conversion = dec(total.goals) / s if s > 0 else Decimal(0)
    conversion = cw * own_conversion + (1 - cw) * prior.conversion * scale
    return _Rates(shots, shots_on_target, conversion), weight


def _context_multiplier(inp: StrategyInput) -> Decimal:
    t = STC_THRESHOLDS
    attack = inp.team.attack_index if inp.team.attack_index is not None else Decimal(1)
    weakness = (
        inp.opponent.defence_weakness_index if inp.opponent.defence_weakness_index is not None else Decimal(1)
    )
    return max_dec(t.context_min, min_dec(t.context_max, attack * weakness))


def _change_sentence(inp: StrategyInput, trigger: _Trigger) -> str:
    name = inp.player.name
    minute = trigger.event.match_minute
    new = POSITION_NAMES[trigger.new_position]
    if trigger.kind == "SUBSTITUTION":
        return (
            f"{name} came on as a substitute in minute {minute} and plays as {new} ({trigger.new_position})."
        )
    old = POSITION_NAMES[trigger.previous_position]
    return f"{name} moved from {old} to {new} ({trigger.new_position}) in minute {minute}."


def _build_evidence(
    inp: StrategyInput,
    live: LiveMatchState,
    trigger: _Trigger,
    total: RoleHistory,
    rates: _Rates,
    remaining: Decimal,
    prices: _Prices,
) -> list[Evidence]:
    p = inp.player
    e = trigger.event
    stats_at = inp.timestamps.stats_at_utc or inp.now
    group_hist = inp.history.get(role_group_of(trigger.new_position)) or _empty_history()
    skill_source = f"{SUBSTITUTION_TACTICAL_CHANGE_KEY} v{SUBSTITUTION_TACTICAL_CHANGE_VERSION}"
    new = POSITION_NAMES[trigger.new_position]
    previous = POSITION_NAMES[trigger.previous_position]
    evidence = [
        Evidence(
            kind="FACT",
            text=f"The live feed reports: {_change_sentence(inp, trigger)}",
            source=e.source,
            observed_at_utc=e.observed_at_utc,
        ),
        Evidence(
            kind="FACT",
            text=(
                f"Match minute {live.match_minute}. The live feed is "
                f"{dec_to_string(live.feed_delay_seconds)} seconds behind the pitch."
            ),
            source=live.source,
            observed_at_utc=live.observed_at_utc,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"{p.name} usually plays as a {POSITION_NAMES[p.usual_position]}. "
                f"{dec_to_string(group_hist.minutes)} of his {dec_to_string(total.minutes)} recorded "
                f"minutes were in roles like {new}."
            ),
            source="player history",
            observed_at_utc=stats_at,
        ),
        Evidence(
            kind="INFERENCE",
            text=(
                f"Playing as {new} instead of {previous} changes how often he is likely to shoot. "
                "This is our reading of the tactics, not a confirmed fact."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        ),
        Evidence(
            kind="STATISTIC",
            text=(
                f"Our estimate for the new role: about {dec_to_string(to_places(rates.shots, 2))} shots "
                f"per 90 minutes, over the {dec_to_string(remaining)} minutes of normal time left."
            ),
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]
    if prices.latest_at is not None:
        evidence.append(
            Evidence(
                kind="MARKET",
                text=(
                    f"Open in-play prices were found at {len(prices.bookmakers)} bookmaker(s) "
                    f"for {len(prices.keys)} of this player's markets."
                ),
                source="in-play odds",
                observed_at_utc=prices.latest_at,
            )
        )
    return evidence


def _probability(
    key: _PriceKey, lambda_shots: Decimal, lambda_sot: Decimal, lambda_goals: Decimal
) -> Decimal:
    if key.market == "PLAYER_SHOTS":
        return poisson_at_least(lambda_shots, over_line_threshold(key.line or "0"))
    if key.market == "PLAYER_SHOTS_ON_TARGET":
        return poisson_at_least(lambda_sot, over_line_threshold(key.line or "0"))
    return poisson_at_least(lambda_goals, 1)


@core_context
def evaluate_substitution_tactical_change(inp: StrategyInput) -> StrategyAbstain | StrategySignalResult:
    live = inp.live
    if live is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=[_NO_LIVE])
    now_ms = parse_ms(inp.now)
    if now_ms is None:
        return StrategyAbstain(kind="ABSTAIN", reasons=["The decision time is not a valid timestamp."])
    if any((parse_ms(s) or 0) > now_ms for s in input_observation_times(inp)):
        return StrategyAbstain(kind="ABSTAIN", reasons=[_LEAKAGE])
    trigger = find_trigger(inp)
    if trigger is None:
        return StrategyAbstain(
            kind="ABSTAIN",
            reasons=[
                "The live feed reports no substitution or position change that moves this player "
                "into a different kind of role."
            ],
        )
    total = _sum_history(inp)
    reasons = _abstain_reasons(inp, live, trigger, total)
    prices = _in_play_prices(inp, _allowed_markets(trigger))
    if prices.reason is not None:
        reasons.append(prices.reason)
    if reasons:
        return StrategyAbstain(kind="ABSTAIN", reasons=reasons)

    pos = trigger.new_position
    rates, weight = _blended_rates(inp, pos, total)
    ctx = _context_multiplier(inp)
    remaining = _remaining_minutes(live)
    exposure = remaining / 90 * ctx
    lambda_shots = rates.shots * exposure
    lambda_sot = rates.shots_on_target * exposure
    lambda_goals = lambda_shots * rates.conversion

    estimates = [
        MarketEstimate(
            market=k.market,
            line=k.line,
            selection=k.selection,
            probability=fmt4(_probability(k, lambda_shots, lambda_sot, lambda_goals)),
        )
        for k in prices.keys
    ]

    # Sensitivity: nudge remaining minutes by 15% and priors by 20% both ways, see how P(goal) moves.
    base = poisson_at_least(lambda_goals, 1)
    low_rates = _blended_rates(inp, pos, total, Decimal("0.8"))[0]
    high_rates = _blended_rates(inp, pos, total, Decimal("1.2"))[0]
    low_minutes = remaining * Decimal("0.85")
    high_minutes = min_dec(Decimal(STC_THRESHOLDS.regulation_minutes), remaining * Decimal("1.15"))
    low = poisson_at_least(low_rates.shots * low_minutes / 90 * ctx * low_rates.conversion, 1)
    high = poisson_at_least(high_rates.shots * high_minutes / 90 * ctx * high_rates.conversion, 1)
    sensitivity = (high - low) / (base * 2) if base > 0 else Decimal(1)

    e = trigger.event
    event_age = _seconds_between(e.occurred_at_utc, inp.now) or Decimal(0)
    group_hist = inp.history.get(role_group_of(pos)) or _empty_history()
    features = [
        StrategyFeature(key="live.role_change", value=True),
        StrategyFeature(key="live.event_kind", value=trigger.kind),
        StrategyFeature(key="live.previous_position", value=trigger.previous_position),
        StrategyFeature(key="live.new_position", value=pos),
        StrategyFeature(key="live.match_minute", value=live.match_minute),
        StrategyFeature(key="live.minutes_remaining", value=remaining),
        StrategyFeature(key="live.feed_delay_seconds", value=live.feed_delay_seconds),
        StrategyFeature(key="live.event_age_seconds", value=fmt4(event_age)),
        StrategyFeature(
            key="live.expires_at_utc",
            value=_iso_plus_seconds(e.occurred_at_utc, STC_THRESHOLDS.max_event_age_seconds),
        ),
        StrategyFeature(key="role.usual_group", value=position_group_of(inp.player.usual_position)),
        StrategyFeature(key="history.total_minutes", value=total.minutes),
        StrategyFeature(key="history.total_appearances", value=total.appearances),
        StrategyFeature(key="live.history.role_group_minutes", value=group_hist.minutes),
        StrategyFeature(key="live.model.history_weight", value=fmt4(weight)),
        StrategyFeature(key="live.model.shots_per90", value=fmt4(rates.shots)),
        StrategyFeature(key="live.model.shots_on_target_per90", value=fmt4(rates.shots_on_target)),
        StrategyFeature(key="live.model.conversion", value=fmt4(rates.conversion)),
        StrategyFeature(key="context.multiplier", value=fmt4(ctx)),
        StrategyFeature(key="live.model.lambda_shots", value=fmt4(lambda_shots)),
        StrategyFeature(key="live.model.lambda_goals", value=fmt4(lambda_goals)),
        # Unprefixed on purpose: the engine and the backtest read this exact key for confidence.
        StrategyFeature(key="model.assumption_sensitivity", value=fmt4(sensitivity)),
    ]

    return StrategySignalResult(
        kind="SIGNAL",
        signals=[
            StrategySignal(key=SUBSTITUTION_TACTICAL_CHANGE_KEY, headline=_change_sentence(inp, trigger))
        ],
        evidence=_build_evidence(inp, live, trigger, total, rates, remaining, prices),
        features=features,
        estimates=estimates,
    )


SUBSTITUTION_TACTICAL_CHANGE = StrategySkill(
    key=SUBSTITUTION_TACTICAL_CHANGE_KEY,
    version=SUBSTITUTION_TACTICAL_CHANGE_VERSION,
    name="Substitution or tactical change",
    description=(
        "In play: detects a substitution or position change reported by the live feed that moves "
        "the player into a different role group, and estimates shots, shots on target and goal "
        "probabilities for the remaining minutes with a Poisson baseline that blends the player's "
        "history in the new role group with positional priors. Hard latency gates on the feed, "
        "the event and the in-play prices."
    ),
    plain_description=(
        "During a match, a substitution or tactic switch changes a player's job. "
        "Needs fast live data, so it stays quiet until a live feed is connected."
    ),
    relevant_markets=("PLAYER_SHOTS", "PLAYER_SHOTS_ON_TARGET", "ANYTIME_GOALSCORER"),
    evaluate=evaluate_substitution_tactical_change,
    min_expected_value_floor=MODEL_DERIVED_EV_FLOOR,
)
