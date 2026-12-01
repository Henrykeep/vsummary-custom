import { StrictMode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "framer-motion";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspacePage } from "../../packages/workspace-ui/src/workspace/ui/WorkspacePage";
import { useWorkspaceNavigationGuard } from "../../packages/workspace-ui/src/workspace/ui/shared/useWorkspaceNavigationGuard";
import { writeWorkspaceLocation } from "../../packages/workspace-ui/src/workspace/model/workspaceLocation";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const uuid = value => `70000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const owners = {
  A: { workspace_id: "sandbox-workspace", actor_id: "browser-student" },
  B: { workspace_id: "sandbox-workspace", actor_id: "other-student" },
};
const listeners = new Set();
const recorded = [];
const held = new Map();
const nextHolds = new Set();
const brokenStorage = new Set();
const storageByName = new Map();
const apiByName = new Map();
const requestReceipts = new Map();
const state = { ownerName: "A", apiName: "A", storageName: "A", checkpoint: { dirty: false, pending: false }, cursorFailure: false };
const copy = value => structuredClone(value);
const owner = () => owners[state.ownerName];
const notify = () => listeners.forEach(listener => listener());
const publicQuestion = index => ({ id: uuid(200 + index), type: "short_answer", max_score: 10,
  learning_objective: "区分发现与数据传输，说明适用条件", prompt: `原题 ${index}：为什么发现成功不等于任意 QoS 配置都能通信？请说明成立条件与验证步骤。` });
const practiceSets = {
  "course-a/lesson-a": { id: uuid(101), scope: owners.A, source_version: 7, status: "succeeded", title: "第一课 · 理解检验",
    stale: false, questions: [publicQuestion(1)], attempts: [] },
  "course-b/lesson-b": { id: uuid(102), scope: owners.A, source_version: 3, status: "succeeded", title: "第二课 · 原练习",
    stale: true, questions: Array.from({ length: 25 }, (_, index) => publicQuestion(index + 1)),
    attempts: [{ id: uuid(301), status: "succeeded" }, { id: uuid(302), status: "running", job_id: "must-not-restore-old-job" }] },
};
const library = { workspace: { id: owners.A.workspace_id, title: "学习工作台" }, series: [
  { id: "course-a", title: "通信原理", videos: [{ id: "lesson-a", title: "第一课 · 发现与匹配", processed: true, status: "processed", durationSeconds: 120, content_version: 7 }] },
  { id: "course-b", title: "可靠性与边界", videos: [{ id: "lesson-b", title: "第二课 · 通信的成立条件", processed: true, status: "processed", durationSeconds: 180, content_version: 7 }] },
] };
const issues = Array.from({ length: 21 }, (_, index) => {
  const questionNumber = index === 0 || index === 20 ? 25 : 25 - index;
  const question = publicQuestion(questionNumber);
  const savedAt = `2026-11-22T09:00:${String(59 - index).padStart(2, "0")}.000001Z`;
  const attemptId = index === 1 ? uuid(301) : null;
  return { id: uuid(index + 1), set_id: uuid(102), question_id: question.id, attempt_id: attemptId,
    series_id: "course-b", video_id: "lesson-b", source_version: 3, target: "question", state: "pending", version: 1,
    reason: `我想核对通信成立的条件，保留第 ${index + 1} 条原始疑问。`, created_at: savedAt, updated_at: savedAt,
    resolution_authority: "self", reference_visible: false,
    snapshot: { schema_version: 1, captured_at: savedAt, reference_visible: false,
      practice: { id: uuid(102), title: practiceSets["course-b/lesson-b"].title, source_version: 3 }, question,
      source_snapshot: null, attempt: attemptId === null ? null : { id: attemptId, status: "running",
        answer: "保存时的原始作答：发现与匹配是两个阶段。", result: null, grading_version: null } },
    events: [{ id: uuid(1000 + index), version: 1, action: "report", state: "pending",
      reason: `我想核对通信成立的条件，保留第 ${index + 1} 条原始疑问。`, actor_id: owners.A.actor_id, created_at: savedAt }],
    series_title: library.series[1].title, video_title: library.series[1].videos[0].title,
    practice_title: practiceSets["course-b/lesson-b"].title, question_excerpt: question.prompt,
    question_type: "short_answer", question_number: questionNumber };
});

function summary(issue) {
  const { snapshot, events, ...item } = issue;
  return copy(item);
}

function detail(issue) {
  const { series_title, video_title, practice_title, question_excerpt, question_type, question_number, ...item } = issue;
  return copy(item);
}

function requireOwner(query) {
  if (query?.expected_workspace_id !== owner().workspace_id || query?.expected_actor_id !== owner().actor_id) {
    throw Object.assign(new Error("合成接口的账号已切换"), { status: 409, code: "practice_scope_changed" });
  }
}

function read(method, args, factory, options = {}) {
  recorded.push({ method, httpMethod: "GET", args: copy(args), signal: options.signal instanceof AbortSignal });
  let result;
  try { result = copy(factory()); } catch (failure) { return Promise.reject(failure); }
  if (!nextHolds.delete(method)) return Promise.resolve(result);
  return new Promise(resolve => held.set(method, { resolve, result }));
}

function exactSet(seriesId, videoId, setId) {
  const practice = practiceSets[`${seriesId}/${videoId}`];
  if (state.ownerName !== "A" || !practice || practice.id !== setId) throw Object.assign(new Error("这份合成原题不属于当前账号"), { status: 404 });
  return practice;
}

function memoryStorage(name) {
  if (storageByName.has(name)) return storageByName.get(name);
  const values = new Map();
  if (name === "preferences") values.set("video-include.workspace-presentation", JSON.stringify({ mode: "focus", tools: { video: "overview", series: "series-overview" } }));
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => {
    if (brokenStorage.has(name)) throw new Error("合成浏览器暂时无法可靠保存草稿");
    values.set(key, value);
  }, removeItem: key => values.delete(key), values };
  storageByName.set(name, storage);
  return storage;
}

function apiClient(name) {
  if (apiByName.has(name)) return apiByName.get(name);
  const forbidden = method => (...args) => {
    recorded.push({ method, httpMethod: "POST", args: args.map(value => typeof value === "object" ? "object" : value) });
    return Promise.reject(new Error("隔离验收禁止生成、评阅或其他真实任务"));
  };
  const api = {
    resourceUrl: path => `${location.origin}/fixture-api-${name}${path}`, dispose: () => {},
    fetchJson: (path, options = {}) => {
      if (options.method && options.method !== "GET") {
        recorded.push({ method: "fetchJson", httpMethod: options.method, path });
        return Promise.reject(new Error("隔离验收未提供学习记录写入"));
      }
      return read("fetchJson", { path }, () => {
        if (path === "/api/learning/resume") return { scope: owner(), progress: null };
        const learningResource = /^\/api\/videos\/([^/]+)\/([^/]+)\/learning-progress$/.exec(path);
        if (learningResource) {
          const series = library.series.find(item => item.id === decodeURIComponent(learningResource[1]));
          const video = series?.videos.find(item => item.id === decodeURIComponent(learningResource[2]));
          if (!video) throw Object.assign(new Error("这份合成课节不存在"), { status: 404 });
          return { scope: owner(), progress: { series_id: series.id, video_id: video.id, video_title: video.title, series_title: series.title,
            version: 0, current_source_version: video.content_version, source_version: video.content_version,
            duration_seconds: video.durationSeconds, position_seconds: 0, reading: {}, last_tool: "ai-summary", completed: false,
            last_studied_at: null, updated_at: null, stale_reading: [] } };
        }
        if (path === "/api/learning/reader-preferences") return { scope: owner(), preferences: { font_size: 16, line_height: 1.88, line_width_px: 768 }, version: 0, updated_at: null };
        throw new Error(`合成接口未定义 ${path}，不会转发到正式服务`);
      }, options);
    },
    loadPracticeIssueInbox: (query, options = {}) => read("loadPracticeIssueInbox", query, () => {
      requireOwner(query);
      if (query.cursor && state.cursorFailure) throw Object.assign(new Error("合成游标已失效，请从第一页重载"), { status: 409, code: "practice_issue_cursor_invalid" });
      const matches = state.ownerName === "A" ? issues.filter(issue => (query.state === "all" || issue.state === query.state)
        && (!query.series_id || query.series_id === issue.series_id) && (!query.target || query.target === issue.target)
        && (!query.created_from || issue.created_at >= query.created_from) && (!query.created_to || issue.created_at < query.created_to)) : [];
      const offset = query.cursor ? 20 : 0;
      const selected = matches.slice(offset, offset + query.limit);
      const hasMore = matches.length > offset + query.limit;
      return { scope: owner(), items: selected.map(summary), limit: query.limit, has_more: hasMore,
        next_cursor: hasMore ? `sandbox-cursor-${query.state}-${query.series_id ?? "all"}-20` : null };
    }, options),
    loadVideoPractice: (seriesId, videoId, query, options = {}) => read("loadVideoPractice", { seriesId, videoId, query }, () => {
      requireOwner(query);
      const practice = state.ownerName === "A" ? practiceSets[`${seriesId}/${videoId}`] : null;
      const metadata = practice ? (({ questions, ...item }) => item)(practice) : null;
      return { scope: owner(), sets: metadata ? [metadata] : [], active_job_id: null,
        supported_question_types: ["short_answer", "single_choice", "multiple_choice"], supports_request_lookup: true };
    }, options),
    loadPracticeSet: (seriesId, videoId, setId, options = {}) => read("loadPracticeSet", { seriesId, videoId, setId }, () => exactSet(seriesId, videoId, setId), options),
    loadPracticeAttempt: (seriesId, videoId, setId, attemptId, options = {}) => read("loadPracticeAttempt", { seriesId, videoId, setId, attemptId }, () => {
      exactSet(seriesId, videoId, setId);
      return { scope: owner(), id: attemptId, attempt_id: attemptId, set_id: setId, status: "succeeded", score: 10, max_score: 10,
        answers: [{ question_id: publicQuestion(24).id, answer: "LATER_ANSWER_MUST_NOT_REPLACE_SNAPSHOT", score: 10, max_score: 10,
          feedback: "LATER_GRADING_MUST_NOT_SHOW", reference_answer: "LATER_REFERENCE_MUST_NOT_SHOW" }] };
    }, options),
    loadPracticeIssues: (seriesId, videoId, setId, query, options = {}) => read("loadPracticeIssues", { seriesId, videoId, setId, query }, () => {
      requireOwner(query);
      exactSet(seriesId, videoId, setId);
      const selected = issues.filter(issue => issue.question_id === query.question_id && issue.attempt_id === query.attempt_id);
      return { scope: owner(), items: selected.map(detail), total: selected.length, offset: 0, limit: 20, has_more: false };
    }, options),
    loadPracticeIssue: (seriesId, videoId, setId, issueId, query, options = {}) => read("loadPracticeIssue", { seriesId, videoId, setId, issueId, query }, () => {
      requireOwner(query);
      exactSet(seriesId, videoId, setId);
      const issue = issues.find(item => item.id === issueId);
      if (!issue || issue.question_id !== query.question_id || issue.attempt_id !== query.attempt_id || issue.source_version !== query.source_version) {
        throw Object.assign(new Error("合成记录与原题关联不一致"), { status: 404 });
      }
      return { scope: owner(), issue: detail(issue) };
    }, options),
    appendPracticeIssueEvent: (seriesId, videoId, setId, issueId, payload) => {
      recorded.push({ method: "appendPracticeIssueEvent", httpMethod: "POST", args: { seriesId, videoId, setId, issueId, payload: copy(payload) } });
      requireOwner(payload);
      exactSet(seriesId, videoId, setId);
      const issue = issues.find(item => item.id === issueId);
      if (!issue || issue.version !== payload.expected_version) return Promise.reject(Object.assign(new Error("合成核对记录已变化"), { status: 409 }));
      issue.version += 1;
      issue.state = payload.action === "confirm" ? "confirmed" : payload.action === "dismiss" ? "dismissed" : payload.action === "reopen" ? "pending" : issue.state;
      issue.updated_at = `2026-11-22T09:01:${String(issue.version).padStart(2, "0")}.000001Z`;
      issue.events.push({ id: uuid(2000 + issue.version), version: issue.version, action: payload.action, state: issue.state,
        reason: payload.reason, actor_id: owner().actor_id, created_at: issue.updated_at });
      const result = { scope: copy(owner()), issue: detail(issue), receipt: { request_id: payload.request_id, operation: payload.action, version: issue.version } };
      requestReceipts.set(payload.request_id, copy(result));
      if (!nextHolds.delete("appendPracticeIssueEvent")) return Promise.resolve(result);
      return new Promise(resolve => held.set("appendPracticeIssueEvent", { resolve, result }));
    },
    lookupPracticeIssueRequest: (seriesId, videoId, setId, requestId, query, options = {}) => read("lookupPracticeIssueRequest", { seriesId, videoId, setId, requestId, query }, () => {
      requireOwner(query);
      const result = requestReceipts.get(requestId);
      if (!result) throw Object.assign(new Error("合成原提交尚不存在"), { status: 404 });
      return result;
    }, options),
    loadJob: (...args) => read("loadJob", { args }, () => ({ status: "running" })),
    subscribeDurableJobProgress: forbidden("subscribeDurableJobProgress"),
    generateVideoPractice: forbidden("generateVideoPractice"), submitPracticeAttempt: forbidden("submitPracticeAttempt"),
    generatePracticeVariants: forbidden("generatePracticeVariants"), deletePracticeSet: forbidden("deletePracticeSet"),
    cancelDurableJob: forbidden("cancelDurableJob"), createPracticeIssue: forbidden("createPracticeIssue"),
  };
  apiByName.set(name, api);
  return api;
}

function useFixtureVersion() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const changed = () => setVersion(value => value + 1);
    listeners.add(changed);
    return () => listeners.delete(changed);
  }, []);
  return version;
}

function FixturePortalCheckpoint() {
  const version = useFixtureVersion();
  const marker = useWorkspaceNavigationGuard(state.checkpoint.dirty, { pending: state.checkpoint.pending });
  return createPortal(<span hidden {...marker} data-fixture-checkpoint data-fixture-version={version} />, document.body);
}

function FixtureApplication() {
  useFixtureVersion();
  const api = apiClient(state.apiName);
  const storage = memoryStorage(state.storageName);
  const host = useMemo(() => ({ api, storage, features: { mediaPreview: false } }), [api, storage]);
  const [selection, setSelection] = useState(() => new URLSearchParams(location.search).get("start_home") === "1"
    ? { seriesId: null, videoId: null } : { seriesId: "course-a", videoId: "lesson-a" });
  const page = useMemo(() => {
    const activeSeries = library.series.find(series => series.id === selection.seriesId) ?? null;
    const selectedVideo = activeSeries?.videos.find(video => video.id === selection.videoId) ?? null;
    const selectVideo = (seriesId, videoId) => { recorded.push({ method: "selectVideo", httpMethod: "UI", args: { seriesId, videoId } }); setSelection({ seriesId, videoId }); };
    return {
      shell: { state: { preferenceStorage: memoryStorage("preferences"), error: "" }, ui: {}, library, activeSeries, selectedVideo,
        selectedContextType: selectedVideo ? "video" : activeSeries ? "series" : "library", tools: {}, notes: [], knowledgeCards: null,
        player: { seekToTime: () => {} }, summary: { title: selectedVideo?.title ?? "课程", one_sentence_summary: "先发现参与者，再核对端点条件。",
          core_problem: "发现成功为什么不等于通信一定成功？", key_takeaways: ["发现与传输是两个阶段", "主题、类型与 QoS 需要匹配"],
          chapters: [{ id: "conditions", title: "理解成立条件", summary: "用观察证据验证，而不是只凭节点出现判断。", key_points: [],
            start_seconds: 0, end_seconds: 120, transcript_segments: [{ start_seconds: 0, end_seconds: 20, text: "发现只是第一步，端点需要匹配主题、消息类型与服务质量。" }] }] } },
      generation: {}, chat: { messages: [], sessions: [], draft: "", closeDrawer: () => {}, openDrawer: () => {} },
      actions: { selectVideo, selectSeries: seriesId => setSelection({ seriesId, videoId: null }),
        enterLibraryHome: () => setSelection({ seriesId: null, videoId: null }), refreshLibrary: () => Promise.resolve(library),
        focusNode: () => {}, openSettingsPanel: () => {}, toggleChatDrawer: () => {}, retryVideoContent: () => {} },
    };
  }, [selection]);
  return <MotionConfig reducedMotion="user"><WorkspaceProvider host={host}>
    <WorkspacePage page={page} brand={<span style={{ fontFamily: "var(--font-editorial)", fontSize: 25 }}>cookie</span>}
      toolbarTrailing={<FixturePortalCheckpoint />} />
    <span style={{ position: "fixed", bottom: 8, right: 12, zIndex: 200, fontSize: 10, opacity: 0.6, pointerEvents: "none" }}>隔离验收 · 合成资料 · 未连接正式数据</span>
  </WorkspaceProvider></MotionConfig>;
}

window.__cookieInboxFixture = {
  state, recorded, library, ids: { set: uuid(102), question: publicQuestion(25).id, issue: uuid(1), attempt: uuid(301) },
  holdNext: method => nextHolds.add(method), held: method => held.has(method),
  release: method => { const pending = held.get(method); if (!pending) return false; held.delete(method); pending.resolve(copy(pending.result)); return true; },
  breakStorage: () => brokenStorage.add(state.storageName), restoreStorage: () => brokenStorage.clear(),
  checkpoint: checkpoint => { state.checkpoint = { ...checkpoint }; notify(); },
  switchOwner: name => { state.ownerName = name; state.apiName = name; notify(); window.dispatchEvent(new Event("online")); },
  switchApi: name => { state.apiName = name; notify(); },
  switchStorage: name => { state.storageName = name; notify(); },
  failCursor: value => { state.cursorFailure = value; },
  locationFor: index => {
    const issue = issues[index - 1];
    return writeWorkspaceLocation(location.href, { kind: "content", seriesId: issue.series_id, videoId: issue.video_id, toolId: "practice",
      practiceEntry: { strict: true, scope: owners.A, seriesId: issue.series_id, videoId: issue.video_id, setId: issue.set_id,
        questionId: issue.question_id, attemptId: issue.attempt_id, sourceVersion: issue.source_version, issueId: issue.id, mode: "history" } }).href;
  },
  storageEntries: () => [...storageByName].map(([name, storage]) => ({ name, entries: [...storage.values] })),
};

const root = createRoot(document.getElementById("root"));
root.render(new URLSearchParams(location.search).get("strict_mode") === "1" ? <StrictMode><FixtureApplication /></StrictMode> : <FixtureApplication />);
