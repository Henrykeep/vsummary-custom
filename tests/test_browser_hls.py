"""HLS byte ranges, scope/version binding and unchanged MP4 fallback behavior."""

from datetime import datetime, timedelta
import hashlib
import os
from pathlib import Path
import struct
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from backend.api.dependencies import get_workspace_services
from backend.api.routes.videos import router
from backend.core.blob_store import BlobStoreError
from backend.video_summary.infrastructure.browser_hls import inspect_hls_preview, UnsupportedHlsPreview
from backend.video_summary.infrastructure.persistence import file_blob_store
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.models import Base, Workspace, Series, Video, Artifact
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace


ROOT = Path(__file__).resolve().parents[1] / ".cache" / "quality-tests" / "hls"


def box(kind, body=b""):
    return struct.pack(">I4s", len(body) + 8, kind) + body


def words(*values):
    return struct.pack(">" + "I" * len(values), *values)


def sample_preview():
    """Two muxed tracks, two fragments; timing is in video units, not per-track max."""
    tracks = []
    for track, kind in [(1, b"vide"), (2, b"soun")]:
        stbl = box(b"stbl", box(b"stsd", words(0, 1) + box(b"avc1" if track == 1 else b"mp4a"))
                   + box(b"stsz", words(0, 0, 0)))
        minf = box(b"minf", box(b"dinf", box(b"dref", words(0, 1) + box(b"url ", words(1)))) + stbl)
        mdia = box(b"mdia", box(b"mdhd", words(0, 0, 0, 1000, 0))
                   + box(b"hdlr", words(0, 0) + kind) + minf)
        tracks.append(box(b"trak", box(b"tkhd", words(0, 0, 0, track, 0, 0)) + mdia))
    init = box(b"ftyp", b"iso5" + words(0) + b"iso6") + box(b"moov", box(b"mvhd", words(0, 0, 0, 1000, 0))
        + b"".join(tracks) + box(b"mvex", b"".join(box(b"trex", words(0, track, 1, 1000, 4, 0x02000000)) for track in [1, 2])))
    fragments = []
    for number in range(2):
        def fragment(offset):
            return box(b"moof", box(b"mfhd", words(0, number + 1)) + b"".join(
                box(b"traf", box(b"tfhd", words(0x020000, track))
                    + box(b"tfdt", words(0, number * 1000))
                    + box(b"trun", words(0x801, 1, offset + (track - 1) * 4, 0))) for track in [1, 2]))
        moof = fragment(0)
        fragments.append(fragment(len(moof) + 8) + box(b"mdat", b"AAAABBBB"))
    def index(track, first):
        return box(b"sidx", words(0, track, 1000, 0, first) + struct.pack(">HH", 0, 2)
                   + b"".join(words(len(fragment), 1000, 0x80000000) for fragment in fragments))
    return init + index(1, len(index(2, 0))) + index(2, 0) + b"".join(fragments)


class HlsTestCase(unittest.TestCase):
    def setUp(self):
        ROOT.mkdir(parents=True, exist_ok=True)
        self.temp = self.enterContext(tempfile.TemporaryDirectory(dir=ROOT))
        self.root = Path(self.temp)
        self.path = self.root / "preview.mp4"
        self.path.write_bytes(sample_preview())


