"""The AI analyst service: ask for an AI read of a pick, or a follow-up answer, and pick it up.

Read only, by design (ADR 0020). This module may read a pick, the person's settings and the AI
tables, and write only the AI tables. It never imports the bet execution service, the adapters,
the risk code or a settings writer (``tests/ai/test_ai_boundaries.py``), so nothing it does can create
a bet intent, place a bet, or change a stake, a limit or a setting.

Cost is bounded twice: a per-person daily cap and a total monthly cap (``ai_limits``), reserved
atomically under a row lock before a job is sent, and given back when no model was called (no key,
or the provider never answered). The question a person types is sent to the provider and never
stored.
"""

from __future__ import annotations

import datetime as dt
import logging
from typing import Annotated, Any, Literal

from pydantic import Field
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from betai.ai.facts import MAX_QUESTION_CHARS, AnalysisKind, build_fact_sheet
from betai.ai.jobs import AnalysisJob, AnalysisResult, JobFact
from betai.ai.runner import AnalystRunner
from betai.api.errors import ApiHttpError, bad_request, not_found
from betai.core.ai_models import AI_PROVIDER_KEYS, AiProvider, find_ai_model
from betai.core.schemas import CamelModel
from betai.db import models as m
from betai.services.basics import audit
from betai.services.recommendations import get_recommendation
from betai.services.settings import get_settings
from betai.util import iso, iso_or_none, new_id

log = logging.getLogger("betai.ai")

DISCLAIMER = "AI written, can be wrong, not financial advice."
DEFAULT_DAILY_PER_PERSON = 20
DEFAULT_MONTHLY_TOTAL = 300
#: A finished read of the same pick by the same model is reused for this long (no new request),
#: unless the pick's odds, lineup or stats were checked again after that read was written.
READ_REUSE = dt.timedelta(hours=6)
#: A job with no result after this long is closed as FAILED (TIMEOUT).
JOB_TIMEOUT = dt.timedelta(minutes=3)
#: The analyst skips a job it receives later than this after it was sent (a little before
#: JOB_TIMEOUT, so a job is never run once the page has been told it timed out).
JOB_DEADLINE = JOB_TIMEOUT - dt.timedelta(seconds=20)

AnalysisStatus = Literal["PENDING", "DONE", "NO_KEY", "REFUSED", "FAILED"]

#: Plain words for every result that is not DONE.
MESSAGES: dict[str, str] = {
    "NO_KEY": "Your administrator has not added a key for this provider yet.",
    "BAD_KEY": "The key for this provider was refused. Ask your administrator to check it.",
    "MODEL_UNAVAILABLE": "This AI model is not available right now. Try another one in Settings.",
    "PROVIDER_BUSY": "The AI provider is busy. Try again in a minute.",
    "PROVIDER_REJECTED": "The AI provider did not accept this request. Try another model.",
    "PROVIDER_ERROR": "The AI provider had a problem. Try again later.",
    "PROVIDER_UNREACHABLE": "We could not reach the AI provider. Try again later.",
    "PROVIDER_TIMEOUT": "The AI provider took too long to answer. Try again later.",
    "REFUSED": "The AI declined to answer this one. The rule-based reasons above still apply.",
    "TOO_LONG": "The AI's answer was too long and was cut off. Try again, or ask a shorter question.",
    "BAD_ANSWER": "The AI's answer could not be read. Try again.",
    "TIMEOUT": "The AI took too long to answer. Try again.",
}
#: No model was called for these, so the request is given back to the caps.
_NOT_CALLED = {"NO_KEY", "MODEL_UNAVAILABLE", "BAD_KEY", "PROVIDER_BUSY", "PROVIDER_UNREACHABLE"}


class AnalysisRequest(CamelModel):
    kind: AnalysisKind
    #: Only for ``QUESTION``. Do not type personal details: the question is sent to the AI provider.
    question: Annotated[str, Field(max_length=MAX_QUESTION_CHARS)] | None = None


class AnalysisFact(CamelModel):
    #: The fact sheet key the AI cited (checked: unknown keys are dropped).
    key: str
    label: str
    #: The pick's own value for this key, taken from the fact sheet (not from the AI's words).
    value: str = ""
    #: The AI's words about this fact. Shown as a note, never as the fact itself.
    text: str


