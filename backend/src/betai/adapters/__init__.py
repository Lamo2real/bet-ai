"""Adapter registry.

* PAPER uses the paper adapter. LIVE has no adapter: ``for_mode("LIVE", ...)`` is always ``None``.
* Cloudbet is registered for READ capabilities only (odds, props, balance, history, status). ``for_read``
  returns a ``CloudbetReadAdapter``, which has no ``submit``. No method here ever returns the
  full-featured Cloudbet adapter, and ``BET_PLACEMENT`` always maps to ``None``. Changing that is a
  separate, explicit code change (see ``docs/BOOKMAKER_CLOUDBET.md``).
"""

from __future__ import annotations

from betai.adapters.cloudbet import CloudbetReadAdapter, cloudbet_read_from_env
from betai.adapters.paper import PaperAdapter
from betai.adapters.types import BookmakerAdapter
from betai.core.schemas import Capability, ExecutionMode

#: What a registered read-only adapter may be asked for. BET_PLACEMENT is deliberately absent.
READ_CAPABILITIES: frozenset[Capability] = frozenset(
    {"ODDS_FEED", "PLAYER_PROPS", "BALANCE", "BET_HISTORY", "STATUS_RECONCILIATION"}
)


class AdapterRegistry:
    """Maps an execution mode to an adapter (PAPER only) and a bookmaker to read-only access (Cloudbet)."""

    def __init__(
        self, paper: BookmakerAdapter | None = None, cloudbet_read: CloudbetReadAdapter | None = None
    ) -> None:
        self._paper: BookmakerAdapter = paper if paper is not None else PaperAdapter()
        self._cloudbet_read = cloudbet_read

    def for_mode(self, mode: ExecutionMode, bookmaker: str) -> BookmakerAdapter | None:
        del bookmaker  # LIVE has no adapter, whatever the bookmaker
        return self._paper if mode == "PAPER" else None

    def for_read(self, bookmaker: str, capability: Capability) -> CloudbetReadAdapter | None:
        """Read-only access for a bookmaker and capability, or ``None``. Never offers placement."""
        if capability not in READ_CAPABILITIES:
            return None
        if bookmaker.strip().lower() == "cloudbet":
            return self._cloudbet_read
        return None


def default_adapters(
    paper: BookmakerAdapter | None = None, cloudbet_read: CloudbetReadAdapter | None = None
) -> AdapterRegistry:
    """Paper adapter plus Cloudbet read access from ``CLOUDBET_API_KEY`` (PENDING_CREDENTIALS without it)."""
    return AdapterRegistry(paper, cloudbet_read if cloudbet_read is not None else cloudbet_read_from_env())


__all__ = [
    "READ_CAPABILITIES",
    "AdapterRegistry",
    "BookmakerAdapter",
    "CloudbetReadAdapter",
    "PaperAdapter",
    "default_adapters",
]
