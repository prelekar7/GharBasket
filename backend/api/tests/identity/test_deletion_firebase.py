"""The purge deletes the person's Firebase Authentication user (M1 §3.5): found by phone, deleted
by uid, retried the next night when Firebase fails, never with the phone number in a log."""

import json
import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx2
import pytest
import structlog
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.identity import deletion, purge_firebase
from gharbasket.modules.identity import jobs as identity_jobs
from gharbasket.modules.identity.firebase_users import FirebaseAuthError, FirebaseUsers
from gharbasket.modules.identity.models import Deletion, User
from gharbasket.platform.google_auth import AccessTokens
from gharbasket.platform.jobs import run_job
from gharbasket.platform.settings import Settings

from .. import seed_cache as cached
from ..conftest import make_settings
from .conftest import ClientFactory
from .fake_firebase import PROJECT_ID, FakeGoogle
from .test_deletion import customer, phone, phone_anywhere

pytestmark = [pytest.mark.anyio, pytest.mark.services]

TOKEN_URI = "https://oauth2.test/token"
ACCOUNT_EMAIL = "firebase-adminsdk-test@gharbasket-test.iam.gserviceaccount.com"
TOOLKIT = f"https://identitytoolkit.googleapis.com/v1/projects/{PROJECT_ID}/accounts"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def service_account() -> dict[str, Any]:
    pem = KEY.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    return {
        "type": "service_account",
        "project_id": PROJECT_ID,
        "private_key": pem.decode(),
        "client_email": ACCOUNT_EMAIL,
        "token_uri": TOKEN_URI,
    }


SETTINGS = make_settings(
    fcm_service_account=json.dumps(service_account()), firebase_project_id=PROJECT_ID
)


def ms(at: datetime) -> str:
    return str(int(at.timestamp() * 1000))


def toolkit_error(status: int, message: str) -> httpx2.Response:
    return httpx2.Response(status, json={"error": {"code": status, "message": message}})


class FakeToolkit:
    """Firebase Authentication's users, behind the Identity Toolkit REST API."""

    def __init__(self) -> None:
        self.users: dict[str, dict[str, str]] = {}  # uid → {phoneNumber, lastLoginAt}
        self.refuse: dict[str, httpx2.Response] = {}  # action → the answer instead
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def add(self, uid: str, number: str, last_login: datetime | None = None) -> None:
        when = last_login or datetime.now(UTC) - timedelta(days=40)
        self.users[uid] = {"localId": uid, "phoneNumber": number, "lastLoginAt": ms(when)}

    def handle(self, request: httpx2.Request) -> httpx2.Response:
        url = str(request.url)
        if url == TOKEN_URI:
            return httpx2.Response(200, json={"access_token": "ya29.fake", "expires_in": 3599})
        assert request.headers["authorization"] == "Bearer ya29.fake"
        action = url.removeprefix(f"{TOOLKIT}:")
        body = json.loads(request.content)
        self.calls.append((action, body))
        if action in self.refuse:
            return self.refuse[action]
        if action == "lookup":
            found = [
                u
                for u in self.users.values()
                if u["phoneNumber"] in body.get("phoneNumber", [])
                or u["localId"] in body.get("localId", [])
            ]
            return httpx2.Response(200, json={"kind": "x", **({"users": found} if found else {})})
        if action == "delete":
            if self.users.pop(body["localId"], None) is None:
                return toolkit_error(400, "USER_NOT_FOUND")
            return httpx2.Response(200, json={"kind": "x"})
        raise AssertionError(url)

    def client(self) -> httpx2.AsyncClient:
        return httpx2.AsyncClient(transport=httpx2.MockTransport(self.handle))


@pytest.fixture(autouse=True)
def fresh_tokens() -> Iterator[None]:
    AccessTokens.clear()
    yield
    AccessTokens.clear()


@pytest.fixture(autouse=True)
async def societies(db_session: AsyncSession) -> None:
    await cached.seed_societies(db_session)


@pytest.fixture
def toolkit() -> FakeToolkit:
    return FakeToolkit()


async def purge(
    db: AsyncSession, day: date, toolkit: FakeToolkit, settings: Settings = SETTINGS
) -> dict[str, Any]:
    """The purge as if the IST date were `day` (as in test_deletion), against `toolkit`."""
    shift = (day - datetime.now(deletion.IST).date()).days
    moved = {
        "purge_on": Deletion.purge_on - shift,
        "last_attempt_on": Deletion.last_attempt_on - shift,
    }
    await db.execute(update(Deletion).values(moved))
    run = await run_job(db, "purge_deleted_users", settings=settings, http=toolkit.client())
    back = {
        "purge_on": Deletion.purge_on + shift,
        "last_attempt_on": Deletion.last_attempt_on + shift,
    }
    await db.execute(update(Deletion).values(back))
    await db.commit()
    assert run.status == "ok", run.error
    assert run.summary is not None
    return run.summary


