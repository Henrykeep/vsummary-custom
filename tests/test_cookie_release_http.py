from copy import deepcopy
import json
import unittest

import httpx

from tools.verify_cookie_release_http import CheckFailure, ReleaseVerifier


class CookieReleaseHttpTests(unittest.TestCase):
    def setUp(self):
        self.scope = {"workspace_id": "workspace-1", "actor_id": "student-1"}
        self.preferences = {"scope": self.scope, "preferences": {"font_size": 16, "line_height": 1.88, "line_width_px": 768},
            "version": 0, "updated_at": None}
        self.reading = {"scope": self.scope, "total": 0, "items": [], "facets": {"series": [], "sources": []}}
        self.storage = {"locations": [{"id": "study_packs", "path": "D:/event/vsummary/data/exports/study-packs", "system_drive": False, "bytes": 0}], "warnings": []}
        self.documents = {"/api/learning/reader-preferences": self.preferences, "/api/learning/reading-marks": self.reading,
            "/api/storage": self.storage, "/api/reviews": {"scope": self.scope, "items": [], "total": 0}}
        self.requests = []

        def respond(request):
            self.requests.append(request)
            return httpx.Response(200, headers={"content-type": "application/json"},
                stream=httpx.ByteStream(json.dumps(self.documents[request.url.path]).encode("utf-8")))

        self.client = httpx.Client(transport=httpx.MockTransport(respond))
        self.addCleanup(self.client.close)
        self.verifier = ReleaseVerifier(self.client, expected_asset="index-abcdefgh.js")
        self.verifier.documents["scope"] = self.scope
        self.verifier.documents["library_ids"] = {"workspace_id": "workspace-1", "series_ids": [], "video_ids": []}

    def test_private_preferences_are_checked_with_only_get(self):
        result = self.verifier.reader_preferences()
        self.assertEqual(result["preferences"], self.preferences["preferences"])
        self.assertEqual(result["preferences_saved"], 0)
        self.assertEqual([request.method for request in self.requests], ["GET"])

    def test_out_of_scope_invalid_or_nonfinite_preferences_are_rejected(self):
        for field, value in (("font_size", True), ("font_size", 23), ("line_width_px", 400), ("line_height", "1.88"), ("line_height", 2.3), ("line_height", float("nan"))):
            with self.subTest(field=field, value=value):
                self.documents["/api/learning/reader-preferences"] = deepcopy(self.preferences)
                self.documents["/api/learning/reader-preferences"]["preferences"][field] = value
                with self.assertRaises(CheckFailure):
                    self.verifier.reader_preferences()
        self.documents["/api/learning/reader-preferences"] = {**self.preferences, "scope": {**self.scope, "actor_id": "another"}}
        with self.assertRaises(CheckFailure):
            self.verifier.reader_preferences()

    def test_private_facets_are_required_and_do_not_start_export(self):
        result = self.verifier.reading_marks()
        self.assertEqual(result["private_course_facets"], 0)
        self.assertNotIn("study-packs", self.requests[0].url.path)
        self.documents["/api/learning/reading-marks"] = {**self.reading, "facets": {"series": [], "sources": [{"source_kind": "unknown", "total": 1}]}}
        with self.assertRaises(CheckFailure):
            self.verifier.reading_marks()

    def test_review_owner_must_match_resume(self):
        self.verifier.reviews("queue")
        self.documents["/api/reviews"] = {"scope": {**self.scope, "actor_id": "another"}, "items": [], "total": 0}
        with self.assertRaises(CheckFailure):
            self.verifier.reviews("weak")

    def test_storage_requires_exact_non_system_study_pack_directory(self):
        self.assertEqual(self.verifier.storage_locations()["data_locations_on_system_drive"], 0)
        for path in ("C:/Users/student/Downloads/study-packs", "D:/other/study-packs"):
            with self.subTest(path=path):
                self.documents["/api/storage"] = {"locations": [{"id": "study_packs", "path": path, "system_drive": False, "bytes": 0}], "warnings": []}
                with self.assertRaises(CheckFailure):
                    self.verifier.storage_locations()

    def test_storage_accepts_contained_alias_without_double_counting_or_claiming_exact_size(self):
        self.documents["/api/storage"] = {"locations": [
            {"id": "runtime_cache", "path": "D:/event/vsummary/.cache", "system_drive": False, "bytes": 1200, "complete": False},
            {"id": "env:TEMP", "path": "D:/event/vsummary/.cache/tmp", "system_drive": False, "bytes": None, "included_in": "runtime_cache"},
            {"id": "env:CACHE", "path": "D:/event/vsummary/.cache", "system_drive": False, "bytes": None, "included_in": "runtime_cache"},
            *self.storage["locations"]], "warnings": []}
        result = self.verifier.storage_locations()
        self.assertEqual(result["overlapping_locations_not_double_counted"], 2)
        self.assertEqual(result["incomplete_size_scans"], 1)
        self.assertEqual(result["data_locations_on_system_drive"], 0)

    def test_storage_unmeasured_alias_requires_known_independent_containing_parent(self):
        parent = {"id": "runtime_cache", "path": "D:/event/vsummary/.cache", "system_drive": False, "bytes": 1200}
        alias = {"id": "env:TEMP", "path": "D:/event/vsummary/.cache/tmp", "system_drive": False, "bytes": None, "included_in": "runtime_cache"}
        invalid_changes = ({"included_in": "missing"}, {"included_in": "env:TEMP"}, {"included_in": None},
            {"included_in": []}, {"path": "D:/other/tmp"}, {"path": "C:/Users/student/AppData/Local/Temp"},
            {"path": "D:/event/vsummary/.cache/../tmp"}, {"bytes": 0}, {"id": "runtime_cache"})
        for changes in invalid_changes:
            with self.subTest(changes=changes):
                self.documents["/api/storage"] = {"locations": [parent, {**alias, **changes}, *self.storage["locations"]], "warnings": []}
                with self.assertRaises(CheckFailure):
                    self.verifier.storage_locations()
        missing_bytes = {key: value for key, value in alias.items() if key != "bytes"}
        self.documents["/api/storage"] = {"locations": [parent, missing_bytes, *self.storage["locations"]], "warnings": []}
        with self.assertRaises(CheckFailure):
            self.verifier.storage_locations()
        for byte_count in (None, True, -1):
            with self.subTest(byte_count=byte_count):
                self.documents["/api/storage"] = {"locations": [{**parent, "bytes": byte_count}, *self.storage["locations"]], "warnings": []}
                with self.assertRaises(CheckFailure):
                    self.verifier.storage_locations()

    def test_new_read_paths_never_authorize_mutating_methods(self):
        for path in self.documents:
            for method in ("POST", "PUT", "PATCH", "DELETE"):
                with self.subTest(path=path, method=method), self.assertRaises(CheckFailure):
                    self.verifier.allowed_url(method, path)
        self.assertEqual(self.requests, [])