class HlsLayoutTests(HlsTestCase):
    def test_playlist_ranges_reconstruct_original_muxed_fragments(self):
        layout = inspect_hls_preview(self.path)
        self.assertEqual(len(layout.segments), 2)
        self.assertEqual(sum(s.duration for s in layout.segments), 2)
        sha = hashlib.sha256(self.path.read_bytes()).hexdigest()
        playlist = layout.playlist(f"preview?sha256={sha}")
        self.assertIn("#EXT-X-TARGETDURATION:1\n", playlist)
        self.assertIn(f'BYTERANGE="{layout.init_size}@0"', playlist)
        self.assertEqual(playlist.count(f"preview?sha256={sha}"), 3)
        self.assertTrue(playlist.endswith("#EXT-X-ENDLIST\n"))
        data = self.path.read_bytes()
        for segment in layout.segments:
            self.assertEqual(data[segment.offset + 4:segment.offset + 8], b"moof")
            self.assertEqual(data[segment.offset + segment.size - 8:segment.offset + segment.size], b"AAAABBBB")
        with self.assertRaises(ValueError):
            layout.playlist("preview?sha256=bad\nhttps://other.test")

    def test_unsupported_or_malformed_files_fall_back_without_reading_media(self):
        original = self.path.read_bytes()
        absolute_base = bytearray(original)
        struct.pack_into(">I", absolute_base, original.index(b"tfhd") + 4, 0x020001)
        cases = [b"", box(b"ftyp", b"isom"), original[:-1],
                 original.replace(b"iso6", b"iso5", 1),
                 original.replace(b"sidx", b"free", 1),
                 original.replace(b"tfdt", b"free", 1),
                 absolute_base, original + box(b"moof")]
        for index, data in enumerate(cases):
            with self.subTest(index=index):
                self.path.write_bytes(data)
                with self.assertRaises(UnsupportedHlsPreview):
                    inspect_hls_preview(self.path)

    def test_bad_index_duration_or_range_and_discontinuous_tfdt_are_rejected(self):
        original = self.path.read_bytes()
        for offset, value in [(original.index(b"sidx") + 28, 0xffffffff),
                              (original.index(b"sidx") + 32, 2000),
                              (original.index(b"tfdt") + 8, 5)]:
            with self.subTest(offset=offset):
                data = bytearray(original)
                struct.pack_into(">I", data, offset, value)
                self.path.write_bytes(data)
                with self.assertRaises(UnsupportedHlsPreview):
                    inspect_hls_preview(self.path)

    def test_partial_sidx_cannot_hide_the_remaining_media(self):
        original = self.path.read_bytes()
        layout = inspect_hls_preview(self.path)
        first = layout.segments[0]
        def index(track, first_offset):
            return box(b"sidx", words(0, track, 1000, 0, first_offset) + struct.pack(">HH", 0, 1)
                       + words(first.size, 1000, 0x80000000))
        shortened = original[:layout.init_size] + index(1, len(index(2, 0))) + index(2, 0) + original[first.offset:]
        self.path.write_bytes(shortened)
        with self.assertRaises(UnsupportedHlsPreview):
            inspect_hls_preview(self.path)

    def test_overlapping_tracks_and_out_of_timeline_pts_are_rejected(self):
        original = self.path.read_bytes()
        first = original.index(b"trun")
        second = original.index(b"trun", first + 4)
        for offset, value in [(second + 12, struct.unpack_from(">I", original, first + 12)[0]),
                              (first + 16, 3_600_000)]:
            data = bytearray(original)
            struct.pack_into(">I", data, offset, value)
            self.path.write_bytes(data)
            with self.assertRaises(UnsupportedHlsPreview):
                inspect_hls_preview(self.path)


class HlsOwnershipTests(HlsTestCase):
    def setUp(self):
        super().setUp()
        self.engine = create_engine(f"sqlite:///{self.root / 'workspace.db'}")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(self.engine, expire_on_commit=False)
        with self.sessions.begin() as session:
            session.add_all([Workspace(id="ws", owner_scope_id="owner", title="Workspace"),
                             Workspace(id="other", owner_scope_id="other", title="Other")])
            session.flush()
            session.add(Series(id="series", workspace_id="ws", title="Series", position=0))
            session.flush()
            session.add(Video(id="video", series_id="series", title="Video", source_kind="video"))
        self.blobs = FileBlobStore(self.root / "blobs")
        self.workspace = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs,
            cache_root=self.root / "cache", workspace_id="ws")
        self.publish()

    def publish(self):
        with self.path.open("rb") as stream:
            staged = self.blobs.put_staging(job_id="hls", source=stream, content_type="video/mp4")
        self.reference = self.blobs.commit(staged, object_key=f"artifacts/video/browser_preview/{staged.sha256}/preview.mp4")
        with self.sessions.begin() as session:
            session.add(Artifact(id=self.reference.sha256[:26], workspace_id="ws", video_id="video", kind="browser_preview",
                blob_key=self.reference.key, sha256=self.reference.sha256, byte_size=self.reference.byte_size,
                media_type="video/mp4", created_at=datetime.now() + timedelta(seconds=1)))

    def test_range_resolution_reuses_checksum_but_checks_current_ownership(self):
        with patch.object(file_blob_store, "_stat_file", wraps=file_blob_store._stat_file) as stat:
            first = self.workspace.get_indexed_preview("series", "video")
            self.assertEqual(first[1], self.reference.sha256)
            for _ in range(5):
                self.assertEqual(self.workspace.get_indexed_preview("series", "video"), first)
            self.assertEqual(stat.call_count, 1)
            self.assertIsNone(self.workspace.get_indexed_preview("wrong", "video"))
            other = SqlVideoWorkspace(session_factory=self.sessions, blob_store=self.blobs, cache_root=self.root / "other", workspace_id="other")
            self.assertIsNone(other.get_indexed_preview("series", "video"))
            with self.sessions.begin() as session:
                session.execute(text("UPDATE videos SET deleted_at=:now WHERE id='video'"), {"now": datetime.now()})
            self.assertIsNone(self.workspace.get_indexed_preview("series", "video"))

    def test_same_size_mutation_is_reverified_and_rejected(self):
        path, _ = self.workspace.get_indexed_preview("series", "video")
        version = path.stat()
        data = path.read_bytes()
        path.write_bytes(data[:-1] + b"X")
        os.utime(path, ns=(version.st_atime_ns, version.st_mtime_ns + 1_000_000))
        with self.assertRaises(BlobStoreError):
            self.workspace.get_indexed_preview("series", "video")

    def test_mutation_during_checksum_is_not_cached(self):
        original = file_blob_store._stat_file
        def mutate(path, content_type, **kwargs):
            actual = original(path, content_type, **kwargs)
            path.write_bytes(path.read_bytes()[:-1] + b"X")
            return actual
        with patch.object(file_blob_store, "_stat_file", side_effect=mutate):
            with self.assertRaisesRegex(BlobStoreError, "changed during"):
                self.workspace.get_indexed_preview("series", "video")
        with self.assertRaises(BlobStoreError):
            self.workspace.get_indexed_preview("series", "video")

    def test_publication_changes_version_without_reusing_old_range_bytes(self):
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(linked_series_workspace=self.workspace)
        client = self.enterContext(TestClient(app))
        url = "/api/videos/series/video/preview"
        old_sha = self.reference.sha256
        self.assertEqual(client.get(url + ".m3u8").status_code, 200)
        self.path.write_bytes(sample_preview().replace(b"AAAABBBB", b"CCCCDDDD"))
        self.publish()
        self.assertEqual(client.get(url + "?sha256=" + old_sha, headers={"Range": "bytes=0-1"}).status_code, 409)
        playlist = client.get(url + ".m3u8")
        self.assertIn(self.reference.sha256, playlist.text)
        self.assertNotIn(old_sha, playlist.text)
        self.assertEqual(client.get(url + "?sha256=" + self.reference.sha256, headers={"Range": "bytes=0-1"}).status_code, 206)

    def test_deleted_series_or_wrong_artifact_workspace_is_not_playable(self):
        with self.sessions.begin() as session:
            session.execute(text("UPDATE artifacts SET workspace_id='other'"))
        self.assertIsNone(self.workspace.get_indexed_preview("series", "video"))
        with self.sessions.begin() as session:
            session.execute(text("UPDATE artifacts SET workspace_id='ws'"))
            session.execute(text("UPDATE series SET deleted_at=:now"), {"now": datetime.now()})
        self.assertIsNone(self.workspace.get_indexed_preview("series", "video"))

    def test_legacy_mutable_path_is_not_eligible(self):
        with self.sessions.begin() as session:
            session.execute(text("UPDATE artifacts SET blob_key='artifacts/video/browser_preview/preview.mp4'"))
        self.assertIsNone(self.workspace.get_indexed_preview("series", "video"))


