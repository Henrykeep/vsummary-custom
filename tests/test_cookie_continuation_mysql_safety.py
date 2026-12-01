from copy import deepcopy
from pathlib import Path
import unittest

from tools.verify_cookie_continuation_mysql import SCHEMA_AFTER, SCHEMA_BEFORE, migration_preserved, verify_rehearsal


class ContinuationMySqlSafetyTests(unittest.TestCase):
    def setUp(self):
        self.restoration = Path("D:/backups/vsummary/rehearsals/synthetic-continuation")
        self.manifest = {"manifest_sha256": "a" * 64, "receipt": {"schema_revision": SCHEMA_BEFORE,
            "source": {"data_root": "D:/event/vsummary/.vsummary", "app_root": "D:/event/vsummary"}}}
        self.rehearsal = {"state": "passed", "sql_verified_before_rebinding": True,
            "manifest_sha256": self.manifest["manifest_sha256"], "data_root": str(self.restoration / "data")}
        self.before = {"schema_revision": SCHEMA_BEFORE, "tables": [{"name": "alembic_version", "rows": 1, "sha256": "a"},
            {"name": "notes", "rows": 2, "sha256": "b"}], "blob_references": [{"sha256": "c"}]}
        self.after = {"schema_revision": SCHEMA_AFTER, "tables": [{"name": "alembic_version", "rows": 1, "sha256": "d"},
            {"name": "notes", "rows": 2, "sha256": "b"}, {"name": "reader_preferences", "rows": 0, "sha256": "e"},
            {"name": "reader_preference_mutations", "rows": 0, "sha256": "f"}], "blob_references": [{"sha256": "c"}]}

    def test_matching_rehearsed_independent_copy_is_accepted_without_starting_mysql(self):
        self.assertEqual(verify_rehearsal(self.manifest, self.rehearsal, restoration=self.restoration), self.restoration / "data")

    def test_live_or_contained_source_cannot_be_used_as_restoration(self):
        for target in (Path("D:/event/vsummary"), Path("D:/event/vsummary/.vsummary"), Path("D:/event/vsummary/.cache/clone")):
            with self.subTest(target=target), self.assertRaises(RuntimeError):
                verify_rehearsal(self.manifest, self.rehearsal, restoration=target)

    def test_rehearsal_state_identity_and_schema_are_required(self):
        for field, value in (("state", "failed"), ("sql_verified_before_rebinding", False), ("manifest_sha256", "other"), ("data_root", "D:/other/data")):
            with self.subTest(field=field):
                rehearsal = {**self.rehearsal, field: value}
                with self.assertRaises(RuntimeError):
                    verify_rehearsal(self.manifest, rehearsal, restoration=self.restoration)
        manifest = deepcopy(self.manifest)
        manifest["receipt"]["schema_revision"] = "0024_durable_submission_keys"
        with self.assertRaises(RuntimeError):
            verify_rehearsal(manifest, self.rehearsal, restoration=self.restoration)

    def test_migration_changes_only_revision_and_two_empty_private_tables(self):
        self.assertEqual(migration_preserved(self.before, self.after), 1)

    def test_row_hash_blob_or_new_table_changes_fail_closed(self):
        for change in ("rows", "sha256", "blob", "extra", "prefilled"):
            with self.subTest(change=change):
                after = deepcopy(self.after)
                if change in {"rows", "sha256"}:
                    after["tables"][1][change] = 3 if change == "rows" else "changed"
                elif change == "blob":
                    after["blob_references"] = []
                elif change == "extra":
                    after["tables"].append({"name": "unexpected", "rows": 0})
                else:
                    after["tables"][2]["rows"] = 1
                with self.assertRaises(RuntimeError):
                    migration_preserved(self.before, after)
