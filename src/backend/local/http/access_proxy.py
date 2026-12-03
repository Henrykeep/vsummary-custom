"""Single-password reverse proxy for exposing a Local installation by Tunnel.

This is intentionally separate from the Local application account model. It
protects every public HTTP request with one browser-native Basic Auth prompt,
then forwards authenticated traffic only to the loopback Local server. A
password-derived, signed session cookie keeps media Range requests working in
browsers that send <video> requests from a separate process.
"""

from __future__ import annotations

import base64
from contextlib import asynccontextmanager
import hmac
import hashlib
import os
from pathlib import Path
import time
from typing import AsyncIterator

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
        and hmac.compare_digest(username, AUTH_USERNAME)
        and hmac.compare_digest(password, request.app.state.access_password)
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
    if not _authorized(request):
        return Response(
            status_code=401,
            content="VSummary requires the private access password.",
            headers={
                "WWW-Authenticate": 'Basic realm="VSummary", charset="UTF-8"',
                "Cache-Control": "no-store",
            },
        )

    headers = {
        name: value
        for name, value in request.headers.items()
        if name.lower() not in HOP_BY_HOP_HEADERS | {"host", "authorization"}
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
    try:
        yield
    finally:
        await app.state.http_client.aclose()


app.router.lifespan_context = _lifespan
