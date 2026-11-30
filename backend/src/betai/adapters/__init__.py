"""Adapter registry. PAPER uses the paper adapter; LIVE has no adapter until Stage 7."""

from __future__ import annotations

from betai.adapters.paper import PaperAdapter
from betai.adapters.types import BookmakerAdapter
from betai.core.schemas import ExecutionMode


class AdapterRegistry:
    """Maps an execution mode to an adapter. LIVE always maps to None (disabled)."""

    def __init__(self, paper: BookmakerAdapter | None = None) -> None:
        self._paper: BookmakerAdapter = paper if paper is not None else PaperAdapter()

    def for_mode(self, mode: ExecutionMode, bookmaker: str) -> BookmakerAdapter | None:
        del bookmaker  # reserved for per-bookmaker adapters in Stage 7
        return self._paper if mode == "PAPER" else None


def default_adapters(paper: BookmakerAdapter | None = None) -> AdapterRegistry:
    return AdapterRegistry(paper)


__all__ = ["AdapterRegistry", "BookmakerAdapter", "PaperAdapter", "default_adapters"]
