"""PLAY_EUR placement contract tests for Cloudbet (docs/BOOKMAKER_CLOUDBET.md section 6, step 6).

These PLACE REAL BETS on the Cloudbet account, in the play-money currency PLAY_EUR only, at the minimum
stake the feed reports. They are skipped unless ALL THREE hold:

* ``CLOUDBET_API_KEY``: a Trading key (never committed, never printed), set in your own shell.
* ``CLOUDBET_PLAY_PLACEMENT=1``: the explicit opt in, set in your own shell.
* The run selects the live marker with ``-m live``. A plain ``pytest`` run skips them.

Run only on purpose, from ``backend/``::

    CLOUDBET_API_KEY=... CLOUDBET_PLAY_PLACEMENT=1 .venv/bin/python -m pytest -m live \
        tests/adapters/test_cloudbet_play_placement.py -s

Every test checks the currency is PLAY_EUR before any call (``cloudbet_play.require_play_currency``), builds
the adapter armed only inside the test, sends at most one placement per intent and follows a timeout or an
unclear answer with status queries only. Nothing here changes the application: LIVE stays disabled, the
registry still never returns ``CloudbetAdapter`` and no capability becomes SUPPORTED.

Covered: accepted bet; rejection below the minimum stake; a duplicate referenceId gives the same bet, not a
second one; a forced short timeout followed by a status query (no blind retry).
"""

from __future__ import annotations

import datetime as dt
import time
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal

import pytest
from cloudbet_play import (
    PLAY_CURRENCY,
    armed_play_adapter,
    below_minimum,
    live_marker_selected,  # noqa: F401 (used by the string skipif condition below)
    place_play,
    play_intent,
    play_placement_enabled,
    require_play_currency,
)

from betai.adapters.cloudbet import (
    CloudbetAdapter,
    CloudbetError,
    CloudbetSelection,
    CloudbetTradingClient,
    env_secret_provider,
    reference_id_for,
)
from betai.adapters.types import StatusResult, SubmitAccepted, SubmitRejected, SubmitUnknown

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        not play_placement_enabled(),
        reason="PLAY_EUR placement needs CLOUDBET_API_KEY and CLOUDBET_PLAY_PLACEMENT=1",
    ),
    # Third gate: the run must select the live marker explicitly (pytest -m live). A plain run of the
    # suite never places a bet, even with both variables left set in the shell. Evaluated by pytest
    # with ``config`` in scope, before any fixture runs.
    pytest.mark.skipif(
        "not live_marker_selected(config.getoption('markexpr'))",
        reason="PLAY_EUR placement runs only when selected with pytest -m live",
    ),
]

#: A simple, documented market key (it appears in the Trading spec history example). Its selections and
#: their marketUrl values are read from the feed, never built by hand.
MARKET_KEY = "soccer.match_odds"
#: Only events whose cutoff is at least this far away, so the price is pre-match and stable.
MIN_LEAD = dt.timedelta(hours=2)
#: Bound on feed calls while looking for a selection (every call spends the 2 per second budget).
MAX_EVENTS_TO_CHECK = 10
#: Status polling after a placement: a few queries, never a second placement.
STATUS_POLLS = 5
STATUS_POLL_SECONDS = 2.0
#: The forced timeout, in seconds. Small enough that the request cannot complete normally.
FORCED_TIMEOUT_SECONDS = 0.01


@dataclass(frozen=True)
class PlaySelection:
    selection: CloudbetSelection
    price: Decimal
    min_stake: Decimal


def _cutoff(value: str | None) -> dt.datetime | None:
    if not value:
        return None
    try:
        moment = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else None


def _find_selection(client: CloudbetTradingClient) -> PlaySelection:
    """First enabled match odds selection with a minimum stake, on an upcoming event. Read calls only."""
    now = dt.datetime.now(dt.UTC)
    checked = 0
    for day in (now.date(), (now + dt.timedelta(days=1)).date()):
        fixtures = client.fixtures("soccer", day.isoformat())
        for competition in fixtures.competitions:
            for fixture in competition.events:
                cutoff = _cutoff(fixture.cutoff_time)
                if cutoff is None or cutoff - now < MIN_LEAD or not str(fixture.id).isdigit():
                    continue
                if checked >= MAX_EVENTS_TO_CHECK:
                    pytest.fail("no enabled match odds selection with a minimum stake was found")
                checked += 1
                event = client.event(str(fixture.id), [MARKET_KEY])
                market = event.markets.get(MARKET_KEY)
                if market is None:
                    continue
                for submarket in market.submarkets.values():
                    for sel in submarket.selections:
                        if sel.status != "SELECTION_ENABLED" or sel.min_stake is None or sel.price <= 1:
                            continue
                        line = client.line(str(event.id), sel.market_url)
                        if line.status != "SELECTION_ENABLED" or line.price <= 1:
                            continue
                        min_stake = line.min_stake if line.min_stake is not None else sel.min_stake
                        return PlaySelection(
                            CloudbetSelection(str(event.id), sel.market_url), line.price, min_stake
                        )
    pytest.fail("no upcoming soccer event with an enabled match odds selection was found")


def _poll_status(adapter: CloudbetAdapter, key: str) -> StatusResult:
    """Status queries only. Stops at the first final answer."""
    result = adapter.get_status(key)
    for _ in range(STATUS_POLLS - 1):
        if result.status in ("ACCEPTED", "REJECTED"):
            break
        time.sleep(STATUS_POLL_SECONDS)
        result = adapter.get_status(key)
    return result


