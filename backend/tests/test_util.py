"""Shared helpers: decimal wire formats, UTC timestamps, the local day and the DEMO generator."""

from __future__ import annotations

import datetime as dt
from decimal import Decimal

from betai.seed.rng import binomial, int_between, make_rng, poisson
from betai.util import decimal_odds, iso, norm_line, parse_iso, start_of_local_day, trim_decimal


def test_decimal_wire_formats() -> None:
    assert decimal_odds(Decimal("5.00000000")) == "5.00"
    assert decimal_odds(Decimal("2.10000000")) == "2.10"
    assert decimal_odds(Decimal("1.555")) == "1.555"
    assert decimal_odds(Decimal("12")) == "12.00"
    assert trim_decimal(Decimal("-0.50"), 1) == "-0.5"
    assert (
        norm_line(Decimal("0.50")) == "0.5" and norm_line(Decimal("1.00")) == "1" and norm_line(None) is None
    )


def test_timestamps_are_utc_with_milliseconds() -> None:
    d = dt.datetime(2026, 11, 30, 12, 0, 0, 123456, tzinfo=dt.UTC)
    assert iso(d) == "2026-11-30T12:00:00.123Z"
    assert iso(dt.datetime(2026, 11, 30, 12, 0)) == "2026-11-30T12:00:00.000Z"
    assert parse_iso("2026-11-30T12:00:00.123Z").microsecond == 123000


def test_the_local_day_starts_at_local_midnight() -> None:
    now = dt.datetime(2026, 11, 30, 23, 30, tzinfo=dt.UTC)  # 00:30 on 1 December in Stockholm (UTC+1)
    assert start_of_local_day(now, "Europe/Stockholm") == dt.datetime(2026, 11, 30, 23, 0, tzinfo=dt.UTC)
    summer = dt.datetime(2026, 7, 1, 10, 0, tzinfo=dt.UTC)  # UTC+2
    assert start_of_local_day(summer, "Europe/Stockholm") == dt.datetime(2026, 6, 30, 22, 0, tzinfo=dt.UTC)
    assert start_of_local_day(now, "Not/AZone") == dt.datetime(2026, 11, 30, 0, 0, tzinfo=dt.UTC)


def test_the_random_generator_matches_the_reference_mulberry32_sequence() -> None:
    rng = make_rng(20261129)
    first = [rng() for _ in range(3)]
    assert all(0 <= x < 1 for x in first)
    assert first == [0.5282446686178446, 0.892268625786528, 0.763774539809674]
    other = make_rng(1)
    # Reference values of mulberry32(1) from the published JavaScript implementation.
    assert [round(other(), 10) for _ in range(3)] == [0.6270739406, 0.0027357212, 0.52744704]
    r = make_rng(7)
    assert poisson(r, 0) == 0
    assert 0 <= binomial(r, 10, 0.5) <= 10
    assert 3 <= int_between(r, 3, 9) <= 9
