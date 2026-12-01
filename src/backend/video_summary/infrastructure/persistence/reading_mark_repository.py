from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
from html import unescape
import json
import re

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError

from backend.video_summary.infrastructure.persistence.models import AiSummary, Note, Series, Summary, Transcript, TranscriptSegment, Video, Workspace
from backend.video_summary.infrastructure.persistence.reading_mark_models import ReadingMark
from backend.video_summary.reading.contracts import ReadingMarkConflict, ReadingMarkCreate, ReadingMarkFilters, ReadingMarkScopeChanged


def _scope(context):
    return {"workspace_id": context.workspace_id, "actor_id": context.actor_id}


def _iso(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc).isoformat() if value.tzinfo is None else value.astimezone(timezone.utc).isoformat()


def _strings(values):
    return [value for value in values if isinstance(value, str)] if isinstance(values, (list, tuple)) else []


def _summary_values(payload):
    values = [payload.get("title", ""), payload.get("one_sentence_summary", ""), payload.get("core_problem", "")]
    values.extend(_strings(payload.get("key_takeaways") or []))
    for chapter in payload.get("chapters") or []:
        if isinstance(chapter, dict):
            values.extend([chapter.get("id", ""), chapter.get("title", ""), chapter.get("summary", "")])
            values.extend(_strings(chapter.get("key_points") or []))
    return [value if isinstance(value, str) else "" for value in values]


def _digest(values):
    return "sha256:" + sha256("\x1f".join(values).encode("utf-8")).hexdigest()


def _plain(value):
    value = re.sub(r"!?\[([^\]\n]*)\]\([^\n)]*\)", r"\1", value)
    value = re.sub(r"</?(?:p|br|div|span|strong|em|b|i|ul|ol|li|blockquote|h[1-6])\b[^>]*>", " ", value, flags=re.IGNORECASE)
    value = re.sub(r"(?m)^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)", "", value)
    value = re.sub(r"(?m)^\s*(`{3,}|~{3,}).*$", "", value)
    value = re.sub(r"\\([\\`*_{}\[\]()#+.!-])", r"\1", value)
    value = re.sub(r"(\*\*|__|~~)(.*?)\1", r"\2", value)
    value = re.sub(r"(?<!\w)(\*|_)([^\n]+?)\1(?!\w)", r"\2", value)
    value = re.sub(r"(`+)(.*?)\1", r"\2", value)
    value = re.sub(r"\[(\d+)\]", r"\1", value)
    return " ".join(unescape(value).split())


