"""Pydantic field type for plain (non-money) numbers that are Decimals in code.

Accepts ints, decimal strings and Decimals. Floats are rejected on purpose, so
no binary floating point can enter a calculation.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any

from pydantic import BeforeValidator

from .decimals import dec


def _coerce(value: Any) -> Decimal:
    if isinstance(value, str | int | Decimal):
        return dec(value)
    raise ValueError("Expected a decimal string, int or Decimal (floats are not allowed).")


#: A Decimal field that refuses floats.
Num = Annotated[Decimal, BeforeValidator(_coerce)]
