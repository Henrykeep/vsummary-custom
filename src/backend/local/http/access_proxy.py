"""Single-password reverse proxy for exposing a Local installation by Tunnel.

This is intentionally separate from the Local application account model. It
protects every public HTTP request with one browser-native Basic Auth prompt,
then forwards authenticated traffic only to the loopback Local server. A
password-derived, signed session cookie keeps media Range requests working in
browsers that send <video> requests from a separate process.
"""

from __future__ import annotations

import asyncio
import base64
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass
import hashlib
import hmac
import ipaddress
import math
import os
from pathlib import Path
import time
from typing import AsyncIterator
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask


ROOT_DIR = Path(__file__).resolve().parents[4]
DEFAULT_PASSWORD_FILE = ROOT_DIR / ".vsummary" / "cloudflared" / "access-password.txt"
UPSTREAM = "http://127.0.0.1:4173"
AUTH_USERNAME = "vsummary"
SESSION_COOKIE = "vsummary_access"
SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
AUTH_FAILURE_LIMIT = 5
AUTH_FAILURE_WINDOW_SECONDS = 60
AUTH_BLOCK_SECONDS = 5 * 60
MAX_AUTH_TRACKED_CLIENTS = 4096
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
CACHE_REDIRECT_HEADER = "x-vsummary-cache-redirect"
CACHED_MEDIA_CAPACITY_BYTES = 512 * 1024 * 1024
CACHED_MEDIA_EVICTION_POLICY = "oldest-rollout-first"


@dataclass(frozen=True)
class CachedMediaPreview:
    media_path: str
    internal_path: str
    size_bytes: int
    sha256: str


# Manifest order is the eviction order. Before a deployment exceeds capacity,
# remove entries from the front and update the gateway plus exact Nginx routes
# as one unit.
CACHED_MEDIA_MANIFEST = (
    CachedMediaPreview(
        "/api/videos/01M86BGYRGCNTAH9P9JRBSKMBR/"
        "01M86BGYRM71BPH7C2GJDF6QRX/preview",
        "/_vsummary_cached/current-preview.mp4",
        145637833,
        "be2d3fa722ce7c5abb1c47e50c9be3c0acdd879f710cee125be1d4c7d7013212",
    ),
    CachedMediaPreview(
        "/api/videos/01M8RWXTENQ2FW4QW1X9PCR4TC/"
        "01M8RWXTEQ4QTNKN9Y5PC1NC9W/preview",
        "/_vsummary_cached/alma-guide.mp4",
        27970904,
        "8551929f8c20d519ab10cfb4732c2345e546bb1644d8e04a37e624d52d022b23",
    ),
    CachedMediaPreview(
        "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
        "01M7N9SDTKS0FJN2DBH9CAZ4AY/preview",
        "/_vsummary_cached/ros2-p01.mp4",
        23347411,
        "20501e5e485b7e21ad9a1868193dfabb8693372f5c0a82924c954013da52a9af",
    ),
    CachedMediaPreview(
        "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
        "01M7N9SDTT0WWZ3G0ZVSBN0HME/preview",
        "/_vsummary_cached/ros2-p02.mp4",
        38982887,
        "dfe59c4061d91a4928af4d09011534cc57f9a29acdd50149c849109d6f2c53a9",
    ),
    CachedMediaPreview(
        "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
        "01M7N9SDTW8KJJGVXM4ZFNGA41/preview",
        "/_vsummary_cached/ros2-p03.mp4",
        94948962,
        "4b926a0ee3e001f6d4bc64359582145f29f22659220853620f69b8e1b42cbb63",
    ),
    CachedMediaPreview(
        "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
        "01M7N9SDTY7AJG2B3RBNPQ47KZ/preview",
        "/_vsummary_cached/ros2-p04.mp4",
        37147325,
        "f2b551195d98eb9b616deafc8174571950b6303d5ea1d89ee3f2b583221ed68a",
    ),
    CachedMediaPreview(
        "/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/"
        "01M7N9SDV3B4FRQGS6619RQ81V/preview",
        "/_vsummary_cached/ros2-p07.mp4",
        106079171,
        "894d8a8b96bd1b25ea17ec4fcda058b7e352c7340fd5123214891118eba0df23",
    ),
)


