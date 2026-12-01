"""Deleting a person's Firebase Authentication user when their account is purged (spec §3.5,
handbook 13 §13.6): Firebase keeps the phone number and sign-in times of everyone who entered an
OTP, and our privacy notice promises the number goes.

Our own thin client of the Identity Toolkit REST API (handbook 10: no SDK), authorised as the
service account in FCM_SERVICE_ACCOUNT (`platform.google_auth`) with the `identitytoolkit` scope:
- `accounts:lookup` by phone number finds the user's Firebase uid (we never stored it); it needs
  the IAM permission `firebaseauth.users.get`;
- `accounts:delete` by uid deletes it; it needs `firebaseauth.users.delete`.
Both are in the role Firebase Authentication Admin (`roles/firebaseauth.admin`).

Every call has its own timeout. Logs carry the HTTP status and Google's error code, never the
phone number, the uid, the access token or Google's message (which can echo what we sent).
"""

from dataclasses import dataclass
from typing import Any

import httpx2
import jwt
import structlog

from gharbasket.platform.google_auth import AccessTokens

SCOPE = "https://www.googleapis.com/auth/identitytoolkit"
BASE_URL = "https://identitytoolkit.googleapis.com/v1/projects/{project}/accounts"
# A nightly job of at most 50 accounts: a slow Google must not hold its transaction for long.
TIMEOUT = httpx2.Timeout(10.0, connect=5.0)

log = structlog.get_logger("gharbasket.identity.firebase_users")


@dataclass(frozen=True)
class FirebaseUser:
    uid: str
    last_sign_in_ms: int  # Unix milliseconds of the last sign-in, 0 if never


class FirebaseAuthError(Exception):
    """Firebase Authentication could not be asked. `reason` is safe to log and store: a short
    word and Google's error code, never personal data."""

    def __init__(self, reason: str, *, permission: bool = False) -> None:
        super().__init__(reason)
        self.reason = reason
        self.permission = permission  # the service account lacks an IAM permission


def _error_code(response: httpx2.Response) -> str:
    """Google's error code ("USER_NOT_FOUND", "PERMISSION_DENIED"): the first word of the message
    when it is an upper-case code (the Identity Toolkit's style), else the status."""
    try:
        body = response.json()
    except ValueError:
        return ""
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return ""
    word = str(error.get("message", "")).split(" ", 1)[0].split(":", 1)[0]
    if word.isupper() and word.replace("_", "").isalpha():
        return word
    return str(error.get("status", ""))[:40]


class FirebaseUsers:
    def __init__(
        self, http: httpx2.AsyncClient, service_account: dict[str, Any], project_id: str
    ) -> None:
        self.http = http
        self.account = str(service_account["client_email"])  # not secret: named in the logs
        self.project_id = project_id
        self._tokens = AccessTokens(http, service_account, SCOPE, timeout=TIMEOUT)
        self._url = BASE_URL.format(project=project_id)

    async def _call(self, action: str, body: dict[str, Any]) -> httpx2.Response:
        try:
            access = await self._tokens.get()
        except httpx2.HTTPStatusError as exc:
            status = exc.response.status_code
            log.error("firebase_auth_token_refused", status=status, account=self.account)
            raise FirebaseAuthError(f"token endpoint: HTTP {status}") from None
        except httpx2.HTTPError as exc:
            log.warning("firebase_auth_token_unreachable", reason=type(exc).__name__)
            raise FirebaseAuthError(f"token endpoint: {type(exc).__name__}") from None
        except (ValueError, KeyError, jwt.PyJWTError) as exc:
            log.error("firebase_auth_token_failed", reason=type(exc).__name__)
            raise FirebaseAuthError(f"token: {type(exc).__name__}") from None
        try:
            response = await self.http.post(
                f"{self._url}:{action}",
                json=body,
                headers={"Authorization": f"Bearer {access}"},
                timeout=TIMEOUT,
            )
        except httpx2.HTTPError as exc:
            log.warning("firebase_auth_unreachable", action=action, reason=type(exc).__name__)
            raise FirebaseAuthError(type(exc).__name__) from None
        return response

    def _refused(self, action: str, response: httpx2.Response) -> FirebaseAuthError:
        status, code = response.status_code, _error_code(response)
        if status == 401:  # our access token was revoked early: get a new one next time
            self._tokens.drop()
        if status == 403:
            # The owner grants the role; until then every purge waits or keeps retrying.
            log.error(
                "firebase_auth_permission_denied",
                action=action,
                code=code,
                account=self.account,
                project=self.project_id,
                needs="roles/firebaseauth.admin (Firebase Authentication Admin)",
            )
            return FirebaseAuthError(f"HTTP 403 {code}".strip(), permission=True)
        log.warning("firebase_auth_refused", action=action, status=status, code=code)
        return FirebaseAuthError(f"HTTP {status} {code}".strip())

    async def _lookup(self, body: dict[str, Any]) -> FirebaseUser | None:
        response = await self._call("lookup", body)
        if response.status_code != 200:
            if _error_code(response) == "USER_NOT_FOUND":
                return None
            raise self._refused("lookup", response)
        try:
            users = response.json().get("users") or []
            found = users[0] if users else None
            if found is None:
                return None
            return FirebaseUser(str(found["localId"]), int(found.get("lastLoginAt") or 0))
        except (ValueError, KeyError, TypeError, AttributeError):
            raise FirebaseAuthError("lookup: unexpected answer") from None

    async def by_phone(self, phone_e164: str) -> FirebaseUser | None:
        """The Firebase user signed in with this number, or None if there is none."""
        return await self._lookup({"phoneNumber": [phone_e164]})

    async def by_uid(self, uid: str) -> FirebaseUser | None:
        return await self._lookup({"localId": [uid]})

    async def delete(self, uid: str) -> bool:
        """Delete the user: True if deleted now, False if it was already gone (idempotent)."""
        response = await self._call("delete", {"localId": uid})
        if response.status_code == 200:
            return True
        if _error_code(response) == "USER_NOT_FOUND":
            return False
        raise self._refused("delete", response)
