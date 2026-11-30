"""Provider independent interfaces. Clients return normalised models from :mod:`betai.providers.models`."""

from __future__ import annotations

import datetime as dt
from abc import ABC, abstractmethod
from collections.abc import Sequence

from betai.providers.models import (
    FetchResult,
    ProviderCapabilities,
    ProviderFixture,
    ProviderInjury,
    ProviderLineup,
    ProviderOddsEvent,
    ProviderOddsQuote,
    ProviderPlayerStat,
)


class FootballDataProvider(ABC):
    """Fixtures, lineups with formations and positions, player statistics, injuries, history."""

    @property
    @abstractmethod
    def capabilities(self) -> ProviderCapabilities: ...

    @abstractmethod
    def fixtures_between(self, start: dt.date, end: dt.date) -> FetchResult[ProviderFixture]: ...

    @abstractmethod
    def lineups_and_stats(
        self, fixture_external_id: str
    ) -> tuple[FetchResult[ProviderLineup], FetchResult[ProviderPlayerStat]]:
        """Lineups (with formation and positions) and player match statistics of one fixture."""

    @abstractmethod
    def injuries(self, team_external_id: str) -> FetchResult[ProviderInjury]: ...

    @abstractmethod
    def historical_player_stats(self, start: dt.date, end: dt.date) -> FetchResult[ProviderPlayerStat]: ...


class OddsProvider(ABC):
    """Events and player prop markets with line, selection, decimal odds and market status."""

    @property
    @abstractmethod
    def capabilities(self) -> ProviderCapabilities: ...

    @abstractmethod
    def events(
        self, sport_key: str, start: dt.datetime | None = None, end: dt.datetime | None = None
    ) -> FetchResult[ProviderOddsEvent]: ...

    @abstractmethod
    def player_prop_quotes(
        self, sport_key: str, event_external_id: str, markets: Sequence[str] | None = None
    ) -> FetchResult[ProviderOddsQuote]: ...
