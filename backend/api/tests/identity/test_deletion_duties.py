"""A partner's deletion request waits for her open duties (M1 §3.5): routes, bags, tiffins and
bags being packed that customers or the hub depend on. Money she is owed does not block it."""

import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.community.models import Captain, Society
from gharbasket.modules.hub_ops.models import Hub, PackingTask
from gharbasket.modules.identity import api as identity_api
from gharbasket.modules.identity import deletion
from gharbasket.modules.identity.models import Deletion, UserRole
from gharbasket.modules.logistics.models import Delivery, Route, RoutePlan, Vehicle
from gharbasket.modules.partners.models import Assignment, Partner

from .. import seed_cache as cached
from .conftest import ClientFactory, bearer
from .fake_firebase import FakeGoogle
from .test_deletion import signed_in

pytestmark = [pytest.mark.anyio, pytest.mark.services]

BLOCKED = "identity.deletion_blocked_open_duties"


@pytest.fixture(autouse=True)
async def seeded(db_session: AsyncSession) -> None:
    await cached.seed_societies(db_session)
    await cached.seed_hubs(db_session)


def today() -> date:
    return datetime.now(deletion.IST).date()


async def hub_id(db: AsyncSession) -> uuid.UUID:
    return (await db.scalars(select(Hub.id).order_by(Hub.slug).limit(1))).one()


async def partner(
    api: Any, google: FakeGoogle, db: AsyncSession, kind: str, n: int
) -> tuple[dict[str, str], uuid.UUID, Partner]:
    """A signed-in partner of `kind` with her role and an active partner record."""
    body = await signed_in(api, google, n)
    user_id = uuid.UUID(body["user"]["id"])
    hub = await hub_id(db)
    record = Partner(
        user_id=user_id,
        kind=kind,
        hub_id=hub,
        display_name="Sunita Patil",
        verified_at=datetime.now(UTC),
    )
    role = {"kitchen": "kitchen_partner"}.get(kind, kind)
    db.add_all([record, UserRole(user_id=user_id, role=role, scope_type="hub", scope_id=hub)])
    await db.commit()
    return bearer(body["access_token"]), user_id, record


async def route(db: AsyncSession, rider: uuid.UUID, on: date, status: str) -> Route:
    hub = await hub_id(db)
    plan = RoutePlan(hub_id=hub, delivery_date=on, kind="box", status="solved", trigger="job")
    van = Vehicle(
        hub_id=hub,
        label=f"Van {uuid.uuid4().hex[:6]}",
        kind="cargo_3w",
        capacity_kg=500,
        capacity_crates=40,
        capacity_tiffins=0,
    )
    db.add_all([plan, van])
    await db.flush()
    found = Route(
        plan_id=plan.id,
        hub_id=hub,
        delivery_date=on,
        kind="box",
        trip=1,
        vehicle_id=van.id,
        rider_user_id=rider,
        status=status,
        depart_time=time(14),
        return_by=time(18),
        planned_km=12.5,
    )
    db.add(found)
    await db.commit()
    return found


async def problem(api: Any, headers: dict[str, str]) -> dict[str, Any]:
    answer = await api.delete("/v1/me", headers=headers)
    assert answer.status_code == 409, answer.text
    body = answer.json()
    assert body["code"] == BLOCKED
    return body


async def still_active(db: AsyncSession, user_id: uuid.UUID) -> None:
    assert await identity_api.is_active(db, user_id)
    assert await db.get(Deletion, user_id) is None


