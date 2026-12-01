"""Our own thin async client for Firebase Cloud Messaging's HTTP v1 API on httpx2 (handbook 10:
no SDK).

FCM wants an OAuth access token from the service account (`platform.google_auth`, cached per
account and scope, so a job run that builds a new client each minute reuses it). `send` never
raises: it says what happened, and the job decides what to do about it.
"""

from dataclasses import dataclass
from typing import Any

import httpx2
import jwt
import structlog

from gharbasket.platform.google_auth import AccessTokens

SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
SEND_URL = "https://fcm.googleapis.com/v1/projects/{project}/messages:send"
log = structlog.get_logger("gharbasket.notifications.fcm")


@dataclass(frozen=True)
class Sent:
    name: str  # "projects/<id>/messages/<id>"


@dataclass(frozen=True)
class Unregistered:
    """The token is gone (the app was uninstalled or the token rotated): stop using it."""


@dataclass(frozen=True)
class Retry:
    reason: str


@dataclass(frozen=True)
class Failed:
    reason: str


Outcome = Sent | Unregistered | Retry | Failed


def _retryable(status: int) -> bool:
    return status == 429 or status >= 500


def _error(response: httpx2.Response) -> tuple[str, str]:
    """FCM's error code (the FcmError detail, else the status) and message, from its body."""
    try:
        body = response.json()
    except ValueError:
        return "", ""
    error = body.get("error") if isinstance(body, dict) else None
    if not isinstance(error, dict):
        return "", ""
    details = [d for d in error.get("details") or [] if isinstance(d, dict)]
    codes = [d["errorCode"] for d in details if "errorCode" in d]
    return str(codes[0] if codes else error.get("status", "")), str(error.get("message", ""))


class FcmClient:
    def __init__(self, http: httpx2.AsyncClient, service_account: dict[str, Any]) -> None:
        self.http = http
        self._tokens = AccessTokens(http, service_account, SCOPE)
        self.send_url = SEND_URL.format(project=service_account["project_id"])

    async def send(self, token: str, title: str, body: str, data: dict[str, str]) -> Outcome:
        """One push to one device."""
        try:
            access = await self._tokens.get()
        except httpx2.HTTPStatusError as exc:
            status = exc.response.status_code
            log.warning("fcm_token_refused", status=status)
            reason = f"token endpoint: HTTP {status}"
            return Retry(reason) if _retryable(status) else Failed(reason)
        except httpx2.HTTPError as exc:
            log.warning("fcm_token_unreachable", reason=type(exc).__name__)
            return Retry(f"token endpoint: {type(exc).__name__}")
        except (ValueError, KeyError, jwt.PyJWTError) as exc:  # a bad key, or a strange answer
            log.warning("fcm_token_failed", reason=type(exc).__name__)
            return Failed(f"token: {type(exc).__name__}")

        message = {"token": token, "notification": {"title": title, "body": body}, "data": data}
        try:
            response = await self.http.post(
                self.send_url,
                json={"message": message},
                headers={"Authorization": f"Bearer {access}"},
            )
        except httpx2.HTTPError as exc:
            log.warning("fcm_unreachable", reason=type(exc).__name__)
            return Retry(type(exc).__name__)
        status = response.status_code
        if status == 200:
            try:
                return Sent(str(response.json().get("name", "")))
            except ValueError:
                return Sent("")
        code, text = _error(response)
        # Only the status and FCM's code are logged: the message can echo the token.
        log.info("fcm_refused", status=status, code=code)
        if (
            status == 404
            or code == "UNREGISTERED"
            or (status == 400 and code == "INVALID_ARGUMENT" and "token" in text.lower())
        ):
            return Unregistered()
        if status == 401:  # our access token was revoked early: get a new one next time
            self._tokens.drop()
            return Retry("HTTP 401")
        if _retryable(status):
            return Retry(f"HTTP {status} {code}".strip())
        return Failed(f"HTTP {status} {code}".strip())
