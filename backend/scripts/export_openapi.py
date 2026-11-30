"""Write the OpenAPI document of the FastAPI app to ``backend/openapi.json``.

The file is the single source of truth for the web app's TypeScript types. It is committed and CI
fails when it is out of date, so the output must be deterministic: keys are sorted, the indent is
fixed, line endings are LF on every platform, and nothing reads the clock, the network or a
database.

    python scripts/export_openapi.py            write backend/openapi.json
    python scripts/export_openapi.py --check    exit 1 when the committed file is out of date
    python scripts/export_openapi.py --out PATH write somewhere else
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
DEFAULT_OUT = BACKEND_DIR / "openapi.json"


def build_document() -> str:
    # The app refuses dev sign-in outside the local stage; exporting needs no sign-in at all.
    os.environ["STAGE"] = "local"
    os.environ["AUTH_MODE"] = "dev"
    os.environ["SEED_DEMO"] = "false"
    os.environ["LOG_LEVEL"] = "silent"
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("DB_HOST", None)
    sys.path.insert(0, str(BACKEND_DIR / "src"))

    from betai.api.app import create_app

    schema = create_app().openapi()
    return json.dumps(schema, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--out", type=Path, default=DEFAULT_OUT, help="output file (default: backend/openapi.json)"
    )
    parser.add_argument("--check", action="store_true", help="do not write; fail if the file differs")
    args = parser.parse_args(argv)

    document = build_document()
    if args.check:
        current = args.out.read_text(encoding="utf-8") if args.out.exists() else ""
        if current.replace("\r\n", "\n") != document:
            print(f"{args.out} is out of date. Run: python scripts/export_openapi.py", file=sys.stderr)
            return 1
        print(f"{args.out} is up to date.")
        return 0
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(document)
    print(f"Wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
