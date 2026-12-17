"""Checks shared by the identity function and the admin routes: one rule for an email and a name."""

from __future__ import annotations

import re

_EMAIL = re.compile(r"^[^@\s<>\"'&%]{1,64}@[^@\s<>\"'&%]{1,255}\.[^@\s<>\"'&%]{2,}$")
SUB = re.compile(r"^[A-Za-z0-9-]{8,64}$")
NAME_MAX = 80


class InvalidInput(ValueError):
    """A plain-words reason the input was refused."""


def clean_email(raw: object) -> str:
    """Trimmed and lower case. The characters that could break a link or the markup are refused."""
    email = str(raw or "").strip().lower()
    if not _EMAIL.match(email):
        raise InvalidInput("Enter a valid email address, for example name@example.com.")
    return email


def clean_name(raw: object) -> str:
    """The name shown in the app and in the welcome email: 1 to 80 printable characters, spaces folded."""
    name = " ".join(str(raw or "").split())
    if not name:
        raise InvalidInput("Enter a name.")
    if len(name) > NAME_MAX:
        raise InvalidInput(f"Use at most {NAME_MAX} characters for the name.")
    if not name.isprintable() or any(c in name for c in "<>"):
        raise InvalidInput("The name cannot contain < or > or hidden characters.")
    return name
