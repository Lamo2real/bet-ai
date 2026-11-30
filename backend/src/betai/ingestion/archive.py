"""Raw payload archive for dead letters (and, optionally, whole responses).

``RawArchive.put`` stores bytes under a relative key and returns a reference string that is saved in
the dead letter row. Implementations: in memory (tests), local files, and S3 (boto3 imported lazily,
so the package works without boto3 installed).
"""

from __future__ import annotations

import importlib
from pathlib import Path, PurePosixPath
from typing import Any, Protocol


class RawArchive(Protocol):
    def put(self, key: str, data: bytes, content_type: str = "application/json") -> str:
        """Store ``data`` and return a reference (a path or an s3:// URI)."""
        ...


def _safe_key(key: str) -> PurePosixPath:
    path = PurePosixPath(key)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise ValueError(f"unsafe archive key {key!r}")
    return path


class InMemoryRawArchive:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def put(self, key: str, data: bytes, content_type: str = "application/json") -> str:
        _safe_key(key)
        self.objects[key] = data
        return f"memory://{key}"


class LocalFileRawArchive:
    """Writes files below ``root``. Existing files are left alone (keys are content addressed)."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def put(self, key: str, data: bytes, content_type: str = "application/json") -> str:
        target = self._root.joinpath(*_safe_key(key).parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            target.write_bytes(data)
        return str(target)


class S3RawArchive:
    """Writes objects to ``s3://bucket/prefix/key``. boto3 is imported on first use only."""

    def __init__(self, bucket: str, prefix: str = "raw", client: Any | None = None) -> None:
        self._bucket = bucket
        self._prefix = prefix.strip("/")
        self._client = client

    def _s3(self) -> Any:
        if self._client is None:
            boto3 = importlib.import_module("boto3")
            self._client = boto3.client("s3")
        return self._client

    def put(self, key: str, data: bytes, content_type: str = "application/json") -> str:
        full = f"{self._prefix}/{_safe_key(key)}" if self._prefix else str(_safe_key(key))
        self._s3().put_object(
            Bucket=self._bucket,
            Key=full,
            Body=data,
            ContentType=content_type,
            ServerSideEncryption="AES256",
        )
        return f"s3://{self._bucket}/{full}"
