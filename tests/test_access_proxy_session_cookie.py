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
        self.app.state.auth_attempts = {}
        self.app.state.auth_failure_lock = asyncio.Lock()
        self.http = TestClient(self.app)

    def test_requests_without_credentials_still_get_a_challenge(self):
        response = self.http.get("/api/videos/s/v/preview", headers={"Range": "bytes=0-1023"})
        self.assertEqual(response.status_code, 401)
        self.assertIn("basic", response.headers["www-authenticate"].lower())
        self.assertNotIn(access_proxy.SESSION_COOKIE, response.cookies)

    def test_utf8_basic_credentials_are_rejected_and_counted(self):
        cases = (
            ("vsummary", "密码"),
            ("用户", PASSWORD),
        )
        for index, (username, password) in enumerate(cases, start=1):
            address = f"203.0.113.{30 + index}"
            with self.subTest(username=username):
                response = self.http.get(
                    "/",
                    headers={
                        **_basic_header(password, username),
                        "x-vsummary-client-ip": address,
                    },
                )
                self.assertEqual(response.status_code, 401)
                tracker = self.app.state.auth_attempts[address]
                self.assertEqual(len(tracker["failures"]), 1)

    def test_basic_auth_issues_a_persistent_signed_cookie(self):
        response = self.http.get("/api/videos/s/v/preview", headers=_basic_header())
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
        response = self.http.get(
            "/", headers={**_basic_header(), "x-forwarded-proto": "https"}
        )
        self.assertIn("secure", response.headers["set-cookie"].lower())

    def test_signed_cookie_authorizes_media_requests_without_basic_auth(self):
        token = access_proxy._session_token(PASSWORD, int(time.time()) + 600)
        response = self.http.get(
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
                response = self.http.get(
                    "/api/videos/s/v/preview", cookies={access_proxy.SESSION_COOKIE: token}
                )
                self.assertEqual(response.status_code, 401)

    def test_oversized_expiry_is_rejected_without_a_server_error(self):
        oversized = f"v1.{'9' * 5000}.{'0' * 64}"
        response = self.http.get(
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
        response = self.http.get("/", headers=_basic_header())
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
        response = self.http.get(
            "/",
            headers={"Cookie": f"theme=dark; {access_proxy.SESSION_COOKIE}={token}"},
        )
        asyncio.run(client.aclose())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen["cookie"], "theme=dark")

    def test_unsafe_requests_require_same_origin_browser_metadata(self):
        accepted = [
            {"origin": "http://testserver", "sec-fetch-site": "same-origin"},
            {"referer": "http://testserver/workspace?tab=video"},
            {"sec-fetch-site": "same-origin"},
        ]
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            for headers in accepted:
                with self.subTest(method=method, headers=headers):
                    response = self.http.request(
                        method,
                        "/api/workspace/index/refresh",
                        headers={**_basic_header(), **headers},
                    )
                    self.assertEqual(response.status_code, 200)

        rejected = [
            {},
            {"origin": "http://attacker.example", "sec-fetch-site": "cross-site"},
            {"origin": "http://testserver", "sec-fetch-site": "cross-site"},
            {"referer": "http://attacker.example/workspace"},
            {"origin": "null"},
        ]
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            for headers in rejected:
                with self.subTest(method=method, headers=headers):
                    response = self.http.request(
                        method,
                        "/api/workspace/index/refresh",
                        headers={**_basic_header(), **headers},
                    )
                    self.assertEqual(response.status_code, 403)

    def test_safe_methods_do_not_require_browser_write_metadata(self):
        response = self.http.get("/", headers=_basic_header())
        self.assertEqual(response.status_code, 200)

    def test_versioned_cached_ranges_require_matching_manifest_and_auth(self):
        cached = access_proxy.CACHED_MEDIA_MANIFEST[0]
        url = cached.media_path + "?sha256=" + cached.sha256
        headers = {access_proxy.CACHE_REDIRECT_HEADER: cached.internal_path, "Range": "bytes=0-1"}
        self.assertEqual(self.http.get(url, headers=headers).status_code, 401)
        token = access_proxy._session_token(PASSWORD, int(time.time()) + 600)
        cookie = {access_proxy.SESSION_COOKIE: token}
        response = self.http.get(url, headers=headers, cookies=cookie)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["x-accel-redirect"], cached.internal_path)
        for query in ["sha256=bad", f"sha256={cached.sha256}&sha256={cached.sha256}"]:
            response = self.http.get(cached.media_path + "?" + query, headers=headers, cookies=cookie)
            self.assertEqual(response.status_code, 400)
            self.assertNotIn("x-accel-redirect", response.headers)

    def test_new_preview_version_falls_through_with_range_and_without_internal_marker(self):
        cached = access_proxy.CACHED_MEDIA_MANIFEST[0]
        seen = []

        def capture(request):
            seen.append(request)
            return httpx.Response(409, content=b"Preview version changed")

        client = httpx.AsyncClient(transport=_StubTransport(capture))
        self.app.state.http_client = client
        query = "sha256=" + "f" * 64 + "&reload=2"
        headers = {**_basic_header(), access_proxy.CACHE_REDIRECT_HEADER: cached.internal_path,
                   "Range": "bytes=8-15", "If-Range": '"old"'}
        response = self.http.get(cached.media_path + "?" + query, headers=headers)
        asyncio.run(client.aclose())
        self.assertEqual(response.status_code, 409)
        self.assertNotIn("x-accel-redirect", response.headers)
        self.assertEqual(str(seen[0].url).split("?", 1)[1], query)
        self.assertEqual(seen[0].headers["range"], "bytes=8-15")
        self.assertEqual(seen[0].headers["if-range"], '"old"')
        for name in ("authorization", access_proxy.CACHE_REDIRECT_HEADER, "cookie"):
            self.assertNotIn(name, seen[0].headers)

    def test_hls_playlist_uses_the_same_cookie_authentication(self):
        url = "/api/videos/series/video/preview.m3u8"
        self.assertEqual(self.http.get(url).status_code, 401)
        token = access_proxy._session_token(PASSWORD, int(time.time()) + 600)
        self.assertEqual(self.http.get(url, cookies={access_proxy.SESSION_COOKIE: token}).status_code, 200)

    def test_cached_media_manifest_is_exact_and_within_capacity(self):
        expected_manifest = (
            (
                "/api/videos/01M86BGYRGCNTAH9P9JRBSKMBR/"
                "01M86BGYRM71BPH7C2GJDF6QRX/preview",
                "/_vsummary_cached/current-preview.mp4",
                145637833,
                "be2d3fa722ce7c5abb1c47e50c9be3c0acdd879f710cee125be1d4c7d7013212",
            ),
            (
                "/api/videos/01M8RWXTENQ2FW4QW1X9PCR4TC/"
                "01M8RWXTEQ4QTNKN9Y5PC1NC9W/preview",
                "/_vsummary_cached/alma-guide.mp4",
                27970904,
                "8551929f8c20d519ab10cfb4732c2345e546bb1644d8e04a37e624d52d022b23",
            ),
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTKS0FJN2DBH9CAZ4AY/preview",
                "/_vsummary_cached/ros2-p01.mp4",
                23347411,
                "20501e5e485b7e21ad9a1868193dfabb8693372f5c0a82924c954013da52a9af",
            ),
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTT0WWZ3G0ZVSBN0HME/preview",
                "/_vsummary_cached/ros2-p02.mp4",
                38982887,
                "dfe59c4061d91a4928af4d09011534cc57f9a29acdd50149c849109d6f2c53a9",
            ),
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTW8KJJGVXM4ZFNGA41/preview",
                "/_vsummary_cached/ros2-p03.mp4",
                94948962,
                "4b926a0ee3e001f6d4bc64359582145f29f22659220853620f69b8e1b42cbb63",
            ),
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTY7AJG2B3RBNPQ47KZ/preview",
                "/_vsummary_cached/ros2-p04.mp4",
                37147325,
                "f2b551195d98eb9b616deafc8174571950b6303d5ea1d89ee3f2b583221ed68a",
            ),
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDV3B4FRQGS6619RQ81V/preview",
                "/_vsummary_cached/ros2-p07.mp4",
                106079171,
                "894d8a8b96bd1b25ea17ec4fcda058b7e352c7340fd5123214891118eba0df23",
            ),
        )
        actual_manifest = tuple(
            (
                preview.media_path,
                preview.internal_path,
                preview.size_bytes,
                preview.sha256,
            )
            for preview in access_proxy.CACHED_MEDIA_MANIFEST
        )
        self.assertEqual(actual_manifest, expected_manifest)
        expected_total = sum(item[2] for item in expected_manifest)
        self.assertEqual(access_proxy.CACHED_MEDIA_TOTAL_BYTES, expected_total)
        self.assertLessEqual(expected_total, access_proxy.CACHED_MEDIA_CAPACITY_BYTES)
        self.assertEqual(
            access_proxy.CACHED_MEDIA_EVICTION_POLICY,
            "oldest-rollout-first",
        )

        duplicate = access_proxy.CACHED_MEDIA_MANIFEST[0]
        with self.assertRaisesRegex(ValueError, "Duplicate cached media path"):
            access_proxy._validate_cached_media_manifest(
                (duplicate, duplicate),
                capacity_bytes=access_proxy.CACHED_MEDIA_CAPACITY_BYTES,
            )
        with self.assertRaisesRegex(ValueError, "exceeding"):
            access_proxy._validate_cached_media_manifest(
                access_proxy.CACHED_MEDIA_MANIFEST,
                capacity_bytes=access_proxy.CACHED_MEDIA_TOTAL_BYTES - 1,
            )

    def test_cached_media_redirect_requires_auth_and_a_safe_internal_path(self):
        expected_targets = {
            (
                "/api/videos/01M86BGYRGCNTAH9P9JRBSKMBR/"
                "01M86BGYRM71BPH7C2GJDF6QRX/preview"
            ): "/_vsummary_cached/current-preview.mp4",
            (
                "/api/videos/01M8RWXTENQ2FW4QW1X9PCR4TC/"
                "01M8RWXTEQ4QTNKN9Y5PC1NC9W/preview"
            ): "/_vsummary_cached/alma-guide.mp4",
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTKS0FJN2DBH9CAZ4AY/preview"
            ): "/_vsummary_cached/ros2-p01.mp4",
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTT0WWZ3G0ZVSBN0HME/preview"
            ): "/_vsummary_cached/ros2-p02.mp4",
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTW8KJJGVXM4ZFNGA41/preview"
            ): "/_vsummary_cached/ros2-p03.mp4",
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDTY7AJG2B3RBNPQ47KZ/preview"
            ): "/_vsummary_cached/ros2-p04.mp4",
            (
                "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
                "01M7N9SDV3B4FRQGS6619RQ81V/preview"
            ): "/_vsummary_cached/ros2-p07.mp4",
        }
        self.assertEqual(access_proxy.CACHED_MEDIA_TARGETS, expected_targets)
        path, target = next(iter(access_proxy.CACHED_MEDIA_TARGETS.items()))
        cache_header = {
            access_proxy.CACHE_REDIRECT_HEADER: target
        }
        anonymous = self.http.get(path, headers=cache_header)
        self.assertEqual(anonymous.status_code, 401)

        for media_path, media_target in access_proxy.CACHED_MEDIA_TARGETS.items():
            for method in ("GET", "HEAD"):
                with self.subTest(path=media_path, method=method):
                    response = self.http.request(
                        method,
                        media_path,
                        headers={
                            **_basic_header(),
                            access_proxy.CACHE_REDIRECT_HEADER: media_target,
                        },
                    )
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(
                        response.headers["x-accel-redirect"],
                        media_target,
                    )
                    self.assertEqual(response.headers["cache-control"], "no-store")

        with_query = self.http.get(
            path + "?reload=1",
            headers={**_basic_header(), **cache_header},
        )
        self.assertEqual(with_query.status_code, 200)
        self.assertEqual(
            with_query.headers["x-accel-redirect"],
            target,
        )

        non_media = self.http.get(
            "/api/health",
            headers={**_basic_header(), **cache_header},
        )
        self.assertEqual(non_media.status_code, 400)
        self.assertNotIn("x-accel-redirect", non_media.headers)

        wrong_media, wrong_target = next(
            item
            for item in access_proxy.CACHED_MEDIA_TARGETS.items()
            if item[1] != target
        )
        mismatched = self.http.get(
            wrong_media,
            headers={
                **_basic_header(),
                access_proxy.CACHE_REDIRECT_HEADER: target,
            },
        )
        self.assertEqual(mismatched.status_code, 400)
        self.assertNotIn("x-accel-redirect", mismatched.headers)

        for target in (
            "",
            "/other/current-preview.mp4",
            "/_vsummary_cached/../current-preview.mp4",
            "/_vsummary_cached/nested/current-preview.mp4",
            "/_vsummary_cached/other.mp4",
            "/_vsummary_cached/current-preview.mp4\r\nX-Injected: yes",
            "https://attacker.example/current-preview.mp4",
        ):
            with self.subTest(target=target):
                response = self.http.get(
                    path,
                    headers={
                        **_basic_header(),
                        access_proxy.CACHE_REDIRECT_HEADER: target,
                    },
                )
                self.assertEqual(response.status_code, 400)

    def test_repeated_authentication_failures_are_rate_limited_per_client(self):
        failures = access_proxy.AUTH_FAILURE_LIMIT - 1
        headers = {"x-vsummary-client-ip": "203.0.113.10"}
        for attempt in range(failures):
            with self.subTest(attempt=attempt):
                response = self.http.get(
                    "/",
                    headers={**headers, "x-real-ip": f"192.0.2.{attempt + 1}"},
                )
                self.assertEqual(response.status_code, 401)
        blocked = self.http.get("/", headers=headers)
        self.assertEqual(blocked.status_code, 429)
        self.assertGreaterEqual(int(blocked.headers["retry-after"]), 1)
        self.assertEqual(blocked.headers["cache-control"], "no-store")

        valid_but_blocked = self.http.get(
            "/",
            headers={**_basic_header(), **headers},
        )
        self.assertEqual(valid_but_blocked.status_code, 429)
        other_client = self.http.get(
            "/",
            headers={**_basic_header(), "x-vsummary-client-ip": "203.0.113.11"},
        )
        self.assertEqual(other_client.status_code, 200)

    def test_cloudflare_and_direct_relay_headers_cannot_rotate_buckets(self):
        failures = access_proxy.AUTH_FAILURE_LIMIT - 1
        for attempt in range(failures):
            response = self.http.get(
                "/",
                headers={
                    "cf-connecting-ip": "203.0.113.20",
                    "x-vsummary-client-ip": f"198.51.100.{attempt + 1}",
                    "x-real-ip": f"192.0.2.{attempt + 1}",
                },
            )
            self.assertEqual(response.status_code, 401)
        cloudflare_blocked = self.http.get(
            "/",
            headers={
                "cf-connecting-ip": "203.0.113.20",
                "x-vsummary-client-ip": "198.51.100.200",
            },
        )
        self.assertEqual(cloudflare_blocked.status_code, 429)

        for attempt in range(failures):
            response = self.http.get(
                "/",
                headers={
                    "x-vsummary-client-ip": "203.0.113.21",
                    "x-real-ip": f"192.0.2.{attempt + 101}",
                },
            )
            self.assertEqual(response.status_code, 401)
        direct_blocked = self.http.get(
            "/",
            headers={
                "x-vsummary-client-ip": "203.0.113.21",
                "x-real-ip": "192.0.2.250",
            },
        )
        self.assertEqual(direct_blocked.status_code, 429)

    def test_https_forwarded_origin_supports_port_and_tunnel_host(self):
        for host, origin in (
            ("116.62.178.124:8443", "https://116.62.178.124:8443"),
            ("learn.itsllm.com", "https://learn.itsllm.com"),
        ):
            with self.subTest(host=host):
                response = self.http.post(
                    "/api/workspace/index/refresh",
                    headers={
                        **_basic_header(),
                        "host": host,
                        "x-forwarded-proto": "https",
                        "origin": origin,
                        "sec-fetch-site": "same-origin",
                    },
                )
                self.assertEqual(response.status_code, 200)
        wrong_schemes = (
            ("116.62.178.124:8443", "http://116.62.178.124:8443"),
            ("learn.itsllm.com", "http://learn.itsllm.com:443"),
        )
        for host, origin in wrong_schemes:
            with self.subTest(host=host, origin=origin):
                response = self.http.post(
                    "/api/workspace/index/refresh",
                    headers={
                        **_basic_header(),
                        "host": host,
                        "x-forwarded-proto": "https",
                        "origin": origin,
                    },
                )
                self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
