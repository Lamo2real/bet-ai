"""Bet execution worker (AWS Lambda behind the execution SQS queue).

Placeholder. In paper mode, bets are placed inside the Dashboard API by the paper adapter
(``betai.services.execution``). Real-money execution, with its own IAM role and bookmaker
secrets, is built in Stage 7 only, after a verified official bookmaker API exists. Until then this
handler refuses every message, so nothing can ever be placed through it.
"""

from __future__ import annotations

from typing import Any, NoReturn

EXECUTION_DISABLED_MESSAGE = "The bet execution worker is not enabled until Stage 7. No bet was placed."


def handler(event: Any = None, context: Any = None) -> NoReturn:
    raise RuntimeError(EXECUTION_DISABLED_MESSAGE)