def _bets_for(client: CloudbetTradingClient, key: str) -> int:
    return len(client.bets_by_reference(reference_id_for(key)).items)


@pytest.fixture(scope="module")
def client() -> Iterator[CloudbetTradingClient]:
    require_play_currency(PLAY_CURRENCY)  # before any call
    c = CloudbetTradingClient(env_secret_provider())
    yield c
    c.close()


@pytest.fixture(scope="module")
def play(client: CloudbetTradingClient) -> PlaySelection:
    require_play_currency(PLAY_CURRENCY)
    currencies = client.currencies()
    assert PLAY_CURRENCY in currencies, "PLAY_EUR is not enabled on this account (section 6, step 4)"
    found = _find_selection(client)
    balance = client.balance(PLAY_CURRENCY)
    assert balance >= found.min_stake * 4, "not enough PLAY_EUR for four minimum stakes"
    print("min stake:", found.min_stake, "price:", found.price)  # no secrets, no names
    return found


def test_an_accepted_play_bet_at_the_minimum_stake(
    client: CloudbetTradingClient, play: PlaySelection
) -> None:
    intent = play_intent(stake=play.min_stake, odds=play.price)
    adapter = armed_play_adapter(client, play.selection)
    result = place_play(adapter, intent)
    print("place:", result.status, getattr(result, "reason", ""))
    if isinstance(result, SubmitUnknown):
        status = _poll_status(adapter, intent.idempotency_key)
        assert status.status == "ACCEPTED", f"not accepted after status queries: {status.reason}"
        assert status.platform_reference
        return
    assert isinstance(result, SubmitAccepted), f"expected accepted, got {result}"
    assert result.platform_reference
    assert Decimal(result.accepted_stake) == play.min_stake
    assert Decimal(result.accepted_odds) > 1
    assert _bets_for(client, intent.idempotency_key) == 1


def test_a_stake_below_the_minimum_is_rejected(client: CloudbetTradingClient, play: PlaySelection) -> None:
    stake = below_minimum(play.min_stake)
    intent = play_intent(stake=stake, odds=play.price)
    adapter = armed_play_adapter(client, play.selection)
    result = place_play(adapter, intent)
    print("below minimum:", result.status, result.raw.get("code") or result.raw.get("rejectionCode"))
    assert isinstance(result, SubmitRejected), f"expected rejected, got {result}"
    code = result.raw.get("code") or result.raw.get("rejectionCode")
    assert code in (None, "STAKE_BELOW_MIN"), f"unexpected rejection code {code}"


def test_a_duplicate_reference_gives_the_same_bet_not_a_second_one(
    client: CloudbetTradingClient, play: PlaySelection
) -> None:
    intent = play_intent(stake=play.min_stake, odds=play.price)
    first = place_play(armed_play_adapter(client, play.selection), intent)
    print("first:", first.status)
    first_status = _poll_status(armed_play_adapter(client, play.selection), intent.idempotency_key)
    assert first_status.status == "ACCEPTED", f"first bet not accepted: {first_status.reason}"
    bet_id = first_status.platform_reference

    # A fresh adapter has no memory of the first send, so the same referenceId really reaches Cloudbet.
    second = place_play(armed_play_adapter(client, play.selection), intent)
    print("second:", second.status, second.raw.get("code") or second.raw.get("rejectionCode"))
    if isinstance(second, SubmitAccepted):
        assert second.platform_reference == bet_id, "a second bet was created for the same reference"
    else:
        assert isinstance(second, SubmitUnknown), f"duplicate must reconcile, got {second}"

    after = _poll_status(armed_play_adapter(client, play.selection), intent.idempotency_key)
    assert after.status == "ACCEPTED" and after.platform_reference == bet_id
    assert _bets_for(client, intent.idempotency_key) == 1


def test_a_forced_timeout_is_followed_by_a_status_query_not_a_retry(
    client: CloudbetTradingClient, play: PlaySelection
) -> None:
    intent = play_intent(stake=play.min_stake, odds=play.price)
    slow = CloudbetTradingClient(env_secret_provider(), timeout=FORCED_TIMEOUT_SECONDS)
    try:
        adapter = armed_play_adapter(slow, play.selection)
        result = place_play(adapter, intent)
        print("timeout place:", result.status, getattr(result, "reason", ""))
        if not isinstance(result, SubmitUnknown):
            pytest.skip(f"the forced timeout did not trigger (got {result.status}); nothing to reconcile")

        # The same adapter refuses to send the reference again: no blind retry, and no request is made.
        again = place_play(adapter, intent)
        assert isinstance(again, SubmitUnknown) and "already sent" in again.reason
    finally:
        slow.close()

    # Status queries only, on a client with the normal timeout.
    reader = armed_play_adapter(client, play.selection)
    status = _poll_status(reader, intent.idempotency_key)
    print("after timeout:", status.status, status.reason or "")
    assert status.status in ("ACCEPTED", "REJECTED", "UNKNOWN")
    try:
        count = _bets_for(client, intent.idempotency_key)
    except CloudbetError as exc:  # pragma: no cover - reported, not retried
        pytest.fail(f"status lookup failed: {exc}")
    assert count <= 1, "more than one bet exists for one reference"
    if status.status == "ACCEPTED":
        assert count == 1 and status.platform_reference
