"""M5's retention (handbook 13 §13.5): stored payment webhooks are deleted after 180 days."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import jobs
from gharbasket.modules.billing.models import PaymentWebhook
from gharbasket.platform import jobs as platform_jobs
from gharbasket.platform.jobs import JOBS, run_job

from ..conftest import make_settings

pytestmark = [pytest.mark.anyio, pytest.mark.services]

NOW = datetime(2026, 12, 1, 23, 3, tzinfo=UTC)


def hook(event_id: str, days_ago: float) -> PaymentWebhook:
    at = NOW - timedelta(days=days_ago)
    return PaymentWebhook(
        provider="razorpay",
        event_id=event_id,
        event="payment.captured",
        payload={"payload": {"payment": {"entity": {"contact": "+919800000000"}}}},
        received_at=at,
        processed_at=at,
    )


async def stored(session: AsyncSession) -> set[str]:
    rows = await session.execute(
        select(PaymentWebhook.event_id).where(PaymentWebhook.event_id.like("evt_ret_%"))
    )
    return set(rows.scalars())


def test_the_purge_is_a_registered_job() -> None:
    assert JOBS["purge_payment_webhooks"].run is jobs.purge_payment_webhooks


async def test_webhooks_older_than_180_days_go_and_younger_ones_stay(
    db_session: AsyncSession,
) -> None:
    db_session.add_all(
        [
            hook("evt_ret_old", 400),
            hook("evt_ret_just_past", 180.01),
            hook("evt_ret_just_inside", 179.99),
            hook("evt_ret_new", 1),
        ]
    )
    await db_session.commit()

    run = await run_job(
        db_session, "purge_payment_webhooks", settings=make_settings(), scheduled_for=NOW
    )

    assert (run.status, run.summary) == ("ok", {"deleted": 2, "more": False})
    assert await stored(db_session) == {"evt_ret_just_inside", "evt_ret_new"}
    again = await run_job(
        db_session, "purge_payment_webhooks", settings=make_settings(), scheduled_for=NOW
    )
    assert again.summary == {"deleted": 0, "more": False}


async def test_a_run_stops_at_its_cap_and_the_next_one_carries_on(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_session.add_all([hook(f"evt_ret_{n}", 200 + n) for n in range(5)])
    db_session.add(hook("evt_ret_kept", 10))
    await db_session.commit()
    # Two rows a statement, two statements a run: 4 of the 5 old rows, then the last one.
    monkeypatch.setattr(platform_jobs, "PURGE_BATCH", 2)
    monkeypatch.setattr(platform_jobs, "PURGE_MAX_BATCHES", 2)

    first = await run_job(
        db_session, "purge_payment_webhooks", settings=make_settings(), scheduled_for=NOW
    )
    second = await run_job(
        db_session, "purge_payment_webhooks", settings=make_settings(), scheduled_for=NOW
    )

    assert first.summary == {"deleted": 4, "more": True}
    assert second.summary == {"deleted": 1, "more": False}
    assert await stored(db_session) == {"evt_ret_kept"}