class HlsRouteTests(HlsTestCase):
    def setUp(self):
        super().setUp()
        self.sha = hashlib.sha256(self.path.read_bytes()).hexdigest()
        self.workspace = Mock()
        self.workspace.get_indexed_preview.return_value = (self.path, self.sha)
        self.workspace.get_video_preview_source.return_value = SimpleNamespace(source_path=self.path)
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_workspace_services] = lambda: SimpleNamespace(linked_series_workspace=self.workspace)
        self.client = self.enterContext(TestClient(app))
        self.url = "/api/videos/course/lesson/preview"

    def test_hls_get_head_and_versioned_range_use_the_same_bytes(self):
        response = self.client.get(self.url + ".m3u8")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("application/vnd.apple.mpegurl", response.headers["content-type"])
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assertIn(f"preview?sha256={self.sha}", response.text)
        head = self.client.head(self.url + ".m3u8")
        self.assertEqual(head.content, b"")
        self.assertEqual(head.headers["content-length"], response.headers["content-length"])
        layout = inspect_hls_preview(self.path)
        for start, length in [(0, layout.init_size), *[(s.offset, s.size) for s in layout.segments]]:
            part = self.client.get(self.url + f"?sha256={self.sha}", headers={"Range": f"bytes={start}-{start+length-1}"})
            self.assertEqual(part.status_code, 206)
            self.assertEqual(part.content, self.path.read_bytes()[start:start+length])
        self.assertEqual(self.client.head(self.url + f"?sha256={self.sha}").status_code, 200)
        self.workspace.get_video_preview_source.assert_not_called()

    def test_invalid_duplicate_and_stale_versions_never_return_media(self):
        for suffix in ["?sha256=", "?sha256=bad", f"?sha256={self.sha}&sha256={self.sha}", "?sha256=" + "A"*64]:
            self.assertEqual(self.client.get(self.url + suffix).status_code, 400)
        self.assertEqual(self.client.get(self.url + "?sha256=" + "f"*64).status_code, 409)
        self.workspace.get_video_preview_source.assert_not_called()

    def test_unsupported_preview_is_404_and_regular_mp4_is_unchanged(self):
        self.workspace.get_indexed_preview.return_value = None
        self.assertEqual(self.client.get(self.url + ".m3u8").status_code, 404)
        response = self.client.get(self.url, headers={"Range": "bytes=0-1"})
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.content, self.path.read_bytes()[:2])
        self.workspace.get_video_preview_source.assert_called_once_with("course", "lesson")

    def test_malformed_layout_and_missing_file_are_not_advertised_as_hls(self):
        self.path.write_bytes(box(b"moov"))
        self.assertEqual(self.client.get(self.url + ".m3u8").status_code, 404)
        self.path.unlink()
        self.assertEqual(self.client.get(self.url + ".m3u8").status_code, 503)


if __name__ == "__main__":
    unittest.main()