class Analysis(CamelModel):
    id: str
    recommendation_id: str
    kind: AnalysisKind
    status: AnalysisStatus
    provider: AiProvider
    model_id: str
    model_name: str
    #: The model that actually answered. A Claude refusal fallback can answer with another model.
    served_by: str | None
    facts: list[AnalysisFact]
    inferences: list[str]
    answer: str | None
    #: How many items were hidden because they named unknown data, claimed a sure result or held a link.
    hidden: int
    #: Plain words when the status is not DONE or PENDING.
    message: str | None
    #: True when an earlier read was reused (it did not count against the caps).
    reused: bool
    created_at_utc: str
    finished_at_utc: str | None
    disclaimer: str


class AiKeyReady(CamelModel):
    provider: AiProvider
    #: True when the administrator has added a key for this provider, False when not, None when unknown.
    ready: bool | None


class AiUsageToday(CamelModel):
    #: False when the AI analyst is turned off on this server.
    enabled: bool
    model_id: str | None
    used_today: int
    daily_limit: int
    #: Whether each provider has a key. Never the key, never its last characters.
    keys: list[AiKeyReady] = []


class AiModelUsage(CamelModel):
    model_id: str
    requests: int
    input_tokens: int
    output_tokens: int


class AiLimitsView(CamelModel):
    daily_per_person: int
    monthly_total: int
    used_this_month: int
    used_today: int
    by_model_this_month: list[AiModelUsage]
    updated_at_utc: str


class AiLimitsPatch(CamelModel):
    daily_per_person: Annotated[int, Field(ge=0, le=500)] | None = None
    monthly_total: Annotated[int, Field(ge=0, le=100000)] | None = None


# ---------------------------------------------------------------------------
# Caps
# ---------------------------------------------------------------------------


def _limits_row(session: Session, *, lock: bool) -> m.AiLimits:
    session.execute(
        pg_insert(m.AiLimits)
        .values(id=1, daily_per_person=DEFAULT_DAILY_PER_PERSON, monthly_total=DEFAULT_MONTHLY_TOTAL)
        .on_conflict_do_nothing()
    )
    stmt = select(m.AiLimits).where(m.AiLimits.id == 1)
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    return session.scalars(stmt).one()


def _month_start(day: dt.date) -> dt.date:
    return day.replace(day=1)


def _used(session: Session, *, day: dt.date, user_id: str | None = None, month: bool = False) -> int:
    stmt = select(func.coalesce(func.sum(m.AiUsageDaily.requests), 0))
    if month:
        stmt = stmt.where(m.AiUsageDaily.day_utc >= _month_start(day), m.AiUsageDaily.day_utc <= day)
    else:
        stmt = stmt.where(m.AiUsageDaily.day_utc == day)
    if user_id is not None:
        stmt = stmt.where(m.AiUsageDaily.user_id == user_id)
    return int(session.scalar(stmt) or 0)


def _count(session: Session, user_id: str, day: dt.date, model_id: str, delta: int) -> None:
    session.execute(
        pg_insert(m.AiUsageDaily)
        .values(user_id=user_id, day_utc=day, model_id=model_id, requests=max(delta, 0))
        .on_conflict_do_update(
            index_elements=["user_id", "day_utc", "model_id"],
            set_={"requests": func.greatest(m.AiUsageDaily.requests + delta, 0)},
        )
    )


def _add_tokens(session: Session, row: m.AiAnalysis, result: AnalysisResult) -> None:
    if not (result.input_tokens or result.output_tokens):
        return
    day = row.created_at.astimezone(dt.UTC).date()
    session.execute(
        update(m.AiUsageDaily)
        .where(
            m.AiUsageDaily.user_id == row.user_id,
            m.AiUsageDaily.day_utc == day,
            m.AiUsageDaily.model_id == row.model_id,
        )
        .values(
            input_tokens=m.AiUsageDaily.input_tokens + result.input_tokens,
            output_tokens=m.AiUsageDaily.output_tokens + result.output_tokens,
        )
    )


