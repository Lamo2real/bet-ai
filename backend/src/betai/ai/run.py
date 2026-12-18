"""One analyst job from start to finish. Never raises: every outcome is an :class:`AnalysisResult`.

Logs carry only the job id, provider, model, status, token counts and time taken. Never the fact
sheet, the question, the answer or a key.
"""

from __future__ import annotations

import logging
import time

from betai.ai.clients import ClientFactory, ModelError, ModelRequest, make_client
from betai.ai.facts import OUTPUT_SCHEMA, SYSTEM_PROMPT, build_user_message
from betai.ai.jobs import AnalysisJob, AnalysisResult, ResultFact
from betai.ai.keys import KeySource
from betai.ai.output import BadOutput, clean_output
from betai.core.ai_models import find_ai_model

log = logging.getLogger("betai.ai")


def run_job(job: AnalysisJob, keys: KeySource, clients: ClientFactory = make_client) -> AnalysisResult:
    started = time.monotonic()
    result = _run(job, keys, clients)
    log.info(
        "ai job finished",
        extra={
            "job_id": job.job_id,
            "provider": job.provider,
            "model": job.model_id,
            "status": result.status,
            "error_code": result.error_code,
            "input_tokens": result.input_tokens,
            "output_tokens": result.output_tokens,
            "ms": int((time.monotonic() - started) * 1000),
        },
    )
    return result


def _run(job: AnalysisJob, keys: KeySource, clients: ClientFactory) -> AnalysisResult:
    model = find_ai_model(job.model_id)
    if model is None or model.provider != job.provider:
        return AnalysisResult(status="FAILED", error_code="MODEL_UNAVAILABLE")
    try:
        key = keys.get(job.provider)
    except Exception:  # noqa: BLE001
        key = None
    if key is None:
        return AnalysisResult(status="NO_KEY", error_code="NO_KEY")
    facts = job.fact_list()
    request = ModelRequest(
        model_id=job.model_id,
        system=SYSTEM_PROMPT,
        user=build_user_message(facts, job.kind, job.question),
        schema=OUTPUT_SCHEMA,
    )
    try:
        reply = clients(job.provider, key).complete(request)
    except ModelError as e:
        status = "REFUSED" if e.code == "REFUSED" else "FAILED"
        return AnalysisResult(status=status, error_code=e.code, billed=e.billed)
    except Exception:  # noqa: BLE001 - an SDK surprise must not lose the job
        log.exception("ai client failed", extra={"job_id": job.job_id, "provider": job.provider})
        return AnalysisResult(status="FAILED", error_code="PROVIDER_ERROR")
    try:
        clean = clean_output(reply.text, facts)
    except BadOutput:
        return AnalysisResult(
            status="FAILED",
            error_code="BAD_ANSWER",
            served_by=reply.served_by,
            input_tokens=reply.input_tokens,
            output_tokens=reply.output_tokens,
            billed=True,
        )
    return AnalysisResult(
        status="DONE",
        facts=[ResultFact.model_validate(f) for f in clean.facts],
        inferences=clean.inferences,
        answer=clean.answer or None,
        hidden=clean.hidden,
        served_by=reply.served_by,
        input_tokens=reply.input_tokens,
        output_tokens=reply.output_tokens,
        billed=True,
    )
