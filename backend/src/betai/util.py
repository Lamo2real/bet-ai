"""Small helpers shared by services: ids, UTC time, decimal wire formats."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from betai.core.decimals import dec, dec_to_string, fmt4, fmt_money


def new_id() -> str:
    """New text id (a UUID string) for any row."""
    return str(uuid.uuid4())


def utc(d: dt.datetime) -> dt.datetime:
    """Make a datetime timezone aware (naive values are taken as UTC) and convert to UTC."""
    if d.tzinfo is None:
        return d.replace(tzinfo=dt.UTC)
    return d.astimezone(dt.UTC)


def iso(d: dt.datetime) -> str:
    """ISO-8601 UTC with milliseconds and a Z suffix, like ``Date.toISOString()``."""
    u = utc(d)
    return u.strftime("%Y-%m-%dT%H:%M:%S.") + f"{u.microsecond // 1000:03d}Z"


def iso_or_none(d: dt.datetime | None) -> str | None:
    return None if d is None else iso(d)


def parse_iso(value: str) -> dt.datetime:
    """Parse an ISO-8601 timestamp (a trailing Z is fine) into an aware UTC datetime."""
    return utc(dt.datetime.fromisoformat(value.replace("Z", "+00:00")))


def system_clock() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def start_of_local_day(now: dt.datetime, time_zone: str) -> dt.datetime:
    """The instant the local calendar day containing ``now`` began in ``time_zone``.

    Falls back to UTC for an unknown zone. Daylight saving changes are handled by zoneinfo.
    """
    try:
        zone = ZoneInfo(time_zone)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        zone = ZoneInfo("UTC")
    local = utc(now).astimezone(zone)
    midnight = dt.datetime(local.year, local.month, local.day, tzinfo=zone)
    return midnight.astimezone(dt.UTC)


def trim_decimal(value: Decimal | str, min_dp: int) -> str:
    """Plain decimal text without trailing zeros, but with at least ``min_dp`` decimals."""
    d = value if isinstance(value, Decimal) else dec(value)
    text = format(d, "f")
    neg = text.startswith("-")
    if neg:
        text = text[1:]
    integer, _, frac = text.partition(".")
    frac = frac.rstrip("0")
    if len(frac) < min_dp:
        frac = frac.ljust(min_dp, "0")
    out = f"{integer}.{frac}" if frac else (integer or "0")
    return f"-{out}" if neg else out


def decimal_odds(value: Decimal | str) -> str:
    """numeric(18,8) ``5.00000000`` becomes ``"5.00"`` (at least 2 decimals)."""
    return trim_decimal(value, 2)


def money2(value: Decimal | str) -> str:
    return fmt_money(value if isinstance(value, Decimal) else dec(value))


def prob4(value: Decimal | str) -> str:
    return fmt4(value if isinstance(value, Decimal) else dec(value))


def norm_line(line: Decimal | str | None) -> str | None:
    """Normalise a numeric line from the database (``0.50`` becomes ``"0.5"``)."""
    if line is None:
        return None
    return dec_to_string(line if isinstance(line, Decimal) else dec(line))