def _reserve(session: Session, user_id: str, model_id: str, now: dt.datetime) -> None:
    """Count one request, or refuse with 429 when a cap is reached. Holds the limits row lock."""
    limits = _limits_row(session, lock=True)  # one writer at a time: the check and the count are atomic
    day = now.astimezone(dt.UTC).date()
    if _used(session, day=day, month=True) >= limits.monthly_total:
        raise ApiHttpError(
            429,
            "AI_MONTHLY_LIMIT",
            "The AI analyst has reached this month's limit for everyone. It starts again next month.",
        )
    if _used(session, day=day, user_id=user_id) >= limits.daily_per_person:
        raise ApiHttpError(
            429,
            "AI_DAILY_LIMIT",
            "You have used all your AI reads for today. They start again tomorrow (UTC).",
        )
    _count(session, user_id, day, model_id, 1)


def _give_back(session: Session, row: m.AiAnalysis) -> None:
    if row.counted:
        _count(session, row.user_id, row.created_at.astimezone(dt.UTC).date(), row.model_id, -1)
        row.counted = False


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------


def _view(row: m.AiAnalysis, *, reused: bool = False) -> Analysis:
    model = find_ai_model(row.model_id)
    result: dict[str, Any] = row.result or {}
    status: AnalysisStatus = row.status  # type: ignore[assignment]
    message = None
    if status not in ("DONE", "PENDING"):
        message = MESSAGES.get(row.error_code or "", MESSAGES["PROVIDER_ERROR"])
    return Analysis(
        id=row.id,
        recommendation_id=row.recommendation_id,
        kind=row.kind,  # type: ignore[arg-type]
        status=status,
        provider=row.provider,  # type: ignore[arg-type]
        model_id=row.model_id,
        model_name=model.display_name if model else row.model_id,
        served_by=row.served_by,
        facts=[AnalysisFact.model_validate(f) for f in result.get("facts", [])],
        inferences=list(result.get("inferences", [])),
        answer=result.get("answer"),
        hidden=int(result.get("hidden", 0)),
        message=message,
        reused=reused,
        created_at_utc=iso(row.created_at),
        finished_at_utc=iso_or_none(row.finished_at),
        disclaimer=DISCLAIMER,
    )


# ---------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------


def _off() -> ApiHttpError:
    return ApiHttpError(
        503, "AI_OFF", "The AI analyst is turned off for now. Your administrator can turn it on."
    )


