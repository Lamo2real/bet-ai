"""Expected minutes as a small distribution instead of one number.

Plain idea: a player does not play "80 minutes". He plays the full match some weeks and is
taken off around the hour in others, and now and then he does not start at all. The chance of
"at least one shot" is not a straight line in minutes (it flattens out), so putting the average
minutes into the Poisson formula overstates it (Jensen's inequality). We therefore build a few
weighted minute values from his recent matches and average the probability over them::

    P(X >= k) = sum_i w_i * poissonAtLeast(rate90 * m_i / 90, k)

How the components are built (all values come from the player's own recent matches):

* Chance of starting: 1 when the official lineup lists him as a starter (or his role in this
  match comes from the official lineup), 0 when the official lineup puts him on the bench, a fixed
  0.85 for an expected lineup (illustrative, to be re-fitted), and his recent start share when
  there is no lineup at all.
* When he starts: a "full match" component (average minutes of his starts with 85 minutes or more)
  with weight = his share of full matches, and a "taken off" component (average minutes of his
  other starts) with the rest. Needs at least 3 recent starts; with fewer, the start part is one
  point at the expected minutes we were given. The history gives only the shape: both start
  components are scaled by (expected minutes / average of his recent starts), capped at 90, so
  the start part keeps the expected minutes we were given (a provider estimate of 45 for a player
  back from injury is priced on about 45, not on his usual full matches). When the expected
  minutes were themselves derived from his history (the engine does this when the provider gives
  none) the factor is 1 and nothing moves. The cap at 90 can pull the mean slightly below an
  expected value close to 90.
* When he does not start: a "came on" component (average minutes when he came on) and a
  "did not play" case at 0 minutes, weighted by how often each happened. With no bench
  appearances in the history, the whole bench part is "did not play".
* Did not play: player bets are normally void (stake returned) when the player takes no part, so
  that case is not a loss. It is left out of the mixture and the other weights are scaled back up
  to 1 (``did_not_play_share`` keeps its size). Check the bookmaker's settlement rules: where a
  non-starter's bet is lost instead of void, this overstates the chance. Only when he has no
  playing case at all (an unused substitute on the official bench) does the 0 stay.

No minutes history at all: one point at the expected minutes we were given (the old behaviour),
so a player with only a provider estimate is still priced. No minutes history and no lineup:
there is nothing to build the distribution from, ``build_minutes_distribution`` returns None
and the skill abstains.

Pure: no I/O, ``now`` comes from the input. Records kicked off at or after ``now``, or observed
after it, are ignored (leakage safe).
"""

from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal
from typing import Literal, NamedTuple

from ..decimals import core_context, dec, dec_to_string, fmt4, min_dec, to_places
from ..schemas import Evidence
from ..timeutil import epoch_ms
from .poisson import poisson_at_least
from .rates import NINETY_MINUTES, percent
from .types import MatchMinutes, StrategyInput

#: How many recent matches the distribution reads.
MINUTES_RECENT_MATCHES = 10
#: A start with at least this many minutes counts as a full match.
FULL_MATCH_MIN_MINUTES = 85
#: Starts needed before his own start pattern replaces the single expected-minutes point.
MIN_STARTS_FOR_SHAPE = 3
#: Chance of starting when he is only in the EXPECTED lineup (illustrative, to be re-fitted).
EXPECTED_LINEUP_START_CHANCE = Decimal("0.85")

#: HISTORY = built from his recent matches. POINT = one value, the expected minutes we were given.
MinutesSource = Literal["HISTORY", "POINT"]


class MinutesComponent(NamedTuple):
    #: Minutes played in this scenario (0 to 90).
    minutes: Decimal
    #: Probability of this scenario. The weights of one distribution add up to 1.
    weight: Decimal


class MinutesDistribution(NamedTuple):
    components: tuple[MinutesComponent, ...]
    source: MinutesSource
    #: Chance that he starts, 0 to 1.
    start_chance: Decimal
    #: Share of his recent starts that went (nearly) the full match. None without enough starts.
    full_match_share: Decimal | None
    #: Average minutes in the starts where he was taken off. None without such starts.
    typical_sub_minute: Decimal | None
    #: Recent matches the distribution was built from.
    matches: int
    #: Chance that he does not play at all, left out of ``components`` (player bets are void then).
    did_not_play_share: Decimal = Decimal(0)


