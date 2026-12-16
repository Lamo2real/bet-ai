"""The job the API sends to the analyst, and the result the analyst sends back, as data.

The job holds the fact sheet and, for a follow-up, the person's question. It never holds a user id,
a name or an email. It travels on an encrypted SQS queue; the result is a small JSON file in a
private, encrypted S3 bucket that deletes it after a day (the API copies it into the database).
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

from betai.ai.facts import MAX_QUESTION_CHARS, AnalysisKind, Fact
from betai.core.ai_models import AiProvider
from betai.core.schemas import CamelModel

ResultStatus = Literal["DONE", "NO_KEY", "REFUSED", "FAILED"]


class JobFact(CamelModel):
    key: Annotated[str, Field(max_length=64)]
    label: Annotated[str, Field(max_length=120)]
    value: Annotated[str, Field(max_length=500)]


class AnalysisJob(CamelModel):
    job_id: Annotated[str, Field(min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]
    kind: AnalysisKind
    provider: AiProvider
    model_id: Annotated[str, Field(max_length=64)]
    facts: Annotated[list[JobFact], Field(max_length=80)]
    question: Annotated[str, Field(max_length=MAX_QUESTION_CHARS)] | None = None

    def fact_list(self) -> list[Fact]:
        return [Fact(key=f.key, label=f.label, value=f.value) for f in self.facts]


class ResultFact(CamelModel):
    key: str
    label: str
    text: str


class AnalysisResult(CamelModel):
    status: ResultStatus
    #: Machine code for a result that is not DONE (NO_KEY, BAD_KEY, TOO_LONG, ...).
    error_code: str | None = None
    facts: list[ResultFact] = []
    inferences: list[str] = []
    answer: str | None = None
    hidden: int = 0
    served_by: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    #: True when the provider probably charged for the request. False results are not counted.
    billed: bool = False
