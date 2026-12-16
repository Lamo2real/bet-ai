"""Where finished results wait until the API picks them up.

On AWS: ``results/<job id>.json`` in a private S3 bucket (encrypted, public access blocked, deleted
after one day by a lifecycle rule). The analyst writes, the API reads and deletes. Locally: memory.

The same bucket holds ``status/<provider>.json``, ``{"set": true}`` or ``{"set": false}``, written by
the AI keys function when the administrator saves or clears a key. The API reads it to tell people
in Settings whether their chosen provider has a key, without any Secrets Manager right of its own.
It never holds a key or any part of one.
"""

from __future__ import annotations

import json
import threading
from typing import Any, Protocol

from betai.ai.jobs import AnalysisResult


class ResultStore(Protocol):
    def exists(self, job_id: str) -> bool: ...
    def put(self, job_id: str, result: AnalysisResult) -> None: ...
    def get(self, job_id: str) -> AnalysisResult | None: ...
    def delete(self, job_id: str) -> None: ...


def _key(job_id: str) -> str:
    return f"results/{job_id}.json"


class MemoryResults:
    def __init__(self) -> None:
        self._items: dict[str, AnalysisResult] = {}
        self._lock = threading.Lock()

    def exists(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._items

    def put(self, job_id: str, result: AnalysisResult) -> None:
        with self._lock:
            self._items[job_id] = result

    def get(self, job_id: str) -> AnalysisResult | None:
        with self._lock:
            return self._items.get(job_id)

    def delete(self, job_id: str) -> None:
        with self._lock:
            self._items.pop(job_id, None)


def _missing(e: Exception) -> bool:
    code = getattr(e, "response", {}).get("Error", {}).get("Code") if hasattr(e, "response") else None
    return code in ("404", "NoSuchKey", "NotFound")


class S3Results:
    def __init__(self, bucket: str, client: Any) -> None:
        self._bucket = bucket
        self._s3 = client

    def exists(self, job_id: str) -> bool:
        try:
            self._s3.head_object(Bucket=self._bucket, Key=_key(job_id))
        except Exception as e:
            if _missing(e):
                return False
            raise
        return True

    def put(self, job_id: str, result: AnalysisResult) -> None:
        body = json.dumps(result.model_dump(by_alias=True, mode="json")).encode("utf-8")
        self._s3.put_object(Bucket=self._bucket, Key=_key(job_id), Body=body, ContentType="application/json")

    def get(self, job_id: str) -> AnalysisResult | None:
        try:
            res = self._s3.get_object(Bucket=self._bucket, Key=_key(job_id))
        except Exception as e:
            if _missing(e):
                return None
            raise
        return AnalysisResult.model_validate_json(res["Body"].read())

    def delete(self, job_id: str) -> None:
        self._s3.delete_object(Bucket=self._bucket, Key=_key(job_id))


def status_key(slug: str) -> str:
    return f"status/{slug}.json"


def write_key_state(s3: Any, bucket: str, slug: str, is_set: bool) -> None:
    body = json.dumps({"set": is_set}).encode("utf-8")
    s3.put_object(Bucket=bucket, Key=status_key(slug), Body=body, ContentType="application/json")


def read_key_state(s3: Any, bucket: str, slug: str) -> bool:
    """True or False from the status file. A missing file means no key was ever saved (False)."""
    try:
        res = s3.get_object(Bucket=bucket, Key=status_key(slug))
    except Exception as e:
        if _missing(e):
            return False
        raise
    data = json.loads(res["Body"].read())
    return isinstance(data, dict) and data.get("set") is True
