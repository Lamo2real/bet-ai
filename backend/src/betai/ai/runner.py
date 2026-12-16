"""How the API hands a job to the analyst and picks up the result.

* :class:`QueueRunner` (AWS, ``AI_MODE=queue``): sends the job to the AI queue through the existing
  SQS endpoint and reads the result from S3 through the free S3 gateway endpoint. The API itself
  never talks to a model provider and holds no AI key. To tell a person whether a key has been
  added, it reads the small ``status/<provider>.json`` file the AI keys function writes (the API
  role has no Secrets Manager right at all).
* :class:`InlineRunner` (local, ``AI_MODE=inline``): runs the job in this process, keys from the
  environment or the local "AI keys" stand-in. Tests pass a fake client factory.
"""

from __future__ import annotations

import time
from typing import Any, Protocol

from betai.ai.clients import ClientFactory, make_client
from betai.ai.jobs import AnalysisJob, AnalysisResult
from betai.ai.keys import SECRET_SUFFIX, KeySource
from betai.ai.results import MemoryResults, ResultStore, S3Results, read_key_state
from betai.ai.run import run_job
from betai.core.ai_models import AiProvider

#: How long a "key set or not" answer from Secrets Manager is reused (seconds).
KEY_STATE_TTL = 60.0


class AnalystRunner(Protocol):
    def send(self, job: AnalysisJob) -> None: ...
    def fetch(self, job_id: str) -> AnalysisResult | None: ...
    def discard(self, job_id: str) -> None: ...
    def key_ready(self, provider: AiProvider) -> bool | None:
        """True when a key is set for ``provider``, False when not, None when unknown."""
        ...


class InlineRunner:
    def __init__(self, keys: KeySource, clients: ClientFactory = make_client) -> None:
        self.keys = keys
        self.clients = clients
        self.results: ResultStore = MemoryResults()

    def send(self, job: AnalysisJob) -> None:
        self.results.put(job.job_id, run_job(job, self.keys, self.clients))

    def fetch(self, job_id: str) -> AnalysisResult | None:
        return self.results.get(job_id)

    def discard(self, job_id: str) -> None:
        self.results.delete(job_id)

    def key_ready(self, provider: AiProvider) -> bool | None:
        try:
            return self.keys.get(provider) is not None
        except Exception:  # noqa: BLE001
            return None


class QueueRunner:
    def __init__(
        self,
        queue_url: str,
        bucket: str,
        *,
        sqs: Any = None,
        s3: Any = None,
        clock: Any = time.monotonic,
    ) -> None:
        if sqs is None or s3 is None:
            import boto3

            sqs = sqs or boto3.client("sqs")
            s3 = s3 or boto3.client("s3")
        self._sqs = sqs
        self._queue_url = queue_url
        self._s3 = s3
        self._bucket = bucket
        self._results = S3Results(bucket, s3)
        self._clock = clock
        self._key_state: dict[str, tuple[float, bool | None]] = {}

    def send(self, job: AnalysisJob) -> None:
        self._sqs.send_message(QueueUrl=self._queue_url, MessageBody=job.model_dump_json(by_alias=True))

    def fetch(self, job_id: str) -> AnalysisResult | None:
        return self._results.get(job_id)

    def discard(self, job_id: str) -> None:
        self._results.delete(job_id)

    def key_ready(self, provider: AiProvider) -> bool | None:
        cached = self._key_state.get(provider)
        if cached is not None and self._clock() - cached[0] < KEY_STATE_TTL:
            return cached[1]
        state: bool | None
        try:
            state = read_key_state(self._s3, self._bucket, SECRET_SUFFIX[provider])
        except Exception:  # noqa: BLE001 - unknown is shown as unknown, never as an error
            state = None
        self._key_state[provider] = (self._clock(), state)
        return state
