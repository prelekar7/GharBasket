"""The purge's Firebase step (spec §3.5, purge step 3): the person's Firebase Authentication user
(phone number, sign-in times) is deleted with their account.

We never stored the Firebase uid, so the phone number is the only way to find the user, and it
is gone once M1's rows are. So, for each account the purge is about to erase:
- the user is looked up by phone first. If Firebase cannot be asked (down, the service account
  lacks its role, or no service account on a deployed environment), the account waits with
  `firebase_unavailable` or `firebase_not_configured`, like any other blocker, and the next
  night tries again. Nothing of ours is touched, so the number is never lost;
- the user, if any, is deleted. "Already gone" counts as done. If the delete fails, our own purge
  goes ahead anyway and the tombstone keeps only the uid (`counts.firebase_auth.pending_uid`) for
  the next night, which deletes it and then drops the uid.
After the first failure in a run, no more calls are made in that run: one slow or refused Google
does not hold the job's transaction for every account.

The `identity.firebase_users` ops probe (jobs.py) tells the `ops` alert while any account waits
on Firebase or any tombstone still holds a uid.
"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.identity.firebase_users import (
    TIMEOUT,
    FirebaseAuthError,
    FirebaseUsers,
)
from gharbasket.modules.identity.models import Deletion, User
from gharbasket.platform import tracing
from gharbasket.platform.jobs import JobContext

KEY = "firebase_auth"  # the tombstone's counts entry: {"users": 0 | 1} or with "pending_uid"
UNAVAILABLE = "firebase_unavailable"
NOT_CONFIGURED = "firebase_not_configured"

log = structlog.get_logger("gharbasket.identity.purge_firebase")


@dataclass
class FirebaseStep:
    """One run's Firebase: the client (None when FCM_SERVICE_ACCOUNT is unset), whether the
    purge must wait without it (every deployed environment), and the run's first failure."""

    users: FirebaseUsers | None
    required: bool
    failure: str | None = None


@asynccontextmanager
async def firebase_step(ctx: JobContext) -> AsyncIterator[FirebaseStep]:
    settings = ctx.settings
    required = not settings.is_local
    if not settings.fcm_enabled:
        if required:
            log.error("firebase_auth_not_configured", needs="FCM_SERVICE_ACCOUNT")
        yield FirebaseStep(None, required)
        return
    account = settings.fcm_credentials
    project = settings.firebase_project_id or str(account["project_id"])
    if ctx.http is not None:
        yield FirebaseStep(FirebaseUsers(ctx.http, account, project), required)
        return
    async with tracing.http_client(timeout=TIMEOUT) as http:  # tools: a short-lived client
        yield FirebaseStep(FirebaseUsers(http, account, project), required)


async def before_purge(
    session: AsyncSession, user_id: uuid.UUID, step: FirebaseStep
) -> dict[str, Any] | str | None:
    """Delete the account's Firebase user before our rows go. Returns the tombstone's entry, the
    reason the purge must wait, or None when Firebase is off (a developer machine)."""
    if step.users is None:
        return NOT_CONFIGURED if step.required else None
    if step.failure is not None:
        return UNAVAILABLE
    phone = await session.scalar(select(User.phone_e164).where(User.id == user_id))
    if phone is None:
        return {"users": 0}
    try:
        found = await step.users.by_phone(phone)
    except FirebaseAuthError as exc:
        step.failure = exc.reason
        log.warning("firebase_user_lookup_failed", user_id=str(user_id), reason=exc.reason)
        return UNAVAILABLE
    if found is None:
        return {"users": 0}
    try:
        deleted = await step.users.delete(found.uid)
    except FirebaseAuthError as exc:
        step.failure = exc.reason
        log.warning("firebase_user_delete_deferred", user_id=str(user_id), reason=exc.reason)
        return {"users": 0, "pending_uid": found.uid}
    log.info("firebase_user_deleted", user_id=str(user_id), deleted=deleted)
    return {"users": int(deleted)}


def pending() -> Any:
    """Purged accounts whose Firebase user is still to delete."""
    return Deletion.purged_at.is_not(None) & Deletion.counts[KEY].has_key("pending_uid")


async def retry_pending(session: AsyncSession, step: FirebaseStep) -> tuple[int, list[str]]:
    """Delete the Firebase users a past purge could not: (deleted now, user ids still pending).

    A uid that signed in after the purge belongs to the same phone's new account (Firebase
    keeps one user per number), so it is left to that account instead of deleted."""
    rows = await session.scalars(
        select(Deletion)
        .where(pending())
        .order_by(Deletion.purged_at)
        .with_for_update(skip_locked=True)
    )
    deleted, waiting = 0, []
    for gone in rows.all():
        assert gone.counts is not None and gone.purged_at is not None
        uid = str(gone.counts[KEY]["pending_uid"])
        if step.users is None or step.failure is not None:
            waiting.append(str(gone.user_id))
            continue
        try:
            found = await step.users.by_uid(uid)
            if found is None:
                done = 0
            elif found.last_sign_in_ms > gone.purged_at.timestamp() * 1000:
                done = 0
                log.info("firebase_user_signed_up_again", user_id=str(gone.user_id))
            else:
                done = int(await step.users.delete(uid))
        except FirebaseAuthError as exc:
            step.failure = exc.reason
            log.warning(
                "firebase_user_delete_deferred", user_id=str(gone.user_id), reason=exc.reason
            )
            waiting.append(str(gone.user_id))
            continue
        gone.counts = {**gone.counts, KEY: {"users": done}}  # the uid goes: a new dict is saved
        deleted += done
        log.info("firebase_user_deleted", user_id=str(gone.user_id), deleted=bool(done))
    return deleted, waiting
