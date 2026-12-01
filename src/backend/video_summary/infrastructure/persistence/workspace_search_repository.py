from __future__ import annotations

from hashlib import sha256

from sqlalchemy import literal, select, text
from sqlalchemy.orm import Session, sessionmaker

from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import AiSummary, Note, Series, Summary, Transcript, Video, Workspace
from backend.video_summary.search.contracts import (
    WorkspaceSearchMatch,
    WorkspaceSearchPage,
    WorkspaceSearchQuery,
    WorkspaceSearchReference,
    WorkspaceSearchSourcePreview,
    WorkspaceSearchSourcePreviewRequest,
)


EXCERPT_LENGTH = 320
EXCERPT_LEADING_CONTEXT = 64
SOURCE_WINDOW_LENGTH = 2500
SOURCE_WINDOW_LEADING_CONTEXT = 512


def _literal_pattern(term: str) -> str:
    return "%" + term.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


def _lower(expression: str, dialect: str) -> str:
    lowered = f"LOWER(COALESCE({expression}, ''))"
    return f"({lowered} COLLATE utf8mb4_bin)" if dialect in {"mysql", "mariadb"} else lowered


def _like(expression: str, token_index: int, dialect: str) -> str:
    return f"{_lower(expression, dialect)} LIKE :pattern_{token_index} ESCAPE '!'"


def _any_match(expression: str, terms: tuple[str, ...], dialect: str) -> str:
    return "(" + " OR ".join(_like(expression, token_index, dialect) for token_index in range(len(terms))) + ")"


def _all_match(expressions: tuple[str, ...], terms: tuple[str, ...], dialect: str) -> str:
    return " AND ".join(
        "(" + " OR ".join(_like(expression, token_index, dialect) for expression in expressions) + ")"
        for token_index in range(len(terms))
    )


def _document_match(table: str, alias: str, terms: tuple[str, ...], dialect: str) -> str:
    return " AND ".join(
        f"EXISTS (SELECT 1 FROM {table} other_text WHERE other_text.video_id = {alias}.video_id "
        f"AND {_like('other_text.body', token_index, dialect)})"
        for token_index in range(len(terms))
    )


def _string_value(expression: str, path: str, dialect: str) -> str:
    if dialect in {"mysql", "mariadb"}:
        value = f"JSON_EXTRACT({expression}, '{path}')"
        return f"CASE WHEN JSON_TYPE({value}) = 'STRING' THEN JSON_UNQUOTE({value}) ELSE NULL END"
    return f"CASE WHEN json_type({expression}, '{path}') = 'text' THEN json_extract({expression}, '{path}') ELSE NULL END"


def _concat(dialect: str, *expressions: str) -> str:
    if dialect in {"mysql", "mariadb"}:
        return "CONCAT(" + ", ".join(expressions) + ")"
    return "(" + " || ".join(expressions) + ")"


