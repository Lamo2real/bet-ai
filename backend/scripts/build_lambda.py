"""Build the Lambda deployment package ``backend/dist/api.zip``.

    python backend/scripts/build_lambda.py                 arm64 wheels (what Terraform deploys)
    python backend/scripts/build_lambda.py --arch x86_64   wheels for an x86_64 function
    python backend/scripts/build_lambda.py --skip-install   package only our own code (no network, for checks)

The zip holds, at its root: the runtime dependencies from ``[project].dependencies`` in
pyproject.toml (never the dev group), the ``betai`` package and the Alembic migrations (as
``migrations/``). The handler is ``betai.api.lambda_handler.handler``.

Dependencies are installed as Linux wheels for the Lambda architecture with
``pip install --platform manylinux2014_<arch> --only-binary=:all: --target``, so the build works
on Windows, macOS and Linux and never compiles anything. Terraform's API function uses arm64
(terraform/modules/api/main.tf), so arm64 is the default. This script needs only the Python
standard library and ``pip``. ``dist/`` is ignored by git.
"""

from __future__ import annotations

import argparse
import importlib.util
import shutil
import subprocess
import sys
import tomllib
import zipfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
DIST_DIR = BACKEND_DIR / "dist"
DEFAULT_OUT = DIST_DIR / "api.zip"
HANDLER_MODULE = "betai/api/lambda_handler.py"
PYTHON_VERSION = "3.13"

#: Lambda limits: 250 MB unzipped (including layers), 50 MB for a direct upload.
MAX_UNZIPPED = 250 * 1024 * 1024
MAX_ZIPPED = 50 * 1024 * 1024

PLATFORMS = {
    "arm64": ["manylinux2014_aarch64", "manylinux_2_28_aarch64", "manylinux_2_17_aarch64"],
    "x86_64": ["manylinux2014_x86_64", "manylinux_2_28_x86_64", "manylinux_2_17_x86_64"],
}

#: Never ship these (tests, bytecode, build metadata that only slows a cold start).
_SKIP_DIRS = {"__pycache__", "tests", "test", ".pytest_cache"}
_SKIP_SUFFIXES = (".pyc", ".pyo")


def runtime_requirements() -> list[str]:
    data = tomllib.loads((BACKEND_DIR / "pyproject.toml").read_text(encoding="utf-8"))
    return [str(d) for d in data["project"]["dependencies"]]


def _uv_command() -> list[str] | None:
    exe = shutil.which("uv")
    return [exe] if exe else None


def install_dependencies(target: Path, arch: str) -> None:
    requirements = runtime_requirements()
    print("Installing runtime dependencies:", ", ".join(requirements))
    if importlib.util.find_spec("pip") is not None:
        cmd = [
            sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-input",
            "--only-binary=:all:", "--implementation", "cp", "--python-version", PYTHON_VERSION,
            "--target", str(target),
        ]  # fmt: skip
        for platform in PLATFORMS[arch]:
            cmd += ["--platform", platform]
        subprocess.run([*cmd, *requirements], check=True)
        return
    # A uv-managed virtual environment has no pip. uv does the same job.
    uv = _uv_command()
    if uv is None:
        raise SystemExit("Neither pip nor uv is available. Run: python -m ensurepip, or pip install uv.")
    uv_platform = {"arm64": "aarch64-manylinux_2_28", "x86_64": "x86_64-manylinux_2_28"}[arch]
    subprocess.run(
        [
            *uv, "pip", "install", "--no-config", "--only-binary", ":all:", "--python-platform", uv_platform,
            "--python-version", PYTHON_VERSION, "--target", str(target), *requirements,
        ],
        check=True,
    )  # fmt: skip


def copy_tree(src: Path, dst: Path) -> None:
    def ignore(_dir: str, names: list[str]) -> set[str]:
        return {n for n in names if n in _SKIP_DIRS or n.endswith(_SKIP_SUFFIXES)}

    shutil.copytree(src, dst, ignore=ignore, dirs_exist_ok=True)


def prune(root: Path) -> None:
    for path in sorted(root.rglob("*"), reverse=True):
        if path.is_dir() and path.name in _SKIP_DIRS and path != root:
            shutil.rmtree(path, ignore_errors=True)
        elif path.is_file() and path.suffix in _SKIP_SUFFIXES:
            path.unlink()


def write_zip(root: Path, out: Path) -> int:
    """Deterministic zip: sorted names, fixed timestamps, normal permissions."""
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists():
        out.unlink()
    total = 0
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for path in sorted(p for p in root.rglob("*") if p.is_file()):
            rel = path.relative_to(root).as_posix()
            info = zipfile.ZipInfo(rel, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if path.suffix == ".so" else 0o644) << 16
            data = path.read_bytes()
            total += len(data)
            zf.writestr(info, data)
    return total


def build(out: Path, arch: str, skip_install: bool) -> Path:
    work = DIST_DIR / "build"
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)

    if not skip_install:
        install_dependencies(work, arch)
    copy_tree(BACKEND_DIR / "src" / "betai", work / "betai")
    # Not named "alembic": that directory belongs to the Alembic library installed above.
    copy_tree(BACKEND_DIR / "alembic", work / "migrations")
    prune(work)

    if not (work / "migrations" / "env.py").is_file():
        raise SystemExit("The migrations are missing from the package.")
    if not (work / HANDLER_MODULE).is_file():
        raise SystemExit(f"The handler module {HANDLER_MODULE} is missing from the package.")
    if not skip_install:
        for must_have in ("fastapi", "pydantic", "sqlalchemy", "psycopg", "mangum", "jwt"):
            if not (work / must_have).exists():
                raise SystemExit(f"The dependency {must_have!r} did not get installed into the package.")
        leaked = [
            d for d in ("pytest", "ruff", "mypy", "pixeltable_pgserver", "httpx") if (work / d).exists()
        ]
        if leaked:
            raise SystemExit(f"Dev dependencies must not be in the package: {', '.join(leaked)}")

    unzipped = write_zip(work, out)
    size = out.stat().st_size
    print(f"Wrote {out} ({size / 1_048_576:.1f} MB zipped, {unzipped / 1_048_576:.1f} MB unzipped).")
    if unzipped > MAX_UNZIPPED:
        raise SystemExit("The package is over the 250 MB Lambda limit.")
    if size > MAX_ZIPPED:
        print("Warning: over 50 MB, so Terraform must upload it through S3.", file=sys.stderr)
    print("Handler: betai.api.lambda_handler.handler")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--arch", choices=sorted(PLATFORMS), default="arm64", help="Lambda architecture")
    parser.add_argument(
        "--out", type=Path, default=DEFAULT_OUT, help="output zip (default: backend/dist/api.zip)"
    )
    parser.add_argument("--skip-install", action="store_true", help="package only our own code")
    args = parser.parse_args(argv)
    build(args.out, args.arch, args.skip_install)
    return 0


if __name__ == "__main__":
    sys.exit(main())
