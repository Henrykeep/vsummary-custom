const SOURCES = new Set(["transcript", "structured_summary", "ai_summary", "manual_note"]);
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const FILTER_KEYS = ["series_id", "video_id", "kind", "source_kind", "q"];

function requireKeys(value, keys, message) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length
    || keys.some((key) => !Object.hasOwn(value, key))) throw new Error(message);
}

export function normalizeReadingMarkFilters(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("摘录筛选格式不正确，请重新选择关键词、课程或来源。");
  const filters = { series_id: value.series_id ?? null, video_id: value.video_id ?? null, kind: value.kind ?? null,
    source_kind: value.source_kind ?? null, q: value.q ?? "" };
  if (Object.keys(value).some((key) => !FILTER_KEYS.includes(key))
    || [filters.series_id, filters.video_id].some((identity) => identity !== null && (typeof identity !== "string" || !identity.trim() || identity.length > 26))
    || filters.kind !== null && !["excerpt", "bookmark"].includes(filters.kind)
    || filters.source_kind !== null && !SOURCES.has(filters.source_kind) || typeof filters.q !== "string" || filters.q.length > 256)
    throw new Error("摘录筛选格式不正确，请重新选择关键词、课程或来源。");
  return { ...filters, q: filters.q.trim() };
}

export function normalizeReadingMarksFacets(value = { series: [], sources: [] }) {
  const message = "摘录课程或来源分组格式不正确，请重新读取。";
  requireKeys(value, ["series", "sources"], message);
  if (!Array.isArray(value.series) || !Array.isArray(value.sources)) throw new Error(message);
  const courses = new Set();
  const sources = new Set();
  for (const entry of value.series) {
    requireKeys(entry, ["series_id", "series_title", "total"], message);
    if (typeof entry.series_id !== "string" || !entry.series_id || entry.series_id.length > 26 || typeof entry.series_title !== "string"
      || !Number.isSafeInteger(entry.total) || entry.total < 1 || courses.has(entry.series_id)) throw new Error(message);
    courses.add(entry.series_id);
  }
  for (const entry of value.sources) {
    requireKeys(entry, ["source_kind", "total"], message);
    if (!SOURCES.has(entry.source_kind) || !Number.isSafeInteger(entry.total) || entry.total < 1 || sources.has(entry.source_kind)) throw new Error(message);
    sources.add(entry.source_kind);
  }
  return value;
}