def _summary_text_sql(dialect: str) -> str:
    """Only human-readable fields are expanded; JSON metadata never becomes a hit."""
    parts = [
        "SELECT current_summary.video_id, current_summary.title AS document_title, current_summary.content_version, "
        "current_summary.markdown AS body, 'markdown' AS reference_field, NULL AS anchor, NULL AS start_ms, NULL AS end_ms, "
        "9 AS priority, 0 AS ordinal, 0 AS field_order, 'markdown' AS part_id FROM visible_summaries current_summary",
        "SELECT current_summary.video_id, current_summary.title, current_summary.content_version, current_summary.title, "
        "'title', NULL, NULL, NULL, 0, 0, 0, 'title' FROM visible_summaries current_summary",
    ]
    for field_order, field in enumerate(("title", "one_sentence_summary", "core_problem"), start=1):
        value = _string_value("current_summary.payload", f"$.{field}", dialect)
        parts.append(
            f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, {value}, "
            f"'payload.{field}', NULL, NULL, NULL, 1, 0, {field_order}, '{field}' FROM visible_summaries current_summary"
        )
    if dialect in {"mysql", "mariadb"}:
        # MySQL materialized CTEs lose the JSON type needed by JSON_TABLE.
        summary_payload = "CAST(current_summary.payload AS JSON)" if dialect == "mysql" else "current_summary.payload"
        chapter_table = f"""JSON_TABLE({summary_payload}, '$.chapters[*]' COLUMNS (
            ordinal FOR ORDINALITY,
            chapter_id VARCHAR(256) PATH '$.id' NULL ON EMPTY NULL ON ERROR,
            title LONGTEXT PATH '$.title' NULL ON EMPTY NULL ON ERROR,
            summary LONGTEXT PATH '$.summary' NULL ON EMPTY NULL ON ERROR,
            body LONGTEXT PATH '$.body' NULL ON EMPTY NULL ON ERROR,
            start_seconds DOUBLE PATH '$.start_seconds' NULL ON EMPTY NULL ON ERROR,
            end_seconds DOUBLE PATH '$.end_seconds' NULL ON EMPTY NULL ON ERROR
        )) AS chapter_value"""
        chapter_anchor = "chapter_value.chapter_id"
        chapter_start = "CAST(ROUND(chapter_value.start_seconds * 1000) AS SIGNED)"
        chapter_end = "CAST(ROUND(chapter_value.end_seconds * 1000) AS SIGNED)"
        chapter_ordinal = "chapter_value.ordinal - 1"
        chapter_condition = ""
        chapter_fields = {field: f"chapter_value.{field}" for field in ("title", "summary", "body")}
        point_table = f"""JSON_TABLE({summary_payload}, '$.chapters[*]' COLUMNS (
            ordinal FOR ORDINALITY,
            chapter_id VARCHAR(256) PATH '$.id' NULL ON EMPTY NULL ON ERROR,
            start_seconds DOUBLE PATH '$.start_seconds' NULL ON EMPTY NULL ON ERROR,
            end_seconds DOUBLE PATH '$.end_seconds' NULL ON EMPTY NULL ON ERROR,
            NESTED PATH '$.key_points[*]' COLUMNS (
                point_ordinal FOR ORDINALITY,
                point_text LONGTEXT PATH '$' NULL ON EMPTY NULL ON ERROR
            )
        )) AS chapter_point"""
        point_anchor = "chapter_point.chapter_id"
        point_start = "CAST(ROUND(chapter_point.start_seconds * 1000) AS SIGNED)"
        point_end = "CAST(ROUND(chapter_point.end_seconds * 1000) AS SIGNED)"
        point_ordinal = "chapter_point.ordinal - 1"
        point_order = "chapter_point.point_ordinal + 3"
        point_value = "chapter_point.point_text"
        point_condition = "chapter_point.point_text IS NOT NULL"
        takeaway_table = f"JSON_TABLE({summary_payload}, '$.key_takeaways[*]' COLUMNS (ordinal FOR ORDINALITY, value LONGTEXT PATH '$' NULL ON EMPTY NULL ON ERROR)) AS takeaway_value"
        takeaway_ordinal = "takeaway_value.ordinal - 1"
        takeaway_condition = "takeaway_value.value IS NOT NULL"
    else:
        chapter_table = "json_each(current_summary.payload, '$.chapters') AS chapter_value"
        chapter_anchor = _string_value("chapter_value.value", "$.id", dialect)
        chapter_start = "CAST(ROUND(json_extract(chapter_value.value, '$.start_seconds') * 1000) AS INTEGER)"
        chapter_end = "CAST(ROUND(json_extract(chapter_value.value, '$.end_seconds') * 1000) AS INTEGER)"
        chapter_ordinal = "CAST(chapter_value.key AS INTEGER)"
        chapter_condition = "WHERE chapter_value.type = 'object'"
        chapter_fields = {field: _string_value("chapter_value.value", f"$.{field}", dialect) for field in ("title", "summary", "body")}
        point_table = f"{chapter_table} ON 1 = 1 JOIN json_each(CASE WHEN chapter_value.type = 'object' THEN chapter_value.value ELSE '{{}}' END, '$.key_points') AS chapter_point"
        point_anchor, point_start, point_end = chapter_anchor, chapter_start, chapter_end
        point_ordinal = chapter_ordinal
        point_order = "CAST(chapter_point.key AS INTEGER) + 4"
        point_value = "chapter_point.value"
        point_condition = "chapter_value.type = 'object' AND json_type(chapter_value.value, '$.key_points') = 'array' AND chapter_point.type = 'text'"
        takeaway_table = "json_each(current_summary.payload, '$.key_takeaways') AS takeaway_value"
        takeaway_ordinal = "CAST(takeaway_value.key AS INTEGER)"
        takeaway_condition = "json_type(current_summary.payload, '$.key_takeaways') = 'array' AND takeaway_value.type = 'text'"
    for field_order, (field, value) in enumerate(chapter_fields.items()):
        parts.append(
            f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, {value}, "
            f"'payload.chapters.{field}', {chapter_anchor}, {chapter_start}, {chapter_end}, 2, {chapter_ordinal}, {field_order}, "
            f"'chapter-{field}' FROM visible_summaries current_summary JOIN {chapter_table} ON 1 = 1 {chapter_condition}"
        )
    parts.append(
        f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, {point_value}, "
        f"'payload.chapters.key_points', {point_anchor}, {point_start}, {point_end}, 2, {point_ordinal}, {point_order}, 'chapter-point' "
        f"FROM visible_summaries current_summary JOIN {point_table} ON 1 = 1 WHERE {point_condition}"
    )
    parts.append(
        f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, takeaway_value.value, "
        f"'payload.key_takeaways', NULL, NULL, NULL, 3, {takeaway_ordinal}, 0, 'takeaway' "
        f"FROM visible_summaries current_summary JOIN {takeaway_table} ON 1 = 1 WHERE {takeaway_condition}"
    )
    saved_anchor = _string_value("saved_chapter.payload", "$.id", dialect)
    for field_order, field in enumerate(("title", "body")):
        parts.append(
            f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, saved_chapter.{field}, "
            f"'chapters.{field}', {saved_anchor}, saved_chapter.start_ms, saved_chapter.end_ms, 2, saved_chapter.ordinal, "
            f"{field_order + 2}, saved_chapter.id FROM visible_summaries current_summary JOIN summary_chapters saved_chapter "
            "ON saved_chapter.video_id = current_summary.video_id AND saved_chapter.content_version = current_summary.content_version"
        )
    if dialect in {"mysql", "mariadb"}:
        saved_point_table = "JSON_TABLE(saved_chapter.payload, '$.key_points[*]' COLUMNS (ordinal FOR ORDINALITY, value LONGTEXT PATH '$' NULL ON EMPTY NULL ON ERROR)) AS saved_point"
        saved_point_order = "saved_point.ordinal + 4"
        saved_point_condition = "saved_point.value IS NOT NULL"
    else:
        saved_point_table = "json_each(saved_chapter.payload, '$.key_points') AS saved_point"
        saved_point_order = "CAST(saved_point.key AS INTEGER) + 5"
        saved_point_condition = "json_type(saved_chapter.payload, '$.key_points') = 'array' AND saved_point.type = 'text'"
    parts.append(
        f"SELECT current_summary.video_id, current_summary.title, current_summary.content_version, saved_point.value, "
        f"'chapters.key_points', {saved_anchor}, saved_chapter.start_ms, saved_chapter.end_ms, 2, saved_chapter.ordinal, "
        f"{saved_point_order}, saved_chapter.id FROM visible_summaries current_summary JOIN summary_chapters saved_chapter "
        "ON saved_chapter.video_id = current_summary.video_id AND saved_chapter.content_version = current_summary.content_version "
        f"JOIN {saved_point_table} ON 1 = 1 WHERE {saved_point_condition}"
    )
    return "\nUNION ALL\n".join(parts)


