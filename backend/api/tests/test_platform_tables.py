"""Outbox, Idempotency-Key, audit log and cursor pagination (M0 US-5, US-7)."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2
import pytest
import structlog
from fastapi import FastAPI
from pydantic import BaseModel
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.main import create_app
from gharbasket.platform import jobs as platform_jobs
from gharbasket.platform.audit import record
from gharbasket.platform.db import DbSession, create_engine
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.idempotency import Idempotent
from gharbasket.platform.jobs import JOBS, purge_audit_log, purge_sent_outbox, run_job
from gharbasket.platform.models import AuditEntry, IdempotencyKey, OutboxEvent
from gharbasket.platform.outbox import publish
from gharbasket.platform.pagination import decode_cursor, encode_cursor

from .conftest import make_settings

pytestmark = pytest.mark.anyio


class TopupIn(BaseModel):
    amount_paise: int
    note: str = ""


class TopupOut(BaseModel):
    event_id: str
    amount_paise: int


def add_topup_route(app: FastAPI, *, pause_s: float = 0.0) -> None:
    """A stand-in for a real money endpoint: one side effect (an outbox event) per real run."""

    @app.post("/v1/_test/topups", status_code=201)
    async def create_topup(body: TopupIn, session: DbSession, idem: Idempotent) -> TopupOut:
        event_id = await publish(
            session, "billing.wallet_topped_up", {"amount_paise": body.amount_paise}
        )
        if body.amount_paise == 0:
            raise ProblemError(409, "billing.test_refused", "Refused after the side effect.")
        await asyncio.sleep(pause_s)  # widens the window for the concurrency test
        result = TopupOut(event_id=str(event_id), amount_paise=body.amount_paise)
        await idem.save(201, result)
        await session.commit()
        return result


@pytest.fixture
def api_app(api: httpx2.AsyncClient) -> httpx2.AsyncClient:
    transport = api._transport  # pyright: ignore[reportPrivateUsage]
    assert isinstance(transport, httpx2.ASGITransport)
    app = transport.app
    assert isinstance(app, FastAPI)
    add_topup_route(app)
    return api


async def _count(session: AsyncSession, model: type[Any]) -> int:
    return (await session.execute(select(func.count()).select_from(model))).scalar_one()


# --- outbox -----------------------------------------------------------------------------------


@pytest.mark.services
async def test_publish_writes_an_event_with_a_time_ordered_id(db_session: AsyncSession) -> None:
    event_id = await publish(db_session, "orders.locked", {"order_id": "o-1"})

    event = await db_session.get(OutboxEvent, event_id)
    assert event is not None
    assert event.id.version == 7
    assert event.payload == {"order_id": "o-1"}
    assert event.sent_at is None
    assert event.attempts == 0


@pytest.mark.services
@pytest.mark.parametrize("bad", ["locked", "Orders.locked", "orders.", "orders.locked.now", ""])
async def test_publish_rejects_badly_named_events(db_session: AsyncSession, bad: str) -> None:
    with pytest.raises(ValueError, match=r"module\.event"):
        await publish(db_session, bad, {})


@pytest.mark.services
async def test_an_event_disappears_with_its_rolled_back_transaction(database_url: str) -> None:
    engine = create_engine(database_url, pooled=False)
    marker = uuid.uuid4().hex
    try:
        async with AsyncSession(engine) as session:
            await publish(session, "orders.locked", {"marker": marker})
            await session.rollback()
        async with AsyncSession(engine) as session:
            found = await session.execute(
                select(func.count()).where(OutboxEvent.payload["marker"].astext == marker)
            )
            assert found.scalar_one() == 0
    finally:
        await engine.dispose()


# --- Idempotency-Key --------------------------------------------------------------------------


@pytest.mark.services
async def test_a_retry_replays_the_first_answer_without_running_twice(
    api_app: httpx2.AsyncClient, db_session: AsyncSession
) -> None:
    headers = {"Idempotency-Key": "topup-1"}
    first = await api_app.post(
        "/v1/_test/topups", json={"amount_paise": 50000, "note": ""}, headers=headers
    )
    # Same request, different JSON formatting and key order: still the same request.
    retry = await api_app.post(
        "/v1/_test/topups",
        content=b'{ "note": "",  "amount_paise": 50000 }',
        headers={**headers, "Content-Type": "application/json"},
    )

    assert first.status_code == retry.status_code == 201
    assert retry.json() == first.json()
    assert retry.headers["idempotent-replayed"] == "true"
    assert "idempotent-replayed" not in first.headers
    assert await _count(db_session, OutboxEvent) == 1


@pytest.mark.services
async def test_reusing_a_key_for_a_different_request_is_refused(
    api_app: httpx2.AsyncClient,
) -> None:
    headers = {"Idempotency-Key": "topup-2"}
    await api_app.post("/v1/_test/topups", json={"amount_paise": 100}, headers=headers)
    other = await api_app.post("/v1/_test/topups", json={"amount_paise": 999}, headers=headers)

    assert other.status_code == 422
    assert other.json()["code"] == "request.idempotency_mismatch"


@pytest.mark.services
@pytest.mark.parametrize(
    ("headers", "code"),
    [
        ({}, "request.idempotency_key_required"),
        ({"Idempotency-Key": "x" * 256}, "request.idempotency_key_invalid"),
        ({"Idempotency-Key": "नमस्ते".encode()}, "request.idempotency_key_invalid"),
    ],
)
async def test_the_key_is_required_and_checked(
    api_app: httpx2.AsyncClient, headers: dict[str, Any], code: str
) -> None:
    response = await api_app.post("/v1/_test/topups", json={"amount_paise": 1}, headers=headers)

    assert response.status_code == 400
    assert response.json()["code"] == code


@pytest.mark.services
async def test_a_failed_request_leaves_the_key_free_for_a_retry(
    api_app: httpx2.AsyncClient, db_session: AsyncSession
) -> None:
    headers = {"Idempotency-Key": "topup-3"}
    failed = await api_app.post("/v1/_test/topups", json={"amount_paise": 0}, headers=headers)

    assert failed.status_code == 409
    assert await _count(db_session, IdempotencyKey) == 0
    assert await _count(db_session, OutboxEvent) == 0


@pytest.mark.services
async def test_an_expired_key_can_be_used_again(
    api_app: httpx2.AsyncClient, db_session: AsyncSession
) -> None:
    headers = {"Idempotency-Key": "topup-4"}
    await api_app.post("/v1/_test/topups", json={"amount_paise": 100}, headers=headers)
    await db_session.execute(
        update(IdempotencyKey).values(created_at=func.now() - text("interval '25 hours'"))
    )

    reused = await api_app.post("/v1/_test/topups", json={"amount_paise": 777}, headers=headers)

    assert reused.status_code == 201
    assert reused.json()["amount_paise"] == 777
    assert "idempotent-replayed" not in reused.headers


@pytest.mark.services
async def test_two_copies_at_the_same_moment_run_once(database_url: str) -> None:
    """Real, committed transactions: the second request waits for the first, then replays it."""
    app = create_app(make_settings(database_url=database_url))
    add_topup_route(app, pause_s=0.2)
    key = f"race-{uuid.uuid4().hex}"
    headers = {"Idempotency-Key": key}

    async with app.router.lifespan_context(app):
        transport = httpx2.ASGITransport(app=app)
        async with httpx2.AsyncClient(transport=transport, base_url="http://test") as client:
            one, two = await asyncio.gather(
                client.post("/v1/_test/topups", json={"amount_paise": 4200}, headers=headers),
                client.post("/v1/_test/topups", json={"amount_paise": 4200}, headers=headers),
            )

    engine = create_engine(database_url, pooled=False)
    try:
        async with AsyncSession(engine) as session:
            event_id = uuid.UUID(one.json()["event_id"])
            events = await session.execute(
                select(func.count()).where(OutboxEvent.payload["amount_paise"].as_integer() == 4200)
            )
            assert one.status_code == two.status_code == 201
            assert one.json() == two.json()
            assert sum("idempotent-replayed" in r.headers for r in (one, two)) == 1
            assert events.scalar_one() == 1
            await session.execute(delete(OutboxEvent).where(OutboxEvent.id == event_id))
            await session.execute(delete(IdempotencyKey).where(IdempotencyKey.key == key))
            await session.commit()
    finally:
        await engine.dispose()


# --- audit log --------------------------------------------------------------------------------


@pytest.mark.services
async def test_audit_entries_carry_the_request_id(db_session: AsyncSession) -> None:
    actor = uuid.uuid4()
    structlog.contextvars.bind_contextvars(request_id="req-audit-1")
    try:
        await record(
            db_session,
            actor_user_id=actor,
            action="roles.granted",
            entity_type="user",
            entity_id="u-1",
            after={"role": "hub_manager"},
        )
    finally:
        structlog.contextvars.clear_contextvars()

    entry = (await db_session.execute(select(AuditEntry))).scalar_one()
    assert entry.actor_user_id == actor
    assert entry.request_id == "req-audit-1"
    assert entry.after == {"role": "hub_manager"}


def audit_at(entity_id: str, at: datetime) -> AuditEntry:
    return AuditEntry(action="test.retention", entity_type="test", entity_id=entity_id, at=at)


async def retention_rows(session: AsyncSession) -> set[str]:
    rows = await session.execute(
        select(AuditEntry.entity_id).where(AuditEntry.action == "test.retention")
    )
    return set(rows.scalars())


@pytest.mark.services
async def test_the_audit_log_refuses_updates_and_deletes_inside_its_3_years(
    db_session: AsyncSession,
) -> None:
    now = datetime.now(UTC)
    db_session.add_all(
        [audit_at("young", now - timedelta(days=1)), audit_at("old", now - timedelta(days=1100))]
    )
    await db_session.flush()

    for change in (
        update(AuditEntry).where(AuditEntry.entity_id == "old").values(action="test.changed"),
        delete(AuditEntry).where(AuditEntry.entity_id == "young"),
    ):
        with pytest.raises(DBAPIError, match="append-only"):
            async with db_session.begin_nested():
                await db_session.execute(change)
    # The one exception: a row past its 3 years may go (purge_audit_log).
    await db_session.execute(delete(AuditEntry).where(AuditEntry.entity_id == "old"))
    assert await retention_rows(db_session) == {"young"}


@pytest.mark.services
async def test_purge_audit_log_deletes_entries_past_3_years_in_batches(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert JOBS["purge_audit_log"].run is purge_audit_log
    now = datetime.now(UTC)
    db_session.add_all(
        [audit_at(f"old-{n}", now - timedelta(days=1100 + n)) for n in range(5)]
        + [audit_at("inside", now - timedelta(days=1090)), audit_at("new", now)]
    )
    await db_session.commit()
    monkeypatch.setattr(platform_jobs, "PURGE_BATCH", 2)
    monkeypatch.setattr(platform_jobs, "PURGE_MAX_BATCHES", 2)

    async def purge(at: datetime) -> dict[str, object] | None:
        run = await run_job(
            db_session, "purge_audit_log", settings=make_settings(), scheduled_for=at
        )
        assert run.status == "ok", run.error
        return run.summary

    # Two rows a statement, two statements a run: 4 of the 5 old rows, then the last one.
    assert await purge(now) == {"deleted": 4, "more": True}
    # A run for a later time (by hand) still cuts at the database's now, as the trigger does.
    assert await purge(now + timedelta(days=30)) == {"deleted": 1, "more": False}
    assert await retention_rows(db_session) == {"inside", "new"}


def outbox_row(name: str, *, sent_days_ago: float | None, **columns: Any) -> OutboxEvent:
    sent = None if sent_days_ago is None else datetime.now(UTC) - timedelta(days=sent_days_ago)
    return OutboxEvent(event_type="test.retention", payload={"name": name}, sent_at=sent, **columns)


async def outbox_names(session: AsyncSession) -> set[str]:
    rows = await session.execute(
        select(OutboxEvent.payload["name"].astext).where(OutboxEvent.event_type == "test.retention")
    )
    return set(rows.scalars())


@pytest.mark.services
async def test_purge_sent_outbox_deletes_events_sent_over_30_days_ago_in_batches(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert JOBS["purge_sent_outbox"].run is purge_sent_outbox
    await db_session.execute(delete(OutboxEvent))  # the dev database's own rows (rolled back)
    now = datetime.now(UTC)
    far_future = now + timedelta(days=1)
    db_session.add_all(
        [outbox_row(f"old-{n}", sent_days_ago=31 + n) for n in range(5)]
        + [
            outbox_row("inside", sent_days_ago=29),
            outbox_row("just-sent", sent_days_ago=0),
            # Never sent: waiting for its first try, or failing with backoff. Old, and still kept.
            outbox_row("waiting", sent_days_ago=None),
            outbox_row(
                "failing",
                sent_days_ago=None,
                attempts=9,
                last_error="RuntimeError: boom",
                available_at=far_future,
            ),
        ]
    )
    # Created long ago, but sent just now (a stuck event the sweep finally delivered): kept.
    late = outbox_row("late", sent_days_ago=0)
    late.created_at = now - timedelta(days=90)
    db_session.add(late)
    await db_session.commit()
    monkeypatch.setattr(platform_jobs, "PURGE_BATCH", 2)
    monkeypatch.setattr(platform_jobs, "PURGE_MAX_BATCHES", 2)

    async def purge(at: datetime) -> dict[str, object] | None:
        run = await run_job(
            db_session, "purge_sent_outbox", settings=make_settings(), scheduled_for=at
        )
        assert run.status == "ok", run.error
        return run.summary

    keep = {"inside", "just-sent", "waiting", "failing", "late"}
    # Two rows a statement, two statements a run: 4 of the 5 old rows, then the last one.
    assert await purge(now) == {"deleted": 4, "more": True}
    assert len(await outbox_names(db_session)) == 6
    # A run for a later time (by hand) still cuts at the database's now.
    assert await purge(now + timedelta(days=60)) == {"deleted": 1, "more": False}
    assert await outbox_names(db_session) == keep
    # Nothing left to do.
    assert await purge(now) == {"deleted": 0, "more": False}


@pytest.mark.services
async def test_purge_sent_outbox_cuts_30_days_before_the_scheduled_time(
    db_session: AsyncSession,
) -> None:
    await db_session.execute(delete(OutboxEvent))
    db_session.add_all(
        [outbox_row("sent-35-days-ago", sent_days_ago=35), outbox_row("sent-5", sent_days_ago=5)]
    )
    await db_session.commit()

    # A run scheduled 10 days ago cuts at 40 days ago: nothing is that old yet.
    earlier = datetime.now(UTC) - timedelta(days=10)
    run = await run_job(
        db_session, "purge_sent_outbox", settings=make_settings(), scheduled_for=earlier
    )

    assert run.summary == {"deleted": 0, "more": False}
    assert await outbox_names(db_session) == {"sent-35-days-ago", "sent-5"}


# --- cursor pagination ------------------------------------------------------------------------


def test_cursor_round_trip() -> None:
    position = {"created_at": "2026-10-03T10:00:00+00:00", "id": "0199a1b2"}

    cursor = encode_cursor(position)

    assert "=" not in cursor
    assert decode_cursor(cursor) == position


@pytest.mark.parametrize("bad", ["not-base64!!", encode_cursor({}).replace("e", "%"), "WzEsMl0"])
def test_a_tampered_cursor_is_a_422(bad: str) -> None:
    with pytest.raises(ProblemError) as caught:
        decode_cursor(bad)

    assert caught.value.status == 422
    assert caught.value.code == "request.invalid_cursor"