export function normalizeReadingStudyPack(value, expected = {}) {
  const message = "学习包尚未确认完整保存，文件路径不会展示；请重新读取后重试。";
  requireKeys(value, ["scope", "export"], message);
  requireKeys(value.scope, ["workspace_id", "actor_id"], message);
  const scope = normalizeReadingScope(value.scope);
  if (scope.workspace_id.length > 26 || scope.actor_id.length > 128) throw new Error(message);
  const result = value.export;
  requireKeys(result, ["id", "format_version", "created_at", "total", "complete", "filters", "directory", "files"], message);
  requireKeys(result.filters, FILTER_KEYS, message);
  const filters = normalizeReadingMarkFilters(result.filters);
  const directory = typeof result.directory === "string" ? result.directory.replaceAll("\\", "/") : "";
  const components = directory.split("/");
  const timestamp = typeof result.created_at === "string" ? new Date(result.created_at) : null;
  if (result.format_version !== 1 || result.complete !== true || !Number.isSafeInteger(result.total) || result.total < 0 || result.total > 50000
    || typeof result.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(result.id)
    || typeof result.created_at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(result.created_at)
    || !timestamp || !Number.isFinite(timestamp.getTime()) || timestamp.toISOString().slice(0, 19) !== result.created_at.slice(0, 19)
    || !/^(?:D:\/|\/[^/])/i.test(directory) || /[\x00-\x1f\x7f]/.test(directory)
    || components.slice(1).some((part) => !part || part === "." || part === "..")
    || components.slice(-4, -1).join("/") !== "data/exports/study-packs"
    || !new RegExp(`^study-pack-\\d{8}-\\d{6}-${result.id.replaceAll("-", "")}$`).test(components.at(-1))
    || filters.q !== result.filters.q) throw new Error(message);
  requireKeys(result.files, ["markdown", "json", "manifest"], message);
  const names = { markdown: "study-pack.md", json: "study-pack.json", manifest: "manifest.json" };
  let bytes = 0;
  for (const [kind, name] of Object.entries(names)) {
    const file = result.files[kind];
    requireKeys(file, ["name", "path", "bytes", "sha256"], message);
    if (file.name !== name || typeof file.path !== "string" || file.path.replaceAll("\\", "/") !== `${directory}/${name}`
      || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || typeof file.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error(message);
    bytes += file.bytes;
  }
  const expectedFilters = expected.filters ? normalizeReadingMarkFilters(expected.filters) : null;
  if (bytes > 64 * 1024 ** 2 || expected.scope && (scope.workspace_id !== expected.scope.workspace_id || scope.actor_id !== expected.scope.actor_id)
    || expectedFilters && FILTER_KEYS.some((key) => filters[key] !== expectedFilters[key])) throw new Error(message);
  return { scope, export: { ...result, filters } };
}

export function normalizeReadingScope(scope) {
  if (!scope || typeof scope.workspace_id !== "string" || !scope.workspace_id
    || typeof scope.actor_id !== "string" || !scope.actor_id) throw new Error("无法确认摘录所属账号，请重新读取。");
  return scope;
}

export function normalizeReadingSource(value) {
  const scope = normalizeReadingScope(value?.scope);
  const source = value.source;
  if (!source || typeof source.series_id !== "string" || !source.series_id || typeof source.video_id !== "string" || !source.video_id
    || !SOURCES.has(source.source_kind) || !Number.isSafeInteger(source.source_version) || source.source_version < 0
    || !DIGEST.test(source.content_version) || typeof source.title !== "string"
    || (source.source_kind === "manual_note") !== Boolean(source.note_id)
    || (source.selected_content_version && !DIGEST.test(source.selected_content_version))) throw new Error("正文来源格式不正确，选中文字仍保留。");
  return { scope, source };
}

export function normalizeReadingMark(mark) {
  const reference = mark?.reference;
  if (!mark || typeof mark.id !== "string" || !mark.id || typeof mark.series_id !== "string" || !mark.series_id
    || typeof mark.video_id !== "string" || !mark.video_id || !["excerpt", "bookmark"].includes(mark.kind)
    || typeof mark.title !== "string" || typeof mark.quote !== "string" || !Number.isSafeInteger(mark.version) || mark.version < 1
    || !["current", "changed", "missing"].includes(mark.source_status) || !reference || !SOURCES.has(reference.source_kind)
    || !Number.isSafeInteger(reference.source_version) || reference.source_version < 0 || !DIGEST.test(reference.content_version)
    || (reference.source_kind === "manual_note") !== Boolean(reference.note_id)
    || (reference.anchor !== null && reference.anchor !== undefined && (typeof reference.anchor !== "string" || !reference.anchor))
    || (reference.ordinal !== null && reference.ordinal !== undefined && (!Number.isSafeInteger(reference.ordinal) || reference.ordinal < 0))
    || (reference.start_seconds !== null && reference.start_seconds !== undefined && (!Number.isFinite(reference.start_seconds) || reference.start_seconds < 0))
    || (reference.end_seconds !== null && reference.end_seconds !== undefined && (!Number.isFinite(reference.end_seconds) || reference.end_seconds < (reference.start_seconds ?? 0)))
    || (reference.start_seconds == null) !== (reference.end_seconds == null)) throw new Error("摘录位置格式不正确，请重新读取后再定位。");
  return mark;
}

export function normalizeReadingMarksPage(value) {
  const scope = normalizeReadingScope(value?.scope);
  if (!Array.isArray(value?.items) || !Number.isSafeInteger(value.total) || value.total < value.items.length
    || !Number.isSafeInteger(value.page) || value.page < 1 || !Number.isSafeInteger(value.page_size) || value.page_size < 1 || value.page_size > 50
    || typeof value.has_more !== "boolean") throw new Error("摘录列表格式不正确，请重新读取。");
  return { ...value, scope, items: value.items.map(normalizeReadingMark), facets: normalizeReadingMarksFacets(value.facets) };
}

export function createReadingMarksApi(api) {
  const videoPath = (seriesId, videoId) => `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}`;
  const queryString = (values) => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== null && value !== "")).toString();
  return {
    source: async (seriesId, videoId, sourceKind, noteId = null, range = {}, options = {}) => {
      const value = normalizeReadingSource(await api.fetchJson(`${videoPath(seriesId, videoId)}/reading-source?${queryString({
        source_kind: sourceKind, note_id: noteId, start_seconds: range.startSeconds, end_seconds: range.endSeconds,
      })}`, options));
      if (value.source.series_id !== seriesId || value.source.video_id !== videoId || value.source.source_kind !== sourceKind
        || (value.source.note_id ?? null) !== noteId) throw new Error("正文来源与当前课节不一致，请重新选择。");
      return value;
    },
    list: async (query = {}, options = {}) => normalizeReadingMarksPage(await api.fetchJson(`/api/learning/reading-marks?${queryString(query)}`, options)),
    create: async (seriesId, videoId, request, options = {}) => {
      const value = await api.fetchJson(`${videoPath(seriesId, videoId)}/reading-marks`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), ...options });
      const result = { scope: normalizeReadingScope(value?.scope), mark: normalizeReadingMark(value?.mark) };
      if (result.mark.series_id !== seriesId || result.mark.video_id !== videoId || result.mark.id !== request.mutation_id)
        throw new Error("摘录保存结果与当前课节或请求不一致，请重新读取列表。");
      return result;
    },
    remove: async (mark, scope, options = {}) => {
      const value = await api.fetchJson(`${videoPath(mark.series_id, mark.video_id)}/reading-marks/${encodeURIComponent(mark.id)}?${queryString({
        expected_workspace_id: scope.workspace_id, expected_actor_id: scope.actor_id, expected_version: mark.version,
      })}`, { method: "DELETE", ...options });
      if (value?.deleted_id !== mark.id) throw new Error("尚未确认摘录删除结果，请重新读取列表。");
      return { scope: normalizeReadingScope(value.scope), deleted_id: value.deleted_id };
    },
  };
}