def _search_ctes(terms: tuple[str, ...], dialect: str, *, source_preview: bool = False) -> str:
    summary_text = _summary_text_sql(dialect)
    transcript_any = _any_match("source_text.body", terms, dialect)
    summary_any = _any_match("source_text.body", terms, dialect)
    transcript_all = _document_match("transcript_text", "source_text", terms, dialect)
    summary_all = _document_match("summary_text", "source_text", terms, dialect)
    note_body = _any_match("saved_note.content", terms, dialect)
    ai_body = _any_match("saved_ai.content", terms, dialect)
    series_scope = " AND saved_series.id = :preview_series_id" if source_preview else ""
    video_scope = " AND saved_video.id = :preview_video_id" if source_preview else ""
    note_scope = " AND saved_note.id = :preview_note_id" if source_preview else ""
    return f"""WITH visible_series AS (
        SELECT saved_series.id AS series_id, saved_series.title AS series_title, saved_series.position AS series_position
        FROM series saved_series JOIN workspaces saved_workspace ON saved_workspace.id = saved_series.workspace_id
        WHERE saved_workspace.id = :workspace_id AND saved_workspace.deleted_at IS NULL
            AND saved_series.deleted_at IS NULL AND saved_series.import_published = 1{series_scope}
    ), visible_videos AS (
        SELECT saved_video.id AS video_id, saved_video.title AS video_title, saved_video.content_version,
            visible_series.series_id, visible_series.series_title, visible_series.series_position
        FROM videos saved_video JOIN visible_series ON visible_series.series_id = saved_video.series_id
        WHERE saved_video.deleted_at IS NULL{video_scope}
    ), visible_summaries AS (
        SELECT current_summary.video_id, current_summary.title, current_summary.markdown, current_summary.payload, current_summary.content_version
        FROM summaries current_summary JOIN visible_videos ON visible_videos.video_id = current_summary.video_id
    ), transcript_text AS (
        SELECT saved_segment.video_id, saved_segment.id AS segment_id, saved_segment.text AS body,
            saved_segment.ordinal, saved_segment.start_ms, saved_segment.end_ms, current_transcript.content_version
        FROM transcript_segments saved_segment JOIN transcripts current_transcript
            ON current_transcript.video_id = saved_segment.video_id AND current_transcript.content_version = saved_segment.content_version
        JOIN visible_videos ON visible_videos.video_id = saved_segment.video_id
    ), summary_text AS (
        {summary_text}
    ), transcript_hits AS (
        SELECT source_text.*, ROW_NUMBER() OVER (PARTITION BY source_text.video_id
            ORDER BY source_text.start_ms, source_text.ordinal, source_text.segment_id) AS hit_rank
        FROM transcript_text source_text WHERE {transcript_any} AND {transcript_all}
    ), summary_hits AS (
        SELECT source_text.*, ROW_NUMBER() OVER (PARTITION BY source_text.video_id
            ORDER BY source_text.priority, source_text.ordinal, source_text.field_order, source_text.part_id) AS hit_rank
        FROM summary_text source_text WHERE {summary_any} AND {summary_all}
    ), result_documents AS (
        SELECT {_concat(dialect, "'series_title:'", 'series_id')} AS document_id,
            'series_title' AS source_kind, 0 AS source_rank, series_title AS title,
            series_id, series_title, series_position, NULL AS video_id, NULL AS video_title,
            series_title AS body, NULL AS anchor, NULL AS start_ms, NULL AS end_ms, NULL AS note_id,
            NULL AS source_version, 'title' AS reference_field, NULL AS ordinal, NULL AS segment_id, 'title' AS part_id
        FROM visible_series WHERE {_all_match(('series_title',), terms, dialect)}
        UNION ALL
        SELECT {_concat(dialect, "'video_title:'", 'video_id')}, 'video_title', 1, video_title,
            series_id, series_title, series_position, video_id, video_title, video_title,
            NULL, NULL, NULL, NULL, content_version, 'title', NULL, NULL, 'title'
        FROM visible_videos WHERE {_all_match(('video_title',), terms, dialect)}
        UNION ALL
        SELECT {_concat(dialect, "'transcript:'", 'visible_videos.video_id')}, 'transcript', 2, visible_videos.video_title,
            visible_videos.series_id, visible_videos.series_title, visible_videos.series_position,
            visible_videos.video_id, visible_videos.video_title, transcript_hits.body,
            transcript_hits.segment_id, transcript_hits.start_ms, transcript_hits.end_ms, NULL,
            transcript_hits.content_version, 'segments.text', transcript_hits.ordinal, transcript_hits.segment_id, transcript_hits.segment_id
        FROM transcript_hits JOIN visible_videos ON visible_videos.video_id = transcript_hits.video_id WHERE transcript_hits.hit_rank = 1
        UNION ALL
        SELECT {_concat(dialect, "'structured_summary:'", 'visible_videos.video_id')}, 'structured_summary', 3, summary_hits.document_title,
            visible_videos.series_id, visible_videos.series_title, visible_videos.series_position,
            visible_videos.video_id, visible_videos.video_title, summary_hits.body, summary_hits.anchor,
            summary_hits.start_ms, summary_hits.end_ms, NULL, summary_hits.content_version,
            summary_hits.reference_field, summary_hits.ordinal, NULL,
            {_concat(dialect, 'summary_hits.part_id', "':'", 'summary_hits.ordinal', "':'", 'summary_hits.field_order')}
        FROM summary_hits JOIN visible_videos ON visible_videos.video_id = summary_hits.video_id WHERE summary_hits.hit_rank = 1
        UNION ALL
        SELECT {_concat(dialect, "'ai_summary:'", 'visible_videos.video_id')}, 'ai_summary', 4, saved_ai.title,
            visible_videos.series_id, visible_videos.series_title, visible_videos.series_position,
            visible_videos.video_id, visible_videos.video_title, CASE WHEN {ai_body} THEN saved_ai.content ELSE saved_ai.title END,
            NULL, NULL, NULL, NULL, visible_videos.content_version,
            CASE WHEN {ai_body} THEN 'content' ELSE 'title' END, NULL, NULL, CASE WHEN {ai_body} THEN 'content' ELSE 'title' END
        FROM ai_summaries saved_ai JOIN visible_videos ON visible_videos.video_id = saved_ai.video_id
        WHERE saved_ai.status = 'ready' AND {_all_match(('saved_ai.title', 'saved_ai.content'), terms, dialect)}
        UNION ALL
        SELECT {_concat(dialect, "'manual_note:'", 'saved_note.id')}, 'manual_note', 5, saved_note.title,
            visible_videos.series_id, visible_videos.series_title, visible_videos.series_position,
            visible_videos.video_id, visible_videos.video_title, CASE WHEN {note_body} THEN saved_note.content ELSE saved_note.title END,
            NULL, NULL, NULL, saved_note.id, saved_note.row_version,
            CASE WHEN {note_body} THEN 'content' ELSE 'title' END, NULL, NULL, CASE WHEN {note_body} THEN 'content' ELSE 'title' END
        FROM notes saved_note JOIN visible_videos ON visible_videos.video_id = saved_note.video_id
        WHERE saved_note.source = 'manual' AND saved_note.deleted_at IS NULL{note_scope}
            AND {_all_match(('saved_note.title', 'saved_note.content'), terms, dialect)}
    )"""


