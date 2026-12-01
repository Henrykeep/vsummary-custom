"""无需外部依赖的 ULID 生成与时间读取。"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import secrets
import time


_CROCKFORD32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def new_ulid() -> str:
    """生成 26 字符、时间有序的 ULID。"""

    timestamp_ms = int(time.time() * 1_000)
    if timestamp_ms >= 1 << 48:
        raise RuntimeError("ULID timestamp overflow.")
    value = (timestamp_ms << 80) | secrets.randbits(80)
    encoded: list[str] = []
    for _ in range(26):
        encoded.append(_CROCKFORD32[value & 31])
        value >>= 5
    return "".join(reversed(encoded))


def ulid_created_at(value: object) -> datetime | None:
    """读取本项目规范 ULID 的 UTC 分配时间，不代表事务提交完成时间。"""

    if not isinstance(value, str) or len(value) != 26:
        return None
    if value[0] not in "01234567" or any(character not in _CROCKFORD32 for character in value):
        return None
    timestamp_ms = 0
    for character in value[:10]:
        timestamp_ms = timestamp_ms * 32 + _CROCKFORD32.index(character)
    try:
        return datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=timestamp_ms)
    except OverflowError:
        return None
