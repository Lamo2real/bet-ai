"""Batch loaders that turn database rows into core API shapes."""

from __future__ import annotations

import datetime as dt
from collections.abc import Iterable
from dataclasses import dataclass
from typing import get_args

from sqlalchemy import select
from sqlalchemy.orm import Session

from betai.core.confidence import LineupStatus
from betai.core.schemas import (
    Certainty,
    FixtureSummary,
    MarketSpec,
    MarketType,
    OddsQuote,
    PlayerSummary,
    RecommendationStatus,
    Selection,
)
from betai.db import models as m
from betai.services.markets import market_label
from betai.util import decimal_odds, iso, norm_line, utc

#: The allowed values of the text columns that core reads as literals.
MARKET_TYPES: tuple[MarketType, ...] = get_args(MarketType)
SELECTIONS: tuple[Selection, ...] = get_args(Selection)
LINEUP_STATUSES: tuple[LineupStatus, ...] = get_args(LineupStatus)
CERTAINTIES: tuple[Certainty, ...] = get_args(Certainty)
RECOMMENDATION_STATUSES: tuple[RecommendationStatus, ...] = get_args(RecommendationStatus)


def as_literal[T: str](allowed: tuple[T, ...], value: str) -> T:
    """``value`` as one of the ``allowed`` literals.

    A stored value outside them raises, so a bad row fails loudly here instead of reaching core
    code typed as something it is not (for example an unknown selection settling as UNDER).
    """
    for option in allowed:
        if option == value:
            return option
    raise ValueError(f"Unexpected stored value {value!r}; expected one of {', '.join(allowed)}.")


def _uniq(ids: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(ids))


def team_names(session: Session, ids: Iterable[str]) -> dict[str, str]:
    wanted = _uniq(ids)
    if not wanted:
        return {}
    rows = session.execute(select(m.Team.id, m.Team.name).where(m.Team.id.in_(wanted))).all()
    return {r[0]: r[1] for r in rows}


@dataclass(frozen=True)
class FixtureInfo:
    summary: FixtureSummary
    home_team_id: str
    away_team_id: str
    data_source: str


def fixture_infos(session: Session, ids: Iterable[str]) -> dict[str, FixtureInfo]:
    wanted = _uniq(ids)
    if not wanted:
        return {}
    rows = session.execute(
        select(m.Fixture, m.Competition.name)
        .join(m.Competition, m.Competition.id == m.Fixture.competition_id)
        .where(m.Fixture.id.in_(wanted))
    ).all()
    names = team_names(session, [t for f, _ in rows for t in (f.home_team_id, f.away_team_id)])
    out: dict[str, FixtureInfo] = {}
    for f, competition in rows:
        out[f.id] = FixtureInfo(
            summary=FixtureSummary.model_validate(
                {
                    "id": f.id,
                    "competition": competition,
                    "homeTeam": names.get(f.home_team_id, "Unknown team"),
                    "awayTeam": names.get(f.away_team_id, "Unknown team"),
                    "kickoffUtc": iso(f.kickoff_at),
                    "status": f.status,
                }
            ),
            home_team_id=f.home_team_id,
            away_team_id=f.away_team_id,
            data_source=f.data_source,
        )
    return out


@dataclass(frozen=True)
class PlayerInfo:
    summary: PlayerSummary
    team_id: str | None


def player_infos(session: Session, ids: Iterable[str]) -> dict[str, PlayerInfo]:
    wanted = _uniq(ids)
    if not wanted:
        return {}
    rows = session.scalars(select(m.Player).where(m.Player.id.in_(wanted))).all()
    names = team_names(session, [r.team_id for r in rows if r.team_id is not None])
    out: dict[str, PlayerInfo] = {}
    for r in rows:
        team = names.get(r.team_id, "Unknown team") if r.team_id else "No team"
        out[r.id] = PlayerInfo(
            summary=PlayerSummary.model_validate(
                {"id": r.id, "name": r.name, "team": team, "usualPosition": r.usual_position}
            ),
            team_id=r.team_id,
        )
    return out


@dataclass(frozen=True)
class SelectionInfo:
    selection_id: str
    market_id: str
    fixture_id: str
    player_id: str | None
    bookmaker_provider_id: str
    bookmaker: str
    market: MarketSpec
    data_source: str


def to_selection_info(s: m.MarketSelection, mk: m.Market, bookmaker: str) -> SelectionInfo:
    line = norm_line(mk.line)
    return SelectionInfo(
        selection_id=s.id,
        market_id=mk.id,
        fixture_id=mk.fixture_id,
        player_id=mk.player_id,
        bookmaker_provider_id=mk.bookmaker_provider_id,
        bookmaker=bookmaker,
        market=MarketSpec.model_validate(
            {
                "type": mk.market_type,
                "line": line,
                "selection": s.selection,
                "label": market_label(
                    as_literal(MARKET_TYPES, mk.market_type), line, as_literal(SELECTIONS, s.selection)
                ),
                "settlementRules": mk.settlement_rules,
            }
        ),
        data_source=mk.data_source,
    )


def selection_infos(session: Session, selection_ids: Iterable[str]) -> dict[str, SelectionInfo]:
    wanted = _uniq(selection_ids)
    if not wanted:
        return {}
    rows = session.execute(
        select(m.MarketSelection, m.Market, m.DataProvider.name)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .join(m.DataProvider, m.DataProvider.id == m.Market.bookmaker_provider_id)
        .where(m.MarketSelection.id.in_(wanted))
    ).all()
    return {s.id: to_selection_info(s, mk, name) for s, mk, name in rows}


def snapshot_to_quote(snap: m.OddsSnapshot, bookmaker: str) -> OddsQuote:
    return OddsQuote.model_validate(
        {
            "bookmaker": bookmaker,
            "odds": decimal_odds(snap.odds),
            "capturedAtUtc": iso(snap.captured_at),
            "marketStatus": snap.market_status,
            "dataSource": snap.data_source,
        }
    )


def latest_snapshot(
    session: Session, selection_id: str, at: dt.datetime | None = None
) -> m.OddsSnapshot | None:
    """Latest snapshot for a selection captured at or before ``at``."""
    stmt = select(m.OddsSnapshot).where(m.OddsSnapshot.market_selection_id == selection_id)
    if at is not None:
        stmt = stmt.where(m.OddsSnapshot.captured_at <= utc(at))
    stmt = stmt.order_by(m.OddsSnapshot.captured_at.desc(), m.OddsSnapshot.created_at.desc()).limit(1)
    return session.scalars(stmt).first()


def equivalent_selections(
    session: Session,
    *,
    fixture_id: str,
    player_id: str,
    market_type: str,
    line: str | None,
    selection: str,
) -> list[SelectionInfo]:
    """All selections for the same fixture, player, market type, line and selection, at every bookmaker."""
    rows = session.execute(
        select(m.MarketSelection, m.Market, m.DataProvider.name)
        .join(m.Market, m.Market.id == m.MarketSelection.market_id)
        .join(m.DataProvider, m.DataProvider.id == m.Market.bookmaker_provider_id)
        .where(
            m.Market.fixture_id == fixture_id,
            m.Market.player_id == player_id,
            m.Market.market_type == market_type,
            m.MarketSelection.selection == selection,
        )
        .order_by(m.DataProvider.name)
    ).all()
    wanted = norm_line(line)
    return [to_selection_info(s, mk, name) for s, mk, name in rows if norm_line(mk.line) == wanted]
