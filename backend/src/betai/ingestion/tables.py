"""Tables owned by the ingestion layer.

They live in their own metadata so this package does not edit ``betai.db``. ``ensure_schema`` creates
them with ``create_all`` (additive, idempotent). They carry no foreign keys to ``betai.db`` tables,
so an Alembic migration can adopt them unchanged later (hand-over note in docs/PROVIDERS.md).

* ``ingestion_provenance``: one row per ingested observation. ``content_key`` is unique, which is what
  makes re-ingestion idempotent. For odds it holds the provider timestamp, capture timestamp, latency
  and the stale flag of the matching immutable ``odds_snapshots`` row.
* ``ingestion_feed_health``: last success, last error, freshness status per feed.
* ``ingestion_dead_letters``: payloads that failed validation, with a reference to the raw archive.
"""

from __future__ import annotations

import datetime as dt

from sqlalchemy import Boolean, DateTime, Engine, Index, Integer, MetaData, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

TIMESTAMPTZ = DateTime(timezone=True)


class IngestionBase(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "pk": "%(table_name)s_pkey",
            "uq": "%(table_name)s_%(column_0_name)s_key",
        }
    )


class Provenance(IngestionBase):
    __tablename__ = "ingestion_provenance"
    __table_args__ = (
        Index("ingestion_provenance_content_key_uq", "content_key", unique=True),
        Index("ingestion_provenance_entity_idx", "entity_type", "internal_id"),
    )

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    #: fixture | lineup | player_stat | odds_snapshot
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)
    internal_id: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str] = mapped_column(Text, nullable=False)
    content_key: Mapped[str] = mapped_column(Text, nullable=False)
    provider_timestamp: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    captured_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)
    latency_ms: Mapped[int | None] = mapped_column(Integer)
    is_stale: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    raw_ref: Mapped[str | None] = mapped_column(Text)


class FeedHealth(IngestionBase):
    __tablename__ = "ingestion_feed_health"

    feed_key: Mapped[str] = mapped_column(Text, primary_key=True)
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    last_attempt_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_success_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_error_at: Mapped[dt.datetime | None] = mapped_column(TIMESTAMPTZ)
    last_error: Mapped[str | None] = mapped_column(Text)
    records_last_success: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    #: FRESH | STALE | NEVER
    freshness_status: Mapped[str] = mapped_column(Text, nullable=False, default="NEVER")
    stale_after_seconds: Mapped[int | None] = mapped_column(Integer)
    age_seconds: Mapped[int | None] = mapped_column(Integer)
    updated_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)


class DeadLetter(IngestionBase):
    __tablename__ = "ingestion_dead_letters"
    __table_args__ = (Index("ingestion_dead_letters_created_idx", "created_at"),)

    id: Mapped[str] = mapped_column(Text, primary_key=True)
    provider_key: Mapped[str] = mapped_column(Text, nullable=False)
    entity: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str | None] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    raw_ref: Mapped[str | None] = mapped_column(Text)
    payload_sha256: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[dt.datetime] = mapped_column(TIMESTAMPTZ, nullable=False)


def ensure_schema(engine: Engine) -> None:
    """Create the ingestion tables if they do not exist."""
    IngestionBase.metadata.create_all(engine)