def _validate_cached_media_manifest(
    previews: tuple[CachedMediaPreview, ...],
    *,
    capacity_bytes: int,
) -> int:
    media_paths: set[str] = set()
    internal_paths: set[str] = set()
    total_bytes = 0
    for preview in previews:
        media_parts = preview.media_path.split("/")
        internal_parts = preview.internal_path.split("/")
        if (
            len(media_parts) != 6
            or media_parts[:3] != ["", "api", "videos"]
            or not media_parts[3]
            or not media_parts[4]
            or media_parts[5] != "preview"
        ):
            raise ValueError(f"Invalid cached media path: {preview.media_path!r}")
        if (
            len(internal_parts) != 3
            or internal_parts[:2] != ["", "_vsummary_cached"]
            or not internal_parts[2]
            or "/" in internal_parts[2]
            or "\r" in internal_parts[2]
            or "\n" in internal_parts[2]
            or not internal_parts[2].endswith(".mp4")
        ):
            raise ValueError(f"Invalid internal cached media path: {preview.internal_path!r}")
        if preview.media_path in media_paths:
            raise ValueError(f"Duplicate cached media path: {preview.media_path}")
        if preview.internal_path in internal_paths:
            raise ValueError(f"Duplicate internal cached media path: {preview.internal_path}")
        if preview.size_bytes <= 0:
            raise ValueError(f"Cached media size must be positive: {preview.media_path}")
        if len(preview.sha256) != 64 or any(
            character not in "0123456789abcdef" for character in preview.sha256
        ):
            raise ValueError(f"Invalid cached media SHA-256: {preview.media_path}")
        media_paths.add(preview.media_path)
        internal_paths.add(preview.internal_path)
        total_bytes += preview.size_bytes
    if capacity_bytes <= 0 or total_bytes > capacity_bytes:
        raise ValueError(
            f"Cached media uses {total_bytes} bytes, exceeding {capacity_bytes} bytes"
        )
    return total_bytes


CACHED_MEDIA_TOTAL_BYTES = _validate_cached_media_manifest(
    CACHED_MEDIA_MANIFEST,
    capacity_bytes=CACHED_MEDIA_CAPACITY_BYTES,
)
CACHED_MEDIA_TARGETS = {
    preview.media_path: preview.internal_path for preview in CACHED_MEDIA_MANIFEST
}
HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


def _password_file() -> Path:
    configured = os.environ.get("VSUMMARY_PUBLIC_PASSWORD_FILE")
    selected = Path(configured).resolve() if configured else DEFAULT_PASSWORD_FILE.resolve()
    if selected.drive.upper() == "C:":
        raise RuntimeError("The public access password file must be stored outside C:.")
    return selected