class SqlReadingMarkRepository:
    def __init__(self, sessions, *, workspace_id, clock=None):
        self.sessions = sessions
        self.workspace_id = workspace_id
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _context(self, session, context):
        if context.workspace_id != self.workspace_id or len(context.actor_id) > 128:
            raise LookupError("reading workspace not found")
        if session.scalar(select(Workspace.id).where(Workspace.id == context.workspace_id, Workspace.deleted_at.is_(None))) is None:
            raise LookupError("reading workspace not found")

    def _resource(self, session, context, series_id, video_id, *, lock=False):
        self._context(session, context)
        query = select(Video, Series.title).join(Series, Series.id == Video.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(Video.id == video_id,
            Video.series_id == series_id, Series.workspace_id == context.workspace_id, Video.deleted_at.is_(None),
            Workspace.deleted_at.is_(None), Series.deleted_at.is_(None), Series.import_published.is_(True))
        result = session.execute(query.with_for_update() if lock else query).first()
        if result is None:
            raise LookupError("reading video not found")
        return result

    @staticmethod
    def _assert_actor(context, workspace_id, actor_id):
        if context.workspace_id != workspace_id or context.actor_id != actor_id:
            raise ReadingMarkScopeChanged("当前阅读账号已变化，请重新选择正文；旧账号的摘录不会保存给新账号。")

    def _source(self, session, video, source_kind, note_id=None, *, lock=False):
        query = None
        if source_kind == "ai_summary" and note_id is None:
            query = select(AiSummary).where(AiSummary.video_id == video.id, AiSummary.status == "ready")
        elif source_kind == "manual_note" and note_id:
            query = select(Note).where(Note.id == note_id, Note.video_id == video.id, Note.source == "manual", Note.deleted_at.is_(None))
        elif source_kind == "structured_summary" and note_id is None:
            query = select(Summary).where(Summary.video_id == video.id)
        elif source_kind == "transcript" and note_id is None:
            query = select(Transcript).where(Transcript.video_id == video.id)
        if query is None:
            raise LookupError("reading source not found")
        row = session.scalar(query.with_for_update() if lock else query)
        if row is None:
            raise LookupError("reading source not found")
        title = getattr(row, "title", video.title)
        payload = {}
        segments = []
        if source_kind in {"ai_summary", "manual_note"}:
            content = row.content
            values = [title, content]
            source_version = row.row_version if source_kind == "manual_note" else video.content_version
        elif source_kind == "structured_summary":
            payload = row.payload
            if not isinstance(payload, dict):
                raise LookupError("reading source format not available")
            values = _summary_values(payload)
            content = "\n".join(values)
            source_version = row.content_version
        else:
            segment_query = select(TranscriptSegment).where(TranscriptSegment.video_id == video.id,
                TranscriptSegment.content_version == row.content_version).order_by(TranscriptSegment.ordinal)
            segments = list(session.scalars(segment_query.with_for_update() if lock else segment_query))
            values = [value for segment in segments for value in (str(segment.start_ms), str(segment.end_ms), segment.text)]
            content = "\n".join(segment.text for segment in segments)
            source_version = row.content_version
        return {"series_id": video.series_id, "video_id": video.id, "source_kind": source_kind, "note_id": note_id,
            "source_version": source_version, "content_version": _digest(values), "title": title,
            "content": content, "payload": payload, "segments": segments}

    @staticmethod
    def _public_source(source):
        return {name: value for name, value in source.items() if name not in {"content", "payload", "segments"}}

    def source(self, context, series_id, video_id, source_kind, note_id=None, *, start_seconds=None, end_seconds=None):
        with self.sessions() as session:
            video, _title = self._resource(session, context, series_id, video_id)
            source = self._source(session, video, source_kind, note_id)
            if (start_seconds is None) != (end_seconds is None) or start_seconds is not None and (source_kind != "transcript" or end_seconds < start_seconds):
                raise ValueError("只有逐字稿来源可以同时指定有效的开始与结束时间。")
            if start_seconds is not None:
                segments = self._transcript_range(source, start_seconds, end_seconds)
                source["selected_content_version"] = _digest([value for segment in segments
                    for value in (str(segment.start_ms), str(segment.end_ms), segment.text)])
            return {"scope": _scope(context), "source": self._public_source(source)}

    @staticmethod
    def _owned(context, mark_id=None):
        clauses = [ReadingMark.workspace_id == context.workspace_id, ReadingMark.actor_id == context.actor_id]
        if mark_id is not None:
            clauses.append(ReadingMark.id == mark_id)
        return clauses

    def _record(self, row, video, series_title, source=None):
        status = "missing" if source is None else "current" if source["source_version"] == row.reference["source_version"] \
            and source["content_version"] == row.reference["content_version"] else "changed"
        return {"id": row.id, "series_id": row.series_id, "video_id": row.video_id, "series_title": series_title,
            "video_title": video.title, "kind": row.kind, "title": row.title, "quote": row.quote,
            "reference": deepcopy(row.reference), "version": row.row_version, "source_status": status,
            "current_source_version": source["source_version"] if source else None,
            "current_content_version": source["content_version"] if source else None,
            "created_at": _iso(row.created_at), "updated_at": _iso(row.updated_at)}

    def _base(self, context, filters, *, ignore_series=False, ignore_source=False):
        clauses = [*self._owned(context), ReadingMark.deleted_at.is_(None), Video.deleted_at.is_(None),
            Video.series_id == ReadingMark.series_id, Series.workspace_id == context.workspace_id,
            Workspace.id == context.workspace_id, Workspace.deleted_at.is_(None),
            Series.deleted_at.is_(None), Series.import_published.is_(True)]
        if filters.series_id and not ignore_series:
            clauses.append(ReadingMark.series_id == filters.series_id)
        if filters.video_id:
            clauses.append(ReadingMark.video_id == filters.video_id)
        if filters.kind:
            clauses.append(ReadingMark.kind == filters.kind)
        if filters.source_kind and not ignore_source:
            clauses.append(ReadingMark.reference["source_kind"].as_string() == filters.source_kind)
        if filters.q:
            clauses.append(or_(ReadingMark.title.icontains(filters.q, autoescape=True), ReadingMark.quote.icontains(filters.q, autoescape=True)))
        return select(ReadingMark, Video, Series.title.label("series_title")).join(Video, Video.id == ReadingMark.video_id) \
            .join(Series, Series.id == ReadingMark.series_id).join(Workspace, Workspace.id == Series.workspace_id).where(*clauses)

    def _facets(self, session, context, filters):
        series_base = self._base(context, filters, ignore_series=True).subquery()
        series = session.execute(select(series_base.c.series_id, series_base.c.series_title, func.count())
            .group_by(series_base.c.series_id, series_base.c.series_title).order_by(series_base.c.series_title, series_base.c.series_id)).all()
        source_base = self._base(context, filters, ignore_source=True).subquery()
        source_kind = source_base.c.reference["source_kind"].as_string()
        sources = session.execute(select(source_kind, func.count()).group_by(source_kind).order_by(source_kind)).all()
        return {"series": [{"series_id": identity, "series_title": title, "total": total} for identity, title, total in series],
            "sources": [{"source_kind": kind, "total": total} for kind, total in sources]}

    def _items(self, session, rows, *, validate=False):
        sources = {}
        for mark, video, title in rows:
            if validate:
                ReadingMarkCreate(mutation_id=mark.id, expected_workspace_id=mark.workspace_id, expected_actor_id=mark.actor_id,
                    kind=mark.kind, title=mark.title, quote=mark.quote, reference=mark.reference)
                if type(mark.row_version) is not int or mark.row_version < 1 or not isinstance(mark.mutation_hash, str) \
                    or not re.fullmatch(r"[0-9a-f]{64}", mark.mutation_hash) or mark.created_at is None or mark.updated_at is None:
                    raise ValueError("保存的摘录记录无法完整解析，导出已停止；不会跳过或改写原记录。")
            source_key = (video.id, mark.reference["source_kind"], mark.reference.get("note_id"))
            if source_key not in sources:
                try:
                    sources[source_key] = self._source(session, video, source_key[1], source_key[2])
                except LookupError:
                    sources[source_key] = None
            record = self._record(mark, video, title, sources[source_key])
            if validate:
                record.update(workspace_id=mark.workspace_id, actor_id=mark.actor_id, mutation_hash=mark.mutation_hash)
            yield record

    def list(self, context, query):
        with self.sessions() as session:
            self._context(session, context)
            base = self._base(context, query)
            total = session.scalar(select(func.count()).select_from(base.subquery())) or 0
            rows = session.execute(base.order_by(ReadingMark.created_at.desc(), ReadingMark.id).offset((query.page - 1) * query.page_size).limit(query.page_size)).all()
            items = list(self._items(session, rows))
            return {"scope": _scope(context), "items": items, "total": total, "page": query.page, "page_size": query.page_size,
                "has_more": query.page * query.page_size < total, "facets": self._facets(session, context, query)}

    @contextmanager
    def snapshot(self, context, filters: ReadingMarkFilters, *, batch_size=100):
        if type(batch_size) is not int or batch_size < 1 or batch_size > 1000:
            raise ValueError("导出批次大小无效。")
        with self.sessions() as session, session.begin():
            dialect = session.get_bind().dialect.name
            if dialect in {"mysql", "mariadb"}:
                connection = session.connection(execution_options={"isolation_level": "REPEATABLE READ"})
                connection.exec_driver_sql("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
            elif dialect == "sqlite":
                connection = session.connection(execution_options={"isolation_level": "SERIALIZABLE"})
                connection.exec_driver_sql("BEGIN")
            else:
                raise ValueError("当前数据库不支持经过确认的一致性导出。")
            self._context(session, context)
            base = self._base(context, filters)
            total = session.scalar(select(func.count()).select_from(base.subquery())) or 0
            yield {"scope": _scope(context), "filters": filters.model_dump(mode="json"), "total": total,
                "created_at": _iso(self.clock()), "items": self._snapshot_items(session, base, batch_size)}

    def _snapshot_items(self, session, base, batch_size):
        """Fully consume each bounded batch before MySQL receives another source query."""
        previous = None
        while True:
            query = base
            if previous is not None:
                created_at, mark_id = previous
                query = query.where(or_(ReadingMark.created_at < created_at, and_(ReadingMark.created_at == created_at, ReadingMark.id > mark_id)))
            rows = session.execute(query.order_by(ReadingMark.created_at.desc(), ReadingMark.id).limit(batch_size)).all()
            if not rows:
                return
            yield from self._items(session, rows, validate=True)
            previous = (rows[-1][0].created_at, rows[-1][0].id)

    def _validate_reference(self, source, reference, quote):
        if source["source_version"] != reference.source_version or source["content_version"] != reference.content_version:
            raise ReadingMarkConflict("正文已改版，选中的文字仍保留；请重新读取当前来源后再保存。", code="reading_source_changed",
                current={"source": self._public_source(source)})
        content = source["content"]
        if reference.source_kind == "structured_summary" and reference.anchor not in {None, "document-start"}:
            chapter = next((entry for entry in source["payload"].get("chapters", [])
                if isinstance(entry, dict) and entry.get("id") == reference.anchor), None)
            if chapter is None:
                raise ReadingMarkConflict("原小节已变化，请重新选择当前位置。", code="reading_source_changed")
            if reference.start_seconds is not None and (chapter.get("start_seconds") != reference.start_seconds or chapter.get("end_seconds") != reference.end_seconds):
                raise ReadingMarkConflict("书签时间与当前小节来源不一致，请重新选择。", code="reading_source_changed")
            content = "\n".join(_strings([chapter.get("title"), chapter.get("summary")]) + _strings(chapter.get("key_points")))
        elif reference.source_kind in {"ai_summary", "manual_note"} and reference.anchor not in {None, "document-start"}:
            prefix = "ai-summary-outline" if reference.source_kind == "ai_summary" else "note-outline"
            match = re.fullmatch(re.escape(prefix) + r"-(\d+)", reference.anchor)
            lines = content.splitlines()
            line = int(match.group(1)) - 1 if match else -1
            if line < 0 or line >= len(lines) or not re.match(r"^ {0,3}#{2,3}\s+", lines[line]):
                raise ReadingMarkConflict("原阅读锚点已变化，请重新选择正文。", code="reading_source_changed")
            end = next((index for index in range(line + 1, len(lines)) if re.match(r"^ {0,3}#{2,3}\s+", lines[index])), len(lines))
            content = "\n".join(lines[line:end])
        elif reference.source_kind == "transcript" and reference.start_seconds is not None:
            segments = self._transcript_range(source, reference.start_seconds, reference.end_seconds)
            if reference.anchor and not any(segment.id == reference.anchor for segment in segments):
                raise ReadingMarkConflict("原文锚点不属于当前时间段。", code="reading_source_changed")
            content = "\n".join(segment.text for segment in segments)
        if quote and (not _plain(quote) or _plain(quote) not in _plain(content)):
            raise ReadingMarkConflict("选中文字与当前来源不一致，请只选中正文并重新读取来源；当前选段仍保留。", code="reading_source_changed")

    @staticmethod
    def _transcript_range(source, start_seconds, end_seconds):
        start_ms, end_ms = round(start_seconds * 1000), round(end_seconds * 1000)
        segments = [segment for segment in source["segments"] if segment.start_ms >= start_ms and segment.end_ms <= end_ms]
        if not segments or min(segment.start_ms for segment in segments) != start_ms or max(segment.end_ms for segment in segments) != end_ms:
            raise ReadingMarkConflict("原文时间段已变化，请重新选中当前段落。", code="reading_source_changed")
        return segments

    def create(self, context, series_id, video_id, request: ReadingMarkCreate):
        self._assert_actor(context, request.expected_workspace_id, request.expected_actor_id)
        fingerprint = sha256(json.dumps({"series_id": series_id, "video_id": video_id,
            **request.model_dump(mode="json")}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        for attempt in range(3):
            try:
                with self.sessions.begin() as session:
                    video, series_title = self._resource(session, context, series_id, video_id, lock=True)
                    row = session.scalar(select(ReadingMark).where(*self._owned(context, str(request.mutation_id))).with_for_update())
                    if row is not None and row.mutation_hash != fingerprint:
                        raise ReadingMarkConflict("同一个摘录保存标识不能用于另一段文字或另一门课程。")
                    if row is not None and row.deleted_at is not None:
                        raise ReadingMarkConflict("这条摘录已被删除，重试不会重新创建；需要时请再次明确保存。")
                    if row is None:
                        source = self._source(session, video, request.reference.source_kind, request.reference.note_id, lock=True)
                        self._validate_reference(source, request.reference, request.quote)
                        row = ReadingMark(workspace_id=context.workspace_id, actor_id=context.actor_id, id=str(request.mutation_id),
                            series_id=series_id, video_id=video_id, kind=request.kind, title=request.title or request.reference.anchor_label[:256] or source["title"][:256],
                            quote=request.quote, reference=request.reference.model_dump(mode="json"), mutation_hash=fingerprint,
                            row_version=1, created_at=self.clock(), updated_at=self.clock())
                        session.add(row)
                        session.flush()
                    else:
                        try:
                            source = self._source(session, video, request.reference.source_kind, request.reference.note_id)
                        except LookupError:
                            source = None
                    return {"scope": _scope(context), "mark": self._record(row, video, series_title, source)}
            except IntegrityError:
                if attempt == 2:
                    raise
        raise RuntimeError("reading mark save did not settle")

    def delete(self, context, series_id, video_id, mark_id, *, expected_workspace_id, expected_actor_id, expected_version):
        self._assert_actor(context, expected_workspace_id, expected_actor_id)
        with self.sessions.begin() as session:
            self._resource(session, context, series_id, video_id, lock=True)
            row = session.scalar(select(ReadingMark).where(*self._owned(context, mark_id),
                ReadingMark.series_id == series_id, ReadingMark.video_id == video_id).with_for_update())
            if row is None:
                raise LookupError("reading mark not found")
            if row.deleted_at is not None:
                return {"scope": _scope(context), "deleted_id": mark_id}
            if row.row_version != expected_version:
                raise ReadingMarkConflict("书签或摘录版本已变化，请重新读取后决定是否删除。")
            changed = session.execute(update(ReadingMark).where(*self._owned(context, mark_id), ReadingMark.row_version == expected_version,
                ReadingMark.deleted_at.is_(None)).values(deleted_at=self.clock(), updated_at=self.clock(), row_version=expected_version + 1))
            if changed.rowcount != 1:
                raise ReadingMarkConflict("另一窗口刚刚修改了此记录，请重新读取。")
            return {"scope": _scope(context), "deleted_id": mark_id}
