"""Describe an indexed preview as HLS without copying or changing its media bytes."""

from dataclasses import dataclass
from fractions import Fraction
from functools import lru_cache
import math
from pathlib import Path
import re
import struct


class UnsupportedHlsPreview(ValueError):
    """The existing MP4 cannot safely be described by a byte-range playlist."""


@dataclass(frozen=True)
class HlsSegment:
    offset: int
    size: int
    duration: Fraction


@dataclass(frozen=True)
class HlsPreview:
    init_size: int
    segments: tuple[HlsSegment, ...]

    def playlist(self, media_uri: str) -> str:
        # Only a server-produced relative URI is accepted, never an external URL.
        if not re.fullmatch(r"preview\?sha256=[0-9a-f]{64}", media_uri):
            raise ValueError("Invalid preview URI")
        lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-PLAYLIST-TYPE:VOD",
                 f"#EXT-X-TARGETDURATION:{math.ceil(max(s.duration for s in self.segments))}",
                 "#EXT-X-MEDIA-SEQUENCE:0",
                 f'#EXT-X-MAP:URI="{media_uri}",BYTERANGE="{self.init_size}@0"']
        for segment in self.segments:
            lines.extend([f"#EXTINF:{float(segment.duration):.9f},",
                          f"#EXT-X-BYTERANGE:{segment.size}@{segment.offset}", media_uri])
        return "\n".join([*lines, "#EXT-X-ENDLIST", ""])


def _require(condition: bool) -> None:
    if not condition:
        raise UnsupportedHlsPreview("Preview does not have a supported indexed MP4 layout")


def _boxes(data: bytes):
    offset = 0
    while offset < len(data):
        _require(offset + 8 <= len(data))
        size, kind = struct.unpack_from(">I4s", data, offset)
        _require(size >= 8 and offset + size <= len(data))
        yield kind, data[offset + 8:offset + size]
        offset += size


def _one(data: bytes, kind: bytes) -> bytes:
    matches = [body for name, body in _boxes(data) if name == kind]
    _require(len(matches) == 1)
    return matches[0]


def _u32(data: bytes, offset: int) -> int:
    _require(offset + 4 <= len(data))
    return struct.unpack_from(">I", data, offset)[0]


def _header(stream, offset: int, limit: int):
    _require(offset + 8 <= limit)
    stream.seek(offset)
    size, kind = struct.unpack(">I4s", stream.read(8))
    header_size = 8
    if size == 1:
        _require(offset + 16 <= limit)
        size = struct.unpack(">Q", stream.read(8))[0]
        header_size = 16
    _require(size >= header_size and offset + size <= limit)
    return size, kind, header_size


def _read_box(stream, offset: int, limit: int, expected: bytes):
    size, kind, header = _header(stream, offset, limit)
    _require(kind == expected and size <= 8 * 1024 * 1024)
    return stream.read(size - header), offset + size


def _tracks(moov: bytes):
    mvhd = _one(moov, b"mvhd")
    _require(mvhd[0] == 0 and _u32(mvhd, 16) == 0)
    tracks, edits = {}, {}
    for kind, trak in _boxes(moov):
        if kind != b"trak":
            continue
        tkhd = _one(trak, b"tkhd")
        _require(tkhd[0] == 0 and _u32(tkhd, 20) == 0)
        track_id = _u32(tkhd, 12)
        mdia = _one(trak, b"mdia")
        mdhd = _one(mdia, b"mdhd")
        _require(mdhd[0] == 0 and _u32(mdhd, 16) == 0)
        timescale = _u32(mdhd, 12)
        handler = _one(mdia, b"hdlr")[8:12]
        _require(timescale > 0 and handler in {b"vide", b"soun"} and track_id not in tracks)
        minf = _one(mdia, b"minf")
        dref = _one(_one(minf, b"dinf"), b"dref")
        _require(_u32(dref, 4) == 1)
        reference = list(_boxes(dref[8:]))
        _require(reference == [(b"url ", b"\x00\x00\x00\x01")])
        stbl = _one(minf, b"stbl")
        _require(_u32(_one(stbl, b"stsz"), 8) == 0)
        stsd = _one(stbl, b"stsd")
        _require(_u32(stsd, 4) == 1)
        codec = list(_boxes(stsd[8:]))
        _require(len(codec) == 1 and codec[0][0] == (b"avc1" if handler == b"vide" else b"mp4a"))
        tracks[track_id] = (timescale, handler)
        edits[track_id] = 0
        edit_boxes = [body for kind, body in _boxes(trak) if kind == b"edts"]
        _require(len(edit_boxes) <= 1)
        if edit_boxes:
            elst = _one(edit_boxes[0], b"elst")
            _require(len(elst) == 20 and _u32(elst, 0) == 0 and _u32(elst, 4) == 1
                     and _u32(elst, 8) == 0 and _u32(elst, 16) == 0x10000)
            edits[track_id] = _u32(elst, 12)
            _require(edits[track_id] < timescale)
    _require(sum(handler == b"vide" for _, handler in tracks.values()) == 1 and len(tracks) <= 2)
    defaults = {}
    for kind, trex in _boxes(_one(moov, b"mvex")):
        _require(kind == b"trex" and len(trex) == 24)
        defaults[_u32(trex, 4)] = (_u32(trex, 12), _u32(trex, 16), _u32(trex, 20))
    _require(defaults.keys() == tracks.keys())
    return tracks, defaults, edits


