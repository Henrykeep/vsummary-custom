from __future__ import annotations

import base64
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import re
import secrets
from uuid import UUID

from backend.video_summary.practice.issue_contracts import PracticeIssueCursorInvalid


CURSOR_ORDER = "created_at_desc_id_desc"
CURSOR_MAX_LENGTH = 2048


@dataclass(frozen=True)
class PracticeIssueCursorPosition:
    created_at: datetime
    issue_id: str


@dataclass(frozen=True)
class PracticeIssueCursorPage:
    fence: PracticeIssueCursorPosition
    last: PracticeIssueCursorPosition


def _utc(value):
    if not isinstance(value, datetime):
        raise ValueError("Invalid cursor timestamp.")
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("utf-8")


def _unique_object(pairs):
    result = {}
    for name, value in pairs:
        if name in result:
            raise ValueError("Duplicate cursor field.")
        result[name] = value
    return result


def _invalid_constant(_value):
    raise ValueError("Invalid cursor constant.")


def _position_payload(position):
    if not isinstance(position, PracticeIssueCursorPosition) or not isinstance(position.issue_id, str):
        raise ValueError("Invalid cursor position.")
    if str(UUID(position.issue_id)) != position.issue_id:
        raise ValueError("Invalid cursor issue identifier.")
    return {"at": _utc(position.created_at).isoformat(timespec="microseconds"), "id": position.issue_id}


def _read_time(value):
    if not isinstance(value, str) or re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}\+00:00", value) is None:
        raise ValueError("Invalid cursor timestamp.")
    return datetime.fromisoformat(value)


def _read_position(value):
    if not isinstance(value, dict) or set(value) != {"at", "id"}:
        raise ValueError("Invalid cursor position.")
    identifier = value["id"]
    if not isinstance(identifier, str) or str(UUID(identifier)) != identifier:
        raise ValueError("Invalid cursor issue identifier.")
    return PracticeIssueCursorPosition(_read_time(value["at"]), identifier)


class PracticeIssueCollectionCursorCodec:
    """Process-lifetime signatures fence created order, not live state membership."""

    def __init__(self, *, key=None, key_id=None, ttl=timedelta(minutes=30), clock=None):
        self.key = secrets.token_bytes(32) if key is None else key
        self.key_id = secrets.token_hex(8) if key_id is None else key_id
        self.ttl = ttl
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        if not isinstance(self.key, bytes) or len(self.key) < 32:
            raise ValueError("Cursor signing keys must have at least 32 bytes.")
        if not isinstance(self.key_id, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,64}", self.key_id) is None:
            raise ValueError("Invalid cursor key identifier.")
        if not isinstance(self.ttl, timedelta) or self.ttl <= timedelta(0):
            raise ValueError("Invalid cursor lifetime.")

    def _digest(self, purpose, value):
        return hmac.new(self.key, purpose.encode("ascii") + b"\x00" + _canonical(value), hashlib.sha256).hexdigest()

    def _owner(self, context):
        return self._digest("owner", {"workspace_id": context.workspace_id, "actor_id": context.actor_id})

    def encode(self, *, context, filters, fence, last):
        fence_payload, last_payload = _position_payload(fence), _position_payload(last)
        if (_utc(last.created_at), last.issue_id) > (_utc(fence.created_at), fence.issue_id):
            raise ValueError("Cursor anchor exceeds its fence.")
        issued_at = _utc(self.clock())
        payload = {"schema": 1, "order": CURSOR_ORDER, "key_id": self.key_id,
            "owner": self._owner(context), "filters": self._digest("filters", filters),
            "fence": fence_payload, "last": last_payload,
            "issued_at": issued_at.isoformat(timespec="microseconds"),
            "expires_at": (issued_at + self.ttl).isoformat(timespec="microseconds")}
        encoded = _canonical(payload)
        body = base64.urlsafe_b64encode(encoded).decode("ascii").rstrip("=")
        signature = hmac.new(self.key, encoded, hashlib.sha256).hexdigest()
        return body + "." + signature

    def decode(self, token, *, context, filters):
        try:
            if not isinstance(token, str) or not 1 <= len(token) <= CURSOR_MAX_LENGTH:
                raise ValueError("Invalid cursor size.")
            parts = token.split(".")
            if (len(parts) != 2 or re.fullmatch(r"[A-Za-z0-9_-]+", parts[0]) is None
                    or re.fullmatch(r"[0-9a-f]{64}", parts[1]) is None):
                raise ValueError("Invalid cursor encoding.")
            encoded = base64.b64decode(parts[0] + "=" * (-len(parts[0]) % 4), altchars=b"-_", validate=True)
            if base64.urlsafe_b64encode(encoded).decode("ascii").rstrip("=") != parts[0]:
                raise ValueError("Noncanonical cursor encoding.")
            signature = hmac.new(self.key, encoded, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(signature, parts[1]):
                raise ValueError("Invalid cursor signature.")
            payload = json.loads(encoded, object_pairs_hook=_unique_object, parse_constant=_invalid_constant)
            if (not isinstance(payload, dict) or set(payload) != {"schema", "order", "key_id", "owner", "filters",
                    "fence", "last", "issued_at", "expires_at"}
                    or type(payload["schema"]) is not int or payload["schema"] != 1
                    or payload["order"] != CURSOR_ORDER or payload["key_id"] != self.key_id
                    or _canonical(payload) != encoded):
                raise ValueError("Invalid cursor schema.")
            if (not isinstance(payload["owner"], str) or not isinstance(payload["filters"], str)
                    or not hmac.compare_digest(payload["owner"], self._owner(context))
                    or not hmac.compare_digest(payload["filters"], self._digest("filters", filters))):
                raise ValueError("Cursor scope or filters changed.")
            fence, last = _read_position(payload["fence"]), _read_position(payload["last"])
            if (last.created_at, last.issue_id) > (fence.created_at, fence.issue_id):
                raise ValueError("Cursor anchor exceeds its fence.")
            issued_at, expires_at = _read_time(payload["issued_at"]), _read_time(payload["expires_at"])
            now = _utc(self.clock())
            if issued_at > now or expires_at <= now or expires_at - issued_at != self.ttl:
                raise ValueError("Cursor expired or has invalid lifetime.")
            return PracticeIssueCursorPage(fence, last)
        except (ValueError, TypeError, OverflowError, UnicodeError, RecursionError) as error:
            raise PracticeIssueCursorInvalid() from error


_PROCESS_CURSOR_CODEC = PracticeIssueCollectionCursorCodec()


def get_process_issue_cursor_codec():
    return _PROCESS_CURSOR_CODEC
