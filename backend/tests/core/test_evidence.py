"""Evidence: bets needed, the CLV verdict, the shared bootstrap and the evidence figures."""

from __future__ import annotations

from decimal import Decimal

import pytest

from betai.core.bootstrap import Interval, mean_interval, yield_interval
from betai.core.decimals import RangeError
from betai.core.evidence import (
    MIN_CLV_SAMPLE,
    MIN_SETTLED_SAMPLE,
    PLANNING_EDGE,
    VERDICT_MIN_BETS,
    EvidenceBet,
    clv_verdict,
    evidence,
    required_bets,
)

D = Decimal

#: Words a verdict must never use: nothing here promises or guarantees profit.
BANNED = ("guarantee", "sure", "certain", "will make", "risk-free", "risk free")


def _iv(lo: str, hi: str) -> Interval:
    return Interval(D(lo), D(hi), 400, 1)


def test_thresholds_are_ordered_clv_lighter_than_roi() -> None:
    assert MIN_CLV_SAMPLE < MIN_SETTLED_SAMPLE < VERDICT_MIN_BETS


def test_required_bets_matches_the_report_example() -> None:
    # 4% edge at odds 2.0: about 2,500 bets before profit reaches two standard deviations.
    assert required_bets("0.04", "2.00") == 2496
    assert required_bets("0.04", "2.00", "1.96") == 2398


def test_required_bets_grows_with_odds_and_shrinks_with_edge() -> None:
    base = required_bets("0.04", "2.00")
    assert base is not None
    longer = required_bets("0.04", "4.00")
    bigger = required_bets("0.08", "2.00")
    assert longer is not None and longer > base
    assert bigger is not None and bigger < base


def test_required_bets_without_an_edge_or_impossible_edge_is_none() -> None:
    assert required_bets("0", "2.00") is None
    assert required_bets("-0.02", "2.00") is None
    # p = (1 + 1.5) / 2 > 1: not possible at these odds
    assert required_bets("1.5", "2.00") is None


def test_required_bets_rejects_bad_input() -> None:
    with pytest.raises(RangeError):
        required_bets("0.04", "1.00")
    with pytest.raises(RangeError):
        required_bets("0.04", "2.00", "0")
    with pytest.raises(TypeError):
        required_bets(0.04, "2.00")  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("n", "mean", "interval", "code"),
    [
        (0, None, None, "TOO_EARLY"),
        (499, "0.05", _iv("0.03", "0.07"), "TOO_EARLY"),
        (600, "-0.03", _iv("-0.05", "-0.01"), "NEGATIVE"),
        (600, "0.002", _iv("-0.004", "0.008"), "NO_EDGE"),
        (600, "0.01", _iv("0.004", "0.016"), "WEAK_POSITIVE"),
        (600, "0.034", _iv("0.02", "0.05"), "EDGE_LIKELY"),
        (600, "0.035", _iv("-0.001", "0.07"), "NO_EDGE"),
    ],
)
def test_clv_verdict_codes(n: int, mean: str | None, interval: Interval | None, code: str) -> None:
    v = clv_verdict(n, mean, interval)
    assert v.code == code
    assert v.bets == n and v.min_bets == VERDICT_MIN_BETS
    text = v.reason.lower()
    assert not any(word in text for word in BANNED)
    assert "—" not in v.reason and "–" not in v.reason and "--" not in v.reason


def test_clv_verdict_wording_is_plain_and_honest() -> None:
    early = clv_verdict(120, "0.021", _iv("0.01", "0.03"))
    assert early.reason.startswith("Too early to tell: 120 of about 500")
    assert "+2.1%" in early.reason and early.basis == "CLV"
    likely = clv_verdict(600, "0.034", _iv("0.02", "0.05"), fair=True)
    assert likely.basis == "FAIR_CLV" and "not a promise of profit" in likely.reason
    assert "between +2.0% and +5.0%" in likely.reason
    assert clv_verdict(600, "-0.03", _iv("-0.05", "-0.01")).reason.endswith("whatever the profit says.")
    assert clv_verdict(0, None, None).basis is None


def test_clv_verdict_custom_thresholds_and_bad_input() -> None:
    assert clv_verdict(50, "0.01", _iv("0.004", "0.016"), min_bets=50, strong="0.005").code == "EDGE_LIKELY"
    with pytest.raises(RangeError):
        clv_verdict(-1, None, None)
    with pytest.raises(RangeError):
        clv_verdict(10, "0.01", None, min_bets=0)


def test_bootstrap_lives_in_core_and_is_seeded() -> None:
    values = [D(v) / 100 for v in range(-5, 15)]
    a = mean_interval(values, seed=7, resamples=200)
    b = mean_interval(values, seed=7, resamples=200)
    c = mean_interval(values, seed=8, resamples=200)
    assert a == b and a is not None and c is not None and (a.lower, a.upper) != (c.lower, c.upper)
    assert a.lower < D("0.045") < a.upper
    assert mean_interval([D(1)]) is None
    y = yield_interval([D(10)] * 4, [D(10), D(-10), D(10), D(-10)], seed=1, resamples=200)
    assert y is not None and y.lower <= 0 <= y.upper
    # the evaluation package re-exports the same objects
    from betai.evaluation import stats

    assert stats.mean_interval is mean_interval and stats.Interval is Interval


