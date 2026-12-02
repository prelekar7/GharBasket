"""OAuth access tokens for a Google service account, for our own thin clients of Google's REST
APIs (handbook 10: no SDK): FCM pushes (M11) and Firebase Authentication's user deletion (M1).

We sign a JWT with the service account's key (RS256), trade it at Google's token endpoint and keep
the access token until a minute before it expires, shared by every client with the same account
and scope (a job run builds new clients each time). Errors are left to the caller, which decides
what they mean for its own work; nothing here logs the key or the token.
"""

import time
from typing import Any, ClassVar

import httpx2
import jwt

GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
TOKEN_LIFETIME = 3600
EARLY = 60  # renew this many seconds before the access token expires


class AccessTokens:
    """Access tokens for one service account and one OAuth scope.

    `get` raises `httpx2.HTTPError` when the token endpoint cannot be reached or refuses (an
    `httpx2.HTTPStatusError` carries its status), and `ValueError`, `KeyError` or
    `jwt.PyJWTError` for a broken key or a strange answer."""

    # (client_email, scope) → (access token, expires at as a Unix time)
    _cache: ClassVar[dict[tuple[str, str], tuple[str, float]]] = {}

    def __init__(
        self,
        http: httpx2.AsyncClient,
        service_account: dict[str, Any],
        scope: str,
        *,
        timeout: httpx2.Timeout | None = None,
    ) -> None:
        self.http = http
        self.email = str(service_account["client_email"])
        self._key = str(service_account["private_key"])
        self.token_uri = str(service_account["token_uri"])
        self.scope = scope
        self._timeout = timeout

    async def get(self) -> str:
        cached = self._cache.get((self.email, self.scope))
        now = time.time()
        if cached is not None and now < cached[1] - EARLY:
            return cached[0]
        issued = int(now)
        claims = {
            "iss": self.email,
            "sub": self.email,
            "scope": self.scope,
            "aud": self.token_uri,
            "iat": issued,
            "exp": issued + TOKEN_LIFETIME,
        }
        assertion = jwt.encode(claims, self._key, algorithm="RS256")
        form = {"grant_type": GRANT_TYPE, "assertion": assertion}
        response = await self.http.post(
            self.token_uri, data=form, timeout=self._timeout or httpx2.USE_CLIENT_DEFAULT
        )
        response.raise_for_status()
        body = response.json()
        token = str(body["access_token"])
        expires = now + float(body.get("expires_in", TOKEN_LIFETIME))
        self._cache[(self.email, self.scope)] = (token, expires)
        return token

    def drop(self) -> None:
        """Forget the cached token (Google answered 401: it was revoked early)."""
        self._cache.pop((self.email, self.scope), None)

    @classmethod
    def clear(cls) -> None:
        """Forget every cached token (tests)."""
        cls._cache.clear()