async def deleting(
    clients: ClientFactory, google: FakeGoogle, n: int = 1
) -> tuple[uuid.UUID, date]:
    """A customer who asked for deletion: her id and purge date."""
    api = clients()
    headers, user_id = await customer(api, google, n)
    answer = await api.delete("/v1/me", headers=headers)
    assert answer.status_code == 202, answer.text
    return user_id, date.fromisoformat(answer.json()["purge_on"])


async def deletion_with_firebase(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, n: int = 1
) -> tuple[uuid.UUID, date]:
    user_id, purge_on = await deleting(clients, google, n)
    toolkit.add(f"fb-{n}", phone(n))
    return user_id, purge_on


async def tombstone(db: AsyncSession, user_id: uuid.UUID) -> Deletion:
    found = await db.get(Deletion, user_id, populate_existing=True)
    assert found is not None
    return found


async def test_the_purge_deletes_the_firebase_user_and_logs_no_phone(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, db_session: AsyncSession
) -> None:
    user_id, purge_on = await deletion_with_firebase(clients, google, toolkit)

    with structlog.testing.capture_logs() as logs:
        summary = await purge(db_session, purge_on, toolkit)

    assert summary["purged"] == 1
    assert summary["firebase"] == {"deleted": 1, "pending": [], "error": None}
    assert toolkit.users == {}
    assert toolkit.calls == [
        ("lookup", {"phoneNumber": [phone(1)]}),
        ("delete", {"localId": "fb-1"}),
    ]
    gone = await tombstone(db_session, user_id)
    assert gone.purged_at is not None and gone.counts is not None
    assert gone.counts["firebase_auth"] == {"users": 1}
    assert await db_session.get(User, user_id) is None
    assert await phone_anywhere(db_session, phone(1)) == {}
    # The logs name the user id, never the phone number, the uid or the access token.
    assert {"event": "firebase_user_deleted", "user_id": str(user_id)}.items() <= next(
        e for e in logs if e["event"] == "firebase_user_deleted"
    ).items()
    text = repr(logs)
    assert phone(1)[3:] not in text and "fb-1" not in text and "ya29" not in text


async def test_a_firebase_user_already_gone_is_not_an_error(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, db_session: AsyncSession
) -> None:
    nobody, purge_on = await deleting(clients, google, 1)  # never in Firebase (or deleted there)
    raced, _ = await deletion_with_firebase(clients, google, toolkit, 2)
    # Found by phone, then gone before the delete (deleted in the Firebase console, say).
    toolkit.refuse["delete"] = toolkit_error(400, "USER_NOT_FOUND")

    summary = await purge(db_session, purge_on, toolkit)

    assert summary["purged"] == 2
    assert summary["firebase"] == {"deleted": 0, "pending": [], "error": None}
    for user_id in (nobody, raced):
        gone = await tombstone(db_session, user_id)
        assert gone.counts is not None and gone.counts["firebase_auth"] == {"users": 0}


async def test_a_failed_delete_purges_our_data_and_retries_the_next_night(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, db_session: AsyncSession
) -> None:
    user_id, purge_on = await deletion_with_firebase(clients, google, toolkit)
    toolkit.refuse["delete"] = toolkit_error(503, "Service unavailable")

    with structlog.testing.capture_logs() as logs:
        first = await purge(db_session, purge_on, toolkit)

    # Our own purge is not held back: the tombstone keeps only the uid, for the retry.
    assert first["purged"] == 1
    assert first["firebase"] == {"deleted": 0, "pending": [str(user_id)], "error": "HTTP 503"}
    gone = await tombstone(db_session, user_id)
    assert gone.purged_at is not None and gone.counts is not None
    assert gone.counts["firebase_auth"] == {"users": 0, "pending_uid": "fb-1"}
    assert await db_session.get(User, user_id) is None
    assert await phone_anywhere(db_session, phone(1)) == {}
    assert phone(1)[3:] not in repr(logs) and "fb-1" not in repr(logs)
    problems = await identity_jobs.firebase_users_left(db_session, datetime.now(UTC))
    assert problems == [
        "1 purged account(s) still have a Firebase user (the service account in "
        "FCM_SERVICE_ACCOUNT needs roles/firebaseauth.admin)"
    ]

    # Still down the next night: still pending, and one call is all it costs.
    toolkit.calls.clear()
    again = await purge(db_session, purge_on + timedelta(days=1), toolkit)
    assert again["firebase"]["pending"] == [str(user_id)]
    assert [action for action, _ in toolkit.calls] == ["lookup", "delete"]

    del toolkit.refuse["delete"]
    healed = await purge(db_session, purge_on + timedelta(days=2), toolkit)
    assert healed["firebase"] == {"deleted": 1, "pending": [], "error": None}
    assert toolkit.users == {}
    gone = await tombstone(db_session, user_id)
    assert gone.counts is not None and gone.counts["firebase_auth"] == {"users": 1}
    assert await identity_jobs.firebase_users_left(db_session, datetime.now(UTC)) == []

    # Nothing left to retry.
    toolkit.calls.clear()
    assert (await purge(db_session, purge_on + timedelta(days=3), toolkit))["firebase"] == {
        "deleted": 0,
        "pending": [],
        "error": None,
    }
    assert toolkit.calls == []


