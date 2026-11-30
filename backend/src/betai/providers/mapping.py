"""Identifier mapping, name normalisation, duplicate detection and the market normaliser.

Provider ids never become our ids: every external id is linked to an internal uuid through the
``provider_identifier_mappings`` table (unique per provider, entity type and external id).
"""

from __future__ import annotations

import datetime as dt
import re
import unicodedata
import uuid
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.schemas import MarketType, Selection
from betai.db import models as m
from betai.providers.models import ProviderFixture, ProviderOddsQuote

_NON_WORD = re.compile(r"[^a-z0-9 ]+")
_SPACES = re.compile(r"\s+")
#: Club words that carry no identity. Removed from team names only, never from player names.
_TEAM_NOISE = frozenset({"fc", "cf", "afc", "sc", "ac", "the"})


#: Letters that NFKD does not decompose into an ASCII base letter.
_FOLD = str.maketrans(
    {
        "ø": "o",
        "Ø": "O",
        "æ": "ae",
        "Æ": "AE",
        "œ": "oe",
        "Œ": "OE",
        "ß": "ss",
        "đ": "d",
        "Đ": "D",
        "ł": "l",
        "Ł": "L",
        "ð": "d",
        "þ": "th",
    }
)


def normalize_name(name: str) -> str:
    """Lowercase, strip accents and punctuation, collapse spaces. ``"Müller, T."`` becomes ``"muller t"``."""
    folded = (
        unicodedata.normalize("NFKD", name.translate(_FOLD)).encode("ascii", "ignore").decode("ascii").lower()
    )
    return _SPACES.sub(" ", _NON_WORD.sub(" ", folded)).strip()


def normalize_team_name(name: str) -> str:
    tokens = [t for t in normalize_name(name).split(" ") if t and t not in _TEAM_NOISE]
    return " ".join(tokens)


# ---------------------------------------------------------------------------
# Providers and identifier links
# ---------------------------------------------------------------------------


def ensure_provider(session: Session, key: str, name: str, kind: str, data_source: str = "LIVE") -> str:
    """Return the id of the ``data_providers`` row with ``key``, creating it on first use."""
    existing = session.scalar(select(m.DataProvider.id).where(m.DataProvider.key == key))
    if existing is not None:
        return existing
    row = m.DataProvider(id=str(uuid.uuid4()), key=key, name=name, kind=kind, data_source=data_source)
    session.add(row)
    session.flush()
    return row.id


class IdentifierMapper:
    """Provider id to internal id links, backed by ``provider_identifier_mappings``."""

    def __init__(self, session: Session, provider_id: str) -> None:
        self._session = session
        self._provider_id = provider_id

    def resolve(self, entity_type: str, external_id: str) -> str | None:
        return self._session.scalar(
            select(m.ProviderIdentifierMapping.internal_id).where(
                m.ProviderIdentifierMapping.provider_id == self._provider_id,
                m.ProviderIdentifierMapping.entity_type == entity_type,
                m.ProviderIdentifierMapping.external_id == external_id,
            )
        )

    def link(self, entity_type: str, external_id: str, internal_id: str) -> None:
        """Idempotent. Raises if the external id is already linked to a different internal id."""
        current = self.resolve(entity_type, external_id)
        if current is not None:
            if current != internal_id:
                raise ValueError(f"{entity_type} {external_id} is already mapped to a different internal id")
            return
        self._session.add(
            m.ProviderIdentifierMapping(
                id=str(uuid.uuid4()),
                provider_id=self._provider_id,
                entity_type=entity_type,
                internal_id=internal_id,
                external_id=external_id,
            )
        )
        self._session.flush()

    def get_or_create(
        self, entity_type: str, external_id: str, create: Callable[[str], object]
    ) -> tuple[str, bool]:
        """Return (internal id, created). ``create`` receives the new internal id and must add the row."""
        current = self.resolve(entity_type, external_id)
        if current is not None:
            return current, False
        internal = str(uuid.uuid4())
        create(internal)
        self._session.flush()
        self.link(entity_type, external_id, internal)
        return internal, True


# ---------------------------------------------------------------------------
# Cross provider matching
# ---------------------------------------------------------------------------


