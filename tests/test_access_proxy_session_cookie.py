import base64
import asyncio
import time
import unittest
from typing import AsyncIterator, Callable

import httpx
from fastapi.testclient import TestClient

from backend.local.http import access_proxy


PASSWORD = "tunnel-password-123"


def _basic_header(password=PASSWORD, username=access_proxy.AUTH_USERNAME):
    encoded = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
    return {"Authorization": f"Basic {encoded}"}


class _StubStream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes]):
        self._chunks = chunks

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for chunk in self._chunks:
            yield chunk


class _StubTransport(httpx.AsyncBaseTransport):
    """Async transport that leaves the body readable, unlike MockTransport."""

    def __init__(self, handler: Callable[[httpx.Request], httpx.Response]):
        self._handler = handler

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        response = self._handler(request)
        body = response.content
        return httpx.Response(
            response.status_code,
            headers=response.headers,
            stream=_StubStream([body] if body else []),
        )


class AccessProxySessionCookieTests(unittest.TestCase):
    def setUp(self):
        def upstream(request):
            return httpx.Response(
                206 if request.headers.get("range") else 200,
                headers={"content-type": "video/mp4", "accept-ranges": "bytes"},
                content=b"video-bytes",
            )

        self.client = httpx.AsyncClient(transport=_StubTransport(upstream))
        self.addCleanup(lambda: asyncio.run(self.client.aclose()))
        self.app = access_proxy.app
        # TestClient runs lifespan, but this test does not want to read the real
        # password file. Seed the same state the lifespan would.
        self.app.state.access_password = PASSWORD
        self.app.state.http_client = self.client

    def test_requests_without_credentials_still_get_a_challenge(self):
        response = TestClient(self.app).get("/api/videos/s/v/preview", headers={"Range": "bytes=0-1023"})
        self.assertEqual(response.status_code, 401)
        self.assertIn("basic", response.headers["www-authenticate"].lower())
        self.assertNotIn(access_proxy.SESSION_COOKIE, response.cookies)

    def test_basic_auth_issues_a_persistent_signed_cookie(self):
        response = TestClient(self.app).get("/api/videos/s/v/preview", headers=_basic_header())
        self.assertEqual(response.status_code, 200)
        cookie = response.cookies[access_proxy.SESSION_COOKIE]
        self.assertTrue(cookie.startswith("v1."))
        self.assertGreater(len(cookie.rsplit(".", 1)[1]), 32)
        set_cookie = response.headers["set-cookie"].lower()
        self.assertIn("httponly", set_cookie)
        self.assertIn("samesite=lax", set_cookie)
        self.assertIn("path=/", set_cookie)
        # iPadOS keeps cookies for the separate AVFoundation process only when
        # the cookie has an explicit lifetime.
        self.assertIn(f"max-age={access_proxy.SESSION_TTL_SECONDS}", set_cookie)
        self.assertNotIn("secure", set_cookie)
        self.assertEqual(response.content, b"video-bytes")

    def test_forwarded_https_marks_the_cookie_secure(self):
        response = TestClient(self.app).get(
            "/", headers={**_basic_header(), "x-forwarded-proto": "https"}
        )
        self.assertIn("secure", response.headers["set-cookie"].lower())

    def test_signed_cookie_authorizes_media_requests_without_basic_auth(self):
        token = access_proxy._session_token(PASSWORD, int(time.time()) + 600)
        response = TestClient(self.app).get(
            "/api/videos/s/v/preview",
            headers={"Range": "bytes=0-1023"},
            cookies={access_proxy.SESSION_COOKIE: token},
        )
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.content, b"video-bytes")

    def test_forged_expired_and_rotated_cookies_are_rejected(self):
        now = int(time.time())
        forged = f"v1.{now + 600}.{'0' * 64}"
        expired = access_proxy._session_token(PASSWORD, now - 1)
        rotated = access_proxy._session_token("a-different-password", now + 600)
        for token in (forged, expired, rotated, "garbage"):
            with self.subTest(token=token):
                response = TestClient(self.app).get(
                    "/api/videos/s/v/preview", cookies={access_proxy.SESSION_COOKIE: token}
                )
                self.assertEqual(response.status_code, 401)

    def test_oversized_expiry_is_rejected_without_a_server_error(self):
        oversized = f"v1.{'9' * 5000}.{'0' * 64}"
        response = TestClient(self.app).get(
            "/api/videos/s/v/preview", cookies={access_proxy.SESSION_COOKIE: oversized}
        )
        self.assertEqual(response.status_code, 401)

    def test_basic_auth_header_is_not_forwarded_upstream(self):
        seen = {}

        def capture(request):
            seen["authorization"] = request.headers.get("authorization")
            return httpx.Response(200, content=b"ok")

        client = httpx.AsyncClient(transport=_StubTransport(capture))
        self.app.state.http_client = client
        response = TestClient(self.app).get("/", headers=_basic_header())
        asyncio.run(client.aclose())
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(seen["authorization"])

    def test_session_cookie_is_not_forwarded_upstream(self):
        seen = {}

        def capture(request):
            seen["cookie"] = request.headers.get("cookie")
            return httpx.Response(200, content=b"ok")

        token = access_proxy._session_token(PASSWORD, int(time.time()) + 600)
        client = httpx.AsyncClient(transport=_StubTransport(capture))
        self.app.state.http_client = client
        response = TestClient(self.app).get(
            "/",
            headers={"Cookie": f"theme=dark; {access_proxy.SESSION_COOKIE}={token}"},
        )
        asyncio.run(client.aclose())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen["cookie"], "theme=dark")


if __name__ == "__main__":
    unittest.main()
