from hashlib import sha256
import importlib.util
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Column, Integer, MetaData, Table, Text, create_engine, select
from sqlalchemy.dialects import mysql, sqlite
from sqlalchemy.dialects.mysql.mariadb import MariaDBDialect
from sqlalchemy.schema import CreateTable

from backend.video_summary.infrastructure.persistence.models import AiSummary, AiSummaryVisualEvidence, Summary, SummaryChapter, TranscriptSegment


MIGRATION_PATH = Path(__file__).resolve().parents[1] / "src/backend/video_summary/infrastructure/persistence/migrations/versions/0023_long_learning_content.py"


def _migration():
    spec = importlib.util.spec_from_file_location("long_learning_content_migration", MIGRATION_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class LongContentSchemaTests(unittest.TestCase):
    def test_complete_content_orm_uses_longtext_on_mysql_and_text_on_sqlite(self):
        for model, name in ((TranscriptSegment, "text"), (Summary, "markdown"), (SummaryChapter, "body"), (AiSummary, "content"), (AiSummaryVisualEvidence, "text")):
            for dialect, expected in ((mysql.dialect(), "LONGTEXT"), (MariaDBDialect(), "LONGTEXT"), (sqlite.dialect(), "TEXT")):
                with self.subTest(model=model.__name__, dialect=dialect.name):
                    column_type = model.__table__.c[name].type
                    self.assertEqual(column_type.compile(dialect=dialect), expected)
                    identifier = dialect.identifier_preparer.quote(name)
                    self.assertIn(f"{identifier} {expected} NOT NULL", str(CreateTable(model.__table__).compile(dialect=dialect)))

    def test_upgrade_compiles_only_six_widening_statements_without_data_mutation(self):
        module = _migration()
        buffer = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": buffer})
        with patch.object(module, "op", Operations(context)):
            module.upgrade()
        statements = [statement.strip() for statement in buffer.getvalue().split(";") if statement.strip()]
        self.assertEqual(statements, [f"ALTER TABLE {table_name} MODIFY {column_name} LONGTEXT NOT NULL" for table_name, column_name in module.CONTENT_COLUMNS])
        self.assertEqual(module.down_revision, "0022_learning_practice")
        self.assertEqual({table for table, _column in module.CONTENT_COLUMNS}, {"transcript_segments", "summaries", "summary_chapters", "notes", "ai_summaries", "ai_summary_visual_evidence"})
        self.assertNotRegex(buffer.getvalue().upper(), r"\b(?:UPDATE|DELETE|DROP|TRUNCATE|LEFT|SUBSTRING)\b")

    def test_mysql_and_mariadb_upgrade_preserve_existing_not_null_columns(self):
        for dialect in ("mysql", "mariadb"):
            module = _migration()
            operations = Mock()
            operations.get_bind.return_value = SimpleNamespace(dialect=SimpleNamespace(name=dialect))
            with self.subTest(dialect=dialect), patch.object(module, "op", operations):
                module.upgrade()
                self.assertEqual(operations.alter_column.call_count, 6)
                for call in operations.alter_column.call_args_list:
                    self.assertFalse(call.kwargs["existing_nullable"])
                    self.assertIsInstance(call.kwargs["existing_type"], Text)
                    self.assertEqual(call.kwargs["type_"].compile(dialect=mysql.dialect()), "LONGTEXT")

    def test_mysql_and_mariadb_downgrade_refuse_before_any_alteration(self):
        for dialect in ("mysql", "mariadb"):
            module = _migration()
            operations = Mock()
            operations.get_bind.return_value = SimpleNamespace(dialect=SimpleNamespace(name=dialect))
            with self.subTest(dialect=dialect), patch.object(module, "op", operations), self.assertRaisesRegex(RuntimeError, "No content has been truncated"):
                module.downgrade()
            operations.alter_column.assert_not_called()
            operations.execute.assert_not_called()

    def test_offline_mysql_downgrade_never_emits_destructive_sql(self):
        module = _migration()
        buffer = StringIO()
        context = MigrationContext.configure(dialect_name="mysql", opts={"as_sql": True, "output_buffer": buffer})
        with patch.object(module, "op", Operations(context)), self.assertRaisesRegex(RuntimeError, "Refusing to narrow"):
            module.downgrade()
        self.assertEqual(buffer.getvalue(), "")

    def test_long_chinese_and_emoji_remain_exact_across_sqlite_migration_and_roundtrip(self):
        module = _migration()
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        metadata = MetaData()
        types = {("transcript_segments", "text"): TranscriptSegment.__table__.c.text.type,
            ("summaries", "markdown"): Summary.__table__.c.markdown.type,
            ("summary_chapters", "body"): SummaryChapter.__table__.c.body.type,
            ("ai_summaries", "content"): AiSummary.__table__.c.content.type,
            ("ai_summary_visual_evidence", "text"): AiSummaryVisualEvidence.__table__.c.text.type}
        tables = [Table(table_name, metadata, Column("test_id", Integer, primary_key=True),
            Column(column_name, types.get((table_name, column_name), Text()), nullable=False))
            for table_name, column_name in module.CONTENT_COLUMNS]
        metadata.create_all(engine)
        content = "# 完整课程\n\n" + "前提、公式、步骤、反例与边界🙂，不应截断。\n" * 6000 + "末尾唯一验证标记"
        self.assertGreater(len(content.encode("utf-8")), 65535)
        expected_digest = sha256(content.encode("utf-8")).hexdigest()
        with engine.begin() as connection:
            for table, (_table_name, column_name) in zip(tables, module.CONTENT_COLUMNS, strict=True):
                connection.execute(table.insert().values(test_id=1, **{column_name: content}))
            with patch.object(module, "op", Operations(MigrationContext.configure(connection))):
                module.upgrade()
                module.downgrade()
            for table, (_table_name, column_name) in zip(tables, module.CONTENT_COLUMNS, strict=True):
                selected = connection.scalar(select(table.c[column_name]).where(table.c.test_id == 1))
                self.assertEqual(selected, content)
                self.assertEqual(sha256(selected.encode("utf-8")).hexdigest(), expected_digest)
                connection.execute(table.insert().values(test_id=2, **{column_name: content + "新增内容"}))
                updated = connection.scalar(select(table.c[column_name]).where(table.c.test_id == 2))
                self.assertEqual(updated, content + "新增内容")


if __name__ == "__main__":
    unittest.main()