def match_fixture(
    session: Session,
    home_team: str,
    away_team: str,
    kickoff: dt.datetime,
    tolerance: dt.timedelta = dt.timedelta(minutes=30),
) -> str | None:
    """Internal fixture id for a team pair near a kickoff, or ``None`` when absent or ambiguous."""
    home_n, away_n = normalize_team_name(home_team), normalize_team_name(away_team)
    home, away = m.Team, m.Team
    ht = m.Team.__table__.alias("ht")
    at = m.Team.__table__.alias("at")
    del home, away
    rows = session.execute(
        select(m.Fixture.id, ht.c.name, at.c.name)
        .join(ht, ht.c.id == m.Fixture.home_team_id)
        .join(at, at.c.id == m.Fixture.away_team_id)
        .where(m.Fixture.kickoff_at >= kickoff - tolerance, m.Fixture.kickoff_at <= kickoff + tolerance)
    ).all()
    hits = [
        fid for fid, hn, an in rows if normalize_team_name(hn) == home_n and normalize_team_name(an) == away_n
    ]
    return hits[0] if len(hits) == 1 else None


def resolve_player_by_name(session: Session, fixture_id: str, player_name: str) -> str | None:
    """Internal player of either team of the fixture whose normalised name equals ``player_name``.

    Returns ``None`` when no player or more than one player matches (never guesses).
    """
    fixture = session.get(m.Fixture, fixture_id)
    if fixture is None:
        return None
    target = normalize_name(player_name)
    rows = session.execute(
        select(m.Player.id, m.Player.name).where(
            m.Player.team_id.in_([fixture.home_team_id, fixture.away_team_id])
        )
    ).all()
    hits = {pid for pid, name in rows if normalize_name(name) == target}
    return next(iter(hits)) if len(hits) == 1 else None


def find_duplicate_fixtures(
    fixtures: Iterable[ProviderFixture], tolerance: dt.timedelta = dt.timedelta(minutes=30)
) -> list[tuple[ProviderFixture, ProviderFixture]]:
    """Pairs describing the same match: same normalised teams, kickoffs within ``tolerance``.

    Pairs from the same provider with the same external id are the same record, not duplicates.
    """
    items = list(fixtures)
    groups: dict[tuple[str, str], list[ProviderFixture]] = defaultdict(list)
    for f in items:
        groups[(normalize_team_name(f.home_team_name), normalize_team_name(f.away_team_name))].append(f)
    pairs: list[tuple[ProviderFixture, ProviderFixture]] = []
    for group in groups.values():
        for i, a in enumerate(group):
            for b in group[i + 1 :]:
                same_record = a.provider_key == b.provider_key and a.external_id == b.external_id
                if not same_record and abs(a.kickoff_utc - b.kickoff_utc) <= tolerance:
                    pairs.append((a, b))
    return pairs


def find_duplicate_names(names: Sequence[str]) -> dict[str, list[str]]:
    """Normalised name to the distinct spellings that collapse onto it (only groups of 2 or more)."""
    groups: dict[str, set[str]] = defaultdict(set)
    for n in names:
        groups[normalize_name(n)].add(n)
    return {k: sorted(v) for k, v in groups.items() if len(v) > 1}


# ---------------------------------------------------------------------------
# Market normaliser
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MarketKey:
    """Everything that must match for two prices to be the same bet."""

    event_id: str
    player_id: str
    market_type: MarketType
    line: Decimal | None
    selection: Selection
    #: ``None`` means the provider did not document the rules, so no equivalence can be proven.
    settlement_rules: str | None


def market_key(quote: ProviderOddsQuote, internal_event_id: str, internal_player_id: str) -> MarketKey | None:
    """Key of a quote once its event and player are resolved. ``None`` for unmapped markets."""
    if quote.market_type is None:
        return None
    return MarketKey(
        event_id=internal_event_id,
        player_id=internal_player_id,
        market_type=quote.market_type,
        line=quote.line,
        selection=quote.selection,
        settlement_rules=quote.settlement_rules,
    )


def markets_equivalent(a: MarketKey, b: MarketKey) -> bool:
    """True only when event, player, market type, line, selection AND settlement rules all match.

    Lines compare numerically (``0.5`` equals ``0.50``). Undocumented settlement rules on either side
    mean the answer is False: different bookmakers settle player props differently (starters only,
    90 minutes or including extra time) and a wrong equivalence would compare unlike prices.
    """
    if a.settlement_rules is None or b.settlement_rules is None:
        return False
    return (
        a.event_id == b.event_id
        and a.player_id == b.player_id
        and a.market_type == b.market_type
        and a.line == b.line
        and a.selection == b.selection
        and a.settlement_rules == b.settlement_rules
    )
