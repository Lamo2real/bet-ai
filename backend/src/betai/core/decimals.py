"""Decimal helpers shared by every money, odds and probability calculation.

Ported from the original TypeScript draft (removed, ADR 0013). Rounding policy (documented once, used
everywhere):

* Internal precision is 40 significant digits, so intermediate results never
  lose cents or basis points.
* Probabilities, expected value and ratios are rounded to 4 decimal places with
  ROUND_HALF_EVEN (banker's rounding: 0.12345 goes to the even neighbour 0.1234).
* Money shown to the user is rounded to 2 decimal places with ROUND_HALF_EVEN.
* Stakes are the exception: they are rounded DOWN to 2 decimal places so a
  computed stake can never exceed a limit or the available balance.

Never use ``float`` for money, odds or probabilities. Floats are rejected by
:func:`dec`. Convert with :func:`dec` and format with :func:`fmt4`,
:func:`fmt_money` and :func:`fmt_stake`.
"""

from __future__ import annotations

import functools
import re
from collections.abc import Callable
from decimal import (
    ROUND_DOWN,
    ROUND_HALF_EVEN,
    ROUND_HALF_UP,
    Context,
    Decimal,
    InvalidOperation,
    localcontext,
)
from typing import Any

__all__ = [
    "CTX",
    "ROUND_DOWN",
    "ROUND_HALF_EVEN",
    "ROUND_HALF_UP",
    "Decimal",
    "DecimalInput",
    "RangeError",
    "core_context",
    "dec",
    "dec_to_string",
    "fmt4",
    "fmt_money",
    "fmt_stake",
    "max_dec",
    "min_dec",
    "odds_dec",
    "prob_dec",
    "round_half_up_int",
    "to_places",
]

#: Project-wide decimal context: precision 40, banker's rounding.
CTX = Context(prec=40, rounding=ROUND_HALF_EVEN)

DecimalInput = str | int | Decimal


class RangeError(ValueError):
    """An input is outside its allowed range (mirrors JavaScript's RangeError)."""

    name = "RangeError"


def core_context[**P, R](fn: Callable[P, R]) -> Callable[P, R]:
    """Run ``fn`` under the project decimal context (precision 40, half-even)."""

    @functools.wraps(fn)
    def wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        with localcontext(CTX):
            return fn(*args, **kwargs)

    return wrapper


_NUMBER_RE = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
_NONFINITE_RE = re.compile(r"^[+-]?(Infinity|NaN)$", re.IGNORECASE)


def dec_to_string(value: Decimal) -> str:
    """Plain string like JavaScript's ``decimal.toString()``: no trailing zeros."""
    if value == 0:
        return "0"
    exp = value.adjusted()
    if exp <= -7 or exp >= 21:
        text = format(value.normalize(), "E")
        mantissa, _, power = text.partition("E")
        sign = power[0] if power[0] in "+-" else "+"
        digits = power.lstrip("+-")
        return f"{mantissa}e{sign}{digits}"
    text = format(value.normalize(), "f")
    return text


def dec(value: DecimalInput, label: str = "value") -> Decimal:
    """Parse a decimal string (or int). Floats are rejected. Raises on junk."""
    if isinstance(value, bool | float):
        raise TypeError(f"The {label} must be a decimal string, int or Decimal, not a float.")
    if isinstance(value, Decimal):
        d = value
    elif isinstance(value, int):
        d = Decimal(value)
    elif isinstance(value, str):
        if _NONFINITE_RE.match(value.strip()):
            raise RangeError(f'The {label} "{value}" is not a finite number.')
        if not _NUMBER_RE.match(value):
            raise RangeError(f'The {label} "{value}" is not a number.')
        try:
            d = Decimal(value)
        except InvalidOperation as exc:  # pragma: no cover - regex guards this
            raise RangeError(f'The {label} "{value}" is not a number.') from exc
    else:
        raise TypeError(f"The {label} must be a decimal string, int or Decimal.")
    if not d.is_finite():
        raise RangeError(f'The {label} "{value}" is not a finite number.')
    return d


def to_places(value: Decimal, places: int, rounding: str = ROUND_HALF_EVEN) -> Decimal:
    """Round to ``places`` decimal places (like decimal.js ``toDecimalPlaces``)."""
    with localcontext(CTX):
        return value.quantize(Decimal(1).scaleb(-places), rounding=rounding)


def _fix_zero(text: str) -> str:
    """Avoid "-0.0000" style output."""
    if re.fullmatch(r"-0(\.0+)?", text):
        return text[1:]
    return text


def _fixed(value: Decimal, places: int, rounding: str) -> str:
    return _fix_zero(format(to_places(value, places, rounding), "f"))


def fmt4(value: Decimal) -> str:
    """4 decimal places, banker's rounding. Probabilities, EV, ratios."""
    return _fixed(value, 4, ROUND_HALF_EVEN)


def fmt_money(value: Decimal) -> str:
    """2 decimal places, banker's rounding. Money shown to the user."""
    return _fixed(value, 2, ROUND_HALF_EVEN)


def fmt_stake(value: Decimal) -> str:
    """2 decimal places, always rounded down. Stakes."""
    return _fixed(value, 2, ROUND_DOWN)


def odds_dec(odds: DecimalInput, label: str = "odds") -> Decimal:
    """Validate decimal odds (> 1) and return them as a Decimal."""
    o = dec(odds, label)
    if o <= 1:
        raise RangeError(f'The {label} must be greater than 1.00 (got "{_show(odds)}").')
    return o


def prob_dec(p: DecimalInput, label: str = "probability") -> Decimal:
    """Validate a probability in [0, 1] and return it as a Decimal."""
    d = dec(p, label)
    if d < 0 or d > 1:
        raise RangeError(f'The {label} must be between 0 and 1 (got "{_show(p)}").')
    return d


def _show(value: Any) -> str:
    return dec_to_string(value) if isinstance(value, Decimal) else str(value)


def min_dec(a: Decimal, b: Decimal) -> Decimal:
    return a if a <= b else b


def max_dec(a: Decimal, b: Decimal) -> Decimal:
    return a if a >= b else b


def round_half_up_int(value: Decimal) -> int:
    """Round to a whole number, halves up (like JavaScript ``Math.round``, for x >= 0)."""
    with localcontext(CTX):
        return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))