def request_analysis(
    session: Session,
    user_id: str,
    rec_id: str,
    body: AnalysisRequest,
    now: dt.datetime,
    runner: AnalystRunner | None,
) -> Analysis:
    """Send a job for an AI read (or answer) of one of the person's picks. Returns the analysis row."""
    if runner is None:
        raise _off()
    question = (body.question or "").strip()
    if body.kind == "QUESTION" and not question:
        raise bad_request("Type a question first.")
    if body.kind == "READ" and question:
        raise bad_request("A read takes no question. Ask it as a follow-up instead.")

    rec = get_recommendation(session, user_id, rec_id, now)  # 404 when it is not this person's pick
    model = find_ai_model(get_settings(session, user_id).picks.ai_model)
    if model is None:
        raise ApiHttpError(
            409, "AI_NO_MODEL", "Choose an AI model first: Settings, Picks & Strategy, AI analyst."
        )

    # Take the limits lock first: the reuse check and the count are one atomic step, so two quick
    # READ requests cannot both miss the reuse and both cost money.
    while True:
        _limits_row(session, lock=True)
        if body.kind != "READ":
            break
        recent = session.scalars(
            select(m.AiAnalysis)
            .where(
                m.AiAnalysis.user_id == user_id,
                m.AiAnalysis.recommendation_id == rec_id,
                m.AiAnalysis.kind == "READ",
                m.AiAnalysis.model_id == model.id,
                m.AiAnalysis.status.in_(("DONE", "PENDING")),
                m.AiAnalysis.created_at >= max(now - READ_REUSE, _data_checked_at(rec)),
            )
            .order_by(m.AiAnalysis.created_at.desc())
        ).first()
        if recent is None:
            break  # the limits lock is held: reserve and send
        pending = recent.status == "PENDING"
        view = _view(recent, reused=True)
        session.commit()  # releases the limits lock
        if not pending:
            return view
        # Look for the answer without the limits lock: ``_refresh`` locks the analysis row, and a
        # slow look must not hold up everyone else.
        view = _refresh(session, recent, now, runner)
        if view.status != "FAILED":
            return view.model_copy(update={"reused": True})
        # It failed, so no answer is coming: check again under the lock and send a new one.

    _reserve(session, user_id, model.id, now)
    row = m.AiAnalysis(
        id=new_id(),
        user_id=user_id,
        recommendation_id=rec_id,
        kind=body.kind,
        provider=model.provider,
        model_id=model.id,
        status="PENDING",
        counted=True,
        created_at=now,
    )
    session.add(row)
    session.commit()

    job = AnalysisJob(
        job_id=row.id,
        kind=body.kind,
        provider=model.provider,
        model_id=model.id,
        facts=[JobFact(key=f.key, label=f.label, value=f.value) for f in build_fact_sheet(rec)],
        question=question or None,
        not_after_utc=iso(now + JOB_DEADLINE),
    )
    try:
        runner.send(job)
    except Exception:
        log.exception("ai job could not be sent", extra={"job_id": row.id})
        row.status, row.error_code, row.finished_at = "FAILED", "PROVIDER_UNREACHABLE", now
        _give_back(session, row)
        session.commit()
        raise ApiHttpError(
            503, "AI_UNAVAILABLE", "The AI analyst is not reachable right now. Try again."
        ) from None
    log.info("ai job sent", extra={"job_id": row.id, "provider": model.provider, "model": model.id})
    return _refresh(session, row, now, runner)


def _data_checked_at(rec: Any) -> dt.datetime:
    """The latest time the pick's odds, lineup or stats were checked (a read older than this is stale)."""
    latest = dt.datetime.min.replace(tzinfo=dt.UTC)
    for value in (rec.quote.captured_at_utc, rec.freshness.lineup_at_utc, rec.freshness.stats_at_utc):
        if not value:
            continue
        try:
            at = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            continue
        at = at if at.tzinfo else at.replace(tzinfo=dt.UTC)
        latest = max(latest, at)
    return latest


