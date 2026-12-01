"""Tables of M0 Platform, in the `platform` schema (M0 spec §4)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Index,
    Integer,
    String,
    Text,
    Uuid,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from gharbasket.platform.db import Base

SCHEMA = "platform"


class OutboxEvent(Base):
    """An event written in the same transaction as the change it describes; the relay sends it."""

    __tablename__ = "outbox"
    __table_args__ = (
        # The relay only ever looks for unsent events, oldest first.
        Index("ix_outbox_unsent", "available_at", postgresql_where=text("sent_at IS NULL")),
        # purge_sent_outbox finds events sent more than 30 days ago.
        Index("ix_outbox_sent", "sent_at", postgresql_where=text("sent_at IS NOT NULL")),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    event_type: Mapped[str] = mapped_column(String(100))
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # A failed delivery is retried after this time (backoff).
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    last_error: Mapped[str | None] = mapped_column(Text)


class IdempotencyKey(Base):
    """Stored outcome of a POST: a retry with the same Idempotency-Key gets the same answer."""

    __tablename__ = "idempotency_keys"
    __table_args__ = ({"schema": SCHEMA},)

    # Who sent it (user id once login exists), so two users can never collide on a key.
    scope: Mapped[str] = mapped_column(String(64), primary_key=True)
    key: Mapped[str] = mapped_column(String(255), primary_key=True)
    # sha256 of method, path and the canonical JSON body.
    request_hash: Mapped[str] = mapped_column(String(64))
    status_code: Mapped[int | None] = mapped_column(Integer)
    response: Mapped[Any | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AuditEntry(Base):
    """Who changed what, for admin and money-related actions. Append-only: a trigger refuses
    UPDATE and DELETE, except `purge_audit_log` deleting rows older than 3 years (handbook 13
    §13.11)."""

    __tablename__ = "audit_log"
    __table_args__ = (
        Index("ix_audit_log_entity", "entity_type", "entity_id"),
        Index("ix_audit_log_at", "at"),  # purge_audit_log finds rows past 3 years
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    action: Mapped[str] = mapped_column(String(100))
    entity_type: Mapped[str] = mapped_column(String(100))
    entity_id: Mapped[str] = mapped_column(String(100))
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    request_id: Mapped[str | None] = mapped_column(String(128))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Upload(Base):
    """One presigned upload (M0 §3.1); the owning module claims the key when it saves it."""

    __tablename__ = "uploads"
    __table_args__ = (
        CheckConstraint("size_bytes > 0", name="size_positive"),
        # sweep_uploads looks for unclaimed uploads by age, and claimed ones by delete_after.
        Index("ix_uploads_unclaimed", "created_at", postgresql_where=text("claimed_at IS NULL")),
        Index(
            "ix_uploads_delete_after",
            "delete_after",
            postgresql_where=text("delete_after IS NOT NULL"),
        ),
        {"schema": SCHEMA},
    )

    # <purpose>/<user_id>/<uuidv7>.<ext>
    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    purpose: Mapped[str] = mapped_column(String(40))
    content_type: Mapped[str] = mapped_column(String(100))
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # The module that saved the key (e.g. "orders"); NULL until claimed.
    claimed_by: Mapped[str | None] = mapped_column(String(40))
    claimed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Set by the owning module (e.g. 90 days after the issue is resolved); NULL keeps it.
    delete_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class JobRun(Base):
    """One run of a scheduled job (M0 §6): what ran, for which scheduled time, and how it ended."""

    __tablename__ = "job_runs"
    __table_args__ = (
        CheckConstraint("status IN ('ok', 'failed', 'skipped')", name="status"),
        Index("ix_job_runs_name_started", "name", "started_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, server_default=text("uuidv7()"))
    name: Mapped[str] = mapped_column(String(60))
    # Business rules use this, not the wall clock: a schedule that fires late changes nothing.
    scheduled_for: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(12))
    summary: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(String(64))


class DatabaseEnvironment(Base):
    """Which deployment this database belongs to (ADR-0036): one row, written by migrations.

    `alembic upgrade` writes APP_ENV here on every shared database it migrates, and a `prod` mark is
    never replaced (`gharbasket.platform.environment`). The seed, the simulator, the demo loader and
    the restore-point rollback read it and refuse production (`gharbasket.tools.live_guard`).
    """

    __tablename__ = "environment"
    __table_args__ = (
        CheckConstraint("singleton", name="singleton"),
        CheckConstraint("name IN ('dev', 'test', 'staging', 'prod')", name="name"),
        {"schema": SCHEMA},
    )

    singleton: Mapped[bool] = mapped_column(Boolean, primary_key=True, server_default=text("true"))
    name: Mapped[str] = mapped_column(String(12))
    marked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
