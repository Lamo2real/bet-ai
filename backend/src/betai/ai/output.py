"""Checks the model's answer before anyone sees it.

* A FACT must name a key that exists in the fact sheet; facts with an unknown key are dropped
  (the model made something up, or was fooled into it). The sheet's own value is attached to each
  fact and is what the page shows as the fact, so a wrong number in the model's words never appears
  as a fact. A key cited twice is kept once.
* Every text is trimmed to a fixed length and the lists to a fixed number of items.
* Anything that promises a sure result or profit is removed, and the count of removed items is kept
  so the page can say that something was hidden. A plain denial ("not a sure thing") is no promise.
* Links are removed: the analyst has no reason to send anyone anywhere.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from betai.ai.facts import Fact

MAX_FACTS = 5
MAX_INFERENCES = 4
MAX_ITEM_CHARS = 320
MAX_ANSWER_CHARS = 900

_PROFIT_CLAIM = re.compile(
    r"\b(guarantee[ds]?|guaranteeing|risk[\s-]?free|sure[\s-]?(thing|win|bet|profit|winner)|"
    r"can(?:not|'t|’t)\s+lose|certain\s+(win|profit|winner)|free\s+money|easy\s+money|"
    r"no[\s-]?lose|100\s?%\s+(sure|certain|safe))\b",
    re.IGNORECASE,
)
#: Honest warnings ("it is not a sure thing", "nothing is guaranteed"). Only a "no" word right before
#: the claim counts, with nothing but "a" or "be" in between: a "no" earlier in the sentence excuses
#: nothing. "can't lose" and "no-lose" are claims and are never ignored.
_DENIED_CLAIM = re.compile(
    r"\b(?:not|never|no|nothing\s+is|isn['’]t|can(?:not|['’]t)\s+be)\s+(?:(?:a|be)\s+)?"
    r"(?:guaranteed|sure[\s-]?thing|risk[\s-]?free)\b",
    re.IGNORECASE,
)
_LINK = re.compile(r"(https?://|www\.)", re.IGNORECASE)

HIDDEN_ANSWER = "The AI's answer was hidden because it claimed a sure result. Nothing in betting is certain."


class BadOutput(Exception):
    """The answer is not the JSON we asked for."""


@dataclass
class CleanOutput:
    facts: list[dict[str, str]] = field(default_factory=list)
    inferences: list[str] = field(default_factory=list)
    answer: str = ""
    #: How many items were removed (unknown fact key, profit claim or link).
    hidden: int = 0


def _tidy(text: Any, limit: int) -> str:
    if not isinstance(text, str):
        return ""
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _unsafe(text: str) -> bool:
    return claims_sure_profit(text) or bool(_LINK.search(text))


def claims_sure_profit(text: str) -> bool:
    # The mark keeps the words around a removed warning from joining into a new phrase.
    return bool(_PROFIT_CLAIM.search(_DENIED_CLAIM.sub(" | ", text)))


def clean_output(raw_text: str, facts: list[Fact]) -> CleanOutput:
    """Parse and check the model's JSON answer. Raises :class:`BadOutput` when it is not usable."""
    try:
        data = json.loads(raw_text)
    except (TypeError, ValueError) as e:
        raise BadOutput("not JSON") from e
    if not isinstance(data, dict):
        raise BadOutput("not an object")

    known = {f.key: f for f in facts}
    out = CleanOutput()

    raw_facts = data.get("facts")
    seen: set[str] = set()
    for item in raw_facts if isinstance(raw_facts, list) else []:
        if len(out.facts) >= MAX_FACTS:
            break
        key = item.get("key") if isinstance(item, dict) else None
        text = _tidy(item.get("text") if isinstance(item, dict) else None, MAX_ITEM_CHARS)
        if isinstance(key, str) and key in seen:
            continue
        if not isinstance(key, str) or key not in known or not text or _unsafe(text):
            out.hidden += 1
            continue
        seen.add(key)
        out.facts.append({"key": key, "label": known[key].label, "value": known[key].value, "text": text})

    raw_inf = data.get("inferences")
    for item in raw_inf if isinstance(raw_inf, list) else []:
        if len(out.inferences) >= MAX_INFERENCES:
            break
        text = _tidy(item, MAX_ITEM_CHARS)
        if not text:
            continue
        if _unsafe(text):
            out.hidden += 1
            continue
        out.inferences.append(text)

    answer = _tidy(data.get("answer"), MAX_ANSWER_CHARS)
    if answer and _unsafe(answer):
        out.hidden += 1
        answer = HIDDEN_ANSWER
    out.answer = answer
    if not out.facts and not out.inferences and not out.answer:
        raise BadOutput("empty")
    return out
