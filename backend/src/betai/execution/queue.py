"""The execution queue message and the sender the API uses on AWS (``EXECUTION_HANDOFF=queue``).

A message carries ONE thing: the id of a bet intent that is already stored as SUBMISSION_PENDING.
Odds, stake, market and user are never in the message and never read from it: the worker loads
everything from the database (docs/SECURITY.md, threat "fake intent injected into the queue").
Extra fields in a message are ignored.

Sending is a single ``SendMessage`` call with short timeouts. An SQS retry inside botocore can only
produce a duplicate message, and a duplicate never submits twice (the worker's submit claim).
Nothing here talks to a bookmaker.
"""

from __future__ import annotations

import importlib
import json
import re
from typing import Any

#: Shape of an intent id (``betai.util.new_id`` makes UUIDs). Anything else is refused.
_INTENT_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")


def build_message(intent_id: str) -> str:
    """The message body for one intent: ``{"intentId": "<id>"}`` and nothing else."""
    if not _INTENT_ID.match(intent_id):
        raise ValueError("Not a bet intent id.")
    return json.dumps({"intentId": intent_id}, separators=(",", ":"))


def parse_message(body: object) -> str | None:
    """The intent id from a message body, or None when the body is not a valid message.

    Only ``intentId`` is read. Every other field (a stake, odds, a user) is ignored on purpose.
    """
    if not isinstance(body, str) or len(body) > 4096:
        return None
    try:
        data = json.loads(body)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    intent_id = data.get("intentId")
    if not isinstance(intent_id, str) or not _INTENT_ID.match(intent_id):
        return None
    return intent_id


class SqsIntentHandoff:
    """Sends the intent id to the execution queue. ``client`` is injectable (tests use a fake)."""

    def __init__(self, queue_url: str, client: Any = None) -> None:
        self.queue_url = queue_url
        self._client = client

    def _sqs(self) -> Any:
        if self._client is None:
            # Imported lazily (like ``betai.db.session``): only the API on AWS ever sends.
            boto3 = importlib.import_module("boto3")
            config_cls = importlib.import_module("botocore.config").Config
            # Well below the API Lambda timeout (29 s). Region comes from the Lambda environment.
            retries: Any = {"max_attempts": 2, "mode": "standard"}
            config = config_cls(connect_timeout=2, read_timeout=5, retries=retries)
            self._client = boto3.client("sqs", config=config)
        return self._client

    def send(self, intent_id: str) -> None:
        self._sqs().send_message(QueueUrl=self.queue_url, MessageBody=build_message(intent_id))
