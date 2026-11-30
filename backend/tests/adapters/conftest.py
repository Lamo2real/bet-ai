"""Adapter tests read log records through ``caplog``, which listens on the root logger.

``betai.api.logs.configure_logging`` (called by ``create_app`` outside Lambda) sets
``propagate = False`` and a fixed level on the ``betai`` logger, so after any API test the records
would never reach ``caplog``. Restore propagation and an unset level for the duration of each
adapter test and put the old values back.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator

import pytest


@pytest.fixture(autouse=True)
def _betai_logs_reach_caplog() -> Iterator[None]:
    logger = logging.getLogger("betai")
    propagate, level = logger.propagate, logger.level
    logger.propagate = True
    logger.setLevel(logging.NOTSET)
    yield
    logger.propagate = propagate
    logger.setLevel(level)
