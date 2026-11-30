from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

from betai.providers.mapping import (
    MarketKey,
    find_duplicate_fixtures,
    find_duplicate_names,
    market_key,
    markets_equivalent,
    normalize_name,
    normalize_team_name,
)
from betai.providers.models import ProviderFixture, ProviderOddsQuote

UTC = dt.UTC


def test_normalize_name_strips_accents_case_and_punctuation() -> None:
    assert normalize_name("Müller, T.") == "muller t"
    assert normalize_name("  Ørjan   Nyland ") == "orjan nyland"
    assert normalize_name("N'Golo Kanté") == "n golo kante"


def test_normalize_team_name_drops_club_noise_words() -> None:
    assert normalize_team_name("Northvale Rovers FC") == normalize_team_name("northvale rovers")
    assert normalize_team_name("The Hillcrest AFC") == "hillcrest"


def test_find_duplicate_names() -> None:
    dups = find_duplicate_names(["Kasper Lindgren", "kasper  lindgren", "Dov Marek"])
    assert list(dups) == ["kasper lindgren"] and len(dups["kasper lindgren"]) == 2


def fixture(provider: str, ext: str, home: str, away: str, hour: int) -> ProviderFixture:
    return ProviderFixture(
        provider_key=provider,
        external_id=ext,
        competition_external_id=None,
        home_team_name=home,
        away_team_name=away,
        home_team_external_id="h",
        away_team_external_id="a",
        kickoff_utc=dt.datetime(2026, 11, 30, hour, 0, tzinfo=UTC),
        status="SCHEDULED",
    )


def test_duplicate_fixtures_across_providers() -> None:
    a = fixture("p1", "1", "Northvale Rovers", "Eastbridge United", 15)
    b = fixture("p2", "x", "Northvale Rovers FC", "Eastbridge Utd".replace("Utd", "United"), 15)
    far = fixture("p2", "y", "Northvale Rovers", "Eastbridge United", 20)  # a different match day slot
    same_record = fixture("p1", "1", "Northvale Rovers", "Eastbridge United", 15)
    pairs = find_duplicate_fixtures([a, b, far, same_record])
    assert (a, b) in pairs
    assert all(far not in pair for pair in pairs)
    assert (a, same_record) not in pairs  # same provider and id is one record


def key(**over: object) -> MarketKey:
    base: dict[str, object] = dict(
        event_id="e1",
        player_id="p1",
        market_type="PLAYER_SHOTS_ON_TARGET",
        line=Decimal("0.5"),
        selection="OVER",
        settlement_rules="90 minutes, player must start",
    )
    base.update(over)
    return MarketKey(**base)  # type: ignore[arg-type]


def test_identical_markets_are_equivalent_and_lines_compare_numerically() -> None:
    assert markets_equivalent(key(), key())
    assert markets_equivalent(key(line=Decimal("0.5")), key(line=Decimal("0.50")))


@pytest.mark.parametrize(
    "change",
    [
        {"event_id": "e2"},
        {"player_id": "p2"},
        {"market_type": "PLAYER_SHOTS"},
        {"line": Decimal("1.5")},
        {"line": None},
        {"selection": "UNDER"},
        {"settlement_rules": "extra time included"},
    ],
)
def test_any_difference_breaks_equivalence(change: dict[str, object]) -> None:
    assert not markets_equivalent(key(), key(**change))


def test_undocumented_settlement_rules_are_never_equivalent() -> None:
    assert not markets_equivalent(key(settlement_rules=None), key(settlement_rules=None))
    assert not markets_equivalent(key(settlement_rules=None), key())


def test_market_key_from_quote_and_unmapped_markets() -> None:
    q = ProviderOddsQuote(
        provider_key="the-odds-api",
        event_external_id="ev",
        bookmaker_key="b",
        provider_market_key="m",
        market_type="PLAYER_SHOTS",
        player_name="x",
        line=Decimal("1.5"),
        selection="OVER",
        odds=Decimal("1.9"),
        provider_timestamp=None,
        captured_at=dt.datetime(2026, 1, 1, tzinfo=UTC),
    )
    k = market_key(q, "e1", "p1")
    assert k is not None and k.line == Decimal("1.5") and k.settlement_rules is None
    assert market_key(q.model_copy(update={"market_type": None}), "e1", "p1") is None
