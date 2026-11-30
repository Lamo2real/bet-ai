"""Market mapping table. Source: the Cloudbet markets list linked from the Trading spec
(https://gist.github.com/kgravenreuth/6703e1e213aecac4d5728f2f699d34e7, updated 2026-09-14). DOCS_EXAMPLE."""

from __future__ import annotations

import pytest
from cloudbet_helpers import goalscorer_spec

from betai.adapters.cloudbet import MarketMapping, Unsupported, map_market, market_url_from_feed
from betai.core.schemas import MARKET_TYPES, MarketSpec


def spec(kind: str, selection: str, line: str | None) -> MarketSpec:
    return MarketSpec.model_validate(
        {"type": kind, "line": line, "selection": selection, "label": "x", "settlementRules": "y"}
    )


def test_anytime_goalscorer_yes_maps_to_the_documented_key_with_the_outcome_taken_from_the_feed() -> None:
    result = map_market(goalscorer_spec("YES"))
    assert isinstance(result, MarketMapping)
    assert result.market_key == "soccer.anytime_goalscorer"
    assert result.outcome_source == "FEED"  # the dynamic player outcome format is UNVERIFIED


MAPPING_TABLE = [
    ("ANYTIME_GOALSCORER", "YES", None, "soccer.anytime_goalscorer"),
    ("ANYTIME_GOALSCORER", "NO", None, None),  # docs only define no_goal (nobody scores)
    ("PLAYER_SHOTS", "OVER", "1.5", None),
    ("PLAYER_SHOTS", "UNDER", "1.5", None),
    ("PLAYER_SHOTS_ON_TARGET", "OVER", "0.5", None),
    ("PLAYER_ASSIST", "YES", None, None),
    ("PLAYER_ASSIST", "OVER", "0.5", None),
    ("PLAYER_PASSES", "OVER", "30.5", None),
    ("PLAYER_TACKLES", "OVER", "2.5", None),
]


@pytest.mark.parametrize(("kind", "selection", "line", "expected"), MAPPING_TABLE)
def test_mapping_table(kind: str, selection: str, line: str | None, expected: str | None) -> None:
    result = map_market(spec(kind, selection, line))
    if expected is None:
        assert isinstance(result, Unsupported) and result.reason
    else:
        assert isinstance(result, MarketMapping) and result.market_key == expected


def test_every_market_type_is_covered_by_the_table() -> None:
    assert {row[0] for row in MAPPING_TABLE} == set(MARKET_TYPES)


def test_an_anytime_goalscorer_with_a_line_is_unsupported() -> None:
    assert isinstance(map_market(spec("ANYTIME_GOALSCORER", "YES", "0.5")), Unsupported)


def test_a_market_url_is_only_taken_from_the_feed_and_only_for_the_mapped_key() -> None:
    m = map_market(goalscorer_spec("YES"))
    assert isinstance(m, MarketMapping)
    assert (
        market_url_from_feed(m, "soccer.anytime_goalscorer/some-outcome")
        == "soccer.anytime_goalscorer/some-outcome"
    )
    assert market_url_from_feed(m, "soccer.last_goalscorer/some-outcome") is None
    assert market_url_from_feed(m, "soccer.anytime_goalscorer/") is None
    assert market_url_from_feed(m, "soccer.anytime_goalscorerX/a") is None