def _page_query(ctes: str, terms: tuple[str, ...], dialect: str, *, source_preview: bool = False) -> str:
    positions = [f"COALESCE(NULLIF(INSTR({_lower('body', dialect)}, :term_{token_index}), 0), 2147483647)"
        for token_index in range(len(terms))]
    position = positions[0] if len(positions) == 1 else f"{'LEAST' if dialect in {'mysql', 'mariadb'} else 'MIN'}({', '.join(positions)})"
    length_function = "CHAR_LENGTH" if dialect in {"mysql", "mariadb"} else "LENGTH"
    source_filter = " WHERE document_id = :preview_result_id" if source_preview else ""
    window_start = "CASE WHEN match_position > :window_leading_context THEN match_position - :window_leading_context ELSE 1 END"
    window_projection = f", SUBSTR(body, {window_start}, :window_length) AS window_text, {window_start} - 1 AS window_offset" if source_preview else ""
    return f"""{ctes}, positioned_documents AS (
        SELECT result_documents.*, {position} AS match_position FROM result_documents{source_filter}
    ), excerpt_documents AS (
        SELECT positioned_documents.*, CASE WHEN match_position > :leading_context THEN match_position - :leading_context ELSE 1 END AS excerpt_start
        FROM positioned_documents
    ) SELECT document_id AS id, source_kind, title, series_id, series_title, video_id, video_title,
        SUBSTR(body, excerpt_start, :excerpt_length) AS excerpt_raw, {length_function}(body) AS text_length,
        anchor, start_ms, end_ms, note_id, source_version, reference_field, ordinal, segment_id, part_id,
        match_position - 1 AS match_offset, excerpt_start - 1 AS excerpt_offset{window_projection}
        FROM excerpt_documents
        ORDER BY source_rank, series_position, series_id, COALESCE(video_id, ''), document_id
        LIMIT :page_size OFFSET :offset"""


