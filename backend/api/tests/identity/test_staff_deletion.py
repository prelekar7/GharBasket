"""Staff-assisted account deletion (M1 §3.5): an admin schedules the deletion of a person who
asked support and whose number support checked. Same path as `DELETE /v1/me` (refusals, wallet
refund, sign-out, 30-day grace) without the OTP; admin only, idempotent and audit-logged."""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import api as billing_api
from gharbasket.modules.identity import deletion
from gharbasket.modules.identity.models import Deletion, LoginSession, User
from gharbasket.modules.logistics.models import Route, RoutePlan, Vehicle
from gharbasket.modules.partners.models import Partner
from gharbasket.platform.models import AuditEntry

from .. import seed_cache as cached
from .conftest import ClientFactory
from .fake_firebase import FakeGoogle
from .test_deletion import customer, events_of, signed_in
from .test_deletion_wallet import refunds, topup
from .test_staff_admin import admin, hub_role, person

pytestmark = [pytest.mark.anyio, pytest.mark.services]

BODY = {"reason": "Email request of 1 Dec, ticket 4412", "verified_by": "call_to_registered_number"}


@pytest.fixture(autouse=True)
async def places(db_session: AsyncSession) -> None:
    await cached.seed_hubs(db_session)
    await cached.seed_societies(db_session)


def path(user_id: uuid.UUID) -> str:
    return f"/v1/admin/users/{user_id}/deletion"


async def schedule(
    api: Any, headers: dict[str, str], user_id: uuid.UUID, body: Any = None, key: str | None = None
) -> Any:
    return await api.post(
        path(user_id),
        json=BODY if body is None else body,
        headers={**headers, "Idempotency-Key": key or str(uuid.uuid4())},
    )


async def audit_of(db: AsyncSession, user_id: uuid.UUID) -> list[AuditEntry]:
    rows = await db.scalars(
        select(AuditEntry).where(
            AuditEntry.action == "identity.deletion_requested",
            AuditEntry.entity_id == str(user_id),
        )
    )
    return list(rows)