def recent_match_minutes(
    records: Sequence[MatchMinutes], now: str, limit: int = MINUTES_RECENT_MATCHES
) -> list[MatchMinutes]:
    """His last matches before ``now``, newest first, one record per fixture (latest observation).

    Records kicked off at or after ``now`` or observed after ``now`` are left out.
    """
    now_ms = epoch_ms(now)
    latest: dict[str, MatchMinutes] = {}
    for r in records:
        if epoch_ms(r.kickoff_utc) >= now_ms or epoch_ms(r.observed_at_utc) > now_ms:
            continue
        seen = latest.get(r.fixture_id)
        if seen is None or epoch_ms(r.observed_at_utc) > epoch_ms(seen.observed_at_utc):
            latest[r.fixture_id] = r
    ordered = sorted(latest.values(), key=lambda r: (-epoch_ms(r.kickoff_utc), r.fixture_id))
    return ordered[:limit]


def _mean(values: Sequence[int]) -> Decimal:
    return dec(sum(values)) / len(values) if values else Decimal(0)


def _one_decimal(value: Decimal) -> Decimal:
    return to_places(value, 1)


def _anchored(minutes: Decimal, factor: Decimal) -> Decimal:
    """``minutes`` scaled by ``factor`` (expected minutes / his average start), capped at 90."""
    return _one_decimal(min_dec(NINETY_MINUTES, minutes * factor))


@core_context
def expected_start_minutes(records: Sequence[MatchMinutes], now: str) -> Decimal | None:
    """Average minutes of his recent starts (None without any start). Used when a provider gives
    no expected minutes for a starter, instead of an invented default."""
    starts = [r.minutes for r in recent_match_minutes(records, now) if r.started]
    return _one_decimal(_mean(starts)) if starts else None


def start_chance(inp: StrategyInput, recent: Sequence[MatchMinutes]) -> Decimal | None:
    """Chance that he starts this match. None when neither a lineup nor any history says anything."""
    lineup = inp.team.lineup
    pid = inp.player.id
    if lineup is not None and lineup.status == "CONFIRMED":
        if pid in lineup.starter_ids:
            return Decimal(1)
        if pid in lineup.substitute_ids:
            return Decimal(0)
    if inp.lineup_status == "CONFIRMED":
        # His role for this match comes from the official lineup.
        return Decimal(1)
    if inp.lineup_status == "EXPECTED" or (lineup is not None and lineup.status == "EXPECTED"):
        return EXPECTED_LINEUP_START_CHANCE
    if recent:
        return dec(sum(1 for r in recent if r.started)) / len(recent)
    return None


def _merge(components: list[MinutesComponent]) -> tuple[tuple[MinutesComponent, ...], Decimal]:
    """Drop empty weights, merge equal minute values (longest first) and take out "did not play".

    Returns the components that involve playing, scaled to add up to 1, and the share left out.
    When there is no playing case at all the 0 minutes case stays (weight 1, nothing left out).
    """
    merged: dict[Decimal, Decimal] = {}
    for c in components:
        if c.weight <= 0:
            continue
        merged[c.minutes] = merged.get(c.minutes, Decimal(0)) + c.weight
    did_not_play = merged.pop(Decimal(0), Decimal(0))
    if not merged:
        return (MinutesComponent(Decimal(0), Decimal(1)),), Decimal(0)
    playing = 1 - did_not_play
    ordered = sorted(merged.items(), key=lambda kv: -kv[0])
    return tuple(MinutesComponent(m, w / playing) for m, w in ordered), did_not_play


@core_context
def build_minutes_distribution(inp: StrategyInput) -> MinutesDistribution | None:
    """The minutes mixture for this player in this match (see the module docstring)."""
    recent = recent_match_minutes(inp.minutes_history, inp.now)
    point = min_dec(NINETY_MINUTES, max(Decimal(0), inp.expected_minutes.minutes))
    if not recent:
        no_lineup = inp.lineup_status == "UNKNOWN" and inp.team.lineup is None
        if no_lineup:
            return None
        return MinutesDistribution(
            components=(MinutesComponent(point, Decimal(1)),),
            source="POINT",
            start_chance=Decimal(1),
            full_match_share=None,
            typical_sub_minute=None,
            matches=0,
        )
    p_start = start_chance(inp, recent)
    if p_start is None:  # pragma: no cover - recent is not empty, so the start share exists
        return None
    starts = [r.minutes for r in recent if r.started]
    bench = [r.minutes for r in recent if not r.started]
    components: list[MinutesComponent] = []
    full_share: Decimal | None = None
    sub_minute: Decimal | None = None
    if p_start > 0:
        if len(starts) >= MIN_STARTS_FOR_SHAPE:
            full = [m for m in starts if m >= FULL_MATCH_MIN_MINUTES]
            taken_off = [m for m in starts if m < FULL_MATCH_MIN_MINUTES]
            full_share = dec(len(full)) / len(starts)
            # Anchor the start part to the expected minutes we were given: his history gives the
            # shape (full match or taken off), the expected minutes give the level. A player back
            # from injury on a minutes limit is then priced on the limit, not on his usual matches.
            avg_start = _mean(starts)
            # Factor 1 when the expected minutes match his history (or there is nothing to scale).
            same = avg_start <= 0 or _one_decimal(avg_start) == point
            factor = Decimal(1) if same else point / avg_start
            if full:
                full_minutes = _anchored(_mean(full), factor)
                components.append(MinutesComponent(full_minutes, p_start * full_share))
            if taken_off:
                sub_minute = _anchored(_mean(taken_off), factor)
                components.append(MinutesComponent(sub_minute, p_start * (1 - full_share)))
        else:
            components.append(MinutesComponent(point, p_start))
    if p_start < 1:
        rest = 1 - p_start
        used = [m for m in bench if m > 0]
        if bench and used:
            used_share = dec(len(used)) / len(bench)
            components.append(MinutesComponent(_one_decimal(_mean(used)), rest * used_share))
            components.append(MinutesComponent(Decimal(0), rest * (1 - used_share)))
        else:
            components.append(MinutesComponent(Decimal(0), rest))
    playing, did_not_play = _merge(components)
    return MinutesDistribution(
        components=playing,
        source="HISTORY",
        start_chance=p_start,
        full_match_share=full_share,
        typical_sub_minute=sub_minute,
        matches=len(recent),
        did_not_play_share=did_not_play,
    )