async def test_a_rider_with_a_route_today_or_later_must_hand_it_over_first(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id, _ = await partner(api, google, db_session, "rider", 1)
    await route(db_session, user_id, today() - timedelta(days=1), "completed")  # done: no duty
    await route(db_session, user_id, today() - timedelta(days=3), "published")  # stale: no duty
    tomorrow = await route(db_session, user_id, today() + timedelta(days=1), "published")
    on_road = await route(db_session, user_id, today() - timedelta(days=1), "in_progress")

    body = await problem(api, headers)
    assert body["duties"] == [{"kind": "rider_route", "count": 2}]
    assert "hub manager" in body["detail"]
    await still_active(db_session, user_id)

    # The hub gives tomorrow's route to another rider and the late one comes back.
    tomorrow.rider_user_id = uuid.uuid4()
    on_road.status = "completed"
    await db_session.commit()
    answer = await api.delete("/v1/me", headers=headers)
    assert answer.status_code == 202, answer.text


async def test_the_duty_check_comes_before_the_fresh_otp(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    """She learns what to finish before she is asked for a new code she could not use yet."""
    api = clients()
    old = await signed_in(api, google, 2, auth_time=int(datetime.now(UTC).timestamp()) - 600)
    user_id = uuid.UUID(old["user"]["id"])
    db_session.add(
        Partner(
            user_id=user_id,
            kind="rider",
            hub_id=await hub_id(db_session),
            display_name="Ravi Kamble",
            verified_at=datetime.now(UTC),
        )
    )
    await route(db_session, user_id, today(), "published")
    await problem(api, bearer(old["access_token"]))


async def test_a_captain_with_bags_in_her_hands_must_settle_them_first(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id, record = await partner(api, google, db_session, "captain", 3)
    society = (await db_session.scalars(select(Society).order_by(Society.slug).limit(1))).one()
    other = uuid.uuid4()  # bags of another society are not hers
    db_session.add(
        Captain(
            society_id=society.id,
            hub_id=record.hub_id,
            user_id=user_id,
            partner_id=record.id,
            since=datetime.now(UTC),
            appointed_by="hub",
        )
    )

    def bag(status: str, *, society_id: uuid.UUID = society.id, **more: Any) -> Delivery:
        return Delivery(
            order_id=uuid.uuid4(),
            attempt=1,
            hub_id=record.hub_id,
            society_id=society_id,
            order_kind="box",
            delivery_date=today(),
            slot_id=uuid.uuid4(),
            status=status,
            delivery_code="4821",
            **more,
        )

    held = bag("held", by_actor="captain", user_id=user_id)
    overnight = bag("undelivered", kept_by_captain=True, by_actor="system")
    db_session.add_all(
        [
            bag("with_captain", by_actor="captain", user_id=user_id),
            held,
            overnight,
            bag("delivered", by_actor="captain", user_id=user_id),
            bag("on_route"),  # still in the van
            bag("redelivery", kept_by_captain=True),  # attempt 2 is the one in her hands
            bag("with_captain", society_id=other, by_actor="captain"),
        ]
    )
    await db_session.commit()

    body = await problem(api, headers)
    assert body["duties"] == [{"kind": "captain_bags", "count": 3}]
    await still_active(db_session, user_id)


async def test_a_kitchen_with_tiffins_she_accepted_must_cook_them_first(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id, record = await partner(api, google, db_session, "kitchen", 4)

    def offer(status: str, on: date) -> Assignment:
        return Assignment(
            partner_id=record.id,
            hub_id=record.hub_id,
            on_date=on,
            meal="lunch",
            slot_id=uuid.uuid4(),
            round=1,
            source="manual",
            status=status,
            portions=4,
            respond_by=datetime.now(UTC) + timedelta(hours=1),
        )

    db_session.add_all(
        [
            offer("accepted", today()),
            offer("ready", today()),
            offer("offered", today()),  # not answered: leaving releases it
            offer("completed", today()),
            offer("accepted", today() - timedelta(days=1)),  # a past day
        ]
    )
    await db_session.commit()

    body = await problem(api, headers)
    assert body["duties"] == [{"kind": "kitchen_tiffins", "count": 2}]
    await still_active(db_session, user_id)


async def test_a_packer_with_a_bag_half_packed_must_finish_it_first(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    headers, user_id, record = await partner(api, google, db_session, "packer", 5)

    def task(status: str, seq: int) -> PackingTask:
        return PackingTask(
            hub_id=record.hub_id,
            order_id=uuid.uuid4(),
            order_kind="box",
            delivery_date=today(),
            slot_id=uuid.uuid4(),
            society_id=uuid.uuid4(),
            seq=seq,
            status=status,
            packer_user_id=user_id,
        )

    picking = task("picking", 1)
    db_session.add_all([picking, task("packed", 2)])
    await db_session.commit()

    body = await problem(api, headers)
    assert body["duties"] == [{"kind": "packing", "count": 1}]

    picking.status = "packed"
    await db_session.commit()
    assert (await api.delete("/v1/me", headers=headers)).status_code == 202


async def test_a_partner_with_no_open_duties_leaves_at_once(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    """Earnings still to be paid do not block her: she is paid after she leaves (M5 §3.5)."""
    api = clients()
    headers, user_id, record = await partner(api, google, db_session, "rider", 6)
    answer = await api.delete("/v1/me", headers=headers)
    assert answer.status_code == 202, answer.text
    scheduled = await db_session.get(Deletion, user_id)
    assert scheduled is not None and scheduled.purge_on == today() + timedelta(days=30)
    assert not await identity_api.is_active(db_session, user_id)
    assert record.status == "active"  # M8 makes her leave when it consumes the event