def _index(body: bytes, end: int, limit: int):
    _require(len(body) >= 24 and body[0] in (0, 1))
    track_id, timescale = _u32(body, 4), _u32(body, 8)
    position = 28 if body[0] else 20
    _require(len(body) >= position + 4 and timescale > 0)
    earliest, first = struct.unpack_from(">QQ" if body[0] else ">II", body, 12)
    _require(earliest == 0)
    count = int.from_bytes(body[position + 2:position + 4], "big")
    _require(0 < count <= 10000 and len(body) == position + 4 + count * 12)
    offset, segments = end + first, []
    for index in range(count):
        size, duration, _sap = struct.unpack_from(">III", body, position + 4 + index * 12)
        _require(0 < size < 0x80000000 and duration > 0 and offset + size <= limit)
        segments.append(HlsSegment(offset, size, Fraction(duration, timescale)))
        offset += size
    return track_id, timescale, tuple(segments)


def _validate_fragment(moof: bytes, segment: HlsSegment, mdat_start: int, tracks, defaults, edits, ends, presentation_ends):
    seen = set()
    byte_ranges = []
    for kind, traf in _boxes(moof):
        if kind != b"traf":
            continue
        tfhd, tfdt = _one(traf, b"tfhd"), _one(traf, b"tfdt")
        flags, track = _u32(tfhd, 0) & 0xffffff, _u32(tfhd, 4)
        _require(track in tracks and track not in seen and flags & 0x020000 and not flags & 1)
        _require(flags & ~0x02003a == 0)
        seen.add(track)
        duration, size, sample_flags = defaults[track]
        cursor = 8
        if flags & 2:
            _require(_u32(tfhd, cursor) == 1)
            cursor += 4
        values = [duration, size, sample_flags]
        for index, flag in enumerate((8, 16, 32)):
            if flags & flag:
                values[index] = _u32(tfhd, cursor)
                cursor += 4
        duration, size, sample_flags = values
        _require(len(tfhd) == cursor and tfdt[0] in (0, 1) and len(tfdt) == (12 if tfdt[0] else 8))
        start = int.from_bytes(tfdt[4:], "big")
        _require(start == ends.get(track, 0))
        trun = _one(traf, b"trun")
        flags, count = _u32(trun, 0) & 0xffffff, _u32(trun, 4)
        _require(trun[0] in (0, 1) and flags & 1 and not flags & ~0xf05 and 0 < count <= 1000000)
        _require(not (flags & 4 and flags & 0x400))
        data_offset = struct.unpack_from(">i", trun, 8)[0]
        cursor = 12
        first_flags = sample_flags
        if flags & 4:
            first_flags = _u32(trun, cursor)
            cursor += 4
        data_size, total_duration, presentations = 0, 0, []
        for index in range(count):
            sample_duration, sample_size = duration, size
            composition_offset = 0
            for flag in (0x100, 0x200, 0x400, 0x800):
                if flags & flag:
                    value = _u32(trun, cursor)
                    cursor += 4
                    if flag == 0x100:
                        sample_duration = value
                    elif flag == 0x200:
                        sample_size = value
                    elif flag == 0x400 and index == 0:
                        first_flags = value
                    elif flag == 0x800:
                        composition_offset = value if not trun[0] or value < 0x80000000 else value - 0x100000000
            _require(sample_duration > 0 and sample_size > 0)
            pts = start + total_duration + composition_offset - edits[track]
            presentations.append((pts, pts + sample_duration))
            total_duration += sample_duration
            data_size += sample_size
        _require(cursor == len(trun) and mdat_start <= segment.offset + data_offset
                 and segment.offset + data_offset + data_size <= segment.offset + segment.size)
        byte_ranges.append((segment.offset + data_offset, segment.offset + data_offset + data_size))
        if tracks[track][1] == b"vide":
            _require(not first_flags & 0x10000 and (first_flags >> 24) & 3 == 2)
        presentations.sort()
        _require(all(a[1] == b[0] for a, b in zip(presentations, presentations[1:])))
        if track in presentation_ends:
            _require(presentations[0][0] == presentation_ends[track])
        else:
            _require(-tracks[track][0] // 10 <= presentations[0][0] <= 0)
        presentation_ends[track] = presentations[-1][1]
        ends[track] = start + total_duration
    _require(seen == tracks.keys())
    byte_ranges.sort()
    _require(byte_ranges[0][0] == mdat_start and byte_ranges[-1][1] == segment.offset + segment.size)
    _require(all(a[1] == b[0] for a, b in zip(byte_ranges, byte_ranges[1:])))


def inspect_hls_preview(path: Path) -> HlsPreview:
    stat = path.stat()
    try:
        return _inspect_version(str(path.resolve()), stat.st_dev, stat.st_ino,
                                stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    except (IndexError, struct.error) as error:
        raise UnsupportedHlsPreview("Truncated MP4 metadata") from error


@lru_cache(maxsize=64)
def _inspect_version(path: str, device: int, inode: int, size: int, modified: int, created: int) -> HlsPreview:
    with Path(path).open("rb") as stream:
        ftyp, offset = _read_box(stream, 0, size, b"ftyp")
        _require(len(ftyp) >= 8 and b"iso6" in [ftyp[i:i + 4] for i in range(0, len(ftyp), 4)])
        moov, init_size = _read_box(stream, offset, size, b"moov")
        tracks, defaults, edits = _tracks(moov)
        offset, indexes = init_size, {}
        for _ in tracks:
            body, offset = _read_box(stream, offset, size, b"sidx")
            track, timescale, segments = _index(body, offset, size)
            _require(track in tracks and track not in indexes and timescale == tracks[track][0])
            indexes[track] = segments
        video = next(track for track, (_, handler) in tracks.items() if handler == b"vide")
        segments = indexes[video]
        ranges = [(s.offset, s.size) for s in segments]
        _require(segments[0].offset == offset)
        for other in indexes.values():
            _require([(s.offset, s.size) for s in other] == ranges)
        ends, presentation_ends = {}, {}
        for segment in segments:
            moof, mdat = _read_box(stream, segment.offset, size, b"moof")
            mdat_size, kind, header = _header(stream, mdat, size)
            _require(kind == b"mdat" and mdat + mdat_size == segment.offset + segment.size)
            previous_video_end = ends.get(video, 0)
            _validate_fragment(moof, segment, mdat + header, tracks, defaults, edits, ends, presentation_ends)
            _require(Fraction(ends[video] - previous_video_end, tracks[video][0]) == segment.duration)
        video_duration = sum(s.duration for s in segments)
        _require(abs(Fraction(ends[video], tracks[video][0]) - video_duration) < Fraction(1, 10))
        # Preserve the video timeline. Only the final EXTINF includes the AAC tail;
        # taking max(audio, video) on every segment would accumulate timing drift.
        end = max(sum(s.duration for s in index) for index in indexes.values())
        _require(0 <= end - video_duration < Fraction(1, 10))
        for track, (timescale, _) in tracks.items():
            _require(abs(Fraction(ends[track], timescale) - end) < Fraction(1, 10))
            _require(abs(Fraction(presentation_ends[track], timescale) - end) < Fraction(1, 10))
        last = segments[-1]
        segments = (*segments[:-1], HlsSegment(last.offset, last.size, last.duration + end - video_duration))
        offset = last.offset + last.size
        while offset < size:
            box_size, kind, _ = _header(stream, offset, size)
            _require(kind in {b"mfra", b"free"})
            offset += box_size
    stat = Path(path).stat()
    _require((stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
             == (device, inode, size, modified, created))
    return HlsPreview(init_size, segments)
