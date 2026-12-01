"""The wallet on account deletion (M1 §3.5, M5 §3.3): `DELETE /v1/me` closes it in its own
transaction and answers the refund as `wallet_refund`; a repeat answers the same refund and makes
no other; the purge waits for the refund to settle and closes money that came in meanwhile."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import api as billing_api
from gharbasket.modules.billing import service
from gharbasket.modules.billing.models import Payment, Refund, RefundPart
from gharbasket.modules.billing.wallet import credit_topup
from gharbasket.modules.identity.models import User
from gharbasket.modules.logistics.models import Route, RoutePlan, Vehicle
from gharbasket.modules.partners.models import Partner

from .. import seed_cache as cached
from .conftest import ClientFactory
from .fake_firebase import FakeGoogle
from .test_deletion import customer, purge

pytestmark = [pytest.mark.anyio, pytest.mark.services]


@pytest.fixture(autouse=True)
async def societies(db_session: AsyncSession) -> None:
    await cached.seed_societies(db_session)


async def topup(db: AsyncSession, user_id: uuid.UUID, paise: int, ref: str) -> None:
    """A captured Razorpay top-up that a refund to source can go back to."""
    payment = Payment(
        user_id=user_id,
        provider="razorpay",
        amount_paise=paise,
        status="paid",
        mode="test",
        provider_order_id=f"order_{ref}",
        provider_payment_id=f"pay_{ref}",
        expires_at=datetime.now(UTC) + timedelta(minutes=15),
    )
    db.add(payment)
    await db.flush()
    await credit_topup(db, user_id, paise, payment_ref=f"pay_{ref}", topup_id=payment.id)


async def refunds(db: AsyncSession, user_id: uuid.UUID) -> list[Refund]:
    rows = await db.scalars(select(Refund).where(Refund.user_id == user_id))
    return list(rows)


async def unclaimed(db: AsyncSession) -> int:
    return await service.balance(db, await service.platform_account(db, "unclaimed_balances"))


async def test_deleting_refunds_the_balance_once_and_a_repeat_answers_the_same_refund(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()  # no deny-list: the repeat reaches the "already deleting" answer
    headers, user_id = await customer(api, google)
    await topup(db_session, user_id, 41_000, "a")
    await credit_topup(db_session, user_id, 5_050, payment_ref="gone", topup_id=uuid.uuid4())
    await db_session.commit()
    before = await unclaimed(db_session)

    first = await api.delete("/v1/me", headers=headers)
    assert first.status_code == 202, first.text
    made = await refunds(db_session, user_id)
    assert len(made) == 1 and made[0].reason == "account_deleted"
    assert made[0].amount_paise == 41_000
    assert first.json()["wallet_refund"] == {"refund_id": str(made[0].id), "amount_paise": 41_000}
    # What no top-up can take went to unclaimed_balances: the wallet is empty.
    assert await billing_api.balance(db_session, user_id) == 0
    assert await unclaimed(db_session) - before == 5_050

    again = await api.delete("/v1/me", headers=headers)
    assert again.status_code == 202
    assert again.json() == first.json()
    assert len(await refunds(db_session, user_id)) == 1


async def test_an_empty_wallet_answers_no_refund(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id = await customer(api, google)
    first = await api.delete("/v1/me", headers=headers)
    assert first.status_code == 202 and first.json()["wallet_refund"] is None
    again = await api.delete("/v1/me", headers=headers)
    assert again.json()["wallet_refund"] is None
    assert await refunds(db_session, user_id) == []


async def test_a_blocked_partner_is_not_refunded(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    """The refusals come first: money moves only when the deletion goes ahead."""
    api = clients()
    headers, user_id = await customer(api, google)
    await topup(db_session, user_id, 20_000, "b")
    hub = uuid.uuid4()
    plan = RoutePlan(
        hub_id=hub, delivery_date=date.today(), kind="box", status="solved", trigger="job"
    )
    van = Vehicle(
        hub_id=hub,
        label="Van 1",
        kind="cargo_3w",
        capacity_kg=500,
        capacity_crates=40,
        capacity_tiffins=0,
    )
    db_session.add_all(
        [
            plan,
            van,
            Partner(
                user_id=user_id,
                kind="rider",
                hub_id=hub,
                display_name="Ravi Kamble",
                verified_at=datetime.now(UTC),
            ),
        ]
    )
    await db_session.flush()
    db_session.add(
        Route(
            plan_id=plan.id,
            hub_id=hub,
            delivery_date=date.today() + timedelta(days=1),
            kind="box",
            trip=1,
            vehicle_id=van.id,
            rider_user_id=user_id,
            status="published",
            depart_time=datetime.now(UTC).time().replace(microsecond=0),
            return_by=datetime.now(UTC).time().replace(microsecond=0),
            planned_km=10.0,
        )
    )
    await db_session.commit()

    answer = await api.delete("/v1/me", headers=headers)
    assert answer.status_code == 409
    assert answer.json()["code"] == "identity.deletion_blocked_open_duties"
    assert await refunds(db_session, user_id) == []
    assert await billing_api.balance(db_session, user_id) == 20_000


async def test_the_purge_waits_for_the_refund_and_closes_money_that_came_in_later(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id = await customer(api, google)
    await topup(db_session, user_id, 30_000, "c")
    await db_session.commit()
    purge_on = date.fromisoformat((await api.delete("/v1/me", headers=headers)).json()["purge_on"])
    # An order issue's credit lands during the grace period (no top-up has room left for it).
    await credit_topup(db_session, user_id, 2_000, payment_ref="late", topup_id=uuid.uuid4())
    await db_session.commit()
    before = await unclaimed(db_session)

    waiting = await purge(db_session, purge_on)
    assert waiting["blocked"] == {str(user_id): ["wallet_not_closed"]}  # the refund is on its way
    assert await billing_api.balance(db_session, user_id) == 0  # the late credit was closed too
    assert await unclaimed(db_session) - before == 2_000
    assert len(await refunds(db_session, user_id)) == 1

    # Razorpay processed the refund (send_refunds and the webhook, M5 §3.3).
    await db_session.execute(
        update(RefundPart)
        .where(RefundPart.refund_id.in_(select(Refund.id).where(Refund.user_id == user_id)))
        .values(status="processed")
    )
    await db_session.commit()
    assert (await purge(db_session, purge_on + timedelta(days=1)))["purged"] == 1
    assert await db_session.get(User, user_id) is None
    assert await db_session.scalar(select(func.count()).select_from(Refund)) == 1