def _refresh(session: Session, row: m.AiAnalysis, now: dt.datetime, runner: AnalystRunner | None) -> Analysis:
    """For a PENDING row: pick up the result if it is there, or time the job out.

    The row is locked and read again first, so two polls at the same time (two tabs) apply a
    result once: the second one waits, then sees the row is no longer PENDING.
    """
    if row.status != "PENDING" or runner is None:
        return _view(row)
    row = session.scalars(
        select(m.AiAnalysis)
        .where(m.AiAnalysis.id == row.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).one()
    if row.status != "PENDING":
        view = _view(row)
        session.commit()
        return view
    result = runner.fetch(row.id)
    if result is None:
        if now - row.created_at > JOB_TIMEOUT:
            row.status, row.error_code, row.finished_at = "FAILED", "TIMEOUT", now
        view = _view(row)
        session.commit()  # releases the row lock
        return view
    row.status = result.status
    row.error_code = result.error_code
    row.served_by = result.served_by
    row.input_tokens, row.output_tokens = result.input_tokens, result.output_tokens
    row.finished_at = now
    if result.status == "DONE":
        row.result = {
            "facts": [f.model_dump(by_alias=True) for f in result.facts],
            "inferences": result.inferences,
            "answer": result.answer,
            "hidden": result.hidden,
        }
    _add_tokens(session, row, result)
    if not result.billed and (result.error_code in _NOT_CALLED or result.status == "NO_KEY"):
        _give_back(session, row)
    session.commit()
    try:
        runner.discard(row.id)
    except Exception:  # noqa: BLE001 - the bucket deletes it after a day anyway
        log.warning("ai result could not be deleted", extra={"job_id": row.id})
    return _view(row)


def get_analysis(
    session: Session,
    user_id: str,
    rec_id: str,
    analysis_id: str,
    now: dt.datetime,
    runner: AnalystRunner | None,
) -> Analysis:
    row = session.scalars(
        select(m.AiAnalysis).where(
            m.AiAnalysis.id == analysis_id,
            m.AiAnalysis.user_id == user_id,
            m.AiAnalysis.recommendation_id == rec_id,
        )
    ).first()
    if row is None:
        raise not_found("AI read")
    return _refresh(session, row, now, runner)


def latest_analyses(session: Session, user_id: str, rec_id: str, limit: int = 5) -> list[Analysis]:
    rows = session.scalars(
        select(m.AiAnalysis)
        .where(m.AiAnalysis.user_id == user_id, m.AiAnalysis.recommendation_id == rec_id)
        .order_by(m.AiAnalysis.created_at.desc())
        .limit(limit)
    ).all()
    return [_view(r) for r in rows]


def usage_today(
    session: Session, user_id: str, now: dt.datetime, runner: AnalystRunner | None
) -> AiUsageToday:
    limits = _limits_row(session, lock=False)
    session.commit()
    model = find_ai_model(get_settings(session, user_id).picks.ai_model)
    return AiUsageToday(
        enabled=runner is not None,
        model_id=model.id if model else None,
        used_today=_used(session, day=now.astimezone(dt.UTC).date(), user_id=user_id),
        daily_limit=limits.daily_per_person,
        keys=[AiKeyReady(provider=p, ready=_key_ready(runner, p)) for p in AI_PROVIDER_KEYS],
    )


def _key_ready(runner: AnalystRunner | None, provider: AiProvider) -> bool | None:
    check = getattr(runner, "key_ready", None)
    if check is None:
        return None
    try:
        result = check(provider)
    except Exception:  # noqa: BLE001
        return None
    return result if isinstance(result, bool) else None


# ---------------------------------------------------------------------------
# Administrator: caps and usage
# ---------------------------------------------------------------------------


def limits_view(session: Session, now: dt.datetime) -> AiLimitsView:
    limits = _limits_row(session, lock=False)
    session.commit()
    day = now.astimezone(dt.UTC).date()
    rows = session.execute(
        select(
            m.AiUsageDaily.model_id,
            func.sum(m.AiUsageDaily.requests),
            func.sum(m.AiUsageDaily.input_tokens),
            func.sum(m.AiUsageDaily.output_tokens),
        )
        .where(m.AiUsageDaily.day_utc >= _month_start(day), m.AiUsageDaily.day_utc <= day)
        .group_by(m.AiUsageDaily.model_id)
        .order_by(m.AiUsageDaily.model_id)
    ).all()
    return AiLimitsView(
        daily_per_person=limits.daily_per_person,
        monthly_total=limits.monthly_total,
        used_this_month=_used(session, day=day, month=True),
        used_today=_used(session, day=day),
        by_model_this_month=[
            AiModelUsage(
                model_id=r[0],
                requests=int(r[1] or 0),
                input_tokens=int(r[2] or 0),
                output_tokens=int(r[3] or 0),
            )
            for r in rows
        ],
        updated_at_utc=iso(limits.updated_at),
    )


def change_limits(session: Session, admin_id: str, patch: AiLimitsPatch, now: dt.datetime) -> AiLimitsView:
    limits = _limits_row(session, lock=True)
    before = {"dailyPerPerson": limits.daily_per_person, "monthlyTotal": limits.monthly_total}
    if patch.daily_per_person is not None:
        limits.daily_per_person = patch.daily_per_person
    if patch.monthly_total is not None:
        limits.monthly_total = patch.monthly_total
    limits.updated_at, limits.updated_by = now, admin_id
    audit(
        session,
        user_id=admin_id,
        actor=f"admin:{admin_id}",
        action="AI_LIMITS_CHANGED",
        detail="The administrator changed the AI analyst limits.",
        at=now,
        entity_type="ai_limits",
        entity_id="1",
        data={
            "before": before,
            "after": {"dailyPerPerson": limits.daily_per_person, "monthlyTotal": limits.monthly_total},
        },
    )
    session.commit()
    return limits_view(session, now)
