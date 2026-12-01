"""Staff lookup, revoke and the hub's staff (spec §3.6): the console's Users page, Delivery log
and the franchise Staff page. These show personal data to staff, so each is limited to what the
role needs: the admin lookup is audit-logged and the hub list masks phones."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status

from gharbasket.modules.identity import deletion, staff_admin
from gharbasket.modules.identity.schemas import (
    AdminDeletionIn,
    AdminDeletionOut,
    AdminUser,
    AnyRole,
    HubStaff,
    PendingGrant,
    WalletRefundOut,
    normalise_phone,
)
from gharbasket.platform.db import DbSession
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.idempotency import Idempotent
from gharbasket.platform.pagination import Cursor, Page
from gharbasket.platform.permissions import Permit, require
from gharbasket.platform.revocations import mark_grants_revoked, mark_revoked
from gharbasket.platform.settings import Settings, get_settings
from gharbasket.platform.valkey import Valkey

router = APIRouter(tags=["identity"])

AdminLimit = Annotated[int, Query(ge=1, le=50, description="Items per page (default 20)")]
StaffLimit = Annotated[int, Query(ge=1, le=200, description="Items per page (default 100)")]


def _problem(description: str) -> dict[str, Any]:
    return {"description": description, "content": {"application/problem+json": {}}}


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _invalid(detail: str) -> ProblemError:
    return ProblemError(422, "request.invalid", detail)


@router.get(
    "/admin/users",
    summary="Admin: find a user by phone or name, list the staff or the pending grants "
    "(audit-logged)",
    responses={
        401: _problem("auth.invalid_token"),
        403: _problem("auth.forbidden, auth.role_not_granted"),
        422: _problem(
            "request.invalid (not exactly one filter, a bad number), request.invalid_cursor"
        ),
    },
    response_model=Page[AdminUser] | Page[PendingGrant],
)
async def admin_users(
    permit: Annotated[Permit, require("users:read")],
    session: DbSession,
    response: Response,
    phone: Annotated[
        str | None, Query(max_length=20, description="An Indian mobile, any usual way of typing")
    ] = None,
    q: Annotated[str | None, Query(description="2 to 60 characters of a name")] = None,
    staff: Annotated[bool | None, Query(description="true: everyone holding a staff role")] = None,
    pending: Annotated[
        bool | None, Query(description="true: staff roles waiting for a sign-in")
    ] = None,
    cursor: Cursor = None,
    limit: AdminLimit = 20,
) -> Page[AdminUser] | Page[PendingGrant]:
    given = [
        name
        for name, value in (("phone", phone), ("q", q), ("staff", staff), ("pending", pending))
        if value is not None
    ]
    if len(given) != 1:
        raise _invalid("Send exactly one of phone, q, staff or pending.")
    if staff is False or pending is False:
        raise _invalid("staff and pending take only true.")
    _no_store(response)
    admin_id = permit.principal.user_id

    result: Page[AdminUser] | Page[PendingGrant]
    if phone is not None:
        try:
            number = normalise_phone(phone)
        except ValueError as exc:
            raise _invalid("That is not a valid phone number.") from exc
        result = Page(
            items=await staff_admin.users_by_phone(session, admin_id, number), next_cursor=None
        )
    elif q is not None:
        typed = " ".join(q.split())
        if not 2 <= len(typed) <= 60:
            raise _invalid("The name to look for must be 2 to 60 characters.")
        users, next_cursor = await staff_admin.users_by_name(
            session, admin_id, typed, cursor=cursor, limit=limit
        )
        result = Page(items=users, next_cursor=next_cursor)
    elif staff:
        users, next_cursor = await staff_admin.staff_users(
            session, admin_id, cursor=cursor, limit=limit
        )
        result = Page(items=users, next_cursor=next_cursor)
    else:
        grants, next_cursor = await staff_admin.pending_grants(
            session, admin_id, cursor=cursor, limit=limit
        )
        result = Page(items=grants, next_cursor=next_cursor)
    await session.commit()  # the audit entry
    return result


@router.delete(
    "/admin/user-roles/{grant_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Admin: revoke a staff grant or cancel a pending one (audit-logged; the person's "
    "next request no longer has the role)",
    description=(
        "Roles travel in the 15-minute access token. After the revoke commits, the grant goes on "
        "a Valkey list (platform/revocations.py) that refuses, with 401 auth.invalid_token, any "
        "token issued before the revoke that still carries it. The app then refreshes, and the "
        "new token is read from user_roles. If Valkey is unreachable the old token keeps the "
        "role until it expires (at most 15 minutes), as before."
    ),
    responses={
        401: _problem("auth.invalid_token"),
        403: _problem(
            "auth.forbidden, auth.role_not_granted, identity.not_admin (the admin role was removed)"
        ),
        404: _problem("identity.role_not_found"),
        409: _problem(
            "identity.role_not_removable (customer or partner role), "
            "identity.cannot_remove_own_admin, identity.last_admin"
        ),
    },
)
async def revoke_role(
    grant_id: uuid.UUID,
    permit: Annotated[Permit, require("roles:revoke")],
    session: DbSession,
    valkey: Valkey,
) -> None:
    revoked = await staff_admin.revoke_grant(session, grant_id, permit.principal.user_id)
    await session.commit()
    if revoked is not None:
        user_id, grant = revoked
        await mark_grants_revoked(valkey, user_id, [grant])


@router.post(
    "/admin/users/{user_id}/deletion",
    status_code=status.HTTP_202_ACCEPTED,
    summary="Admin: schedule a person's account deletion on their verified request "
    "(Idempotency-Key required; audit-logged)",
    description=(
        "For someone who cannot use the app and asked support (spec §3.5, staff-assisted). The "
        "same deletion as DELETE /v1/me: every device is signed out, the wallet is refunded to "
        "its source in this transaction, and the account is purged after 30 days unless the "
        "person signs in and chooses Keep my account. No OTP: the admin records how support "
        "checked the request came from the account's number. The app cannot tell the person "
        "(their devices are signed out), so support answers them where they asked."
    ),
    responses={
        401: _problem("auth.invalid_token"),
        403: _problem(
            "auth.forbidden, auth.role_not_granted, identity.not_admin (the admin role was removed)"
        ),
        404: _problem("identity.user_not_found"),
        409: _problem(
            "identity.staff_account (with roles): remove the staff roles first; "
            "identity.deletion_blocked_open_duties (with duties: [{kind, count}], kind one of "
            "rider_route, captain_bags, kitchen_tiffins, packing); "
            "identity.deletion_already_scheduled (with requested_at, purge_on); "
            "identity.account_blocked"
        ),
        422: _problem("request.invalid (a phone number or email in reason or note)"),
    },
)
async def schedule_deletion(
    user_id: uuid.UUID,
    body: AdminDeletionIn,
    permit: Annotated[Permit, require("users:delete")],
    session: DbSession,
    idem: Idempotent,
    valkey: Valkey,
    settings: Annotated[Settings, Depends(get_settings)],
) -> AdminDeletionOut:
    scheduled, ended, refund = await deletion.request_by_staff(
        session,
        user_id,
        admin_id=permit.principal.user_id,
        audit_after={"requested_by": "staff", **body.model_dump()},
        settings=settings,
    )
    result = AdminDeletionOut(
        user_id=user_id,
        status="scheduled",
        requested_at=scheduled.requested_at,
        purge_on=scheduled.purge_on,
        wallet_refund=None
        if refund is None
        else WalletRefundOut(refund_id=refund.id, amount_paise=refund.amount_paise),
    )
    await idem.save(status.HTTP_202_ACCEPTED, result)
    await session.commit()
    await mark_revoked(valkey, ended)
    return result


@router.get(
    "/hubs/{hub_id}/staff",
    summary="The hub's role grants: names and masked phones (hub staff of the hub, admin)",
    responses={
        401: _problem("auth.invalid_token"),
        403: _problem("auth.forbidden, auth.role_not_granted"),
        422: _problem("request.invalid_cursor, request.invalid"),
    },
)
async def hub_staff(
    hub_id: uuid.UUID,
    permit: Annotated[Permit, require("staff:read")],
    session: DbSession,
    response: Response,
    role: Annotated[AnyRole | None, Query()] = None,
    cursor: Cursor = None,
    limit: StaffLimit = 100,
) -> Page[HubStaff]:
    permit.ensure(hub_id)
    _no_store(response)
    items, next_cursor = await staff_admin.hub_staff(
        session, hub_id, role=role, cursor=cursor, limit=limit
    )
    return Page(items=items, next_cursor=next_cursor)
