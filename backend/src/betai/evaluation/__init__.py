"""Evaluation engine: point-in-time backtests, baselines, honest reports (Stage 6).

Import what you need from the submodules; this package keeps its import light so the
Lambda bundle and the tests only load what they use.
"""

from .pit import HistoryStore, InMemoryHistoryStore, LeakageError, PointInTimeView

__all__ = ["HistoryStore", "InMemoryHistoryStore", "LeakageError", "PointInTimeView"]
