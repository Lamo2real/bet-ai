"""Command line: ``python -m betai.evaluation backtest|report``.

python -m betai.evaluation backtest --dataset synthetic --seed 1 --out docs/reports/
python -m betai.evaluation backtest --walk-forward --folds 4 --window expanding
python -m betai.evaluation report                    # live paper trading, from the database
python -m betai.evaluation report --input docs/reports/X.json   # re-render a saved report
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from .backtest import BacktestConfig, run_backtest
from .baselines import DEFAULT_CONSENSUS_MIN_BOOKS
from .report import Report, Thresholds, build_report, write_report
from .synthetic import SyntheticConfig, generate
from .walkforward import WalkForwardConfig, walk_forward


def _backtest(args: argparse.Namespace) -> int:
    store = generate(SyntheticConfig(seed=args.seed, n_teams=args.teams, n_seasons=args.seasons))
    cfg = BacktestConfig(bankroll=args.bankroll, consensus_min_books=args.consensus_min_books)
    result = run_backtest(store, cfg)
    wf = None
    if args.walk_forward:
        wf = walk_forward(
            result.dataset.decisions,
            store.fixtures(),
            WalkForwardConfig(
                n_folds=args.folds,
                mode=args.window,
                purge_gap=cfg.purge_gap,
                fail_on_leakage=cfg.fail_on_leakage,
            ),
            seed=args.seed,
            resamples=args.resamples,
        )
    report = build_report(
        result.dataset,
        seed=args.seed,
        thresholds=Thresholds(resamples=args.resamples),
        headline_split="TEST",
        title=f"Backtest report: synthetic league, seed {args.seed}",
        walk_forward=wf,
    )
    name = args.name or f"BACKTEST_synthetic_seed{args.seed}"
    md, js = write_report(report, Path(args.out), name)
    print(f"Wrote {md} and {js}")
    print(report.data["banner"] or "")
    print(report.data["headline"]["verdict"])
    return 0


def _report(args: argparse.Namespace) -> int:
    if args.input:
        data = json.loads(Path(args.input).read_text(encoding="utf-8"))
        print(Report(data).to_markdown())
        return 0
    from betai.db.session import get_engine, get_session_factory

    from .paper import paper_report

    try:
        factory = get_session_factory(get_engine())
    except RuntimeError as exc:
        print(f"No database configured for the paper report: {exc}", file=sys.stderr)
        return 2
    with factory() as session:
        report = paper_report(session, seed=args.seed, thresholds=Thresholds(resamples=args.resamples))
    md, js = write_report(report, Path(args.out), args.name or "PAPER_TRADING")
    print(f"Wrote {md} and {js}")
    print(report.data["headline"]["verdict"])
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m betai.evaluation", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("backtest", "report"):
        p = sub.add_parser(name)
        p.add_argument("--seed", type=int, default=1)
        p.add_argument("--out", default="docs/reports/")
        p.add_argument("--name", default=None, help="file name without extension")
        p.add_argument("--resamples", type=int, default=1000, help="bootstrap resamples")
        if name == "backtest":
            p.add_argument(
                "--dataset",
                choices=["synthetic"],
                default="synthetic",
                help="only the synthetic (DEMO) dataset exists until licensed data is approved",
            )
            p.add_argument("--teams", type=int, default=12)
            p.add_argument("--seasons", type=int, default=2)
            p.add_argument("--bankroll", default="1000.00")
            p.add_argument(
                "--consensus-min-books",
                type=int,
                default=DEFAULT_CONSENSUS_MIN_BOOKS,
                help="fewest other bookmakers for the leave-one-out consensus benchmark",
            )
            p.add_argument("--walk-forward", action="store_true", help="add walk-forward folds to the report")
            p.add_argument("--folds", type=int, default=4, help="walk-forward test windows")
            p.add_argument("--window", choices=("expanding", "rolling"), default="expanding")
            p.set_defaults(func=_backtest)
        else:
            p.add_argument("--input", default=None, help="render a saved report JSON as Markdown")
            p.set_defaults(func=_report)
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
