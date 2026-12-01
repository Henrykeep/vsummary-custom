from __future__ import annotations

import gzip
import re
from functools import lru_cache
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.staticfiles import NotModifiedResponse

FRONTEND_ASSET_MEDIA_TYPES = {
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
}


HASHED_ASSET = re.compile(r"^.+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$")
COMPRESSIBLE_TYPES = {".js", ".mjs", ".css", ".svg", ".json"}


def _accepts_gzip(value: str) -> bool:
    encodings = {}
    for item in value.lower().split(","):
        parts = [part.strip() for part in item.split(";")]
        quality = 1.0
        for option in parts[1:]:
            if option.startswith("q="):
                try:
                    quality = float(option[2:])
                except ValueError:
                    quality = 0.0
        encodings[parts[0]] = quality
    return encodings.get("gzip", encodings.get("*", 0.0)) > 0


@lru_cache(maxsize=16)
def _compressed_asset(path: str, modified_ns: int, size: int) -> bytes:
    return gzip.compress(Path(path).read_bytes(), compresslevel=6, mtime=0)


class FrontendStaticFiles(StaticFiles):
    def file_response(self, full_path, stat_result, scope, status_code=200) -> Response:
        request_headers = Headers(scope=scope)
        response = _with_no_cache(FileResponse(full_path, stat_result=stat_result, status_code=status_code))
        path = Path(full_path)
        if HASHED_ASSET.fullmatch(path.name):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        if path.suffix.lower() in COMPRESSIBLE_TYPES and 512 <= stat_result.st_size <= 2 * 1024 * 1024:
            response.headers["Vary"] = "Accept-Encoding"
            if "range" not in request_headers and _accepts_gzip(request_headers.get("accept-encoding", "")):
                compressed = _compressed_asset(str(path), stat_result.st_mtime_ns, stat_result.st_size)
                if len(compressed) < stat_result.st_size:
                    headers = dict(response.headers)
                    headers["content-encoding"] = "gzip"
                    headers["content-length"] = str(len(compressed))
                    headers["etag"] = f'"{response.headers["etag"].strip(chr(34))}-gzip"'
                    headers.pop("accept-ranges", None)
                    response = Response(content=b"" if scope["method"] == "HEAD" else compressed,
                        status_code=status_code, headers=headers)
        if self.is_not_modified(response.headers, request_headers):
            cached = NotModifiedResponse(response.headers)
            if "vary" in response.headers:
                cached.headers["Vary"] = response.headers["Vary"]
            return cached
        return response


def _with_no_cache(response: FileResponse) -> FileResponse:
    suffix = Path(response.path).suffix.lower()
    media_type = FRONTEND_ASSET_MEDIA_TYPES.get(suffix)
    if media_type is not None:
        response.media_type = media_type
        response.headers["Content-Type"] = media_type

    response.headers["Cache-Control"] = "no-store"
    return response


def mount_frontend_dist(app: FastAPI, root_dir: Path) -> None:
    dist_dir = (root_dir / "src" / "frontend" / "dist").resolve()
    index_path = dist_dir / "index.html"
    assets_dir = dist_dir / "assets"

    if not dist_dir.is_dir() or not index_path.is_file():
        return

    if assets_dir.is_dir():
        app.mount(
            "/assets",
            FrontendStaticFiles(directory=str(assets_dir)),
            name="frontend-assets",
        )

    @app.get("/", include_in_schema=False)
    def serve_frontend_index() -> FileResponse:
        return _with_no_cache(FileResponse(index_path))

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend_path(full_path: str) -> FileResponse:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")

        requested = Path(full_path)
        if requested.anchor or ".." in requested.parts:
            raise HTTPException(status_code=404, detail="Not Found")
        candidate = (dist_dir / requested).resolve()
        try:
            candidate.relative_to(dist_dir)
        except ValueError as error:
            raise HTTPException(status_code=404, detail="Not Found") from error

        if candidate.is_file():
            return _with_no_cache(FileResponse(candidate))

        return _with_no_cache(FileResponse(index_path))
