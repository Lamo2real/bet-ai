"""Local server: ``betai-api`` (or ``python -m betai.api.server``).

Reads ``HOST`` (default 127.0.0.1) and ``PORT`` (default 4000). Needs ``STAGE=local``; the first
start migrates the local database and, with ``SEED_DEMO`` (default true locally), builds the DEMO
data. An optional ``.env`` file in the current directory is read first (names and local values
only, never commit it).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def _load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def main() -> int:
    import uvicorn

    from betai.api.config import ConfigError, load_config

    _load_env_file(Path(".env"))
    try:
        cfg = load_config()
    except ConfigError as err:
        print(err, file=sys.stderr)
        return 1
    uvicorn.run("betai.api.app:create_app", factory=True, host=cfg.host, port=cfg.port, log_level="info")
    return 0


if __name__ == "__main__":
    sys.exit(main())