def _bets(n: int, *, clv: str | None, fair: str | None, spread: int = 0) -> list[EvidenceBet]:
    out: list[EvidenceBet] = []
    for i in range(n):
        won = i % 2 == 0
        wiggle = D((i % 5) - 2) * spread / 1000
        out.append(
            EvidenceBet(
                stake=D("10.00"),
                profit=D("10.00") if won else D("-10.00"),
                odds=D("2.00"),
                won=won,
                clv=D(clv) + wiggle if clv is not None else None,
                fair_clv=D(fair) + wiggle if fair is not None else None,
                margin_at_close=D("0.05") if fair is not None else None,
            )
        )
    return out


def test_evidence_with_no_bets() -> None:
    e = evidence([])
    assert e.settled == 0 and e.avg_odds is None and e.bets_needed is None and e.progress is None
    assert e.roi_interval is None and e.win_rate_interval is None and e.clv_interval is None
    assert e.verdict.code == "TOO_EARLY" and e.beats_margin is None


def test_evidence_uses_the_planning_edge_until_clv_is_measured() -> None:
    e = evidence(_bets(5, clv=None, fair=None))
    assert e.bets_needed_basis == "PLANNING_EDGE" and e.bets_needed_edge == "0.0400"
    assert e.bets_needed == required_bets(PLANNING_EDGE, "2.00") == 2496
    assert e.progress == "0.0020"
    assert e.win_rate_interval is not None and e.avg_odds == "2.0000"


def test_evidence_prefers_fair_clv_and_measures_bets_needed() -> None:
    e = evidence(_bets(600, clv="0.08", fair="0.035", spread=10))
    assert e.verdict.basis == "FAIR_CLV" and e.verdict.code == "EDGE_LIKELY"
    assert e.fair_clv == "0.0350" and e.avg_clv == "0.0800" and e.avg_margin_at_close == "0.0500"
    assert e.beats_margin is True and e.clv_share_positive == "1.0000"
    assert e.bets_needed_basis == "MEASURED_CLV" and e.bets_needed_edge == "0.0350"
    assert e.bets_needed == required_bets("0.035", "2.00")
    assert e.progress is not None and D(e.progress) <= 1


def test_evidence_falls_back_to_raw_clv_when_fair_is_mostly_missing() -> None:
    bets = _bets(40, clv="0.01", fair=None) + _bets(5, clv="0.01", fair="-0.02")
    e = evidence(bets)
    assert e.verdict.basis == "CLV" and e.clv_count == 45 and e.fair_clv_count == 5
    # Five bets with a fair CLV are too few to say whether the margin is beaten.
    assert e.beats_margin is None
    assert evidence(_bets(10, clv="0.01", fair="-0.02")).beats_margin is False


def test_evidence_keeps_beats_margin_unknown_below_the_clv_sample() -> None:
    bets = _bets(10, clv="0.10", fair=None) + _bets(2, clv="0.10", fair="0.10")
    e = evidence(bets)
    assert e.clv_count == 12 and e.fair_clv_count == 2 and e.fair_clv == "0.1000"
    assert e.beats_margin is None


def test_too_early_reason_quotes_no_figure_below_the_clv_sample() -> None:
    one = evidence(_bets(1, clv="0.10", fair=None)).verdict
    assert one.code == "TOO_EARLY" and "%" not in one.reason and "So far" not in one.reason
    ten = evidence(_bets(10, clv="0.10", fair=None)).verdict
    assert "So far your odds are +10.0%" in ten.reason


def test_bets_needed_never_drops_below_the_planning_edge() -> None:
    # A large raw lead over a few bets must not shorten the road (report: profit is luck for long).
    raw = evidence(_bets(12, clv="0.15", fair=None))
    assert raw.bets_needed_basis == "PLANNING_EDGE" and raw.bets_needed == 2496
    big_fair = evidence(_bets(12, clv="0.20", fair="0.15"))
    assert big_fair.bets_needed_basis == "PLANNING_EDGE" and big_fair.bets_needed == 2496
    few_fair = evidence(_bets(5, clv="0.03", fair="0.01"))
    assert few_fair.bets_needed_basis == "PLANNING_EDGE"
    small = evidence(_bets(12, clv="0.06", fair="0.01"))
    assert small.bets_needed_basis == "MEASURED_CLV" and small.bets_needed_edge == "0.0100"
    assert small.bets_needed is not None and small.bets_needed > 2496


def test_evidence_negative_clv_keeps_the_planning_edge_and_says_negative() -> None:
    e = evidence(_bets(600, clv="-0.03", fair="-0.06", spread=10))
    assert e.verdict.code == "NEGATIVE" and e.bets_needed_basis == "PLANNING_EDGE"
    assert e.clv_share_positive == "0.0000"


def test_evidence_is_deterministic() -> None:
    bets = _bets(80, clv="0.01", fair="0.004", spread=20)
    assert evidence(bets) == evidence(bets)
