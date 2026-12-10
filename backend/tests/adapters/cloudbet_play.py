"""Helpers for the PLAY_EUR placement contract tests (docs/BOOKMAKER_CLOUDBET.md section 6, step 6).

Used by ``test_cloudbet_play_placement.py`` (live, opt in) and ``test_cloudbet_play_guard.py`` (offline).
Nothing here runs on import and nothing here is used by application code.

Safety rules kept by every helper:

* The currency is checked to be ``PLAY_EUR`` BEFORE any adapter is built and BEFORE any call. Any other
  currency raises ``NotPlayCurrency`` and nothing is sent.
* The adapter is armed (``submit_armed=True``) only inside these test helpers, and only with
  ``allowed_currencies={"PLAY_EUR"}``, so the adapter itself refuses every other currency too.
* Placement is one call per intent. A timeout or unclear answer is followed by status queries only, never by
  a second placement (no blind retry).
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Mapping
from decimal import ROUND_DOWN, Decimal

from betai.adapters.cloudbet import (
    API_KEY_ENV,
    TEST_CURRENCY,
    CloudbetAdapter,
    CloudbetSelection,
    CloudbetTradingClient,
)
from betai.adapters.types import SubmitResult
from betai.core.schemas import BetIntent

#: The only currency these tests may ever place in.
PLAY_CURRENCY = "PLAY_EUR"
#: Explicit opt in, on top of the API key. Placement tests run only when this equals "1".
PLAY_PLACEMENT_ENV = "CLOUDBET_PLAY_PLACEMENT"
#: Smallest stake step the Trading spec allows (8 fractional digits).
STAKE_STEP = Decimal("0.00000001")


class NotPlayCurrency(AssertionError):
    """Raised before any call when a placement test would use a currency other than PLAY_EUR."""


def require_play_currency(currency: str) -> None:
    """Refuse anything that is not exactly ``PLAY_EUR``. Called before every adapter build and call."""
    if currency != PLAY_CURRENCY or TEST_CURRENCY != PLAY_CURRENCY:
        raise NotPlayCurrency(
            f"placement contract tests use {PLAY_CURRENCY} only, refusing currency {currency!r}"
        )


def play_placement_enabled(environ: Mapping[str, str] | None = None) -> bool:
    """True only when an API key is set AND the explicit opt in variable equals "1"."""
    env = os.environ if environ is None else environ
    key = (env.get(API_KEY_ENV) or "").strip()
    return bool(key) and env.get(PLAY_PLACEMENT_ENV) == "1"


def live_marker_selected(markexpr: str | None) -> bool:
    """True only when the run selected exactly the ``live`` marker (``pytest -m live``).

    The placement tests also need this, so a plain ``pytest`` run never places a bet even when the key
    and the opt in variable are left set in the shell.
    """
    return (markexpr or "").strip() == "live"


def below_minimum(min_stake: Decimal) -> Decimal:
    """A stake strictly below ``min_stake`` and still positive, with at most 8 fractional digits."""
    if min_stake <= STAKE_STEP:
        raise ValueError("minimum stake is already the smallest step; cannot go below it")
    half = (min_stake / 2).quantize(STAKE_STEP, rounding=ROUND_DOWN)
    return half if STAKE_STEP <= half < min_stake else min_stake - STAKE_STEP


def play_intent(
    *,
    stake: Decimal,
    odds: Decimal,
    currency: str = PLAY_CURRENCY,
    key: str | None = None,
) -> BetIntent:
    """A LIVE mode bet intent in PLAY_EUR. Money and odds stay ``Decimal`` until they become wire strings."""
    require_play_currency(currency)
    stake_text = format(stake, "f")
    # The wire format allows at most 8 fractional digits; an 8 digit stake times a 3 digit price has
    # more, so the possible return is rounded down to the stake step.
    potential_return = (stake * odds).quantize(STAKE_STEP, rounding=ROUND_DOWN)
    return BetIntent.model_validate(
        {
            "id": str(uuid.uuid4()),
            "recommendationId": str(uuid.uuid4()),
            "idempotencyKey": key or f"play-contract-{uuid.uuid4()}",
            "mode": "LIVE",
            "state": "SUBMISSION_PENDING",
            "bookmaker": "Cloudbet",
            "requestedOdds": format(odds, "f"),
            "acceptedOdds": None,
            "stake": {"amount": stake_text, "currency": currency},
            "potentialReturn": {"amount": format(potential_return, "f"), "currency": currency},
            "platformReference": None,
            "result": None,
            "payout": None,
            "stateReason": None,
            "createdAtUtc": "2026-12-10T10:00:00.000Z",
            "updatedAtUtc": "2026-12-10T10:00:00.000Z",
            "history": [],
        }
    )


def armed_play_adapter(
    client: CloudbetTradingClient, selection: CloudbetSelection, *, currency: str = PLAY_CURRENCY
) -> CloudbetAdapter:
    """Build an armed adapter that accepts PLAY_EUR only. Tests only: production never arms it."""
    require_play_currency(currency)
    return CloudbetAdapter(
        client,
        lambda _intent: selection,
        submit_armed=True,  # tests only
        allowed_currencies=frozenset({PLAY_CURRENCY}),
    )


def place_play(adapter: CloudbetAdapter, intent: BetIntent) -> SubmitResult:
    """Exactly one placement call, after the currency check. Never retried."""
    require_play_currency(intent.stake.currency)
    return adapter.submit(intent)