def mean_minutes(dist: MinutesDistribution) -> Decimal:
    """Expected minutes: sum of w_i * m_i."""
    return sum((c.minutes * c.weight for c in dist.components), Decimal(0))


def scale_minutes(dist: MinutesDistribution, factor: Decimal) -> MinutesDistribution:
    """Every minute value times ``factor``, capped at 90 (for the sensitivity check)."""
    return dist._replace(
        components=tuple(
            MinutesComponent(min_dec(NINETY_MINUTES, c.minutes * factor), c.weight) for c in dist.components
        )
    )


@core_context
def prob_at_least_mixture(rate90: Decimal, dist: MinutesDistribution, k: int) -> Decimal:
    """P(X >= k) averaged over the minutes mixture: sum w_i * poissonAtLeast(rate90 * m_i / 90, k)."""
    return sum(
        (c.weight * poisson_at_least(rate90 * c.minutes / 90, k) for c in dist.components),
        Decimal(0),
    )


def describe_distribution(dist: MinutesDistribution) -> str:
    """Feature value: "<minutes>@<weight>" per component, longest first, e.g. "90@0.6000|64.5@0.4000"."""
    return "|".join(f"{dec_to_string(c.minutes)}@{fmt4(c.weight)}" for c in dist.components)


def distribution_words(dist: MinutesDistribution) -> str:
    """Plain words for the evidence, for example "90 minutes (60% chance), 64.5 minutes (40% chance)"."""
    parts = []
    for c in dist.components:
        pct = dec_to_string(to_places(c.weight * 100, 0))
        parts.append(f"{dec_to_string(c.minutes)} minutes ({pct}% chance)")
    return ", ".join(parts)


def no_minutes_reason() -> str:
    """Abstain reason shared by the role skills when the minutes mixture cannot be built."""
    return "We have no past minutes and no lineup, so we cannot tell how long he will play."


def minutes_evidence(inp: StrategyInput, dist: MinutesDistribution, skill_source: str) -> list[Evidence]:
    """Evidence for a history-built minutes mixture: the record (STATISTIC), then our reading."""
    if dist.source != "HISTORY":
        return []
    stats_at = inp.timestamps.stats_at_utc or inp.now
    record = f"In his last {dist.matches} matches"
    if dist.full_match_share is not None:
        record += f" he played the full match in {percent(dist.full_match_share)}% of his starts"
        if dist.typical_sub_minute is not None:
            record += (
                f" and was taken off after about {dec_to_string(dist.typical_sub_minute)} minutes otherwise"
            )
    else:
        record += " he started too rarely to show a pattern"
    reading = (
        f"We expect one of these if he plays: {distribution_words(dist)}. We average the chances "
        "over these cases instead of using one minutes number."
    )
    if dist.did_not_play_share > 0:
        left_out = percent(dist.did_not_play_share)
        reading += (
            f" We leave out the {left_out}% chance that he does not play at all, because player bets "
            "are normally void (stake returned) then. Check the bookmaker's rules."
        )
    return [
        Evidence(kind="STATISTIC", text=f"{record}.", source="minutes history", observed_at_utc=stats_at),
        Evidence(
            kind="INFERENCE",
            text=f"{reading} This is our estimate, not a fact.",
            source=skill_source,
            observed_at_utc=inp.now,
        ),
    ]
