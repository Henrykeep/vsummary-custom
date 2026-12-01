"""Read-only release checks for the already-started local Cookie application.

Only the fixed loopback origin and inspected GET/HEAD routes are permitted.
Completed-job history can be replayed, but no job or live model call is created.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from html.parser import HTMLParser
import json
import math
import os
from pathlib import Path
import re
import sys
import time
from uuid import uuid4
import zlib

sys.dont_write_bytecode = True

import httpx


ORIGIN = "http://127.0.0.1:4173"
OUTPUT_ROOT = Path("D:/event/vsummary/.cache/quality-tests")
ASSET_NAME = re.compile(r"^index-[A-Za-z0-9_-]{8,}\.(?:js|mjs)$")
RESOURCE_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MAX_BODY_BYTES = 16 * 1024 * 1024
MAX_SSE_BYTES = 2 * 1024 * 1024
MAX_SSE_EVENTS = 1000
READ_PATHS = frozenset({"/", "/api/health", "/api/videos", "/api/learning/resume", "/api/reviews",
    "/api/learning/reading-marks", "/api/learning/reader-preferences", "/api/workspace/search", "/api/storage", "/api/jobs"})
PUBLIC_HEADERS = frozenset({"content-type", "content-encoding", "content-length", "content-range",
    "cache-control", "etag", "vary", "accept-ranges", "x-accel-buffering"})


class CheckFailure(RuntimeError):
    pass


class NotCovered(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise CheckFailure(message)


def asset_path(value):
    name = value.removeprefix("/assets/")
    if not ASSET_NAME.fullmatch(name):
        raise argparse.ArgumentTypeError("expected asset must be an exact index-<hash>.js name or /assets/ path")
    return "/assets/" + name


def resource_id(value):
    if not RESOURCE_ID.fullmatch(value):
        raise argparse.ArgumentTypeError("resource identifier contains unsupported characters")
    return value


def search_query(value):
    normalized = " ".join(value.split())
    if not normalized or len(normalized) > 512 or len(normalized.split()) > 8 or any(len(term) > 128 for term in normalized.split()):
        raise argparse.ArgumentTypeError("search needs 1..8 terms, at most 128 characters each and 512 total")
    return normalized


def checked_output_path(value):
    target = Path(value)
    require(target.is_absolute() and target.drive.upper() == "D:" and ".." not in target.parts, "output must be an absolute D-drive path without traversal")
    require(target.suffix.lower() == ".json" and target != OUTPUT_ROOT and target.is_relative_to(OUTPUT_ROOT), "output must be a JSON file below the fixed quality-tests directory")
    for candidate in (target, *target.parents):
        try:
            metadata = candidate.lstat()
        except FileNotFoundError:
            continue
        require(not candidate.is_symlink() and not getattr(metadata, "st_file_attributes", 0) & 0x400, "output path contains a symlink or Windows reparse point")
    require(target.resolve() == target, "output path is redirected")
    require(not target.exists(), "output already exists; reports are never overwritten")
    return target


def _json(body):
    try:
        document = json.loads(body.decode("utf-8"))
    except (UnicodeError, ValueError) as error:
        raise CheckFailure("response is not valid UTF-8 JSON") from error
    require(isinstance(document, dict), "response JSON must be an object")
    return document


def _number(value, *, minimum=0, maximum=100):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and minimum <= value <= maximum


def _immutable(headers):
    directives = {item.strip().lower() for item in headers.get("cache-control", "").split(",")}
    require({"public", "max-age=31536000", "immutable"}.issubset(directives), "hashed asset lacks the immutable one-year cache policy")


def _varies_by_encoding(headers):
    return "accept-encoding" in {token.strip().lower() for token in headers.get("vary", "").split(",")}


def _gunzip(body):
    try:
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        decoded = decoder.decompress(body, MAX_BODY_BYTES + 1)
    except zlib.error as error:
        raise CheckFailure("gzip wire body is invalid") from error
    require(len(decoded) <= MAX_BODY_BYTES and not decoder.unconsumed_tail, "decoded gzip body exceeds the bounded response size")
    require(decoder.eof and not decoder.unused_data, "gzip body is truncated or has unexpected trailing data")
    return decoded


class ModuleScripts(HTMLParser):
    def __init__(self):
        super().__init__()
        self.sources = []

    def handle_starttag(self, tag, attributes):
        values = dict(attributes)
        if tag.lower() == "script" and values.get("type", "").lower() == "module" and values.get("src"):
            self.sources.append(values["src"])


@dataclass
class Exchange:
    status: int
    headers: dict
    body: bytes
    wire_chunks: int
    elapsed_ms: float


class ReleaseVerifier:
    def __init__(self, client, *, expected_asset, timeout_seconds=8, max_seconds=120):
        self.client = client
        self.expected_asset = asset_path(expected_asset)
        self.timeout_seconds = timeout_seconds
        self.started = time.monotonic()
        self.deadline = self.started + max_seconds
        self.requests = []
        self.checks = []
        self.exchanges = {}
        self.documents = {}
        self.owned_job_paths = set()

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        require(remaining > 0, "overall verification time budget exhausted")
        return min(self.timeout_seconds, remaining)

    def allowed_url(self, method, path, params=None):
        require(method in {"GET", "HEAD"}, "mutating HTTP methods are forbidden")
        require(path in READ_PATHS or path == self.expected_asset or path in self.owned_job_paths, "HTTP path is not allowlisted")
        require(method == "GET" or path == self.expected_asset, "HEAD is allowed only for the exact expected asset")
        url = httpx.URL(ORIGIN + path, params=params)
        require(url.scheme == "http" and url.host == "127.0.0.1" and url.port == 4173 and not url.fragment and not url.userinfo,
            "HTTP origin must remain exactly http://127.0.0.1:4173")
        return url

    def check(self, name, action):
        try:
            details = action()
        except NotCovered as error:
            self.checks.append({"name": name, "state": "not_covered", "reason": str(error)})
            return None
        except (CheckFailure, httpx.HTTPError, ValueError, TypeError, KeyError) as error:
            self.checks.append({"name": name, "state": "failed", "reason": str(error)[:512], "error_type": type(error).__name__})
            return None
        self.checks.append({"name": name, "state": "passed", "details": details})
        return details

    def request(self, label, path, *, method="GET", params=None, headers=None):
        url = self.allowed_url(method, path, params)
        request_headers = {"Accept-Encoding": "identity", **(headers or {})}
        started = time.monotonic()
        chunks = []
        count = 0
        record = {"method": method, "path": path, "query": dict(params or {}), "state": "issued_not_completed",
            "status": None, "wire_bytes": 0, "wire_chunks": 0, "headers": {}}
        self.requests.append(record)
        with self.client.stream(method, url, headers=request_headers, timeout=self.remaining(), follow_redirects=False) as response:
            record.update({"status": response.status_code,
                "headers": {key: value for key, value in response.headers.items() if key in PUBLIC_HEADERS}})
            for chunk in response.iter_raw():
                self.remaining()
                count += len(chunk)
                record.update({"wire_bytes": count, "wire_chunks": record["wire_chunks"] + 1})
                require(count <= MAX_BODY_BYTES, "wire response exceeds the bounded body size")
                chunks.append(chunk)
            exchange = Exchange(response.status_code, dict(response.headers), b"".join(chunks), len(chunks), round((time.monotonic() - started) * 1000, 3))
        self.exchanges[label] = exchange
        record.update({"state": "completed", "elapsed_ms": exchange.elapsed_ms})
        return exchange

    def json_request(self, label, path, *, params=None):
        exchange = self.request(label, path, params=params)
        require(exchange.status == 200, f"{path} returned HTTP {exchange.status}, expected 200")
        require(exchange.headers.get("content-type", "").split(";", 1)[0].lower() == "application/json", f"{path} is not served as JSON")
        require(not exchange.headers.get("content-encoding"), f"{path} ignored the identity request")
        document = _json(exchange.body)
        self.documents[label] = document
        return document

    def previous(self, label):
        if label not in self.documents:
            raise NotCovered(f"required readable response {label} was not established")
        return self.documents[label]

    def asset_exchanges(self):
        if not any(check["name"] == "asset_wire_identity_and_gzip" and check["state"] == "passed" for check in self.checks):
            raise NotCovered("identity/gzip asset prerequisites failed")
        return self.exchanges["asset_identity"], self.exchanges["asset_gzip"]

    def health(self):
        document = self.json_request("health", "/api/health")
        require(document.get("status") == "ok", "health response status is not ok")
        return {"status": "ok", "sql_readiness_contract": "health route checks authoritative storage"}

    def homepage(self):
        exchange = self.request("homepage", "/")
        require(exchange.status == 200, f"homepage returned HTTP {exchange.status}")
        require(exchange.headers.get("cache-control", "").strip().lower() == "no-store", "homepage must have Cache-Control: no-store")
        require(exchange.headers.get("content-type", "").split(";", 1)[0].lower() == "text/html", "homepage is not HTML")
        parser = ModuleScripts()
        parser.feed(exchange.body.decode("utf-8"))
        entries = [source for source in parser.sources if source.startswith("/assets/index-")]
        require(entries == [self.expected_asset], "homepage does not reference exactly the expected main module asset")
        return {"expected_asset": self.expected_asset, "module_entries": entries, "wire_bytes": len(exchange.body)}

    def asset_transfer(self):
        identity = self.request("asset_identity", self.expected_asset)
        compressed = self.request("asset_gzip", self.expected_asset, headers={"Accept-Encoding": "gzip"})
        for exchange in (identity, compressed):
            require(exchange.status == 200, f"asset returned HTTP {exchange.status}")
            _immutable(exchange.headers)
            require(exchange.headers.get("content-type", "").split(";", 1)[0].lower() in {"text/javascript", "application/javascript"}, "main asset has an incorrect JavaScript media type")
            require(_varies_by_encoding(exchange.headers), "asset Vary does not include Accept-Encoding")
            require(exchange.headers.get("etag"), "asset lacks ETag")
            require(exchange.headers.get("content-length") == str(len(exchange.body)), "Content-Length differs from the actual raw wire bytes")
        require(not identity.headers.get("content-encoding"), "identity asset unexpectedly has Content-Encoding")
        require(compressed.headers.get("content-encoding", "").lower() == "gzip", "gzip was not negotiated for the main asset")
        require(identity.body and len(compressed.body) < len(identity.body), "gzip wire body is not smaller than identity")
        require(_gunzip(compressed.body) == identity.body, "decoded gzip differs from identity bytes")
        require(identity.headers["etag"] != compressed.headers["etag"], "gzip and identity incorrectly share an ETag")
        return {"identity_wire_bytes": len(identity.body), "gzip_wire_bytes": len(compressed.body),
            "saved_percent": round(100 * (1 - len(compressed.body) / len(identity.body)), 3),
            "decoded_sha256": hashlib.sha256(identity.body).hexdigest(), "measured_with": "httpx.iter_raw, not auto-decoded response.content"}

    def asset_head(self):
        identity, compressed = self.asset_exchanges()
        for encoding, original in (("identity", identity), ("gzip", compressed)):
            response = self.request("asset_head_" + encoding, self.expected_asset, method="HEAD", headers={"Accept-Encoding": encoding})
            require(response.status == 200 and not response.body, "HEAD must return 200 without a body")
            for field in ("content-length", "content-type", "content-encoding", "etag", "cache-control", "vary"):
                require(response.headers.get(field) == original.headers.get(field), f"HEAD {encoding} differs from GET for {field}")
        return {"representations": ["identity", "gzip"], "body_bytes": 0}

    def asset_conditional(self):
        identity, compressed = self.asset_exchanges()
        for encoding, original in (("identity", identity), ("gzip", compressed)):
            response = self.request("asset_304_" + encoding, self.expected_asset, headers={"Accept-Encoding": encoding, "If-None-Match": original.headers["etag"]})
            require(response.status == 304 and not response.body, "matching representation ETag must return an empty 304")
            _immutable(response.headers)
            require(response.headers.get("etag") == original.headers["etag"], "304 returned a different ETag")
            require(_varies_by_encoding(response.headers), "304 lost Accept-Encoding variation")
        response = self.request("asset_cross_representation", self.expected_asset,
            headers={"Accept-Encoding": "gzip", "If-None-Match": identity.headers["etag"]})
        require(response.status == 200 and response.headers.get("content-encoding") == "gzip", "identity ETag incorrectly suppressed the gzip representation")
        require(_gunzip(response.body) == identity.body, "conditional gzip representation changed unexpectedly")
        return {"same_representation": 304, "cross_representation": 200}

    def asset_range(self):
        identity, _compressed = self.asset_exchanges()
        end = min(9, len(identity.body) - 1)
        ranged = self.request("asset_range", self.expected_asset, headers={"Accept-Encoding": "gzip", "Range": f"bytes=0-{end}"})
        require(ranged.status == 206, "asset byte range did not return 206")
        require(not ranged.headers.get("content-encoding"), "byte ranges must preserve the identity representation")
        require(ranged.body == identity.body[:end + 1], "range body differs from the identity prefix")
        require(ranged.headers.get("content-range") == f"bytes 0-{end}/{len(identity.body)}", "Content-Range is incorrect")
        require(ranged.headers.get("content-length") == str(end + 1), "range Content-Length is incorrect")
        require(ranged.headers.get("etag") == identity.headers["etag"], "range uses the wrong representation ETag")
        _immutable(ranged.headers)
        rejected = self.request("asset_gzip_zero", self.expected_asset, headers={"Accept-Encoding": "gzip;q=0, identity"})
        require(rejected.status == 200 and not rejected.headers.get("content-encoding") and rejected.body == identity.body, "gzip;q=0 did not preserve identity")
        return {"range": f"bytes=0-{end}", "status": 206, "gzip_quality_zero": "identity"}

    def library(self, expected_series, expected_videos):
        document = self.json_request("library", "/api/videos")
        workspace = document.get("workspace")
        series = document.get("series")
        require(isinstance(workspace, dict) and isinstance(workspace.get("id"), str) and workspace["id"], "saved library lacks workspace identity")
        require(isinstance(series, list), "saved library lacks the series list")
        series_ids = []
        video_ids = []
        for course in series:
            require(isinstance(course, dict) and isinstance(course.get("id"), str) and isinstance(course.get("videos"), list), "invalid saved course entry")
            series_ids.append(course["id"])
            for video in course["videos"]:
                require(isinstance(video, dict) and isinstance(video.get("id"), str), "invalid saved video entry")
                video_ids.append(video["id"])
        require(series_ids and video_ids, "saved course library is empty; prior course preservation is not established")
        require(len(series_ids) == len(set(series_ids)) and len(video_ids) == len(set(video_ids)), "saved library contains duplicate identifiers")
        require(set(expected_series).issubset(series_ids) and set(expected_videos).issubset(video_ids), "an explicitly expected saved course/video is missing")
        self.documents["library_ids"] = {"workspace_id": workspace["id"], "series_ids": series_ids, "video_ids": video_ids}
        return {"workspace_id": workspace["id"], "series_count": len(series_ids), "video_count": len(video_ids),
            "expected_series_found": list(expected_series), "expected_videos_found": list(expected_videos),
            "response_sha256": hashlib.sha256(self.exchanges["library"].body).hexdigest(),
            "baseline_preservation": "explicit identifiers only; no inference of unchanged course content"}

    def resume(self):
        library = self.previous("library_ids")
        document = self.json_request("resume", "/api/learning/resume")
        scope = document.get("scope")
        require(isinstance(scope, dict) and scope.get("workspace_id") == library["workspace_id"] and isinstance(scope.get("actor_id"), str) and scope["actor_id"], "resume scope differs from the saved library")
        require("progress" in document and (document["progress"] is None or isinstance(document["progress"], dict)), "resume progress shape is invalid")
        if document["progress"] is not None:
            progress = document["progress"]
            require(progress.get("series_id") in library["series_ids"] and progress.get("video_id") in library["video_ids"], "resume references a missing saved course/video")
        self.documents["scope"] = scope
        return {"scope": scope, "has_resume_record": document["progress"] is not None, "request_method": "GET"}

    def reviews(self, view):
        library = self.previous("library_ids")
        document = self.json_request("reviews_" + view, "/api/reviews", params={"view": view, "due": "all", "offset": 0, "limit": 20})
        require(document.get("scope") == self.previous("scope"), "review scope differs from resume")
        require(isinstance(document.get("items"), list) and type(document.get("total")) is int and document["total"] >= len(document["items"]), "review list shape is invalid")
        require(all(isinstance(item, dict) and item.get("series_id") in library["series_ids"] and item.get("video_id") in library["video_ids"] for item in document["items"]), "review entry references a missing saved course/video")
        return {"view": view, "total": document["total"], "page_items": len(document["items"]), "coverage": "first bounded page only"}

    def reading_marks(self):
        scope = self.previous("scope")
        document = self.json_request("reading_marks", "/api/learning/reading-marks", params={"page": 1, "page_size": 20})
        require(document.get("scope") == scope, "reading-mark scope differs from resume")
        require(isinstance(document.get("items"), list) and type(document.get("total")) is int and document["total"] >= len(document["items"]), "reading-mark list shape is invalid")
        facets = document.get("facets")
        require(isinstance(facets, dict) and isinstance(facets.get("series"), list) and isinstance(facets.get("sources"), list), "reading-mark private facets are missing")
        require(all(isinstance(entry, dict) and isinstance(entry.get("series_id"), str) and isinstance(entry.get("series_title"), str)
            and type(entry.get("total")) is int and entry["total"] > 0 for entry in facets["series"]), "reading-mark course facets are invalid")
        require(all(isinstance(entry, dict) and entry.get("source_kind") in {"transcript", "structured_summary", "ai_summary", "manual_note"}
            and type(entry.get("total")) is int and entry["total"] > 0 for entry in facets["sources"]), "reading-mark source facets are invalid")
        return {"scope": scope, "total": document["total"], "page_items": len(document["items"]),
            "private_course_facets": len(facets["series"]), "private_source_facets": len(facets["sources"]), "coverage": "first bounded page only; no export requested"}

    def reader_preferences(self):
        scope = self.previous("scope")
        document = self.json_request("reader_preferences", "/api/learning/reader-preferences")
        preferences = document.get("preferences")
        require(document.get("scope") == scope and type(document.get("version")) is int and document["version"] >= 0,
            "reader preferences belong to a different scope or have an invalid version")
        require(isinstance(preferences, dict) and set(preferences) == {"font_size", "line_height", "line_width_px"}, "reader preference fields are invalid")
        require(type(preferences["font_size"]) is int and 14 <= preferences["font_size"] <= 22
            and _number(preferences["line_height"], minimum=1.45, maximum=2.2)
            and type(preferences["line_width_px"]) is int and 560 <= preferences["line_width_px"] <= 1000,
            "reader preference values exceed their supported ranges")
        require(document.get("updated_at") is None or isinstance(document["updated_at"], str), "reader preference timestamp shape is invalid")
        return {"scope": scope, "preferences": preferences, "version": document["version"], "request_method": "GET", "preferences_saved": 0}

    def storage_locations(self):
        document = self.json_request("storage", "/api/storage")
        locations = document.get("locations")
        require(isinstance(locations, list) and locations and isinstance(document.get("warnings"), list), "storage-location inventory is invalid")
        measured = {}
        identifiers = set()
        overlaps = 0
        for entry in locations:
            require(isinstance(entry, dict) and isinstance(entry.get("id"), str) and entry["id"] and entry["id"] not in identifiers
                and isinstance(entry.get("path"), str), "storage-location identity is invalid or duplicated")
            identifiers.add(entry["id"])
            path = Path(entry["path"])
            require(path.is_absolute() and path.drive.upper() == "D:" and ".." not in path.parts
                and entry.get("system_drive") is False, "an application data location is on the system drive or cannot be verified")
            parent_id = entry.get("included_in")
            if parent_id is None:
                require(type(entry.get("bytes")) is int and entry["bytes"] >= 0, "a separately measured directory has an invalid byte count")
                measured[entry["id"]] = path
            else:
                parent = measured.get(parent_id) if isinstance(parent_id, str) else None
                require("bytes" in entry and entry["bytes"] is None and parent is not None and (path == parent or path.is_relative_to(parent)),
                    "an unmeasured directory is not contained in its already measured parent")
                overlaps += 1
        study_packs = [entry for entry in locations if entry.get("id") == "study_packs"]
        require(len(study_packs) == 1 and Path(study_packs[0]["path"]) == Path("D:/event/vsummary/data/exports/study-packs"),
            "study-pack output is not bound to the exact D-drive project directory")
        return {"locations": len(locations), "data_locations_on_system_drive": 0, "study_pack_path": study_packs[0]["path"],
            "overlapping_locations_not_double_counted": overlaps,
            "incomplete_size_scans": sum(entry.get("complete") is False for entry in locations),
            "coverage": "reported application data and cache locations only; limited scans are size lower bounds, not a whole-disk write audit"}

    def search(self, query, require_hit):
        scope = self.previous("scope")
        document = self.json_request("search", "/api/workspace/search", params={"q": query, "page": 1, "page_size": 20})
        require(document.get("workspace_id") == scope["workspace_id"] and document.get("actor_id") == scope["actor_id"], "search scope differs from resume")
        require(document.get("query") == query and isinstance(document.get("results"), list) and type(document.get("total")) is int and document["total"] >= len(document["results"]), "search response shape is invalid")
        require(not require_hit or document["total"] > 0, "the explicitly required search hit was not found")
        return {"query": query, "total": document["total"], "page_results": len(document["results"]), "required_hit": require_hit,
            "coverage": "read-only nonempty query, first bounded page; source-preview POST not requested"}

    def completed_job(self, selected_id):
        scope = self.previous("scope")
        document = self.json_request("jobs", "/api/jobs", params={"scope": "user", "view": "completed", "offset": 0, "limit": 50})
        require(isinstance(document.get("items"), list), "completed user-job response shape is invalid")
        eligible = [item for item in document["items"] if isinstance(item, dict) and item.get("status") == "succeeded"
            and item.get("workspace_id") == scope["workspace_id"] and item.get("actor_id") == scope["actor_id"]
            and isinstance(item.get("job_id"), str) and RESOURCE_ID.fullmatch(item["job_id"])]
        if selected_id:
            eligible = [item for item in eligible if item["job_id"] == selected_id]
        if not eligible:
            raise NotCovered("no selected/current-user succeeded job in the bounded first 50 completed jobs; no job was created")
        job = eligible[0]
        self.owned_job_paths.update({f"/api/jobs/{job['job_id']}", f"/api/jobs/{job['job_id']}/events"})
        snapshot = self.json_request("selected_job", f"/api/jobs/{job['job_id']}")
        require(snapshot.get("job_id") == job["job_id"] and snapshot.get("status") == "succeeded"
            and snapshot.get("workspace_id") == scope["workspace_id"] and snapshot.get("actor_id") == scope["actor_id"], "selected job is not a stable completed job owned by this user")
        self.documents["sse_job"] = snapshot
        return {"job_id": job["job_id"], "status": "succeeded", "selection": "existing current-user completed list", "jobs_created": 0}

    def sse_history(self):
        job = self.previous("sse_job")
        path = f"/api/jobs/{job['job_id']}/events"
        url = self.allowed_url("GET", path, {"after_sequence": 0})
        started = time.monotonic()
        body_bytes = 0
        chunks = 0
        pending = b""
        events = []
        record = {"method": "GET", "path": path, "query": {"after_sequence": 0}, "state": "issued_not_completed",
            "status": None, "wire_bytes": 0, "wire_chunks": 0, "headers": {}}
        self.requests.append(record)
        with self.client.stream("GET", url, headers={"Accept": "text/event-stream", "Accept-Encoding": "gzip"},
                timeout=self.remaining(), follow_redirects=False) as response:
            record.update({"status": response.status_code,
                "headers": {key: value for key, value in response.headers.items() if key in PUBLIC_HEADERS}})
            require(response.status_code == 200, f"SSE returned HTTP {response.status_code}")
            require(response.headers.get("content-type", "").split(";", 1)[0].lower() == "text/event-stream", "SSE content type is incorrect")
            require(not response.headers.get("content-encoding"), "SSE must not be compressed even when gzip is accepted")
            require(response.headers.get("x-accel-buffering", "").lower() == "no", "SSE proxy-buffering hint is absent")
            for chunk in response.iter_raw():
                self.remaining()
                chunks += 1
                body_bytes += len(chunk)
                record.update({"wire_bytes": body_bytes, "wire_chunks": chunks})
                require(body_bytes <= MAX_SSE_BYTES, "SSE history exceeds the bounded wire-byte budget")
                pending += chunk
                while b"\n\n" in pending:
                    frame, pending = pending.split(b"\n\n", 1)
                    lines = frame.decode("utf-8").splitlines()
                    if not lines or all(not line or line.startswith(":") for line in lines):
                        continue
                    fields = {}
                    for line in lines:
                        if ":" in line:
                            field, value = line.split(":", 1)
                            fields.setdefault(field, []).append(value.removeprefix(" "))
                    require(fields.get("event") == ["progress"] and len(fields.get("id", [])) == 1 and fields.get("data"), "SSE progress frame lacks its event, id or data")
                    payload = _json("\n".join(fields["data"]).encode("utf-8"))
                    sequence = payload.get("sequence")
                    require(type(sequence) is int and sequence > 0 and fields["id"] == [str(sequence)], "SSE frame ID differs from sequence")
                    require(payload.get("job_id") == job["job_id"], "SSE frame belongs to a different job")
                    require(sequence == len(events) + 1, "SSE history does not start at sequence 1 or contains a gap")
                    require(payload.get("status") in {"queued", "running", "retrying", "cancelling", "succeeded", "failed", "cancelled"}
                        and isinstance(payload.get("stage"), str) and payload["stage"], "SSE historical status or stage is invalid")
                    require(_number(payload.get("job_progress")), "SSE whole-job progress is invalid")
                    require(payload.get("stage_progress") is None or _number(payload["stage_progress"]), "SSE stage progress is invalid")
                    require(not events or payload["job_progress"] >= events[-1]["job_progress"], "historical whole-job progress regressed")
                    require(payload.get("status") == "succeeded" or payload["job_progress"] < 100, "nonterminal history incorrectly looks already completed")
                    require(len(events) < MAX_SSE_EVENTS, "SSE event budget exceeded")
                    events.append({"sequence": sequence, "status": payload.get("status"), "stage": payload.get("stage"),
                        "stage_progress": payload.get("stage_progress"), "job_progress": payload["job_progress"],
                        "arrived_ms": round((time.monotonic() - started) * 1000, 3), "wire_chunk": chunks})
            require(not pending.strip(), "SSE closed with an incomplete frame")
        record.update({"state": "completed", "elapsed_ms": round((time.monotonic() - started) * 1000, 3)})
        if not events:
            raise NotCovered("completed job has no replayable historical frames")
        require(events[-1]["status"] == "succeeded" and events[-1]["job_progress"] == 100, "completed history lacks its actual succeeded terminal frame")
        require(all(event["status"] != "succeeded" for event in events[:-1]), "old historical frames incorrectly inherit the current succeeded status")
        latest = job.get("latest_event")
        if isinstance(latest, dict) and type(latest.get("sequence")) is int:
            require(events[-1]["sequence"] == latest["sequence"], "SSE history does not reach the completed snapshot's latest sequence")
        self.documents["sse_events"] = {"events": events, "chunks": chunks}
        return {"job_id": job["job_id"], "events": events, "wire_bytes": body_bytes, "wire_chunks": chunks,
            "consumed_as": "frames parsed during iter_raw, before response closure", "terminal_after_history": True,
            "complete_weighted_stage_formula": "not independently reimplemented; checked monotonicity and terminal-only 100%"}

    def sse_timing(self):
        history = self.previous("sse_events")
        arrivals = {event["wire_chunk"] for event in history["events"]}
        if len(arrivals) < 2:
            raise NotCovered("completed history arrived in one wire read; separate paced arrivals cannot be proved without an active job")
        return {"distinct_wire_reads_with_events": len(arrivals), "coverage": "completed replay only, not live production pacing"}


    def sse_nonterminal(self):
        history = self.previous("sse_events")
        if len(history["events"]) < 2:
            raise NotCovered("only a terminal frame exists; historical nonterminal progression cannot be checked")
        return {"nonterminal_frames": len(history["events"]) - 1, "terminal_only_100_percent": True}


def run_checks(*, expected_asset, query="DDS", expected_series=(), expected_videos=(), selected_job=None,
               require_search_hit=False, timeout_seconds=8, max_seconds=120, transport=None):
    with httpx.Client(trust_env=False, follow_redirects=False, timeout=timeout_seconds, http2=False,
            limits=httpx.Limits(max_connections=2, max_keepalive_connections=1), transport=transport) as client:
        verifier = ReleaseVerifier(client, expected_asset=expected_asset, timeout_seconds=timeout_seconds, max_seconds=max_seconds)
        verifier.check("health", verifier.health)
        verifier.check("homepage_exact_release_asset", verifier.homepage)
        verifier.check("asset_wire_identity_and_gzip", verifier.asset_transfer)
        verifier.check("asset_head", verifier.asset_head)
        verifier.check("asset_conditional_etag", verifier.asset_conditional)
        verifier.check("asset_range_and_gzip_q_zero", verifier.asset_range)
        verifier.check("saved_course_library", lambda: verifier.library(expected_series, expected_videos))
        verifier.check("learning_resume_get", verifier.resume)
        verifier.check("reviews_queue_get", lambda: verifier.reviews("queue"))
        verifier.check("reviews_weak_get", lambda: verifier.reviews("weak"))
        verifier.check("reading_marks_get", verifier.reading_marks)
        verifier.check("private_reader_preferences_get", verifier.reader_preferences)
        verifier.check("local_storage_locations_get", verifier.storage_locations)
        verifier.check("workspace_search_get", lambda: verifier.search(query, require_search_hit))
        verifier.check("existing_owned_completed_job", lambda: verifier.completed_job(selected_job))
        verifier.check("completed_job_sse_history", verifier.sse_history)
        verifier.check("completed_replay_nonterminal_history", verifier.sse_nonterminal)
        verifier.check("completed_replay_separate_wire_arrivals", verifier.sse_timing)
        verifier.checks.append({"name": "live_sse_pacing", "state": "not_covered",
            "reason": "no live job was created or observed; completed history cannot establish live-event latency"})
        failed = any(check["state"] == "failed" for check in verifier.checks)
        incomplete = any(check["state"] == "not_covered" for check in verifier.checks)
        return {"schema_version": 1, "observed_at": datetime.now(timezone.utc).isoformat(), "origin": ORIGIN,
            "state": "failed" if failed else "passed_with_not_covered" if incomplete else "passed",
            "expected_asset": verifier.expected_asset, "httpx_version": httpx.__version__, "python": sys.version.split()[0],
            "elapsed_seconds": round(time.monotonic() - verifier.started, 3), "checks": verifier.checks, "requests": verifier.requests,
            "policy": {"trust_env": False, "follow_redirects": False, "allowed_methods": ["GET", "HEAD"],
                "issued_mutating_http_requests": 0, "generation_endpoints_requested": 0, "jobs_created": 0,
                "body_byte_limit": MAX_BODY_BYTES, "sse_byte_limit": MAX_SSE_BYTES, "sse_event_limit": MAX_SSE_EVENTS,
                "server_side_writes": "not measured globally; only inspected read-only route contracts are requested",
                "output_policy": "exclusive JSON below D:/event/vsummary/.cache/quality-tests"}}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-asset", type=asset_path, required=True)
    parser.add_argument("--query", type=search_query, default="DDS")
    parser.add_argument("--expected-series-id", type=resource_id, action="append", default=[])
    parser.add_argument("--expected-video-id", type=resource_id, action="append", default=[])
    parser.add_argument("--sse-job-id", type=resource_id)
    parser.add_argument("--require-search-hit", action="store_true")
    parser.add_argument("--timeout", type=float, default=8)
    parser.add_argument("--max-seconds", type=float, default=120)
    parser.add_argument("--output", type=Path)
    arguments = parser.parse_args(argv)
    try:
        require(math.isfinite(arguments.timeout) and 0.5 <= arguments.timeout <= 30, "timeout must be between 0.5 and 30 seconds")
        require(math.isfinite(arguments.max_seconds) and arguments.timeout <= arguments.max_seconds <= 600, "overall duration must be between timeout and 600 seconds")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        target = checked_output_path(arguments.output or OUTPUT_ROOT / f"cookie-release-http-{stamp}-{uuid4().hex[:8]}.json")
        target.parent.mkdir(parents=True, exist_ok=True)
        target = checked_output_path(target)
        temporary = OUTPUT_ROOT / "http-tmp"
        checked_output_path(temporary / "path-validation-only.json")
        temporary.mkdir(parents=True, exist_ok=True)
        for name in ("TEMP", "TMP", "TMPDIR"):
            os.environ[name] = str(temporary)
        os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
        with target.open("x", encoding="utf-8") as stream:
            try:
                report = run_checks(expected_asset=arguments.expected_asset, query=arguments.query,
                    expected_series=arguments.expected_series_id, expected_videos=arguments.expected_video_id,
                    selected_job=arguments.sse_job_id, require_search_hit=arguments.require_search_hit,
                    timeout_seconds=arguments.timeout, max_seconds=arguments.max_seconds)
            except Exception as error:
                report = {"schema_version": 1, "state": "failed", "origin": ORIGIN,
                    "error_type": type(error).__name__, "reason": str(error)[:512]}
            report["output"] = str(target)
            report["tool_sha256"] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
        print(json.dumps({"state": report["state"], "output": str(target)}, ensure_ascii=False))
        return 1 if report["state"] == "failed" else 0
    except (CheckFailure, OSError) as error:
        print(f"release HTTP verification refused: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
