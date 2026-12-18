"""The analyst Lambda: ``betai.ai.handler.handler``, triggered by the AI queue (batch size 1).

It runs OUTSIDE the private network (the API Lambda has no internet route, see ADR 0020) and has
no database access. It can read the two AI key secrets, read and delete messages on its own queue
and write results to its own bucket. Nothing else: no bookmaker secrets, no adapters, no database.

It never raises and never reports a batch item failure, so SQS never delivers a job twice (a second
delivery would be a second paid model call). If a result already exists for the job id, the job is
skipped. A job received after its deadline (``notAfterUtc``) is not run: the API has already told
the person it timed out, so a model call would cost money for an answer nobody reads. A job that
cannot be read is dropped and logged by message id only.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
from collections.abc import Callable
from typing import Any

from betai.ai.clients import ClientFactory, make_client
from betai.ai.jobs import AnalysisJob, AnalysisResult
from betai.ai.keys import KeySource, SecretsManagerKeys
from betai.ai.results import ResultStore, S3Results
from betai.ai.run import run_job

log = logging.getLogger("betai.ai")


def handle(
    event: dict[str, Any],
    keys: KeySource,
    results: ResultStore,
    clients: ClientFactory = make_client,
    clock: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC),
) -> dict[str, Any]:
    for record in event.get("Records") or []:
        message_id = str(record.get("messageId", "?"))
        try:
            job = AnalysisJob.model_validate_json(record.get("body") or "")
        except Exception:  # noqa: BLE001
            log.warning("ai job could not be read, dropped", extra={"message_id": message_id})
            continue
        try:
            if results.exists(job.job_id):
                log.info("ai job already answered, skipped", extra={"job_id": job.job_id})
                continue
            if job.expired(clock()):
                log.info("ai job past its deadline, not run", extra={"job_id": job.job_id})
                result = AnalysisResult(status="FAILED", error_code="TIMEOUT")
            else:
                result = run_job(job, keys, clients)
        except Exception:  # noqa: BLE001
            log.exception("ai job failed", extra={"job_id": job.job_id})
            result = AnalysisResult(status="FAILED", error_code="PROVIDER_ERROR")
        try:
            results.put(job.job_id, result)
        except Exception:  # noqa: BLE001 - the API times the job out after a few minutes
            log.exception("ai result could not be stored", extra={"job_id": job.job_id})
    return {"batchItemFailures": []}


_state: dict[str, Any] = {}


def handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    """Lambda entry point. Clients are built once per container."""
    if not _state:
        import boto3

        logging.getLogger().setLevel(logging.INFO)
        _state["keys"] = SecretsManagerKeys(os.environ["AI_SECRET_PREFIX"], boto3.client("secretsmanager"))
        _state["results"] = S3Results(os.environ["AI_RESULTS_BUCKET"], boto3.client("s3"))
    return handle(event, _state["keys"], _state["results"])