async def test_a_retry_leaves_a_uid_the_same_phone_signed_up_with_again(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, db_session: AsyncSession
) -> None:
    user_id, purge_on = await deletion_with_firebase(clients, google, toolkit)
    toolkit.refuse["delete"] = toolkit_error(500, "INTERNAL")
    assert (await purge(db_session, purge_on, toolkit))["firebase"]["pending"] == [str(user_id)]

    # She signed up again before the retry: Firebase kept her number on the same uid.
    toolkit.add("fb-1", phone(1), last_login=datetime.now(UTC) + timedelta(minutes=5))
    del toolkit.refuse["delete"]
    summary = await purge(db_session, purge_on + timedelta(days=1), toolkit)

    assert summary["firebase"] == {"deleted": 0, "pending": [], "error": None}
    assert "fb-1" in toolkit.users  # her new account's sign-in, not ours to delete
    gone = await tombstone(db_session, user_id)
    assert gone.counts is not None and gone.counts["firebase_auth"] == {"users": 0}


async def test_without_the_iam_role_the_purge_waits_and_says_which_role(
    clients: ClientFactory, google: FakeGoogle, toolkit: FakeToolkit, db_session: AsyncSession
) -> None:
    first, purge_on = await deletion_with_firebase(clients, google, toolkit, 1)
    second, _ = await deletion_with_firebase(clients, google, toolkit, 2)
    toolkit.refuse["lookup"] = toolkit_error(403, "The caller does not have permission")

    with structlog.testing.capture_logs() as logs:
        summary = await purge(db_session, purge_on, toolkit)

    # Nothing of ours is erased while the number is the only way to find the Firebase user.
    assert summary["purged"] == 0
    assert summary["blocked"] == {
        str(first): ["firebase_unavailable"],
        str(second): ["firebase_unavailable"],
    }
    assert summary["firebase"] == {"deleted": 0, "pending": [], "error": "HTTP 403"}
    assert len(toolkit.calls) == 1  # no more calls once Firebase refused in this run
    assert await db_session.get(User, first) is not None
    denied = next(e for e in logs if e["event"] == "firebase_auth_permission_denied")
    assert denied["account"] == ACCOUNT_EMAIL and "roles/firebaseauth.admin" in denied["needs"]
    assert phone(1)[3:] not in repr(logs) and phone(2)[3:] not in repr(logs)
    assert await identity_jobs.firebase_users_left(db_session, datetime.now(UTC)) == [
        "2 account deletion(s) wait on Firebase Authentication (the service account in "
        "FCM_SERVICE_ACCOUNT needs roles/firebaseauth.admin)"
    ]

    del toolkit.refuse["lookup"]
    healed = await purge(db_session, purge_on + timedelta(days=1), toolkit)
    assert healed["purged"] == 2 and healed["firebase"]["deleted"] == 2
    assert toolkit.users == {}
    assert await identity_jobs.firebase_users_left(db_session, datetime.now(UTC)) == []


async def test_a_deployed_purge_without_a_service_account_waits(db_session: AsyncSession) -> None:
    step = purge_firebase.FirebaseStep(None, required=True)
    assert (
        await purge_firebase.before_purge(db_session, uuid.uuid4(), step)
        == "firebase_not_configured"
    )
    local = purge_firebase.FirebaseStep(None, required=False)
    assert await purge_firebase.before_purge(db_session, uuid.uuid4(), local) is None


@pytest.mark.parametrize(
    ("answer", "reason", "permission"),
    [
        (toolkit_error(403, "PERMISSION_DENIED: no"), "HTTP 403 PERMISSION_DENIED", True),
        (toolkit_error(400, "INVALID_ID_TOKEN"), "HTTP 400 INVALID_ID_TOKEN", False),
        (httpx2.Response(502, text="<html>"), "HTTP 502", False),
        (httpx2.ReadTimeout("slow"), "ReadTimeout", False),
    ],
)
async def test_firebase_refusals_become_safe_reasons(
    answer: httpx2.Response | Exception, reason: str, permission: bool
) -> None:
    def handle(request: httpx2.Request) -> httpx2.Response:
        if str(request.url) == TOKEN_URI:
            return httpx2.Response(200, json={"access_token": "ya29.fake", "expires_in": 3599})
        if isinstance(answer, Exception):
            raise answer
        return answer

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(handle))
    users = FirebaseUsers(http, service_account(), PROJECT_ID)
    with pytest.raises(FirebaseAuthError) as raised:
        await users.delete("fb-1")
    assert (raised.value.reason, raised.value.permission) == (reason, permission)


async def test_a_refused_access_token_is_a_firebase_failure() -> None:
    def handle(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(400, json={"error": "invalid_grant"})

    http = httpx2.AsyncClient(transport=httpx2.MockTransport(handle))
    users = FirebaseUsers(http, service_account(), PROJECT_ID)
    with pytest.raises(FirebaseAuthError, match="token endpoint: HTTP 400"):
        await users.by_phone(phone(1))
