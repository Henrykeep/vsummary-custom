import { normalizePracticeIssueBinding, normalizePracticeIssueId, normalizePracticeIssueScope } from "./practiceIssueIdentity";

const VIDEO_TOOLS = new Set(["studio", "preview", "overview", "ai-summary", "mindmap", "knowledge-cards", "practice", "notes", "ai-chat"]);
const SERIES_TOOLS = new Set(["studio", "ai-chat", "series-overview", "series-mindmap", "practice"]);
const PRACTICE_FIELDS = ["practice_set", "practice_question", "practice_attempt", "practice_source", "practice_issue", "practice_mode"];
const LOCATION_FIELDS = ["series", "video", "tool", "view", "note", "practice_record", ...PRACTICE_FIELDS];

function invalid() {
  const failure = new Error("学习链接的编号或参数不完整，请从课程库重新打开原记录；没有选择替代题目或生成内容。");
  failure.code = "workspace_location_invalid";
  throw failure;
}

function resourceId(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || Array.from(value).length > 26 || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}

function noteResourceId(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || Array.from(value).length > 128 || /[\s\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}

export function normalizeStrictPracticeEntry(value, scope, { requireScope = true } = {}) {
  if (!value || value.strict !== true || value.mode !== "history" || !Object.hasOwn(value, "attemptId")
    || !Number.isSafeInteger(value.sourceVersion) || value.sourceVersion < 1) invalid();
  const owner = normalizePracticeIssueScope(scope);
  if (requireScope) normalizePracticeIssueScope(value.scope, owner);
  const binding = normalizePracticeIssueBinding({ scope: owner, series_id: value.seriesId, video_id: value.videoId,
    set_id: value.setId, question_id: value.questionId, attempt_id: value.attemptId, source_version: value.sourceVersion });
  return { strict: true, scope: owner, seriesId: binding.series_id, videoId: binding.video_id, setId: binding.set_id,
    questionId: binding.question_id, attemptId: binding.attempt_id, sourceVersion: binding.source_version,
    issueId: normalizePracticeIssueId(value.issueId), mode: "history", ...(value.revision === undefined ? {} : { revision: value.revision }) };
}

export function readWorkspaceLocation(address) {
  const url = new URL(address, globalThis.location?.href ?? "http://localhost/");
  const parameters = url.searchParams;
  for (const field of LOCATION_FIELDS) if (parameters.getAll(field).length > 1) invalid();
  if (!LOCATION_FIELDS.some(field => parameters.has(field))) return null;
  const seriesId = parameters.has("series") ? resourceId(parameters.get("series")) : null;
  const videoId = parameters.has("video") ? resourceId(parameters.get("video")) : null;
  const view = parameters.get("view");
  const hasNote = parameters.has("note");
  const hasPracticeRecord = parameters.has("practice_record");
  const practice = PRACTICE_FIELDS.some(field => parameters.has(field));
  if (view !== null && !["library", "practice-issues", "learning-evidence"].includes(view)) invalid();
  if (view === "practice-issues" || view === "learning-evidence") {
    if (seriesId || videoId || parameters.has("tool") || hasNote || hasPracticeRecord || practice) invalid();
    return { kind: view === "learning-evidence" ? "evidence" : "issues" };
  }
  if (view === "library") {
    if (seriesId || videoId || parameters.has("tool") || hasNote || hasPracticeRecord || practice) invalid();
    return { kind: "library" };
  }
  if (!seriesId || videoId && !seriesId) invalid();
  const toolId = parameters.get("tool") ?? (videoId ? "overview" : "series-overview");
  if (!(videoId ? VIDEO_TOOLS : SERIES_TOOLS).has(toolId)) invalid();
  if (hasNote) {
    if (!videoId || toolId !== "notes" || hasPracticeRecord || practice) invalid();
    return { kind: "content", seriesId, videoId, toolId, noteId: noteResourceId(parameters.get("note")) };
  }
  if (hasPracticeRecord) {
    if (!videoId || toolId !== "practice" || practice) invalid();
    return { kind: "content", seriesId, videoId, toolId, practiceRecordId: normalizePracticeIssueId(parameters.get("practice_record")) };
  }
  if (!practice) return { kind: "content", seriesId, videoId, toolId };
  if (!videoId || toolId !== "practice" || !PRACTICE_FIELDS.every(field => parameters.has(field)) || parameters.get("practice_mode") !== "history") invalid();
  const sourceText = parameters.get("practice_source");
  if (!/^[1-9]\d*$/.test(sourceText) || !Number.isSafeInteger(Number(sourceText))) invalid();
  const attemptText = parameters.get("practice_attempt");
  return { kind: "content", seriesId, videoId, toolId, practiceEntry: { strict: true, seriesId, videoId,
    setId: normalizePracticeIssueId(parameters.get("practice_set")), questionId: normalizePracticeIssueId(parameters.get("practice_question")),
    attemptId: attemptText === "none" ? null : normalizePracticeIssueId(attemptText), sourceVersion: Number(sourceText),
    issueId: normalizePracticeIssueId(parameters.get("practice_issue")), mode: "history" } };
}

export function writeWorkspaceLocation(address, target) {
  const url = new URL(address, globalThis.location?.href ?? "http://localhost/");
  for (const field of LOCATION_FIELDS) url.searchParams.delete(field);
  if (target.kind === "library" || target.kind === "issues" || target.kind === "evidence") {
    url.searchParams.set("view", target.kind === "issues" ? "practice-issues" : target.kind === "evidence" ? "learning-evidence" : "library");
  }
  else {
    url.searchParams.set("series", resourceId(target.seriesId));
    if (target.videoId) url.searchParams.set("video", resourceId(target.videoId));
    url.searchParams.set("tool", target.toolId);
    if (target.noteId) {
      if (!target.videoId || target.toolId !== "notes" || target.practiceEntry || target.practiceRecordId) invalid();
      url.searchParams.set("note", noteResourceId(target.noteId));
    } else if (target.practiceRecordId) {
      if (!target.videoId || target.toolId !== "practice" || target.practiceEntry) invalid();
      url.searchParams.set("practice_record", normalizePracticeIssueId(target.practiceRecordId));
    } else if (target.practiceEntry) {
      const entry = target.practiceEntry;
      if (entry.strict !== true || entry.seriesId !== target.seriesId || entry.videoId !== target.videoId || entry.mode !== "history") invalid();
      url.searchParams.set("practice_set", normalizePracticeIssueId(entry.setId));
      url.searchParams.set("practice_question", normalizePracticeIssueId(entry.questionId));
      url.searchParams.set("practice_attempt", entry.attemptId === null ? "none" : normalizePracticeIssueId(entry.attemptId));
      if (!Number.isSafeInteger(entry.sourceVersion) || entry.sourceVersion < 1) invalid();
      url.searchParams.set("practice_source", String(entry.sourceVersion));
      url.searchParams.set("practice_issue", normalizePracticeIssueId(entry.issueId));
      url.searchParams.set("practice_mode", "history");
    }
  }
  readWorkspaceLocation(url.href);
  return url;
}

export function buildShareableWorkspaceLocation(address, target) {
  return writeWorkspaceLocation(address, target).href;
}

export function workspaceLocationKey(target) {
  if (!target) return "";
  const entry = target.practiceEntry;
  return JSON.stringify([target.kind, target.seriesId ?? null, target.videoId ?? null, target.toolId ?? null,
    target.noteId ?? null, target.practiceRecordId ?? null,
    entry?.setId ?? null, entry?.questionId ?? null, entry?.attemptId ?? null, entry?.sourceVersion ?? null, entry?.issueId ?? null]);
}