async def test_only_an_admin_may_schedule_a_deletion(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    _, target = await customer(api, google, 20)
    other = await person(api, google, db_session, 21)
    manager = await person(api, google, db_session, 22, roles=(hub_role("hub_manager"),))

    anonymous = await api.post(path(target), json=BODY, headers={"Idempotency-Key": "k"})
    as_customer = await schedule(api, other.headers, target)
    as_manager = await schedule(api, manager.headers, target)

    assert anonymous.status_code == 401
    assert as_customer.status_code == as_manager.status_code == 403
    assert as_manager.json()["code"] == "auth.forbidden"
    user = await db_session.get(User, target, populate_existing=True)
    assert user is not None and user.status == "active"


async def test_an_admin_schedules_it_and_the_wallet_is_refunded_once(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    headers, target = await customer(api, google, 20)
    await topup(db_session, target, 41_000, "staff-a")
    await db_session.commit()

    answer = await schedule(api, boss.headers, target, {**BODY, "note": "Called back at 11:05"})

    assert answer.status_code == 202, answer.text
    body = answer.json()
    made = await refunds(db_session, target)
    assert len(made) == 1 and made[0].reason == "account_deleted"
    assert body["user_id"] == str(target) and body["status"] == "scheduled"
    assert body["wallet_refund"] == {"refund_id": str(made[0].id), "amount_paise": 41_000}
    assert await billing_api.balance(db_session, target) == 0
    today = datetime.now(deletion.IST).date()
    assert date.fromisoformat(body["purge_on"]) == today + timedelta(days=30)

    user = await db_session.get(User, target, populate_existing=True)
    assert user is not None and user.status == "deleting"
    # Every device of the person is signed out, as for DELETE /v1/me.
    assert (await api.get("/v1/me", headers=headers)).status_code == 401
    open_sessions = await db_session.scalars(
        select(LoginSession).where(
            LoginSession.user_id == target, LoginSession.revoked_at.is_(None)
        )
    )
    assert list(open_sessions) == []
    assert len(await events_of(db_session, "identity.deletion_requested")) == 1

    [entry] = await audit_of(db_session, target)
    assert entry.actor_user_id == boss.id and entry.entity_type == "user"
    assert entry.after == {
        "requested_by": "staff",
        "reason": BODY["reason"],
        "verified_by": "call_to_registered_number",
        "note": "Called back at 11:05",
    }


async def test_a_replay_answers_the_same_and_another_request_sees_the_schedule(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    _, target = await customer(api, google, 20)
    await topup(db_session, target, 12_000, "staff-b")
    await db_session.commit()

    first = await schedule(api, boss.headers, target, key="delete-once")
    again = await schedule(api, boss.headers, target, key="delete-once")
    other = await schedule(api, boss.headers, target)

    assert first.status_code == again.status_code == 202
    assert again.json() == first.json()
    assert again.headers["Idempotent-Replayed"] == "true"
    assert other.status_code == 409
    problem = other.json()
    assert problem["code"] == "identity.deletion_already_scheduled"
    assert problem["purge_on"] == first.json()["purge_on"]
    assert len(await refunds(db_session, target)) == 1
    assert len(await audit_of(db_session, target)) == 1


async def test_a_staff_account_is_refused(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    manager = await person(api, google, db_session, 22, roles=(hub_role("hub_manager"),))
    other_admin = await admin(api, google, db_session, 23)

    refused = await schedule(api, boss.headers, manager.id)
    self_refused = await schedule(api, boss.headers, boss.id)
    admin_refused = await schedule(api, boss.headers, other_admin.id)

    assert refused.status_code == self_refused.status_code == admin_refused.status_code == 409
    assert refused.json()["code"] == "identity.staff_account"
    assert refused.json()["roles"] == ["hub_manager"]
    assert self_refused.json()["roles"] == admin_refused.json()["roles"] == ["admin"]
    assert await db_session.get(Deletion, manager.id) is None


async def test_a_partner_with_open_duties_is_refused_and_not_refunded(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    _, target = await customer(api, google, 20)
    await topup(db_session, target, 20_000, "staff-c")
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
                user_id=target,
                kind="rider",
                hub_id=hub,
                display_name="Ravi Kamble",
                verified_at=datetime.now(UTC),
            ),
        ]
    )
    await db_session.flush()
    now = datetime.now(UTC).time().replace(microsecond=0)
    db_session.add(
        Route(
            plan_id=plan.id,
            hub_id=hub,
            delivery_date=date.today() + timedelta(days=1),
            kind="box",
            trip=1,
            vehicle_id=van.id,
            rider_user_id=target,
            status="published",
            depart_time=now,
            return_by=now,
            planned_km=10.0,
        )
    )
    await db_session.commit()

    answer = await schedule(api, boss.headers, target)

    assert answer.status_code == 409
    assert answer.json()["code"] == "identity.deletion_blocked_open_duties"
    assert answer.json()["duties"] == [{"kind": "rider_route", "count": 1}]
    assert await refunds(db_session, target) == []
    assert await audit_of(db_session, target) == []
    user = await db_session.get(User, target, populate_existing=True)
    assert user is not None and user.status == "active"


async def test_bad_requests_are_refused_before_anything_changes(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    _, target = await customer(api, google, 20)

    no_key = await api.post(path(target), json=BODY, headers=boss.headers)
    phone_in_reason = await schedule(
        api, boss.headers, target, {**BODY, "reason": "Asked from 98000 10020"}
    )
    email_in_note = await schedule(api, boss.headers, target, {**BODY, "note": "a@b.in wrote"})
    bad_method = await schedule(api, boss.headers, target, {**BODY, "verified_by": "email"})
    nobody = await schedule(api, boss.headers, uuid.uuid4())

    assert no_key.status_code == 400
    assert phone_in_reason.status_code == email_in_note.status_code == 422
    assert bad_method.status_code == 422
    assert nobody.status_code == 404 and nobody.json()["code"] == "identity.user_not_found"
    user = await db_session.get(User, target, populate_existing=True)
    assert user is not None and user.status == "active"


async def test_a_blocked_account_is_refused(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    """Keep my account would otherwise make a blocked account active again."""
    api = clients()
    boss = await admin(api, google, db_session)
    _, target = await customer(api, google, 20)
    user = await db_session.get(User, target)
    assert user is not None
    user.status = "blocked"
    await db_session.commit()

    answer = await schedule(api, boss.headers, target)

    assert answer.status_code == 409 and answer.json()["code"] == "identity.account_blocked"


async def test_the_person_keeps_the_account_by_signing_in(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    boss = await admin(api, google, db_session)
    _, target = await customer(api, google, 20)
    assert (await schedule(api, boss.headers, target)).status_code == 202

    asked = await api.post(
        "/v1/auth/exchange",
        json={
            "firebase_id_token": google.id_token(phone_number="+919800010020", sub="del-20"),
            "device": {"platform": "android", "push_token": None},
        },
    )
    kept = await signed_in(api, google, 20, keep_account=True)

    assert asked.status_code == 409 and asked.json()["code"] == "identity.deletion_pending"
    assert kept["deletion_cancelled"] is True