def _session_token(password: str, expires_at: int) -> str:
    payload = f"v1.{expires_at}"
    signature = hmac.new(password.encode("utf-8"), payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{payload}.{signature}"


def _session_token_is_valid(password: str, token: str, now: float) -> bool:
    version, _, remainder = token.partition(".")
    expires_text, _, signature = remainder.partition(".")
    # Keep the expiry bounded: a huge digit string turns into float("inf"),
    # and int() then raises instead of merely rejecting the token.
    if (
        version != "v1"
        or len(expires_text) > 12
        or not expires_text.isascii()
        or not expires_text.isdigit()
        or not signature
    ):
        return False
    if float(expires_text) <= now:
        return False
    expected = _session_token(password, int(expires_text)).rpartition(".")[2]
    return hmac.compare_digest(signature, expected)


def _basic_authorized(request: Request) -> bool:
    header = request.headers.get("authorization", "")
    scheme, separator, encoded = header.partition(" ")
    if not separator or scheme.lower() != "basic":
        return False
    try:
        decoded = base64.b64decode(encoded, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return False
    username, separator, password = decoded.partition(":")
    return (
        bool(separator)
        and hmac.compare_digest(username.encode("utf-8"), AUTH_USERNAME.encode("utf-8"))
        and hmac.compare_digest(
            password.encode("utf-8"),
            request.app.state.access_password.encode("utf-8"),
        )
    )


def _cookie_authorized(request: Request) -> bool:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return False
    return _session_token_is_valid(request.app.state.access_password, token, time.time())


def _authorized(request: Request) -> bool:
    return _basic_authorized(request) or _cookie_authorized(request)


def _is_secure_request(request: Request) -> bool:
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return request.url.scheme == "https" or forwarded == "https"


def _external_scheme(request: Request) -> str:
    return "https" if _is_secure_request(request) else "http"


def _url_authority(value: str) -> tuple[str, str, int] | None:
    try:
        parsed = urlsplit(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            return None
        if parsed.username is not None or parsed.password is not None:
            return None
        scheme = parsed.scheme
        port = parsed.port
    except ValueError:
        return None
    if port is None:
        port = 443 if scheme == "https" else 80
    return scheme, parsed.hostname.lower().rstrip("."), port


def _host_authority(value: str, scheme: str) -> tuple[str, str, int] | None:
    try:
        parsed = urlsplit(f"//{value}")
        if not parsed.hostname or parsed.username is not None or parsed.password is not None:
            return None
        port = parsed.port
    except ValueError:
        return None
    if port is None:
        port = 443 if scheme == "https" else 80
    return scheme, parsed.hostname.lower().rstrip("."), port


def _same_origin_unsafe_request(request: Request) -> bool:
    """Reject browser cross-site POSTs even when cached Basic credentials are replayed."""
    scheme = _external_scheme(request)
    expected = _host_authority(request.headers.get("host", ""), scheme)
    if expected is None:
        return False

    fetch_site = request.headers.get("sec-fetch-site", "").strip().lower()
    if fetch_site and fetch_site != "same-origin":
        return False

    origin = request.headers.get("origin")
    if origin is not None:
        actual = _url_authority(origin.strip())
        return actual == expected

    referer = request.headers.get("referer")
    if referer:
        actual = _url_authority(referer.strip())
        return actual == expected

    # A browser-authored same-origin Fetch Metadata header is sufficient when
    # privacy settings omit Origin and Referer. Cross-site scripts cannot forge it.
    return fetch_site == "same-origin"


def _client_address(request: Request) -> str:
    # Cloudflare overwrites CF-Connecting-IP at its edge. The direct Nginx path
    # removes that header and overwrites the independent relay header below.
    # X-Real-IP and client-supplied values on the other path cannot rotate buckets.
    for name in ("cf-connecting-ip", "x-vsummary-client-ip"):
        value = request.headers.get(name, "").split(",", 1)[0].strip()
        if not value:
            continue
        try:
            return str(ipaddress.ip_address(value))
        except ValueError:
            continue
    if request.client and request.client.host:
        try:
            return str(ipaddress.ip_address(request.client.host))
        except ValueError:
            return request.client.host
    return "unknown"


def _auth_attempt_tracker(app):
    if not hasattr(app.state, "auth_attempts"):
        app.state.auth_attempts = {}
        app.state.auth_failure_lock = asyncio.Lock()
    return app.state.auth_attempts, app.state.auth_failure_lock


async def _authentication_block_seconds(request: Request) -> int:
    attempts, lock = _auth_attempt_tracker(request.app)
    now = time.monotonic()
    key = _client_address(request)
    async with lock:
        tracker = attempts.get(key)
        if tracker is None:
            return 0
        blocked_until = tracker["blocked_until"]
        if blocked_until > now:
            return max(1, math.ceil(blocked_until - now))
        if blocked_until:
            tracker["blocked_until"] = 0.0
        while tracker["failures"] and now - tracker["failures"][0] > AUTH_FAILURE_WINDOW_SECONDS:
            tracker["failures"].popleft()
        if not tracker["failures"]:
            attempts.pop(key, None)
        return 0


async def _record_authentication_failure(request: Request) -> int:
    attempts, lock = _auth_attempt_tracker(request.app)
    now = time.monotonic()
    key = _client_address(request)
    async with lock:
        tracker = attempts.setdefault(
            key,
            {"failures": deque(), "blocked_until": 0.0},
        )
        while tracker["failures"] and now - tracker["failures"][0] > AUTH_FAILURE_WINDOW_SECONDS:
            tracker["failures"].popleft()
        tracker["failures"].append(now)
        if len(tracker["failures"]) >= AUTH_FAILURE_LIMIT:
            tracker["blocked_until"] = now + AUTH_BLOCK_SECONDS
            tracker["failures"].clear()
        while len(attempts) > MAX_AUTH_TRACKED_CLIENTS:
            attempts.pop(next(iter(attempts)))
        blocked_until = tracker["blocked_until"]
    return max(0, math.ceil(blocked_until - now)) if blocked_until else 0


async def _clear_authentication_failures(request: Request) -> None:
    attempts, lock = _auth_attempt_tracker(request.app)
    async with lock:
        attempts.pop(_client_address(request), None)


def _issue_session_cookie(request: Request, response: Response) -> Response:
    # Basic Auth is replayed by Safari and by our own fetch() calls, but not by
    # AVFoundation's media process, which fetches <video> Range requests on its
    # own. A signed, password-derived cookie lets those requests through without
    # ever putting the password itself in a header we cannot control.
    password = request.app.state.access_password
    expires_at = int(time.time()) + SESSION_TTL_SECONDS
    response.set_cookie(
        SESSION_COOKIE,
        _session_token(password, expires_at),
        max_age=SESSION_TTL_SECONDS,
        path="/",
        httponly=True,
        samesite="lax",
        secure=_is_secure_request(request),
    )
    return response


app = FastAPI(title="VSummary Private Tunnel Gateway")


@app.api_route(
    "/{path:path}",
    methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
)
async def proxy(request: Request, path: str) -> Response:
    retry_after = await _authentication_block_seconds(request)
    if retry_after:
        return Response(
            status_code=429,
            content="Too many failed authentication attempts.",
            headers={"Cache-Control": "no-store", "Retry-After": str(retry_after)},
        )
    if not _authorized(request):
        retry_after = await _record_authentication_failure(request)
        if retry_after:
            return Response(
                status_code=429,
                content="Too many failed authentication attempts.",
                headers={"Cache-Control": "no-store", "Retry-After": str(retry_after)},
            )
        return Response(
            status_code=401,
            content="VSummary requires the private access password.",
            headers={
                "WWW-Authenticate": 'Basic realm="VSummary", charset="UTF-8"',
                "Cache-Control": "no-store",
            },
        )
    await _clear_authentication_failures(request)
    if request.method in UNSAFE_METHODS and not _same_origin_unsafe_request(request):
        return Response(
            status_code=403,
            content="Cross-origin writes are not allowed.",
            headers={"Cache-Control": "no-store"},
        )

    cache_redirect = request.headers.get(CACHE_REDIRECT_HEADER)
    media_parts = request.url.path.split("/")
    versioned_media = (len(media_parts) == 6 and media_parts[:3] == ["", "api", "videos"]
                       and media_parts[5] in {"preview", "preview.m3u8"})
    versions = request.query_params.getlist("sha256") if versioned_media else []
    version = versions[0] if versions else None
    if versions and (len(versions) != 1 or len(version) != 64 or any(c not in "0123456789abcdef" for c in version)):
        return Response(status_code=400, content="Invalid preview version.", headers={"Cache-Control": "no-store"})
    if cache_redirect is not None:
        expected_target = CACHED_MEDIA_TARGETS.get(request.url.path)
        if (
            request.method not in {"GET", "HEAD"}
            or expected_target != cache_redirect
        ):
            return Response(
                status_code=400,
                content="Invalid internal media redirect.",
                headers={"Cache-Control": "no-store"},
            )
        cached = next(item for item in CACHED_MEDIA_MANIFEST if item.media_path == request.url.path)
        if version is None or version == cached.sha256:
            response = Response(
                status_code=200,
                headers={
                    "Cache-Control": "no-store",
                    "X-Accel-Redirect": cache_redirect,
                },
            )
            if _basic_authorized(request):
                return _issue_session_cookie(request, response)
            return response

    headers = {
        name: value
        for name, value in request.headers.items()
        if name.lower()
        not in HOP_BY_HOP_HEADERS
        | {"host", "authorization", CACHE_REDIRECT_HEADER}
    }
    # The session cookie is enough for the upstream app and must never be
    # forwarded as if the password itself had been handed to the backend.
    cookies = request.headers.get("cookie", "")
    if cookies:
        remaining = "; ".join(
            part for part in cookies.split(";")
            if part.strip().split("=", 1)[0].strip() != SESSION_COOKIE
        )
        if remaining:
            headers["cookie"] = remaining
        else:
            headers.pop("cookie", None)
    upstream_url = f"{UPSTREAM}{request.url.path}"
    if request.url.query:
        upstream_url += f"?{request.url.query}"
    content: AsyncIterator[bytes] | None = None
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        content = request.stream()

    upstream_request = request.app.state.http_client.build_request(
        request.method,
        upstream_url,
        headers=headers,
        content=content,
    )
    upstream_response = await request.app.state.http_client.send(upstream_request, stream=True)
    response = StreamingResponse(
        upstream_response.aiter_raw(),
        status_code=upstream_response.status_code,
        background=BackgroundTask(upstream_response.aclose),
    )
    response.raw_headers = [
        (name, value)
        for name, value in upstream_response.headers.raw
        if name.decode("latin-1").lower() not in HOP_BY_HOP_HEADERS
    ]
    if _basic_authorized(request):
        return _issue_session_cookie(request, response)
    return response


@asynccontextmanager
async def _lifespan(app: FastAPI):
    password_path = _password_file()
    if not password_path.is_file():
        raise RuntimeError(f"Public access password file is missing: {password_path}")
    password = password_path.read_text(encoding="utf-8").strip()
    if len(password) < 8:
        raise RuntimeError("The public access password must contain at least 8 characters.")
    app.state.access_password = password
    app.state.http_client = httpx.AsyncClient(timeout=None, follow_redirects=False)
    app.state.auth_attempts = {}
    app.state.auth_failure_lock = asyncio.Lock()
    try:
        yield
    finally:
        await app.state.http_client.aclose()


app.router.lifespan_context = _lifespan
