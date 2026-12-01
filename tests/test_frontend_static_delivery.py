import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from backend.api.http.static_assets import mount_frontend_dist


TEST_ROOT = Path(__file__).resolve().parents[1] / ".cache" / "test-temp"


class FrontendStaticDeliveryTests(unittest.TestCase):
    def setUp(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="static-delivery-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.dist = self.root / "src" / "frontend" / "dist"
        (self.dist / "assets").mkdir(parents=True)
        (self.dist / "index.html").write_text('<script src="/assets/index-abcdefgh.js"></script>', encoding="utf-8")
        self.content = b"export const course = 'cookie';\n" * 300
        (self.dist / "assets" / "index-abcdefgh.js").write_bytes(self.content)
        (self.dist / "assets" / "plain.js").write_bytes(self.content)
        self.app = FastAPI()

        @self.app.get("/api/events")
        def events():
            return StreamingResponse(iter(["data: ready\n\n"]), media_type="text/event-stream")

        mount_frontend_dist(self.app, self.root)
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def test_only_hashed_assets_receive_immutable_cache(self):
        response = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "identity"})
        self.assertEqual(response.headers["cache-control"], "public, max-age=31536000, immutable")
        self.assertEqual(response.content, self.content)
        self.assertEqual(response.headers["content-type"], "text/javascript")
        for address in ("/", "/reading/course", "/assets/plain.js"):
            with self.subTest(address=address):
                self.assertEqual(self.client.get(address).headers["cache-control"], "no-store")

    def test_gzip_is_negotiated_and_head_matches_get_without_body(self):
        response = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip, br"})
        self.assertEqual(response.headers["content-encoding"], "gzip")
        self.assertIn("accept-encoding", response.headers["vary"].lower())
        self.assertEqual(response.content, self.content)
        head = self.client.head("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(head.content, b"")
        self.assertEqual(head.headers["content-encoding"], "gzip")
        self.assertEqual(head.headers["content-length"], response.headers["content-length"])
        self.assertLess(int(response.headers["content-length"]), len(self.content))

    def test_gzip_zero_and_range_preserve_identity(self):
        rejected = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip;q=0, identity"})
        self.assertNotIn("content-encoding", rejected.headers)
        ranged = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip", "Range": "bytes=0-9"})
        self.assertEqual(ranged.status_code, 206)
        self.assertEqual(ranged.content, self.content[:10])
        self.assertNotIn("content-encoding", ranged.headers)

    def test_conditional_requests_match_the_negotiated_representation(self):
        identity = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "identity"})
        compressed = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip"})
        self.assertNotEqual(identity.headers["etag"], compressed.headers["etag"])
        for encoding, original in (("identity", identity), ("gzip", compressed)):
            with self.subTest(encoding=encoding):
                cached = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": encoding, "If-None-Match": original.headers["etag"]})
                self.assertEqual(cached.status_code, 304)
                self.assertEqual(cached.content, b"")
                self.assertEqual(cached.headers["cache-control"], "public, max-age=31536000, immutable")
        different = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip", "If-None-Match": identity.headers["etag"]})
        self.assertEqual(different.status_code, 200)

    def test_compression_does_not_touch_api_event_streams(self):
        response = self.client.get("/api/events", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(response.text, "data: ready\n\n")
        self.assertNotIn("content-encoding", response.headers)
        self.assertIn("text/event-stream", response.headers["content-type"])

    def test_gzip_cache_invalidates_when_the_disk_asset_changes(self):
        first = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip"})
        changed = b"export const lesson = 'new-content';\n" * 500
        (self.dist / "assets" / "index-abcdefgh.js").write_bytes(changed)
        second = self.client.get("/assets/index-abcdefgh.js", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(second.content, changed)
        self.assertNotEqual(first.headers["etag"], second.headers["etag"])


if __name__ == "__main__":
    unittest.main()