class SqlWorkspaceSearchRepository:
    def __init__(self, session_factory: sessionmaker[Session], *, workspace_id: str) -> None:
        self._session_factory = session_factory
        self._workspace_id = workspace_id

    def search(self, context: WorkspaceContext, query: WorkspaceSearchQuery) -> WorkspaceSearchPage:
        if context.workspace_id != self._workspace_id:
            raise LookupError("Search workspace is not available in this context.")
        with self._session_factory() as session:
            workspace_exists = session.scalar(select(Workspace.id).where(
                Workspace.id == context.workspace_id, Workspace.deleted_at.is_(None)))
            if workspace_exists is None:
                raise LookupError("Search workspace is not available in this context.")
            if not query.terms:
                return self._result_page(context, query, 0, [])
            dialect = session.get_bind().dialect.name
            if dialect not in {"sqlite", "mysql", "mariadb"}:
                raise RuntimeError("Workspace search requires the existing SQLite or MySQL storage.")
            parameters = {"workspace_id": context.workspace_id, "page_size": query.page_size,
                "offset": (query.page - 1) * query.page_size, "leading_context": EXCERPT_LEADING_CONTEXT,
                "excerpt_length": EXCERPT_LENGTH}
            for token_index, term in enumerate(query.terms):
                parameters[f"term_{token_index}"] = term
                parameters[f"pattern_{token_index}"] = _literal_pattern(term)
            ctes = _search_ctes(query.terms, dialect)
            total = session.scalar(text(f"{ctes} SELECT COUNT(*) FROM result_documents"), parameters) or 0
            records = session.execute(text(_page_query(ctes, query.terms, dialect)), parameters).mappings().all()
            results = [self._match(record) for record in records]
            return self._result_page(context, query, total, results)

    def source_preview(self, context: WorkspaceContext, request: WorkspaceSearchSourcePreviewRequest) -> WorkspaceSearchSourcePreview:
        if context.workspace_id != self._workspace_id:
            raise LookupError("Search workspace is not available in this context.")
        source_kind, source_id = request.result_id.split(":", 1)
        query = WorkspaceSearchQuery(query=request.query)
        with self._session_factory() as session:
            identity = session.execute(self._source_identity_query(context.workspace_id, source_kind, source_id)).mappings().first()
            if identity is None:
                raise LookupError("Saved search source is not currently visible in this context.")
            dialect = session.get_bind().dialect.name
            if dialect not in {"sqlite", "mysql", "mariadb"}:
                raise RuntimeError("Workspace search requires the existing SQLite or MySQL storage.")
            parameters = {"workspace_id": context.workspace_id, "page_size": 1, "offset": 0,
                "leading_context": EXCERPT_LEADING_CONTEXT, "excerpt_length": EXCERPT_LENGTH,
                "window_length": SOURCE_WINDOW_LENGTH, "window_leading_context": SOURCE_WINDOW_LEADING_CONTEXT,
                "preview_result_id": request.result_id, "preview_series_id": identity["series_id"],
                "preview_video_id": identity["video_id"], "preview_note_id": source_id if source_kind == "manual_note" else None}
            for token_index, term in enumerate(query.terms):
                parameters[f"term_{token_index}"] = term
                parameters[f"pattern_{token_index}"] = _literal_pattern(term)
            ctes = _search_ctes(query.terms, dialect, source_preview=True)
            record = session.execute(text(_page_query(ctes, query.terms, dialect, source_preview=True)), parameters).mappings().first()
            metadata = dict(workspace_id=context.workspace_id, actor_id=context.actor_id, query=query.query, id=request.result_id,
                source_kind=source_kind, title=identity["title"], series_id=identity["series_id"],
                series_title=identity["series_title"], video_id=identity["video_id"], video_title=identity["video_title"])
            if record is None:
                return WorkspaceSearchSourcePreview(**metadata, available=False, changed=True,
                    notice="该来源仍存在，但已不含全部原检索关键词。原命中片段已失效，请重新检索。")
            current_match = self._match(record)
            compared_fields = ("field", "ordinal", "segment_id", "match_offset", "excerpt_offset")
            changed = any(getattr(current_match.reference, field) != getattr(request.reference, field) for field in compared_fields)
            if request.reference.part_id is not None:
                changed = changed or current_match.reference.part_id != request.reference.part_id
            if request.source_version is not None:
                changed = changed or current_match.source_version != request.source_version
            if request.expected_excerpt is not None:
                changed = changed or current_match.excerpt != request.expected_excerpt
            window_text = record["window_text"] or ""
            notice = "该命中位于已保存原文的其他字段。以下是当前原文片段，不是完整全文。"
            if changed:
                notice = "来源版本或命中位置已变化。以下重新读取当前原文片段，不是旧版本或完整全文；请重新检索确认。"
            return WorkspaceSearchSourcePreview(**metadata, available=True, changed=changed, notice=notice,
                match=current_match, window_text=window_text, window_offset=record["window_offset"],
                field_length=record["text_length"], has_before=record["window_offset"] > 0,
                has_after=record["window_offset"] + len(window_text) < record["text_length"],
                window_hash="sha256:" + sha256(window_text.encode("utf-8")).hexdigest())

    @staticmethod
    def _source_identity_query(workspace_id: str, source_kind: str, source_id: str):
        visible = (Workspace.id == workspace_id, Workspace.deleted_at.is_(None),
            Series.deleted_at.is_(None), Series.import_published.is_(True))
        if source_kind == "series_title":
            return select(Series.title.label("title"), Series.id.label("series_id"), Series.title.label("series_title"),
                literal(None).label("video_id"), literal(None).label("video_title")).join(Workspace, Workspace.id == Series.workspace_id).where(
                    *visible, Series.id == source_id)
        statement = select(Series.id.label("series_id"), Series.title.label("series_title"),
            Video.id.label("video_id"), Video.title.label("video_title")).select_from(Video).join(
                Series, Series.id == Video.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(
                    *visible, Video.deleted_at.is_(None))
        if source_kind == "manual_note":
            return statement.add_columns(Note.title.label("title")).join(Note, Note.video_id == Video.id).where(
                Note.id == source_id, Note.source == "manual", Note.deleted_at.is_(None))
        if source_kind == "ai_summary":
            return statement.add_columns(AiSummary.title.label("title")).join(AiSummary, AiSummary.video_id == Video.id).where(
                Video.id == source_id, AiSummary.status == "ready")
        if source_kind == "structured_summary":
            return statement.add_columns(Summary.title.label("title")).join(Summary, Summary.video_id == Video.id).where(Video.id == source_id)
        if source_kind == "transcript":
            return statement.add_columns(Video.title.label("title")).join(Transcript, Transcript.video_id == Video.id).where(Video.id == source_id)
        return statement.add_columns(Video.title.label("title")).where(Video.id == source_id)

    @staticmethod
    def _match(record) -> WorkspaceSearchMatch:
        raw_excerpt = record["excerpt_raw"] or ""
        excerpt = raw_excerpt.strip()
        if record["excerpt_offset"] > 0:
            excerpt = "…" + excerpt
        if record["excerpt_offset"] + len(raw_excerpt) < record["text_length"]:
            excerpt += "…"
        return WorkspaceSearchMatch(
            id=record["id"], source_kind=record["source_kind"], title=record["title"],
            series_id=record["series_id"], series_title=record["series_title"],
            video_id=record["video_id"], video_title=record["video_title"], excerpt=excerpt,
            anchor=record["anchor"], start_ms=record["start_ms"], end_ms=record["end_ms"],
            note_id=record["note_id"], source_version=record["source_version"],
            reference=WorkspaceSearchReference(field=record["reference_field"], ordinal=record["ordinal"],
                segment_id=record["segment_id"], part_id=record["part_id"],
                match_offset=record["match_offset"], excerpt_offset=record["excerpt_offset"]),
        )

    @staticmethod
    def _result_page(context, query, total, results) -> WorkspaceSearchPage:
        return WorkspaceSearchPage(workspace_id=context.workspace_id, actor_id=context.actor_id,
            query=query.query, page=query.page, page_size=query.page_size, total=total,
            has_more=query.page * query.page_size < total, results=results)
