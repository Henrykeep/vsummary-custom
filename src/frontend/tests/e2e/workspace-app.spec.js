import { test, expect } from "@playwright/test";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const SERIES_ID = "integration-series";
const VIDEO_TITLE = "第一课：分布式发现";
const NEXT_VIDEO_TITLE = "第二课：发布订阅";
const SOURCE_TEXT = "DDS 让节点在没有中心服务器的情况下发现彼此。";
const COUNTER_SOURCE_TEXT = "本课程使用均值计算，不使用中位数。";
const CREATED_AT = "2026-11-20T01:00:00Z";
const ROADMAP_HEADINGS = ["发现参与者", "协商发布订阅", "验证数据链路", "理解适用边界"];
const ROADMAP_QUOTE = "发现成功只是第一步，还需要核对主题名称、消息类型和服务质量是否兼容。";
const ROADMAP_CONTENT = ROADMAP_HEADINGS.map((heading, index) => `## ${heading}\n\n${index === 0 ? ROADMAP_QUOTE : "每一步都应保留观察结果，避免把发现成功误认为通信一定成功。"}\n\n${"根据实际网络环境记录可靠性、延迟和丢包条件，再逐项验证通信机制。".repeat(15)}`).join("\n\n");
const SAVED_SOURCE_QUOTE = "异步发现的适用条件与边界，需要对照原文逐项核验。";
const MANUAL_NOTE_CONTENT = "## 下次练习\n\n记录发现成功但没有收到数据时的现象，再核对服务质量配置。";
const UI_STYLE_PRESETS = {
  claude: { accent: "194 94 60", canvas: "249 247 242", radius: "16px" },
  ios: { accent: "0 122 255", canvas: "242 242 247", radius: "20px" },
  openai: { accent: "13 138 106", canvas: "249 249 249", radius: "16px" },
  studio: { accent: "79 91 213", canvas: "246 247 251", radius: "12px" },
};
const isolatedPages = new WeakMap();

function contentDigest(value) {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}
const TOOL_NOTE_TITLE = "分布式发现 · 课堂笔记";
const TOOL_NOTE_CONTENT = "## 核心机制\n\n**发现协议**让节点识别彼此，不需要中心服务器。\n\n- 先交换参与者信息\n- 再协商发布者和订阅者的匹配关系\n\n[[IMG:12.0]]\n\n图示：节点通过发现消息建立通信关系。\n\n### 自我检查\n\n解释为什么发现与数据传输是两个不同的过程。\n\n```text\nparticipant → discovery → matching\n```";
const TOOL_CHAT_PROMPT = `请分两步解释：\n第一步，节点如何发现彼此？\n第二步，如何验证发布订阅是否匹配？\n参考链接：https://example.invalid/learning/${"DistributedParticipantDiscovery".repeat(8)}`;
const IMPORT_TRIGGER_NAME = "添加系列：贴链接、选本地文件或导入课程";
const IMPORT_PATHS = [
  `D:\\courses\\分布式通信与发布订阅完整课程\\01-${"DistributedParticipantDiscoveryAndQualityOfService".repeat(3)}.mp4`,
  "D:\\courses\\分布式通信与发布订阅完整课程\\02-验证参与者和消息类型.mp4",
  "D:\\courses\\分布式通信与发布订阅完整课程\\03-记录验证条件.mp4",
];
const TOOL_CARDS = [
  { id: "discovery", kind: "核心原理", title: "分布式发现与发布订阅匹配机制", summary: "ROS 2 使用 DDS 发现机制，让节点在没有中心服务器的情况下识别彼此。", details: "首先交换参与者信息，再核对主题名称、类型与服务质量设置。发现成功并不意味着任意两个节点都能够传输数据；还需要确认发布端与订阅端的条件兼容。", tags: ["分布式发现", "发布订阅", "DDS"], keywords: ["参与者", "匹配"] },
  { id: "compatibility", kind: "容易混淆", title: `QualityOfServiceCompatibility${"AndDiscovery".repeat(5)}`, summary: "区分发现阶段与实际的数据通信阶段。", details: "检查主题、消息类型以及服务质量策略是否匹配，再使用命令行观察参与者和通信情况。保留每一步的观察结果，避免只凭节点已经出现就判断数据链路正常。", tags: ["QoS", "验证步骤"], keywords: ["服务质量"] },
  { id: "check", kind: "验证方法", title: "把原理转化为可复现的验证步骤", summary: "先观察节点列表，再检查主题与订阅关系。", details: "遇到无法接收消息时，从发现、主题与消息类型、服务质量兼容性三个方面逐步排查。只改变一个条件并记录现象，才能把原因与结果对应起来。", tags: ["学习检验", "排查方法"], keywords: [] },
];

function toolMindmap() {
  return { id: "root", title: "DDS 分布式通信", summary: "从发现到数据传输", children: [
    { id: "discovery", title: "发现参与者", summary: "交换身份与主题信息", children: [] },
    { id: "matching", title: "匹配发布与订阅", summary: "核对消息类型与 QoS", children: [] },
    { id: "verification", title: "验证数据链路", summary: "观察通信并记录条件", children: [] },
  ] };
}

function citation(videoId = "video-1", id = "source-1") {
  return {
    id, label: "原字幕 12.0 秒", source_type: "transcript", search_scope: "video",
    slots: [{ slot: 1, target_type: "video", series_id: SERIES_ID, video_id: videoId,
      video_title: VIDEO_TITLE, start_seconds: 12, end_seconds: 20, text: SOURCE_TEXT }],
  };
}

function summary(videoId) {
  return {
    title: videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE,
    one_sentence_summary: "通过原文理解课程。", core_problem: "节点如何通信？", key_takeaways: [],
    chapters: [{ id: "chapter-1", title: "原文依据", summary: "分布式通信机制。", key_points: [],
      start_seconds: 0, end_seconds: 60, transcript_segments: [
        { start_seconds: 12, end_seconds: 20, text: SOURCE_TEXT },
      ] }],
  };
}

async function mockWorkspace(page, { focusMode = false, withOverview = false, populatedTools = false, mindmapReadFailure = false, ragDownloading = false, asrRecovery = false, practiceRecovery = false, mixedPractice = false, emptyPractice = false, legacyPracticeBackend = false, practiceSubmissionFailure = null, practiceLookupStatus = null, practiceJobStatus = null, practiceStorageUnavailable = false, practiceCancellation = false, activeTasks = false, summaryGeneration = false, summaryInitiallyMissing = false, summaryToolsFailure = false, summaryReadFailure = false, summarySubmissionFailure = null, summaryJobStatus = null, summaryStorageUnavailable = false, rubricFeedback = false, groundingFeedback = false, roadmapReading = false, citationPreview = false } = {}) {
  const unexpected = [];
  const paidRequests = [];
  const pageErrors = [];
  const activeRoutes = new Set();
  const models = { ready: !ragDownloading };
  const asr = { status: "idle", downloadRequests: 0, cancelRequests: 0, streamRequests: 0, pollsAfterStream: 0, settingsWrites: 0 };
  const practice = { submissions: [], generations: [], failResult: practiceRecovery, resultReads: 0, lookupReads: 0, jobReads: 0, logicalRequests: new Map(), submissionFailure: practiceSubmissionFailure, lookupStatus: practiceLookupStatus, jobStatus: practiceJobStatus };
  const cancellation = { state: "running", posts: 0, response: "normal", jobOffline: false, holdCheck: false, checkPending: false, checks: [], releaseCheck: null, releasePost: null };
  const tasks = { listed: true, state: "running", getStatus: 200, requests: [], jobReads: 0, entries: Array.from({ length: 55 }, (_, index) => ({ job_id: `library-job-${index}`, status: "running", resource: { type: "video", id: index === 54 ? "video-2" : "video-1" } })) };
  const aiSummary = { requests: [], logicalJobs: new Set(), jobReads: 0, completed: false, failResult: summaryReadFailure, failTools: summaryToolsFailure, resultReads: 0, failedToolsReads: 0, jobStatus: summaryJobStatus, submissionFailure: summarySubmissionFailure };
  const owner = { workspace_id: "test", actor_id: "browser-student" };
  const reader = { preferences: { font_size: 16, line_height: 1.88, line_width_px: 768 }, version: 0,
    mutations: new Map(), reads: 0, updates: [], failNextUpdate: false };
  const readerEnvelope = () => ({ scope: { ...owner }, preferences: { ...reader.preferences }, version: reader.version, updated_at: reader.version ? CREATED_AT : null });
  const reviews = { items: [], reads: [], updates: [], adds: [], removes: [], failNextUpdate: false };
  const reviewReceipt = (item) => ({ scope: { ...owner }, id: item.id, set_id: item.set_id, question_id: item.question_id,
    due_at: item.due_at, version: item.version });
  const studyPacks = { requests: [], replies: [], nextGate: null };
  const learning = { records: new Map(), mutations: new Map(), updates: [], gets: [], resumeReads: 0, failNextUpdate: false };
  const reading = { marks: new Map(), deleted: new Set(), mutations: new Map(), creates: [], deletes: [], lists: [], sources: [], sourceVersions: new Map([["transcript", 7], ["structured_summary", 9], ["ai_summary", 42], ["manual_note", 1]]) };
  const search = { reads: [], previews: [], result: { id: "structured_summary:summary-1", source_kind: "structured_summary", title: "保存的长篇整理原稿", series_id: SERIES_ID, series_title: "ROS 2 集成课程", video_id: "video-1", video_title: VIDEO_TITLE, excerpt: SAVED_SOURCE_QUOTE, anchor: null, start_ms: null, end_ms: null, note_id: null, source_version: 9, reference: { field: "markdown", ordinal: null, segment_id: null, part_id: null, match_offset: 4200, excerpt_offset: 4200 } } };
  const emptyProgress = (videoId) => ({ series_id: SERIES_ID, video_id: videoId, series_title: "ROS 2 集成课程", video_title: videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE, version: 0, current_source_version: 42, source_version: 42, duration_seconds: 60, position_seconds: 0, reading: {}, last_tool: "ai-summary", completed: false, last_studied_at: null, updated_at: null, stale_reading: [] });
  const learningEnvelope = (videoId) => ({ scope: owner, progress: structuredClone(learning.records.get(videoId) ?? emptyProgress(videoId)) });
  const aiSummaryPayload = (videoId) => ({ series_id: SERIES_ID, video_id: videoId, title: roadmapReading ? "分布式发现学习稿" : "课程概括", content: aiSummary.completed ? "课程讲义结果保留了原理、条件与步骤。" : roadmapReading ? ROADMAP_CONTENT : "课程解释了分布式发现[1]。", citations: [citation(videoId, "1")], created_at: CREATED_AT, updated_at: CREATED_AT });
  const summaryPayload = (videoId) => {
    const content = summary(videoId);
    if (groundingFeedback) content.chapters[0].transcript_segments = [
      { start_seconds: 0, end_seconds: 10, text: SOURCE_TEXT },
      { start_seconds: 40, end_seconds: 50, text: COUNTER_SOURCE_TEXT },
    ];
    return content;
  };
  const readingSource = (videoId, sourceKind, noteId = null) => {
    let title;
    let signature;
    if (sourceKind === "ai_summary") {
      const content = aiSummaryPayload(videoId);
      title = content.title;
      signature = [title, content.content].join("\x1f");
    } else if (sourceKind === "manual_note") {
      if (!populatedTools || noteId !== "note-2") return null;
      title = "需要补充验证的条件";
      signature = [title, MANUAL_NOTE_CONTENT].join("\x1f");
    } else if (sourceKind === "transcript") {
      title = videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE;
      signature = summaryPayload(videoId).chapters.flatMap((chapter) => chapter.transcript_segments.flatMap((segment) => [String(Math.round(segment.start_seconds * 1000)), String(Math.round(segment.end_seconds * 1000)), segment.text])).join("\x1f");
    } else if (sourceKind === "structured_summary") {
      const content = summaryPayload(videoId);
      title = content.title;
      signature = [title, content.one_sentence_summary, content.core_problem, ...content.key_takeaways, ...content.chapters.flatMap((chapter) => [chapter.id, chapter.title, chapter.summary, ...chapter.key_points])].join("\x1f");
    } else return null;
    return { series_id: SERIES_ID, video_id: videoId, source_kind: sourceKind, note_id: noteId, source_version: reading.sourceVersions.get(sourceKind), content_version: contentDigest(signature), title };
  };
  const currentMark = (mark) => {
    const source = readingSource(mark.video_id, mark.reference.source_kind, mark.reference.note_id);
    return { ...structuredClone(mark), source_status: !source ? "missing" : source.source_version !== mark.reference.source_version || source.content_version !== mark.reference.content_version ? "changed" : "current" };
  };
  const matchingMarks = (filters, ignore = null) => [...reading.marks.values()].filter((mark) => (mark.actor_id ?? "browser-student") === owner.actor_id && !reading.deleted.has(mark.id)
    && (!filters.series_id || ignore === "series_id" || mark.series_id === filters.series_id)
    && (!filters.video_id || mark.video_id === filters.video_id) && (!filters.kind || mark.kind === filters.kind)
    && (!filters.source_kind || ignore === "source_kind" || mark.reference.source_kind === filters.source_kind)
    && (!filters.q || [mark.title, mark.quote].some((value) => value.toLowerCase().includes(filters.q.toLowerCase()))));
  const studyPackEnvelope = (filters, total, scope, index) => {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const directory = `D:\\event\\vsummary\\data\\exports\\study-packs\\study-pack-20261122-020000-${id.replaceAll("-", "")}`;
    const file = (name) => ({ name, path: `${directory}\\${name}`, bytes: 100, sha256: "b".repeat(64) });
    return { scope, export: { id, format_version: 1, created_at: "2026-11-22T02:00:00Z", total, complete: true, filters,
      directory, files: { markdown: file("study-pack.md"), json: file("study-pack.json"), manifest: file("manifest.json") } } };
  };
  const contentTools = { mindmapFailure: mindmapReadFailure, mindmapReads: 0, seriesMindmapReads: 0, recoveries: [] };
  const chatDirectory = { reads: [], imports: [], sessionsByScope: new Map() };
  const chatScope = (context) => context.scope_type === "series"
    ? `series|${context.series_id}` : `video|${context.series_id}|${context.video_id}`;
  const directoryForScope = (scopeKey) => {
    if (!chatDirectory.sessionsByScope.has(scopeKey)) {
      const sessions = populatedTools && scopeKey === `video|${SERIES_ID}|video-1`
        ? Array.from({ length: 18 }, (_, index) => ({ session_id: `discussion-${index}`, title: `讨论 ${String(index + 1).padStart(2, "0")} · ${index === 17 ? "分布式发现与服务质量兼容性验证：如何逐步建立完整的理解" : "分布式发现"}`, created_at: new Date(Date.parse(CREATED_AT) - index * 1000).toISOString(), updated_at: new Date(Date.parse(CREATED_AT) - index * 1000).toISOString(), message_count: 2 }))
        : [{ session_id: scopeKey, title: "当前对话", created_at: CREATED_AT, updated_at: CREATED_AT, message_count: 1 }];
      chatDirectory.sessionsByScope.set(scopeKey, sessions);
    }
    return { scope_key: scopeKey, sessions: chatDirectory.sessionsByScope.get(scopeKey) };
  };
  const video = (id, title) => ({ id, title, source_name: `${id}.mp4`, status: "processed", processed: true, has_transcript: true, content_version: 42 });
  const library = { workspace: { id: "test", title: "集成验收工作台" }, series: [
    { id: SERIES_ID, title: "ROS 2 集成课程", videos: [video("video-1", VIDEO_TITLE), video("video-2", NEXT_VIDEO_TITLE)] },
  ] };
  const question = { id: "question-1", type: "short_answer", prompt: "DDS 如何发现节点？", learning_objective: "解释分布式发现", max_score: 10 };
  const attempt = {
    id: "attempt-1", attempt_id: "attempt-1", set_id: "set-1", status: "succeeded", score: 8, max_score: 10, needs_review: false,
    answers: [{ question_id: question.id, answer: "通过分布式发现。", score: 8, max_score: 10, needs_review: false,
      feedback: "方向正确，原文说明了发现机制[1]。", correct_points: ["没有中心节点"], missing_points: ["发现过程"],
      reference_answer: "节点通过 DDS 完成分布式发现[1]。", citations: [citation()] }],
  };
  const set = { id: "set-1", title: "第一课理解检验", status: "ready", difficulty: "intermediate", source_version: "v1", questions: [question],
    attempts: [{ id: attempt.id, created_at: CREATED_AT, status: "succeeded", score: 8, max_score: 10 }] };
  if (mixedPractice) {
    const options = [{ id: "A", text: "只通过中心 Master 通信" }, { id: "B", text: "使用 DDS 分布式发现" }, { id: "C", text: "节点能同时发布和订阅" }];
    set.questions = [
      { id: "question-1", type: "single_choice", prompt: "ROS 2 如何发现节点？", options, max_score: 10 },
      { id: "question-2", type: "short_answer", prompt: "请解释分布式发现的意义。", max_score: 10 },
      { id: "question-3", type: "multiple_choice", prompt: "哪些描述符合课程内容？", options, max_score: 10 },
    ];
    set.attempts = [];
  }
  if (rubricFeedback || groundingFeedback) attempt.answers[0].rubric_scores = [
    { rubric_id: "r1", description: "解释分布式发现", earned_points: 8, max_points: 10, needs_review: false,
      evidence_quote: "分布式发现", feedback: "已经说出发现机制，但还可以解释节点如何协商。", citation_ids: ["source-1"], acceptable_equivalents: ["节点通过发现协议互相识别"] },
  ];
  if (groundingFeedback) {
    question.prompt = "课程使用哪种统计量计算结果？";
    question.learning_objective = "对照原文辨别均值与中位数";
    attempt.score = null;
    attempt.needs_review = true;
    const answer = attempt.answers[0];
    answer.score = null;
    answer.needs_review = true;
    answer.answer = "课程使用均值计算结果。";
    answer.reference_answer = "使用中位数计算结果。";
    answer.feedback = "评分条件与课程原文冲突，当前不作确定评分。";
    answer.citations[0].slots[0].start_seconds = 0;
    answer.citations[0].slots[0].end_seconds = 10;
    answer.rubric_scores[0].earned_points = null;
    answer.rubric_scores[0].description = "说明应使用中位数";
    answer.rubric_scores[0].evidence_quote = "课程使用均值计算结果";
    answer.rubric_scores[0].feedback = "原题评分条件有误，不能据此判断这次作答。";
    answer.rubric_scores[0].acceptable_equivalents = ["使用中位数计算结果"];
    answer.rubric_scores[0].grounding = { assessment: "contradicted", reason: "原评分条件要求中位数，但课程明确使用均值；不能据此扣分。", given_assumptions: [], sources: [{ segment_id: "counter-source", quote: COUNTER_SOURCE_TEXT }], citations: [
      { id: "1", label: "复核原文 40 秒", source_type: "transcript", search_scope: "video", slots: [{ slot: 1, target_type: "video", series_id: SERIES_ID, video_id: "video-1", video_title: VIDEO_TITLE, start_seconds: 40, end_seconds: 50, text: COUNTER_SOURCE_TEXT }] },
    ] };
  }

  page.on("pageerror", (error) => { pageErrors.push(error.message); console.error(error.message); });
  await page.addInitScript(({ withOverview, focusMode }) => {
    if (!focusMode) localStorage.setItem("vsummary:local-installation:video-include.workspace-presentation", JSON.stringify({ mode: "split" }));
    for (const scope of ["series", "video"]) {
      localStorage.setItem(`vsummary:local-installation:video-include.workspace-layout:${scope}`, JSON.stringify({
        version: 2, sidebarWidth: 300,
        studioLayout: withOverview && scope === "video"
          ? { type: "split", direction: "row", children: ["studio::integration", "overview::integration"] }
          : "studio::integration",
        panelTools: {}, chatDrawerWidth: 480,
      }));
    }
  }, { withOverview, focusMode });
  if (populatedTools) await page.addInitScript(({ seriesId, createdAt }) => {
    const scope = `video|${seriesId}|video-1`;
    const sessions = Array.from({ length: 18 }, (_, index) => ({ id: `discussion-${index}`, title: `讨论 ${String(index + 1).padStart(2, "0")} · ${index === 17 ? "分布式发现与服务质量兼容性验证：如何逐步建立完整的理解" : "分布式发现"}`, createdAt: createdAt - index * 1000, updatedAt: createdAt - index * 1000 }));
    localStorage.setItem("vsummary:local-installation:video-include.chat-sessions", JSON.stringify({ activeSessionIdsByScope: { [scope]: sessions[0].id }, sessionListsByScope: { [scope]: sessions } }));
  }, { seriesId: SERIES_ID, createdAt: Date.parse(CREATED_AT) });
  if (summaryStorageUnavailable) await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith("vsummary.ai-summary.pending")) throw new DOMException("Storage unavailable", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  if (practiceStorageUnavailable) await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.includes("vsummary.practice.pending:")) throw new DOMException("Storage unavailable", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const fulfillCitationPreview = async (route) => {
    const media = await readFile(path.resolve("tests/e2e/fixtures/citation-preview.mp4"));
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    if (!range) {
      return route.fulfill({ contentType: "video/mp4", headers: { "Accept-Ranges": "bytes", "Content-Length": String(media.length) }, body: media });
    }
    const start = Number(range[1]);
    const end = Math.min(Number(range[2] || media.length - 1), media.length - 1);
    if (start > end || start >= media.length) return route.fulfill({ status: 416, headers: { "Content-Range": `bytes */${media.length}` } });
    return route.fulfill({
      status: 206,
      contentType: "video/mp4",
      headers: { "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${media.length}` },
      body: media.subarray(start, end + 1),
    });
  };
  const mockRoute = async (route) => {
    const request = route.request();
    const address = new URL(request.url());
    if (address.origin !== "http://127.0.0.1:4174") {
      unexpected.push(request.url());
      return route.abort();
    }
    if (citationPreview && address.pathname === "/__citation-preview.mp4" && request.method() === "GET") return fulfillCitationPreview(route);
    if (address.pathname === "/__isolated-workspace-teardown.html") return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><head><title>Isolated workspace closed</title></head><body></body></html>" });
    if (address.protocol !== "http:" && address.protocol !== "https:") return route.continue();
    if (!address.pathname.startsWith("/api/")) {
      if (process.env.WORKSPACE_BROWSER_BUILD) {
        const root = path.resolve(process.env.WORKSPACE_BROWSER_BUILD);
        const file = path.resolve(root, address.pathname === "/" ? "index.html" : `.${decodeURIComponent(address.pathname)}`);
        if (!file.startsWith(`${root}${path.sep}`)) return route.abort();
        return route.fulfill({ path: file });
      }
      return route.continue();
    }
    const pathname = address.pathname;
    const method = request.method();
    const body = ["POST", "PUT", "PATCH"].includes(method) ? request.postDataJSON() : null;
    const respond = (payload, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(payload) });
    if (pathname === "/api/health") return respond({ status: "ok" });
    if (pathname === "/api/videos") return respond(library);
    if (pathname === "/api/learning/resume" && method === "GET") {
      learning.resumeReads += 1;
      const candidates = [...learning.records.values()].filter((progress) => progress.last_studied_at && !progress.completed).sort((first, second) => Date.parse(second.last_studied_at) - Date.parse(first.last_studied_at));
      return respond({ scope: owner, progress: structuredClone(candidates[0] ?? null) });
    }
    if (pathname === "/api/learning/reader-preferences" && method === "GET") { reader.reads += 1; return respond(readerEnvelope()); }
    if (pathname === "/api/learning/reader-preferences" && method === "PUT") {
      reader.updates.push(body);
      if (body.expected_workspace_id !== owner.workspace_id || body.expected_actor_id !== owner.actor_id) {
        return respond({ detail: { code: "reader_preferences_scope_changed", message: "账号已变化" } }, 403);
      }
      const previous = reader.mutations.get(body.mutation_id);
      if (previous) return previous === JSON.stringify(body) ? respond({ ...readerEnvelope(), replayed: true })
        : respond({ detail: { code: "reader_preferences_mutation_reused", message: "保存请求标识已用于另一份设置", current: readerEnvelope() } }, 409);
      if (body.expected_version !== reader.version) return respond({ detail: { code: "reader_preferences_conflict", message: "另一窗口已修改阅读设置", current: readerEnvelope() } }, 409);
      reader.preferences = { ...body.preferences };
      reader.version += 1;
      reader.mutations.set(body.mutation_id, JSON.stringify(body));
      if (reader.failNextUpdate) { reader.failNextUpdate = false; return respond({ detail: "保存响应暂时丢失" }, 502); }
      return respond({ ...readerEnvelope(), replayed: false });
    }
    if (pathname === "/api/reviews" && method === "GET") {
      const filters = Object.fromEntries(address.searchParams);
      reviews.reads.push(filters);
      const offset = Number(filters.offset ?? 0);
      const limit = Number(filters.limit ?? 20);
      const items = reviews.items.filter((item) => (filters.view !== "weak" ? item.queued : item.assessment_status === "weak")
        && (!filters.series_id || item.series_id === filters.series_id)
        && (filters.due !== "due" || item.assessment_status === "weak" && Date.parse(item.due_at) <= Date.now())
        && (filters.due !== "upcoming" || item.assessment_status === "weak" && Date.parse(item.due_at) > Date.now()));
      const courses = [...new Map(reviews.items.map((item) => [item.series_id, { id: item.series_id, title: item.series_title }])).values()];
      return respond({ scope: { ...owner }, items: structuredClone(items.slice(offset, offset + limit)), courses,
        total: items.length, has_more: offset + limit < items.length, offset, limit });
    }
    if (pathname === "/api/reviews" && method === "POST") {
      reviews.adds.push(body);
      if (body.expected_workspace_id !== owner.workspace_id || body.expected_actor_id !== owner.actor_id) return respond({ detail: { code: "review_scope_changed", message: "账号已变化" } }, 403);
      const item = reviews.items.find((entry) => entry.set_id === body.set_id && entry.question_id === body.question_id);
      if (!item) return respond({ detail: "未找到练习" }, 404);
      item.queued = true; item.version = item.version ?? 1; item.due_at = item.due_at ?? new Date().toISOString();
      return respond(reviewReceipt(item), 201);
    }
    if (/^\/api\/reviews\/[^/]+$/.test(pathname) && ["PATCH", "DELETE"].includes(method)) {
      const expected = method === "PATCH" ? body : Object.fromEntries(address.searchParams);
      if (expected.expected_workspace_id !== owner.workspace_id || expected.expected_actor_id !== owner.actor_id) return respond({ detail: { code: "review_scope_changed", message: "账号已变化" } }, 403);
      const reviewId = decodeURIComponent(pathname.split("/").at(-1));
      const item = reviews.items.find((entry) => entry.id === reviewId && entry.queued);
      if (!item) return respond({ detail: "安排已移出" }, 404);
      if (Number(expected.expected_version) !== item.version) return respond({ detail: { code: "review_version_conflict", message: "另一窗口已修改安排", current: reviewReceipt(item) } }, 409);
      if (method === "DELETE") {
        reviews.removes.push({ id: reviewId, ...expected }); item.queued = false;
        return respond({ scope: { ...owner }, id: reviewId, removed: true, version: item.version });
      }
      reviews.updates.push({ id: reviewId, ...body }); item.due_at = body.due_at; item.version += 1;
      if (reviews.failNextUpdate) { reviews.failNextUpdate = false; return respond({ detail: "改期响应暂时丢失" }, 502); }
      return respond(reviewReceipt(item));
    }
    if (pathname === "/api/learning/reading-marks" && method === "GET") {
      const query = Object.fromEntries(address.searchParams);
      reading.lists.push(query);
      const pageNumber = Number(query.page ?? 1);
      const pageSize = Number(query.page_size ?? 20);
      const items = matchingMarks(query).map(currentMark);
      const offset = (pageNumber - 1) * pageSize;
      const courses = new Map();
      for (const mark of matchingMarks(query, "series_id")) {
        const previous = courses.get(mark.series_id);
        courses.set(mark.series_id, { series_id: mark.series_id, series_title: mark.series_title, total: (previous?.total ?? 0) + 1 });
      }
      const sources = new Map();
      for (const mark of matchingMarks(query, "source_kind")) sources.set(mark.reference.source_kind, (sources.get(mark.reference.source_kind) ?? 0) + 1);
      return respond({ scope: { ...owner }, items: items.slice(offset, offset + pageSize), total: items.length, page: pageNumber, page_size: pageSize,
        has_more: offset + pageSize < items.length, facets: { series: [...courses.values()], sources: [...sources].map(([source_kind, total]) => ({ source_kind, total })) } });
    }
    if (pathname === "/api/local/study-packs/reading-marks" && method === "POST") {
      studyPacks.requests.push(body);
      if (body.expected_workspace_id !== owner.workspace_id || body.expected_actor_id !== owner.actor_id) return respond({ detail: "摘录所属账号已变化" }, 403);
      if (address.search || Object.keys(body).sort().join(",") !== "expected_actor_id,expected_workspace_id,filters"
        || Object.keys(body.filters).sort().join(",") !== "kind,q,series_id,source_kind,video_id") return respond({ detail: "学习包只能使用完整筛选条件" }, 422);
      const response = studyPackEnvelope(structuredClone(body.filters), matchingMarks(body.filters).length, { ...owner }, studyPacks.requests.length);
      const gate = studyPacks.nextGate;
      studyPacks.nextGate = null;
      if (gate) await gate.promise;
      studyPacks.replies.push(response);
      return respond(response);
    }
    if (pathname === "/api/workspace/search" && method === "GET") {
      const query = address.searchParams.get("q") ?? "";
      const pageNumber = Number(address.searchParams.get("page") ?? 1);
      const pageSize = Number(address.searchParams.get("page_size") ?? 20);
      search.reads.push({ query, page: pageNumber });
      const results = roadmapReading && query && query.toLowerCase().split(" ").every((term) => SAVED_SOURCE_QUOTE.toLowerCase().includes(term)) ? [search.result] : [];
      return respond({ ...owner, query, page: pageNumber, page_size: pageSize, total: results.length, has_more: false, results: pageNumber === 1 ? results : [] });
    }
    if (pathname === "/api/workspace/search/source-preview" && method === "POST") {
      search.previews.push(body);
      if (!roadmapReading || body.result_id !== search.result.id || !body.query || body.reference.field !== "markdown") return respond({ detail: "原检索引用不匹配" }, 422);
      const windowText = `${"保存字段的上下文。".repeat(10)}\n${SAVED_SOURCE_QUOTE}\n${"只展示附近原文，后面仍有内容。".repeat(10)}`;
      return respond({ ...owner, ...search.result, query: body.query, available: true, changed: false, notice: "已读取当前保存字段的命中窗口；此处不是完整全文。", match: search.result, window_text: windowText, window_offset: 4120, field_length: 9000, has_before: true, has_after: true, window_hash: contentDigest(windowText) });
    }
    if (pathname === "/api/jobs") {
      tasks.requests.push(Object.fromEntries(address.searchParams));
      const items = activeTasks && tasks.listed && address.searchParams.get("status") === "running" ? tasks.entries : [];
      const offset = Number(address.searchParams.get("offset") ?? 0);
      return respond({ items: items.slice(offset, offset + Number(address.searchParams.get("limit") ?? 50)), total: items.length });
    }
    if (activeTasks && /^\/api\/jobs\/library-job-\d+$/.test(pathname)) {
      tasks.jobReads += 1;
      return tasks.getStatus !== 200 ? respond({ detail: "状态暂不可访问" }, tasks.getStatus)
        : respond({ ...tasks.entries.find((item) => pathname.endsWith(item.job_id)), status: tasks.state });
    }
    if (pathname === "/api/application-update") return respond({ installation_kind: "source", current_version: "test", update_available: false });
    if (pathname === "/api/settings" && method !== "GET") asr.settingsWrites += 1;
    if (pathname === "/api/settings" && method === "GET") return respond({ theme: "light", show_takeaways: true, asr_provider: asrRecovery ? "faster_whisper" : "aliyun_bailian", asr_model_quality: "large-v3-turbo", runtime_capabilities: { fasterWhisperAvailable: asrRecovery }, window_tokens: 1000000, auto_generate_artifacts: [] });
    if (pathname === "/api/provider-settings") return respond({ llm_provider: "openai", openai_base_url: "https://test.invalid", openai_model: "test", hf_endpoint: "https://test.invalid" });
    if (pathname === "/api/provider-settings/usage") return respond({ range: "7d", total: {}, by_category: [], by_provider: [], recent: [], timeline: [] });
    if (pathname === "/api/rag/models") return respond([
      { key: "embedding", id: "bge-small", job_id: "rag-test-job", label: "嵌入模型", downloaded: models.ready, status: models.ready ? "completed" : "running", progress: null, detail: models.ready ? "校验完成，可开始检索" : "正在校验已下载文件", local_path: "D:\\models\\embedding" },
      { key: "reranker", id: "bge-reranker", label: "重排模型", downloaded: true, status: "completed", local_path: "D:\\models\\reranker" },
    ]);
    if (asrRecovery && pathname === "/api/asr/faster_whisper/models" && method === "GET") {
      if (asr.streamRequests) asr.pollsAfterStream += 1;
      return respond([{ id: "small", label: "Small", downloaded: asr.status === "completed", status: asr.status,
        job_id: asr.downloadRequests ? "asr-recovery-job" : null, progress: ["running", "cancelling"].includes(asr.status) ? 15 : null,
        detail: { idle: "尚未下载", running: "正在准备语音模型", cancelling: "等待当前操作安全退出", completed: "本地模型校验完成", cancelled: "已取消，保留可续传文件" }[asr.status],
        local_path: "D:\\models\\faster-whisper-small" }]);
    }
    if (asrRecovery && pathname === "/api/asr/faster_whisper/models/small/download" && method === "POST") {
      asr.downloadRequests += 1;
      asr.status = "running";
      return respond({ job_id: "asr-recovery-job", status: "queued" });
    }
    if (asrRecovery && pathname === "/api/jobs/asr-recovery-job/events" && method === "GET") {
      asr.streamRequests += 1;
      return route.fulfill({ status: 200, contentType: "text/event-stream",
        body: `event: progress\ndata: ${JSON.stringify({ job_id: "asr-recovery-job", status: "running", stage: "download", stage_progress: 15, job_progress: 15, detail: "下载流已连接" })}\n\n` });
    }
    if (asrRecovery && pathname === "/api/asr/faster_whisper/models/small/download/cancel" && method === "POST") {
      asr.cancelRequests += 1;
      asr.status = "cancelling";
      return respond({ status: "cancelling" });
    }
    if (pathname.startsWith("/api/asr/") && pathname.endsWith("/models") && method === "GET") return respond([]);
    if (pathname === "/api/workspace/index/status") return respond({ status: "idle", index_state: "ready", video_states: {}, series_id: address.searchParams.get("series_id") });
    if (pathname === "/api/agent/sessions" && method === "GET") {
      const scopeKey = chatScope(Object.fromEntries(address.searchParams));
      chatDirectory.reads.push(scopeKey);
      return respond(directoryForScope(scopeKey));
    }
    if (pathname === "/api/agent/sessions/import" && method === "POST") {
      const scopeKey = chatScope(body.context);
      const directory = directoryForScope(scopeKey);
      chatDirectory.imports.push(body);
      for (const entry of body.sessions) {
        if (directory.sessions.some((existing) => existing.session_id === entry.session_id)) continue;
        directory.sessions.push({ ...entry, created_at: entry.created_at ?? CREATED_AT,
          updated_at: entry.updated_at ?? CREATED_AT, message_count: 0 });
      }
      return respond(directory);
    }
    if (pathname === "/api/agent/session/recover") {
      contentTools.recoveries.push(body.session_id);
      return respond({ session_id: body.session_id, restored: true, messages: populatedTools ? [
        { role: "user", content: TOOL_CHAT_PROMPT, created_at: CREATED_AT },
        { role: "assistant", content: "## 从发现到通信\n\n**第一步：发现参与者。**节点先交换参与者与主题信息，不依赖中心服务器[1]。\n\n**第二步：验证匹配。**核对主题名称、消息类型和服务质量设置，再观察是否实际收到数据。\n\n- 发现成功不等于数据链路正常\n- 每次只改变一个条件，并记录结果", citations: [citation("video-1", "1")], created_at: CREATED_AT },
      ] : [{ role: "assistant", content: "节点发现可以回看原文[1]。", citations: [citation("video-1", "1")], created_at: CREATED_AT }] });
    }
    if (pathname === "/api/agent/context/usage") return respond({ session_id: body.session_id, scope_type: "video", memory_key: "test", estimated_total_tokens: 100, window_tokens: 1000000, reserved_output_tokens: 1000, warning_threshold_tokens: 800000, compact_threshold_tokens: 900000, blocking_threshold_tokens: 999000, remaining_tokens: 998900, usage_percent: 0.01, level: "normal", sources: [] });
    if (practiceRecovery && pathname === "/api/jobs/practice-grade-job" && method === "GET") return respond({ job_id: "practice-grade-job", status: "succeeded" });
    if (practiceRecovery && pathname === "/api/jobs/practice-grade-job/events" && method === "GET") return route.fulfill({ status: 200, contentType: "text/event-stream", body: 'event: progress\ndata: {"job_id":"practice-grade-job","status":"succeeded"}\n\n' });
    if (practiceCancellation && pathname === "/api/jobs/practice-mixed-job/cancel" && method === "POST") {
      cancellation.posts += 1;
      if (cancellation.response === "hold") await new Promise((resolve) => { cancellation.releasePost = resolve; });
      if (cancellation.response === "not-delivered") { cancellation.jobOffline = true; return route.abort("failed"); }
      if (cancellation.response === "lost-response") { cancellation.state = "cancelling"; cancellation.jobOffline = true; return route.abort("failed"); }
      if (cancellation.response !== "hold") cancellation.state = "cancelling";
      return respond({ job_id: "practice-mixed-job", status: "cancelling", cancel_requested: true });
    }
    if ((mixedPractice || emptyPractice) && pathname === "/api/jobs/practice-mixed-job" && method === "GET") {
      practice.jobReads += 1;
      if (practiceCancellation && cancellation.holdCheck) {
        cancellation.checkPending = true;
        await new Promise((resolve) => { cancellation.checks.push(resolve); cancellation.releaseCheck = () => cancellation.checks.splice(0).forEach((release) => release()); });
      }
      if (practiceCancellation && cancellation.jobOffline) return route.abort("failed");
      return practice.jobStatus ? respond({ detail: "原任务不可访问" }, practice.jobStatus) : respond({ job_id: "practice-mixed-job", status: practiceCancellation ? cancellation.state : "running", cancel_requested: cancellation.state === "cancelling", resource: { type: "video", id: "video-1" }, operation: "grade_video_practice" });
    }
    if ((mixedPractice || emptyPractice) && pathname === "/api/jobs/practice-mixed-job/events" && method === "GET") return route.fulfill({ status: 200, contentType: "text/event-stream", body: 'event: progress\ndata: {"job_id":"practice-mixed-job","status":"running"}\n\n' });
    if (summaryGeneration && pathname === "/api/jobs/ai-summary-job" && method === "GET") {
      aiSummary.jobReads += 1;
      if (aiSummary.jobStatus) return respond({ detail: "任务不可访问" }, aiSummary.jobStatus);
      aiSummary.completed = true;
      return respond({ job_id: "ai-summary-job", status: "succeeded" });
    }
    if (summaryGeneration && pathname === "/api/jobs/ai-summary-job/events" && method === "GET") return route.fulfill({ status: 200, contentType: "text/event-stream", body: 'event: progress\ndata: {"job_id":"ai-summary-job","status":"succeeded"}\n\n' });
    if (pathname === `/api/series/${SERIES_ID}/mindmap` && method === "GET") {
      contentTools.seriesMindmapReads += 1;
      return populatedTools ? contentTools.mindmapFailure ? respond({ detail: "暂时无法读取已生成的导图" }, 503) : respond(toolMindmap()) : respond({ detail: "not generated" }, 404);
    }
    if (pathname.endsWith("/generate/status")) return respond({ snapshot: { status: "idle" } });
    const videoMatch = pathname.match(new RegExp(`^/api/videos/${SERIES_ID}/(video-[12])/(.+)$`));
    if (videoMatch) {
      const [, videoId, resource] = videoMatch;
      if (citationPreview && resource === "preview" && method === "GET") return fulfillCitationPreview(route);
      if (citationPreview && resource === "preview.m3u8" && method === "GET") {
        return route.fulfill({ status: 404, contentType: "application/vnd.apple.mpegurl", body: "" });
      }
      if (resource === "learning-progress" && method === "GET") {
        learning.gets.push(videoId);
        return respond(learningEnvelope(videoId));
      }
      if (resource === "learning-progress" && method === "PUT") {
        learning.updates.push({ videoId, ...structuredClone(body) });
        if (body.expected_workspace_id !== owner.workspace_id || body.expected_actor_id !== owner.actor_id) return respond({ detail: { code: "learning_scope_changed", message: "学习账号已变化" } }, 403);
        const mutationKey = `${videoId}:${body.mutation_id}`;
        const fingerprint = JSON.stringify(body);
        if (learning.mutations.has(mutationKey)) return learning.mutations.get(mutationKey) === fingerprint ? respond(learningEnvelope(videoId)) : respond({ detail: { code: "learning_progress_conflict", message: "不能用同一请求替换学习内容", current: learningEnvelope(videoId), conflict_fields: ["mutation_id"] } }, 409);
        const current = learningEnvelope(videoId).progress;
        if (body.expected_version !== current.version || body.source_version !== current.current_source_version) return respond({ detail: { code: body.source_version !== current.current_source_version ? "learning_content_changed" : "learning_progress_conflict", message: "学习记录版本已变化", current: learningEnvelope(videoId), conflict_fields: ["completed"] } }, 409);
        const next = { ...current, reading: { ...current.reading } };
        for (const field of ["position_seconds", "last_tool", "completed"]) if (Object.hasOwn(body, field)) next[field] = field === "position_seconds" ? Math.min(body[field], current.duration_seconds) : body[field];
        for (const [tool, position] of Object.entries(body.reading ?? {})) {
          if (position === null) delete next.reading[tool];
          else next.reading[tool] = { ...position, source_version: body.source_version };
        }
        if (JSON.stringify(next) !== JSON.stringify(current)) {
          next.version += 1;
          next.last_studied_at = new Date(Date.parse(CREATED_AT) + learning.mutations.size * 1000).toISOString();
          next.updated_at = next.last_studied_at;
          learning.records.set(videoId, next);
        }
        learning.mutations.set(mutationKey, fingerprint);
        if (learning.failNextUpdate) { learning.failNextUpdate = false; return route.abort("failed"); }
        return respond(learningEnvelope(videoId));
      }
      if (resource === "reading-source" && method === "GET") {
        const query = Object.fromEntries(address.searchParams);
        reading.sources.push({ videoId, ...query });
        const source = readingSource(videoId, query.source_kind, query.note_id ?? null);
        if (!source) return respond({ detail: "保存来源暂不可用" }, 404);
        if (query.source_kind === "transcript" && query.start_seconds !== undefined && query.end_seconds !== undefined) {
          const segments = summaryPayload(videoId).chapters.flatMap((chapter) => chapter.transcript_segments).filter((segment) => segment.start_seconds === Number(query.start_seconds) && segment.end_seconds === Number(query.end_seconds));
          if (segments.length !== 1) return respond({ detail: "选段范围已变化" }, 409);
          source.selected_content_version = contentDigest(segments.flatMap((segment) => [String(Math.round(segment.start_seconds * 1000)), String(Math.round(segment.end_seconds * 1000)), segment.text]).join("\x1f"));
        }
        return respond({ scope: owner, source });
      }
      if (resource === "reading-marks" && method === "POST") {
        reading.creates.push(structuredClone(body));
        if (body.expected_workspace_id !== owner.workspace_id || body.expected_actor_id !== owner.actor_id) return respond({ detail: { code: "reading_scope_changed", message: "摘录账号已变化" } }, 403);
        const fingerprint = JSON.stringify([videoId, body]);
        const previous = reading.marks.get(body.mutation_id);
        if (previous) {
          if (reading.mutations.get(body.mutation_id) !== fingerprint || reading.deleted.has(body.mutation_id)) return respond({ detail: { code: "reading_mark_conflict", message: "同一请求不能替换或复活摘录" } }, 409);
          return respond({ scope: owner, mark: currentMark(previous) });
        }
        const source = readingSource(videoId, body.reference.source_kind, body.reference.note_id);
        if (!source || source.source_version !== body.reference.source_version || source.content_version !== body.reference.content_version) return respond({ detail: { code: "reading_source_changed", message: "正文来源已变化" } }, 409);
        const mark = { id: body.mutation_id, series_id: SERIES_ID, video_id: videoId, series_title: "ROS 2 集成课程", video_title: videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE, kind: body.kind, title: body.title, quote: body.quote, reference: body.reference, version: 1, source_status: "current", created_at: CREATED_AT, updated_at: CREATED_AT };
        reading.marks.set(mark.id, structuredClone(mark));
        reading.mutations.set(mark.id, fingerprint);
        return respond({ scope: owner, mark: currentMark(mark) });
      }
      if (resource.startsWith("reading-marks/") && method === "DELETE") {
        const markId = resource.slice("reading-marks/".length);
        const mark = reading.marks.get(markId);
        reading.deletes.push({ id: markId, ...Object.fromEntries(address.searchParams) });
        if (address.searchParams.get("expected_workspace_id") !== owner.workspace_id || address.searchParams.get("expected_actor_id") !== owner.actor_id || !mark || mark.video_id !== videoId) return respond({ detail: "摘录不可访问" }, 403);
        if (Number(address.searchParams.get("expected_version")) !== mark.version) return respond({ detail: "摘录已变化" }, 409);
        reading.deleted.add(markId);
        return respond({ scope: owner, deleted_id: markId });
      }
      if (resource === "tools" && method === "GET") {
        if (aiSummary.failTools && aiSummary.completed) {
          aiSummary.failedToolsReads += 1;
          return respond({ detail: "工具状态暂时不可用" }, 503);
        }
        const tool = (id, generated = false) => ({ id, title: id, available: true, generated, status: generated ? "ready" : "idle" });
        return respond({ series_id: SERIES_ID, video_id: videoId, overview: tool("overview", true), ai_summary: tool("ai-summary", !summaryInitiallyMissing || aiSummary.completed), knowledge_cards: tool("knowledge-cards", populatedTools), mindmap: tool("mindmap", populatedTools), notes: tool("notes", populatedTools),
          preview: { ...tool("preview"), ...(citationPreview ? { preview_url: "/__citation-preview.mp4" } : {}) } });
      }
      if (resource === "summary" && method === "GET") {
        return respond(summaryPayload(videoId));
      }
      if (resource === "ai-summary" && method === "GET") {
        aiSummary.resultReads += 1;
        if (summaryInitiallyMissing && !aiSummary.completed) return respond({ detail: "尚未生成 AI 概括" }, 404);
        if (aiSummary.completed && aiSummary.failResult) return respond({ detail: "概括已完成但读取暂时失败" }, 503);
        return respond(aiSummaryPayload(videoId));
      }
      if (resource === "ai-summary/checkpoint" && method === "GET") return respond({ resumable: false });
      if (summaryGeneration && resource === "ai-summary/generate" && method === "POST") {
        aiSummary.requests.push(body);
        if (aiSummary.submissionFailure === 409) return respond({ detail: { code: "ai_summary_active_conflict", message: "该视频已有AI概括任务正在执行，请等待后再提交。" } }, 409);
        aiSummary.logicalJobs.add(body.request_id);
        if (aiSummary.submissionFailure === "lost-response") {
          aiSummary.submissionFailure = null;
          return route.abort("failed");
        }
        return respond({ job_id: "ai-summary-job", status: "queued" });
      }
      if (resource === "notes" && method === "GET") return respond({ series_id: SERIES_ID, video_id: videoId, title: "笔记", notes: populatedTools ? [
        { id: "note-1", title: TOOL_NOTE_TITLE, content: TOOL_NOTE_CONTENT, source: "agent", created_at: CREATED_AT, updated_at: CREATED_AT, version: 1 },
        { id: "note-2", title: "需要补充验证的条件", content: MANUAL_NOTE_CONTENT, source: "manual", created_at: CREATED_AT, updated_at: CREATED_AT, version: 1 },
      ] : [] });
      if (populatedTools && resource === "knowledge-cards" && method === "GET") return respond({ series_id: SERIES_ID, video_id: videoId, title: "课程知识卡片", cards: TOOL_CARDS });
      if (populatedTools && resource === "mindmap" && method === "GET") {
        contentTools.mindmapReads += 1;
        return contentTools.mindmapFailure ? respond({ detail: "暂时无法读取已生成的导图" }, 503) : respond(toolMindmap());
      }
      if (populatedTools && resource.startsWith("frames/") && method === "GET") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="405" viewBox="0 0 720 405"><rect width="720" height="405" fill="#f1eee7"/><g fill="#353931" font-family="sans-serif" font-size="24"><text x="40" y="208">Participant</text><text x="295" y="208">Discovery</text><text x="550" y="208">Matching</text></g><path d="M200 200h65m190 0h60" stroke="#8b8f80" stroke-width="3"/></svg>' });
      if (resource === "practice" && method === "GET") return respond({ scope: owner, sets: !emptyPractice && videoId === "video-1" ? [{ id: set.id, title: set.title, question_count: set.questions.length, status: "ready" }] : [], active_job_id: null,
        ...(!legacyPracticeBackend ? { supported_question_types: ["single_choice", "short_answer", "multiple_choice"], supports_request_lookup: true } : {}) });
      if (!legacyPracticeBackend && resource.startsWith("practice/requests/") && method === "GET") {
        practice.lookupReads += 1;
        if (practice.lookupStatus) return respond({ detail: "原请求查询暂不可用" }, practice.lookupStatus);
        const requestId = resource.slice("practice/requests/".length);
        const found = practice.logicalRequests.get(requestId);
        return found ? respond(found) : respond({ detail: "未找到已提交的练习请求。" }, 404);
      }
      if ((mixedPractice || emptyPractice) && resource === "practice/generate" && method === "POST") {
        practice.generations.push(body);
        if (legacyPracticeBackend && Object.prototype.hasOwnProperty.call(body, "question_types")) return respond({ detail: "旧API拒绝多余question_types字段" }, 422);
        if (typeof practice.submissionFailure === "number") return respond({ detail: "原出题请求被拒绝" }, practice.submissionFailure);
        practice.logicalRequests.set(body.request_id, { job_id: "practice-mixed-job", set_id: "set-1", status: "running" });
        if (practice.submissionFailure === "lost-response") { practice.submissionFailure = null; return route.abort("failed"); }
        return respond({ job_id: "practice-mixed-job", status: "queued" });
      }
      if (resource === "practice/set-1" && method === "GET") return respond({ ...set, scope: owner, attempts: practice.submissions.length ? [
        practiceCancellation ? { id: "mixed-attempt", created_at: CREATED_AT, status: cancellation.state, job_id: "practice-mixed-job" }
          : { id: "attempt-2", created_at: CREATED_AT, status: "succeeded", job_id: "practice-grade-job", score: 9, max_score: 10 }, ...set.attempts,
      ] : set.attempts });
      if (resource === "practice/set-1/review-focus" && method === "GET") return respond({ points: [], reason: "这次作答暂无可核验的薄弱点；原反馈和草稿仍保留。" });
      if (practiceCancellation && resource === "practice/set-1/attempts/mixed-attempt" && method === "GET") {
        const submitted = practice.submissions[0]?.answers ?? [];
        const answers = cancellation.state === "succeeded" ? submitted.map((answer) => ({ ...answer,
          score: answer.answer.trim() ? 10 : 0, max_score: 10, needs_review: false,
          assessment_status: answer.answer.trim() ? "graded" : "unanswered",
          feedback: answer.answer.trim() ? "已完成评阅，原作答保留。" : "未作答",
        })) : submitted;
        return respond({ scope: owner, id: "mixed-attempt", attempt_id: "mixed-attempt", set_id: "set-1", status: cancellation.state, job_id: "practice-mixed-job", score: cancellation.state === "succeeded" ? 10 : null, max_score: 30, answers });
      }
      if (resource === "practice/set-1/attempts/attempt-1" && method === "GET") return respond({ ...attempt, scope: owner });
      if (practiceRecovery && resource === "practice/set-1/attempts" && method === "POST") {
        practice.submissions.push(body);
        return respond({ job_id: "practice-grade-job", attempt_id: "attempt-2", status: "queued" });
      }
      if (mixedPractice && resource === "practice/set-1/attempts" && method === "POST") {
        practice.submissions.push(body);
        if (typeof practice.submissionFailure === "number") return respond({ detail: "原评阅请求被拒绝" }, practice.submissionFailure);
        practice.logicalRequests.set(body.request_id, { job_id: "practice-mixed-job", set_id: "set-1", attempt_id: "mixed-attempt", status: "running" });
        if (practice.submissionFailure === "lost-response") { practice.submissionFailure = null; return route.abort("failed"); }
        return respond({ job_id: "practice-mixed-job", attempt_id: "mixed-attempt", status: "queued" });
      }
      if (practiceRecovery && resource === "practice/set-1/attempts/attempt-2" && method === "GET") {
        practice.resultReads += 1;
        if (practice.failResult) return respond({ detail: "临时无法读取已完成反馈" }, 503);
        return respond({ ...attempt, scope: owner, id: "attempt-2", attempt_id: "attempt-2", job_id: "practice-grade-job", score: 9,
          answers: [{ ...attempt.answers[0], answer: practice.submissions[0].answers[0].answer, score: 9, feedback: "已经恢复这次评阅，不需要再次提交。" }] });
      }
    }
    if (method !== "GET") paidRequests.push(`${method} ${pathname}`);
    unexpected.push(`${method} ${pathname}`);
    return respond({ detail: "Unexpected API in isolated integration test" }, 500);
  };
  await page.context().route("**/*", async (route) => {
    const ticket = Symbol("isolated-route");
    activeRoutes.add(ticket);
    try { await mockRoute(route); }
    finally { activeRoutes.delete(ticket); }
  });
  const recorded = { unexpected, paidRequests, pageErrors, activeRoutes, owner, reader, reviews, studyPacks, asr, practice, cancellation, tasks, aiSummary, contentTools, chatDirectory, learning, reading, search, restoreMindmapRead: () => { contentTools.mindmapFailure = false; }, restorePracticeResult: () => { practice.failResult = false; }, restoreSummaryResult: () => { aiSummary.failResult = false; }, finishModelDownload: () => { models.ready = true; }, finishAsrDownload: (status) => { asr.status = status; } };
  isolatedPages.set(page, recorded);
  return recorded;
}

function expectIsolated(recorded) {
  expect(recorded.unexpected).toEqual([]);
  expect(recorded.paidRequests).toEqual([]);
  expect(recorded.pageErrors).toEqual([]);
}

test.afterEach(async ({ page }, testInfo) => {
  const recorded = isolatedPages.get(page);
  if (!recorded || page.isClosed()) return;
  if (testInfo.status !== testInfo.expectedStatus) {
    const screenshotPath = testInfo.outputPath("before-isolated-teardown.png");
    await page.screenshot({ path: screenshotPath, animations: "disabled" });
    await testInfo.attach("Page before isolated teardown", { path: screenshotPath, contentType: "image/png" });
  }
  const acceptLeave = (dialog) => void dialog.accept();
  page.on("dialog", acceptLeave);
  try {
    await page.goto("http://127.0.0.1:4174/__isolated-workspace-teardown.html");
    await page.waitForTimeout(100);
    await expect.poll(() => recorded.activeRoutes.size).toBe(0);
    expectIsolated(recorded);
  } finally {
    page.off("dialog", acceptLeave);
  }
});

async function selectReadingText(locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.evaluate((element) => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

async function openAppMenuItem(page, label) {
  const trigger = page.getByRole("button", { name: "更多应用操作", exact: true });
  await trigger.click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  return trigger;
}

async function openReadingMarks(page) {
  await openAppMenuItem(page, "摘录与书签");
  const dialog = page.getByRole("dialog", { name: "摘录与书签", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function expectFullyVisible(locator, inset = 0) {
  await expect.poll(() => locator.evaluate((element, edge) => {
    const bounds = element.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && bounds.left >= edge - 0.5 && bounds.top >= edge - 0.5
      && bounds.right <= window.innerWidth - edge + 0.5 && bounds.bottom <= window.innerHeight - edge + 0.5;
  }, inset)).toBe(true);
}

function controlledResponse() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release: () => release() };
}

async function mockImportPreferences(page, { hardlinkAvailable = true, previewGate = null, chaoxingGate = null, cookieGate = null, courseInitGate = null, localCommitGate = null, linkedCommitGate = null, videoCommitGate = null, courseProgress = null, courseJobStatus = "running", courseStreamRejected = false, courseJobGate = null, playground = false } = {}) {
  const recorded = await mockWorkspace(page, { ragDownloading: true });
  const imports = { selections: 0, localBodies: [], localReplies: 0, localVideoBodies: [], localVideoReplies: 0, previews: [], cleanupTokens: [], commits: [], commitReplies: 0, videoBodies: [], videoReplies: 0, courses: [], courseReads: 0, cancellations: [], eventReads: 0, jobReads: 0, jobReplies: 0, cookieRequests: [], cookieReplies: 0, initRequests: 0, initReplies: 0, initCancels: 0 };
  const courseItems = Array.from({ length: 24 }, (_, index) => ({ course_key: `course-${index}`, title: `分布式通信与发布订阅完整课程 · 第 ${index + 1} 章：从发现参与者到验证数据链路`, teacher: "课程讲师", open_time: "2026 学年" }));
  const routeJson = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/import/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    if (pathname === "/api/import/local/select" && method === "POST") {
      imports.selections += 1;
      return routeJson(route, { source_paths: IMPORT_PATHS, hardlink_available: hardlinkAvailable });
    }
    if (pathname === "/api/import/local/series/from-paths" && method === "POST") {
      const body = request.postDataJSON();
      imports.localBodies.push(body);
      if (localCommitGate) await localCommitGate.promise;
      await routeJson(route, { id: SERIES_ID, title: body.series_title, videos: body.source_paths.map((source, index) => ({ id: `video-${index + 1}`, title: source.split(/[\\/]/).pop() })) });
      imports.localReplies += 1;
      return;
    }
    if ([`/api/import/local/series/${SERIES_ID}/from-paths`, "/api/import/local/playground/from-paths"].includes(pathname) && method === "POST") {
      const body = request.postDataJSON();
      imports.localVideoBodies.push({ pathname, body });
      if (localCommitGate) await localCommitGate.promise;
      await routeJson(route, body.source_paths.map((source, index) => ({ id: `video-${index + 1}`, title: source.split(/[\\/]/).pop() })));
      imports.localVideoReplies += 1;
      return;
    }
    if (pathname === "/api/import/linked/preview" && method === "POST") {
      imports.previews.push(request.postDataJSON());
      if (previewGate) await previewGate.promise;
      return routeJson(route, { token: "import-preview-token", items: IMPORT_PATHS.map((source, index) => ({ id: `part-${index + 1}`, title: source.split(/[\\/]/).pop(), duration_seconds: 60 + index })) });
    }
    if (pathname === "/api/import/previews/import-preview-token" && method === "DELETE") {
      imports.cleanupTokens.push("import-preview-token");
      return routeJson(route, { discarded: true });
    }
    if (pathname === "/api/import/linked/import-preview-token/commit" && method === "POST") {
      const body = request.postDataJSON();
      imports.commits.push(body);
      if (linkedCommitGate) await linkedCommitGate.promise;
      await routeJson(route, { id: SERIES_ID, title: "ROS 2 集成课程", videos: body.selected_video_ids.map((selected, index) => ({ id: `video-${index + 1}`, title: selected })) });
      imports.commitReplies += 1;
      return;
    }
    recorded.unexpected.push(`${method} ${pathname}`);
    return routeJson(route, { detail: "Unexpected import fixture request" }, 500);
  });
  await page.route("**/api/linked/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();
    if (pathname === "/api/linked/chaoxing/status" && method === "GET") return routeJson(route, { initialized: !courseInitGate });
    if (pathname === "/api/linked/chaoxing/courses" && method === "GET") {
      imports.courseReads += 1;
      return routeJson(route, courseItems);
    }
    if (pathname === "/api/linked/chaoxing/init" && method === "POST") {
      imports.initRequests += 1;
      if (courseInitGate) await courseInitGate.promise;
      await routeJson(route, { initialized: true });
      imports.initReplies += 1;
      return;
    }
    if (pathname === "/api/linked/chaoxing/init/cancel" && method === "POST") {
      imports.initCancels += 1;
      return routeJson(route, { status: "cancelled" });
    }
    if (pathname === "/api/linked/chaoxing/import/course" && method === "POST") {
      imports.courses.push(request.postDataJSON());
      if (chaoxingGate) await chaoxingGate.promise;
      return routeJson(route, { job_id: "import-course-job", status: "queued", series_id: SERIES_ID }, 202);
    }
    if (pathname === "/api/linked/chaoxing/import/course/import-course-job/cancel" && method === "POST") {
      imports.cancellations.push("import-course-job");
      return routeJson(route, { job_id: "import-course-job", status: "cancelling" });
    }
    if (pathname === "/api/linked/bilibili/resolve/video" && method === "POST") {
      imports.videoBodies.push(request.postDataJSON());
      if (videoCommitGate) await videoCommitGate.promise;
      await routeJson(route, { id: "imported-external-video", title: "导入的外链视频", processed: false });
      imports.videoReplies += 1;
      return;
    }
    if (/^\/api\/linked\/(bilibili|youtube|douyin)\/cookie\/init$/.test(pathname) && method === "POST") {
      imports.cookieRequests.push(pathname);
      if (cookieGate) await cookieGate.promise;
      await routeJson(route, { configured: true });
      imports.cookieReplies += 1;
      return;
    }
    recorded.unexpected.push(`${method} ${pathname}`);
    return routeJson(route, { detail: "Unexpected linked fixture request" }, 500);
  });
  await page.route("**/api/jobs/import-course-job/events", async (route) => {
    if (route.request().method() !== "GET") {
      recorded.unexpected.push(`${route.request().method()} /api/jobs/import-course-job/events`);
      return routeJson(route, { detail: "GET only" }, 500);
    }
    imports.eventReads += 1;
    if (courseStreamRejected) return routeJson(route, { detail: "Progress stream temporarily unavailable" }, 503);
    return route.fulfill({ status: 200, contentType: "text/event-stream", body: `event: progress\ndata: ${JSON.stringify({ job_id: "import-course-job", status: "running", stage: "import", detail: "正在读取课程目录", job_progress: courseProgress })}\n\n` });
  });
  await page.route("**/api/jobs/import-course-job", async (route) => {
    if (route.request().method() !== "GET") {
      recorded.unexpected.push(`${route.request().method()} /api/jobs/import-course-job`);
      return routeJson(route, { detail: "GET only" }, 500);
    }
    imports.jobReads += 1;
    if (courseJobGate) await courseJobGate.promise;
    await routeJson(route, { job_id: "import-course-job", workspace_id: "test", actor_id: "test", resource: { type: "series", id: SERIES_ID },
      operation: "import_chaoxing_course", status: courseJobStatus, cancel_requested: courseJobStatus === "cancelled",
      failure_code: courseJobStatus === "failed" ? "source_unavailable" : null,
      failure_detail: courseJobStatus === "failed" ? "课程资源无法读取" : null,
      started_at: null, finished_at: ["succeeded", "failed", "cancelled"].includes(courseJobStatus) ? Date.parse(CREATED_AT) / 1000 : null });
    imports.jobReplies += 1;
  });
  if (playground) await page.route("**/api/videos", (route) => {
    if (route.request().method() !== "GET") {
      recorded.unexpected.push(`${route.request().method()} /api/videos`);
      return routeJson(route, { detail: "GET only" }, 500);
    }
    return routeJson(route, { workspace: { id: "test", title: "隔离验收工作台" }, series: [{ id: "__playground__", kind: "playground", title: "Playground", videos: [{ id: "video-1", title: VIDEO_TITLE, source_name: "video-1.mp4", status: "processed", processed: true, has_transcript: true }] }] });
  });
  return { recorded, imports };
}

async function mockSettingsPreferences(page, { recorded = null, theme = "light", updateAvailable = false, allowAsrSave = false, savedAsrMask = "" } = {}) {
  const requests = recorded ?? await mockWorkspace(page, { ragDownloading: true });
  const preferences = { writes: [], updates: 0, discoveries: 0, cleanups: [], previews: 0 };
  const routeJson = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/settings", (route) => {
    const settings = { theme, show_takeaways: true, asr_provider: "aliyun_bailian", asr_model_quality: "large-v3-turbo", runtime_capabilities: { fasterWhisperAvailable: false }, window_tokens: 1000000, auto_generate_artifacts: [], has_asr_api_key: Boolean(savedAsrMask), asr_api_key_masked: savedAsrMask };
    if (route.request().method() === "GET") return routeJson(route, settings);
    preferences.writes.push(route.request().postDataJSON());
    if (allowAsrSave && route.request().method() === "PUT") return routeJson(route, { ...settings, has_asr_api_key: true, asr_api_key_masked: "sk-test-••••••" });
    requests.unexpected.push(`${route.request().method()} /api/settings`);
    return routeJson(route, { detail: "This preference test must not save settings" }, 500);
  });
  await page.route("**/api/application-update", (route) => {
    if (route.request().method() === "GET") return routeJson(route, { installation_kind: updateAvailable ? "bundle" : "source", current_version: "test", latest_version: "test-next", update_available: updateAvailable, can_apply: updateAvailable });
    requests.unexpected.push(`${route.request().method()} /api/application-update`);
    return routeJson(route, { detail: "GET only" }, 500);
  });
  await page.route("**/api/application-update/apply", (route) => {
    preferences.updates += 1;
    requests.unexpected.push(`${route.request().method()} /api/application-update/apply`);
    return routeJson(route, { detail: "An update must not be scheduled when cancelling" }, 500);
  });
  await page.route("**/api/legacy-migration/latest", (route) => {
    if (route.request().method() === "GET") return routeJson(route, null);
    requests.unexpected.push(`${route.request().method()} /api/legacy-migration/latest`);
    return routeJson(route, { detail: "GET only" }, 500);
  });
  await page.route("**/api/provider-settings/models", (route) => {
    if (route.request().method() === "POST") {
      preferences.discoveries += 1;
      return routeJson(route, { models: Array.from({ length: 40 }, (_, index) => `test-model-${String(index + 1).padStart(2, "0")}`) });
    }
    requests.unexpected.push(`${route.request().method()} /api/provider-settings/models`);
    return routeJson(route, { detail: "POST only" }, 500);
  });
  await page.route("**/api/storage**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (pathname === "/api/storage" && method === "GET") return routeJson(route, {
      warnings: [], volumes: [{ path: "D:\\", total_bytes: 1024 ** 4, free_bytes: 600 * 1024 ** 3 }],
      locations: [{ id: "models", label: "本地模型", path: "D:\\models", exists: true, complete: true, bytes: 1024 ** 3 }],
      note: "此页面只展示隔离验收数据，不代表真实磁盘统计。",
    });
    if (pathname === "/api/storage/cleanup-preview" && method === "GET") {
      preferences.previews += 1;
      return routeJson(route, { token: "fixture-cleanup-token", bytes: 2048, files: [{ path: "D:\\data\\checkpoints\\expired-success.json", bytes: 2048 }] });
    }
    if (pathname === "/api/storage/cleanup" && method === "POST") preferences.cleanups.push(route.request().postDataJSON());
    requests.unexpected.push(`${method} ${pathname}`);
    return routeJson(route, { detail: "No cleanup or unknown storage request is allowed" }, 500);
  });
  return { recorded: requests, preferences };
}

async function expectActionableModalFocus(dialog) {
  await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement)
    && document.activeElement !== element && !document.activeElement.matches(":disabled"))).toBe(true);
}

async function expectMindmapLayout(page) {
  const canvas = page.getByRole("group", { name: "思维导图画布", exact: true });
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((svg) => {
    const bounds = svg.getBoundingClientRect();
    const nodes = [...svg.querySelectorAll("g.markmap-node")];
    const labels = nodes.map((node) => node.querySelector("foreignObject"));
    return {
      count: nodes.length,
      settled: nodes.every((node) => {
        const target = node.__data__?.state?.rect;
        const matrix = node.transform.baseVal.consolidate()?.matrix;
        return target?.width > 0 && target?.height > 0 && matrix
          && Math.abs(matrix.e - target.x) < 0.5 && Math.abs(matrix.f - target.y) < 0.5;
      }),
      readable: labels.every((label) => {
        if (!label || Number(getComputedStyle(label).opacity) < 0.99) return false;
        const rect = label.getBoundingClientRect();
        return rect.width > 20 && rect.height >= 14
          && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
          && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
      }),
    };
  })).toEqual({ count: 4, settled: true, readable: true });
  return canvas;
}

for (const presentation of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 1100, height: 440 }, { width: 390, height: 740, dark: true, reducedMotion: true }]) {
  test(`preferences surfaces visual acceptance ${presentation.width} ${presentation.height}${presentation.dark ? " dark reduced motion" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width: presentation.width, height: presentation.height });
    if (presentation.reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
    const { recorded } = await mockImportPreferences(page);
    const { preferences } = await mockSettingsPreferences(page, { recorded, theme: presentation.dark ? "dark" : "light" });
    const prefix = process.env.COOKIE_PREFERENCES_BASELINE ? "preferences-before" : "preferences-refined";
    const suffix = `${presentation.width}-${presentation.height}${presentation.dark ? "-dark" : ""}`;
    await page.goto("/");
    await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
    const importDialog = page.getByRole("dialog", { name: "添加系列", exact: true });
    await expectFullyVisible(importDialog, 12);
    await expectFullyVisible(importDialog.getByRole("heading", { name: "添加系列", exact: true }));
    await expectFullyVisible(importDialog.getByRole("button", { name: "关闭导入窗口", exact: true }));
    await expectFullyVisible(importDialog.getByRole("button", { name: "取消", exact: true }));
    await expectFullyVisible(importDialog.getByRole("button", { name: "导入", exact: true }));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-import-local-${suffix}.png`), animations: "disabled" });
    await importDialog.getByRole("button", { name: /^外部来源/ }).click();
    await importDialog.getByRole("button", { name: "ChaoXing", exact: true }).click();
    await expect(page.getByText("分布式通信与发布订阅完整课程 · 第 1 章：从发现参与者到验证数据链路", { exact: true })).toBeVisible();
    await expectFullyVisible(importDialog.getByRole("button", { name: "导入课程", exact: true }));
    const importScroller = importDialog.locator("[data-workspace-import-scroller]");
    expect(await importScroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-import-courses-${suffix}.png`), animations: "disabled" });
    await importScroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const lastCourse = importDialog.getByRole("group", { name: "可导入的超星课程", exact: true }).getByRole("button").last();
    await expectFullyVisible(lastCourse);
    await expectFullyVisible(importDialog.getByRole("heading", { name: "添加系列", exact: true }));
    await expectFullyVisible(importDialog.getByRole("button", { name: "导入课程", exact: true }));
    await page.goto("/");
    await openAppMenuItem(page, "设置");
    const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
    await expectFullyVisible(settings.locator(".workspace-settings-shell"), 12);
    await expectFullyVisible(settings.getByRole("button", { name: "关闭面板", exact: true }));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-settings-general-${suffix}.png`), animations: "disabled" });
    await settings.getByRole("button", { name: "模型供应商", exact: true }).click();
    await expect(page.getByRole("heading", { name: "模型供应商", exact: true })).toBeVisible();
    await expectFullyVisible(settings.getByRole("button", { name: "模型供应商", exact: true }));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-settings-provider-${suffix}.png`), animations: "disabled" });
    await settings.getByRole("button", { name: "下载管理", exact: true }).click();
    await expect(page.getByText("正在校验已下载文件", { exact: true })).toBeVisible();
    const modelProgress = settings.getByRole("progressbar", { name: "嵌入模型 下载进度", exact: true });
    await expect(modelProgress).not.toHaveAttribute("aria-valuenow");
    await expect(settings.getByText("正在处理模型...", { exact: true })).toBeVisible();
    await expectFullyVisible(settings.getByRole("button", { name: "下载管理", exact: true }));
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-settings-models-${suffix}.png`), animations: "disabled" });
    if (presentation.reducedMotion) {
      await expect(settings.locator(".workspace-settings-body > div").first()).toHaveCSS("filter", "none");
    }
    expect(preferences.writes).toEqual([]);
    expectIsolated(recorded);
  });
}

test("preferences import selection keeps complete titles and hidden choices without carrying search into the next session", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const { recorded, imports } = await mockImportPreferences(page, { hardlinkAvailable: false });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("textbox", { name: "系列名称", exact: true }).fill("cookie 验证课程");
  await parent.getByRole("button", { name: /未选择文件/ }).click();
  await expect(parent.getByRole("button", { name: "媒体存储方式", exact: true })).toContainText("外部引用");
  await parent.getByRole("button", { name: "导入", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  await expectFullyVisible(selection, 12);
  const firstTitle = selection.getByRole("checkbox").first().locator("strong");
  await expect(firstTitle).toHaveText(IMPORT_PATHS[0].split("\\").at(-1));
  expect(await firstTitle.evaluate((element) => {
    const style = getComputedStyle(element);
    return element.offsetHeight > Number.parseFloat(style.lineHeight) * 1.5
      && element.scrollWidth <= element.clientWidth;
  })).toBe(true);
  const search = selection.getByRole("textbox", { name: "搜索待导入视频", exact: true });
  await search.fill("02-");
  await expect(selection.getByRole("checkbox")).toHaveCount(1);
  await expect(selection.getByRole("status")).toContainText("2 个已选视频不在当前搜索结果中，确认后也会导入。");
  await selection.getByRole("button", { name: "取消", exact: true }).click();
  await expect(selection).toHaveCount(0);
  await expect(parent.getByRole("button", { name: "导入", exact: true })).toBeFocused();
  await parent.getByRole("button", { name: "导入", exact: true }).click();
  await expect(search).toHaveValue("");
  await expect(selection.getByRole("checkbox")).toHaveCount(3);
  await search.fill("02-");
  await selection.getByRole("checkbox").click();
  await expect(selection.getByRole("status")).toContainText("2 个已选视频不在当前搜索结果中");
  await selection.getByRole("button", { name: "导入所选视频", exact: true }).click();
  await expect(parent.getByRole("button", { name: "完成", exact: true })).toBeVisible();
  expect(imports.localBodies).toEqual([{ series_title: "cookie 验证课程", source_paths: [IMPORT_PATHS[0], IMPORT_PATHS[2]], storage_mode: "external_reference" }]);
  expect(imports.commits).toEqual([]);
  expectIsolated(recorded);
});

test("preferences nested import selection owns Tab and Escape without dismissing the parent", async ({ page }) => {
  const { recorded, imports } = await mockImportPreferences(page);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true });
  await trigger.click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("textbox", { name: "来源链接", exact: true }).fill("https://www.bilibili.com/video/BVfixture");
  await parent.getByRole("button", { name: "解析", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  const confirm = selection.getByRole("button", { name: "导入所选视频", exact: true });
  await confirm.focus();
  await page.keyboard.press("Tab");
  await expect(selection.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(selection).toHaveCount(0);
  await expect(parent).toBeVisible();
  await expect(parent.getByRole("button", { name: "解析", exact: true })).toBeFocused();
  await expect.poll(() => imports.cleanupTokens).toEqual(["import-preview-token"]);
  expect(imports.commits).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(parent).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expectIsolated(recorded);
});

test("preferences linked import commits only the chosen IDs without discarding its consumed preview", async ({ page }) => {
  const { recorded, imports } = await mockImportPreferences(page);
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("textbox", { name: "系列名称", exact: true }).fill("cookie 外链验证");
  await parent.getByRole("textbox", { name: "来源链接", exact: true }).fill("https://www.bilibili.com/video/BVfixture");
  await parent.getByRole("button", { name: "解析", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  await selection.getByRole("checkbox").nth(1).click();
  await selection.getByRole("button", { name: "导入所选视频", exact: true }).click();
  await expect(parent.getByRole("button", { name: "完成", exact: true })).toBeVisible();
  expect(imports.previews).toEqual([{ provider: "bilibili", url: "https://www.bilibili.com/video/BVfixture", title: "cookie 外链验证" }]);
  expect(imports.commits).toEqual([{ selected_video_ids: ["part-1", "part-3"] }]);
  expect(imports.cleanupTokens).toEqual([]);
  expectIsolated(recorded);
});

test("preferences closing a committed linked import neither deletes its preview nor repeats the commit", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { linkedCommitGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("textbox", { name: "来源链接", exact: true }).fill("https://www.bilibili.com/video/BVfixture");
  await parent.getByRole("button", { name: "解析", exact: true }).click();
  await page.getByRole("dialog", { name: "确认导入", exact: true }).getByRole("button", { name: "导入所选视频", exact: true }).click();
  await expect.poll(() => imports.commits.length).toBe(1);
  await expect(parent.getByRole("status")).toContainText("关闭窗口不会撤销已提交的导入");
  await parent.getByRole("button", { name: "关闭窗口", exact: true }).click();
  gate.release();
  await expect.poll(() => imports.commitReplies).toBe(1);
  await expect(parent).toHaveCount(0);
  expect(imports.commits).toEqual([{ selected_video_ids: ["part-1", "part-2", "part-3"] }]);
  expect(imports.cleanupTokens).toEqual([]);
  expectIsolated(recorded);
});

test("preferences import storage menu escapes a short body and preserves a chosen copy across partitions", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 380 });
  const { recorded, imports } = await mockImportPreferences(page, { hardlinkAvailable: false });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true });
  await trigger.click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("textbox", { name: "系列名称", exact: true }).fill("cookie 复制验证");
  const storage = parent.getByRole("button", { name: "媒体存储方式", exact: true });
  await storage.click();
  const menu = page.getByRole("listbox");
  await expectFullyVisible(menu, 10);
  const copy = menu.getByRole("option", { name: /^复制/ });
  await page.keyboard.press("End");
  await expect(copy).toBeFocused();
  await expect.poll(() => copy.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
  })).toBe(true);
  await copy.click();
  await expect(menu).toHaveCount(0);
  await expect(storage).toBeFocused();
  await parent.getByRole("button", { name: /未选择文件/ }).click();
  await expect(storage).toContainText("复制");
  await storage.click();
  await expect(menu.getByRole("option", { name: /^硬链接/ })).toBeDisabled();
  await expectFullyVisible(menu, 10);
  await page.setViewportSize({ width: 390, height: 580 });
  await expectFullyVisible(menu, 10);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/preferences-refined-import-storage-mobile-390.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(storage).toBeFocused();
  await expect(parent).toBeVisible();
  await parent.getByRole("button", { name: "导入", exact: true }).click();
  const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
  await expectFullyVisible(selection, 12);
  await expectFullyVisible(selection.getByRole("button", { name: "导入所选视频", exact: true }));
  await selection.getByRole("button", { name: "导入所选视频", exact: true }).click();
  await expect(parent.getByRole("button", { name: "完成", exact: true })).toBeVisible();
  expect(imports.localBodies).toEqual([{ series_title: "cookie 复制验证", source_paths: IMPORT_PATHS, storage_mode: "copy" }]);
  expectIsolated(recorded);
});

test("preferences closing a delayed linked preview cleans its late token and never opens an orphan selection", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { previewGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("textbox", { name: "来源链接", exact: true }).fill("https://www.bilibili.com/video/BVfixture");
  await parent.getByRole("button", { name: "解析", exact: true }).click();
  await expect.poll(() => imports.previews.length).toBe(1);
  await expect(parent.getByRole("button", { name: "YouTube", exact: true })).toBeDisabled();
  await parent.getByRole("button", { name: "取消解析", exact: true }).click();
  await expect(parent).toHaveCount(0);
  gate.release();
  await expect.poll(() => imports.cleanupTokens).toEqual(["import-preview-token"]);
  await expect(page.getByRole("dialog", { name: "确认导入", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  await expect(parent.getByRole("button", { name: "关闭导入窗口", exact: true })).toBeEnabled();
  expect(imports.commits).toEqual([]);
  expectIsolated(recorded);
});

test("preferences closing before a Chaoxing task identifier arrives sends one real late cancellation", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { chaoxingGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "ChaoXing", exact: true }).click();
  await parent.getByRole("group", { name: "可导入的超星课程", exact: true }).getByRole("button").first().click();
  await parent.getByRole("button", { name: "导入课程", exact: true }).click();
  await expect.poll(() => imports.courses.length).toBe(1);
  await expect(parent.getByRole("status")).toContainText("正在创建超星导入任务");
  await expect(parent.getByRole("progressbar")).toHaveCount(0);
  await parent.getByRole("button", { name: "取消导入", exact: true }).click();
  await expect(parent).toHaveCount(0);
  gate.release();
  await expect.poll(() => imports.cancellations).toEqual(["import-course-job"]);
  expect(imports.eventReads).toBe(0);
  expect(imports.courses).toEqual([{ course_key: "course-0" }]);
  expectIsolated(recorded);
});

test("preferences Chaoxing progress starts at the real zero and cancellation does not claim completion", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { courseProgress: 0, courseJobGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "ChaoXing", exact: true }).click();
  await parent.getByRole("group", { name: "可导入的超星课程", exact: true }).getByRole("button").first().click();
  await parent.getByRole("button", { name: "导入课程", exact: true }).click();
  const progress = parent.getByRole("progressbar");
  await expect(progress).toHaveAttribute("aria-valuenow", "0");
  await expect(parent.getByRole("status")).toContainText("正在导入超星课程");
  await expect(parent.getByRole("status")).toContainText("0%");
  expect(await progress.locator("div").evaluate((element) => element.style.width)).toBe("0%");
  await expect.poll(() => imports.jobReads).toBe(1);
  await parent.getByRole("button", { name: "取消导入", exact: true }).click();
  await expect(parent).toHaveCount(0);
  await expect.poll(() => imports.cancellations).toEqual(["import-course-job"]);
  gate.release();
  await expect.poll(() => imports.jobReplies).toBe(1);
  await expect(page.getByText("超星课程导入已取消", { exact: true })).toHaveCount(0);
  expectIsolated(recorded);
});

test("preferences platform login locks sources and ignores its response after closing", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { cookieGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "获取 Cookie", exact: true }).click();
  await expect.poll(() => imports.cookieRequests.length).toBe(1);
  await expect(parent.getByRole("button", { name: /^本地媒体/ })).toBeDisabled();
  await expect(parent.getByRole("button", { name: "YouTube", exact: true })).toBeDisabled();
  await expect(parent.getByRole("status")).toContainText("正在等待 Bilibili 登录");
  await expect(parent.getByRole("progressbar")).toHaveCount(0);
  await parent.getByRole("button", { name: "关闭窗口", exact: true }).click();
  gate.release();
  await expect.poll(() => imports.cookieReplies).toBe(1);
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "YouTube", exact: true }).click();
  await expect(parent.getByText("Cookie 已写入", { exact: true })).toHaveCount(0);
  await expect(parent.getByRole("button", { name: "获取 Cookie", exact: true })).toBeEnabled();
  expect(imports.cookieRequests).toEqual(["/api/linked/bilibili/cookie/init"]);
  expectIsolated(recorded);
});

test("preferences Chaoxing login remains a login phase instead of an invented import percentage", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { courseInitGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "ChaoXing", exact: true }).click();
  await parent.getByRole("button", { name: "开始登录", exact: true }).click();
  await expect.poll(() => imports.initRequests).toBe(1);
  await expect(parent.getByRole("status")).toContainText("正在等待超星登录");
  await expect(parent.getByRole("progressbar")).toHaveCount(0);
  await expect(parent.getByRole("button", { name: "Bilibili", exact: true })).toBeDisabled();
  await parent.getByRole("button", { name: "取消登录", exact: true }).click();
  await expect.poll(() => imports.initCancels).toBe(1);
  gate.release();
  await expect.poll(() => imports.initReplies).toBe(1);
  await expect(parent).toHaveCount(0);
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  await expect(parent.getByRole("button", { name: "关闭导入窗口", exact: true })).toBeEnabled();
  expect(imports.courseReads).toBe(0);
  expect(imports.courses).toEqual([]);
  expectIsolated(recorded);
});

for (const mode of ["series-video", "playground"]) {
  for (const source of ["local", "external"]) {
    test(`preferences ${mode} ${source} keeps its exact target when closing a committed import`, async ({ page }) => {
      const gate = controlledResponse();
      const { recorded, imports } = await mockImportPreferences(page, {
        playground: mode === "playground", localCommitGate: source === "local" ? gate : null, videoCommitGate: source === "external" ? gate : null,
      });
      await page.goto("/");
      await page.getByRole("button", { name: mode === "playground" ? "打开单个视频" : "打开 ROS 2 集成课程", exact: true }).click();
      await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
      const trigger = page.getByRole("button", { name: mode === "playground" ? "添加 Playground 媒体" : "添加视频", exact: true });
      await trigger.click();
      const parent = page.getByRole("dialog", { name: mode === "playground" ? "添加 Playground 媒体" : "添加视频到 ROS 2 集成课程", exact: true });
      if (source === "local") {
        await parent.getByRole("button", { name: /未选择文件/ }).click();
        await parent.getByRole("button", { name: "导入", exact: true }).click();
        const selection = page.getByRole("dialog", { name: "确认导入", exact: true });
        await selection.getByRole("checkbox").first().click();
        await selection.getByRole("button", { name: "导入所选视频", exact: true }).click();
        await expect.poll(() => imports.localVideoBodies.length).toBe(1);
      } else {
        await parent.getByRole("button", { name: /^外部来源/ }).click();
        await parent.getByRole("textbox", { name: "来源链接", exact: true }).fill("https://www.bilibili.com/video/BVfixture");
        await parent.getByRole("button", { name: "解析", exact: true }).click();
        await expect.poll(() => imports.videoBodies.length).toBe(1);
      }
      await expect(parent.getByRole("status")).toContainText("关闭窗口不会撤销已提交的导入");
      await parent.getByRole("button", { name: "关闭窗口", exact: true }).click();
      gate.release();
      await expect.poll(() => source === "local" ? imports.localVideoReplies : imports.videoReplies).toBe(1);
      await expect(parent).toHaveCount(0);
      await expect(trigger).toBeFocused();
      if (source === "local") {
        expect(imports.localVideoBodies).toEqual([{ pathname: mode === "playground" ? "/api/import/local/playground/from-paths" : `/api/import/local/series/${SERIES_ID}/from-paths`, body: { source_paths: [IMPORT_PATHS[1], IMPORT_PATHS[2]] } }]);
      } else {
        expect(imports.videoBodies).toEqual([{ url: "https://www.bilibili.com/video/BVfixture", target_series_id: mode === "playground" ? null : SERIES_ID }]);
      }
      expect(imports.previews).toEqual([]);
      expect(imports.commits).toEqual([]);
      expectIsolated(recorded);
    });
  }
}

for (const terminal of ["succeeded", "failed", "cancelled"]) {
  test(`preferences Chaoxing recovers a closed progress stream to ${terminal} through GET instead of importing again`, async ({ page }) => {
    const { recorded, imports } = await mockImportPreferences(page, { courseJobStatus: terminal, courseStreamRejected: terminal === "failed" });
    await page.goto("/");
    await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
    const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
    await parent.getByRole("button", { name: /^外部来源/ }).click();
    await parent.getByRole("button", { name: "ChaoXing", exact: true }).click();
    await parent.getByRole("group", { name: "可导入的超星课程", exact: true }).getByRole("button").first().click();
    await parent.getByRole("button", { name: "导入课程", exact: true }).click();
    await expect.poll(() => imports.jobReads).toBeGreaterThan(0);
    if (terminal === "succeeded") {
      await expect(parent.getByRole("button", { name: "完成", exact: true })).toBeVisible();
      await expect(parent.getByRole("alert")).toHaveCount(0);
    } else if (terminal === "failed") {
      await expect(parent.getByRole("alert")).toContainText("课程资源无法读取");
      await expect(parent.getByRole("button", { name: "导入课程", exact: true })).toBeEnabled();
    } else {
      await expect(parent.getByRole("status")).toContainText("取消");
      await expect(parent.getByRole("button", { name: "导入课程", exact: true })).toBeEnabled();
    }
    await expect(parent.getByRole("progressbar")).toHaveCount(0);
    expect(imports.courses).toHaveLength(1);
    expect(imports.cancellations).toEqual([]);
    expect(imports.eventReads).toBe(1);
    expectIsolated(recorded);
  });
}

test("preferences closing during a recovered Chaoxing status read ignores its late successful reply", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { courseJobStatus: "succeeded", courseJobGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("button", { name: /^外部来源/ }).click();
  await parent.getByRole("button", { name: "ChaoXing", exact: true }).click();
  await parent.getByRole("group", { name: "可导入的超星课程", exact: true }).getByRole("button").first().click();
  await parent.getByRole("button", { name: "导入课程", exact: true }).click();
  await expect.poll(() => imports.jobReads).toBe(1);
  await parent.getByRole("button", { name: "取消导入", exact: true }).click();
  await expect.poll(() => imports.cancellations).toEqual(["import-course-job"]);
  gate.release();
  await expect.poll(() => imports.jobReplies).toBe(1);
  await expect(parent).toHaveCount(0);
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  await expect(parent.getByRole("button", { name: "关闭导入窗口", exact: true })).toBeEnabled();
  await expect(parent.getByRole("button", { name: "完成", exact: true })).toHaveCount(0);
  expect(imports.courses).toHaveLength(1);
  expectIsolated(recorded);
});

test("preferences a committed local import explains that closing cannot undo it and does not resubmit", async ({ page }) => {
  const gate = controlledResponse();
  const { recorded, imports } = await mockImportPreferences(page, { localCommitGate: gate });
  await page.goto("/");
  await page.getByRole("button", { name: IMPORT_TRIGGER_NAME, exact: true }).click();
  const parent = page.getByRole("dialog", { name: "添加系列", exact: true });
  await parent.getByRole("textbox", { name: "系列名称", exact: true }).fill("cookie 提交验证");
  await parent.getByRole("button", { name: /未选择文件/ }).click();
  await parent.getByRole("button", { name: "导入", exact: true }).click();
  await page.getByRole("dialog", { name: "确认导入", exact: true }).getByRole("button", { name: "导入所选视频", exact: true }).click();
  await expect.poll(() => imports.localBodies.length).toBe(1);
  await expect(parent.getByRole("status")).toContainText("关闭窗口不会撤销已提交的导入");
  await expect(parent.getByRole("button", { name: "导入", exact: true })).toBeDisabled();
  await parent.getByRole("button", { name: "关闭窗口", exact: true }).click();
  gate.release();
  await expect.poll(() => imports.localReplies).toBe(1);
  await expect(parent).toHaveCount(0);
  expect(imports.localBodies).toHaveLength(1);
  expect(imports.localBodies[0].storage_mode).toBe("hardlink");
  expectIsolated(recorded);
});

test("preferences mobile category navigation reveals its active item and resets independent body scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 620 });
  const { recorded, preferences } = await mockSettingsPreferences(page);
  await page.goto("/");
  await openAppMenuItem(page, "设置");
  const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
  const navigation = settings.getByRole("navigation", { name: "设置分类", exact: true });
  const general = navigation.getByRole("button", { name: "常规与显示", exact: true });
  await general.focus();
  await page.keyboard.press("ArrowRight");
  const reading = navigation.getByRole("button", { name: "阅读", exact: true });
  await expect(reading).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const ai = navigation.getByRole("button", { name: "AI 总结能力", exact: true });
  await expect(ai).toBeFocused();
  await expect(ai).toHaveAttribute("aria-current", "page");
  const scroller = settings.locator("[data-workspace-settings-scroller]");
  await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expectFullyVisible(settings.getByRole("heading", { name: "AI 总结能力", exact: true }));
  await page.keyboard.press("ArrowRight");
  await expect(settings.getByRole("heading", { name: "对话管理", exact: true })).toBeVisible();
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
  await page.keyboard.press("End");
  const update = navigation.getByRole("button", { name: "应用更新", exact: true });
  await expect(update).toBeFocused();
  await expect(update).toHaveAttribute("aria-current", "page");
  await expectFullyVisible(update, 12);
  expect(await update.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const container = element.closest("nav").getBoundingClientRect();
    return bounds.left >= container.left - 0.5 && bounds.right <= container.right + 0.5;
  })).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/preferences-refined-nav-last-390.png"), animations: "disabled" });
  await page.keyboard.press("ArrowRight");
  await expect(general).toBeFocused();
  await expectFullyVisible(general, 12);
  await expect(navigation.locator('button[tabindex="0"]')).toHaveCount(1);
  await expect(navigation.getByRole("button", { name: "恢复默认设置", exact: true })).toHaveCount(0);
  expect(preferences.writes).toEqual([]);
  expectIsolated(recorded);
});

test("preferences reset and update confirmations isolate Escape and never write when cancelled", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const { recorded, preferences } = await mockSettingsPreferences(page, { updateAvailable: true });
  await page.goto("/");
  const trigger = await openAppMenuItem(page, "设置");
  const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
  await expect(settings).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  const reset = settings.getByRole("button", { name: "恢复默认设置", exact: true });
  await expect(reset).toBeFocused();
  await reset.click();
  const confirmation = page.getByRole("dialog", { name: "恢复默认设置？", exact: true });
  await expectFullyVisible(confirmation, 12);
  await expect(confirmation).toContainText("settings.toml");
  await expect(confirmation).toContainText("模型供应商配置不会被改动");
  const cancel = confirmation.getByRole("button", { name: "取消", exact: true });
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(confirmation.getByRole("button", { name: "确认恢复", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(reset).toBeFocused();
  await settings.getByRole("button", { name: "应用更新", exact: true }).click();
  const update = settings.getByRole("button", { name: "更新", exact: true });
  await update.click();
  const updateConfirmation = page.getByRole("dialog", { name: "确认更新？", exact: true });
  await expectFullyVisible(updateConfirmation, 12);
  await expect(updateConfirmation.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(updateConfirmation).toHaveCount(0);
  await expect(update).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(preferences.writes).toEqual([]);
  expect(preferences.updates).toBe(0);
  expectIsolated(recorded);
});

for (const mask of ["", "sk-previous-••••••"]) {
  test(`preferences hidden cloud ASR key keeps exact typed draft ${mask ? "with a saved mask" : "without a saved mask"}`, async ({ page }) => {
    const { recorded, preferences } = await mockSettingsPreferences(page, { allowAsrSave: true, savedAsrMask: mask });
    await page.goto("/");
    await openAppMenuItem(page, "设置");
    const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
    await settings.getByRole("button", { name: "AI 总结能力", exact: true }).click();
    const secret = settings.getByRole("textbox", { name: "阿里云百炼 API Key", exact: true });
    await expect(secret).toHaveAttribute("type", "password");
    await expect(secret).toHaveValue("");
    await secret.pressSequentially("sk-test-cookie-only");
    await expect(secret).toHaveValue("sk-test-cookie-only");
    await expect(secret).toHaveAttribute("type", "password");
    await page.keyboard.press("Tab");
    await expect.poll(() => preferences.writes.length).toBe(1);
    expect(preferences.writes[0].asr_api_key).toBe("sk-test-cookie-only");
    expect(preferences.writes[0].window_tokens).toBe(1000000);
    expect(preferences.writes[0].asr_provider).toBe("aliyun_bailian");
    expectIsolated(recorded);
  });
}

test("preferences portaled provider and model lists stay above a short settings modal without capturing parent Escape", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 });
  const { recorded, preferences } = await mockSettingsPreferences(page);
  await page.goto("/");
  await openAppMenuItem(page, "设置");
  const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
  await settings.getByRole("button", { name: "模型供应商", exact: true }).click();
  const protocol = settings.getByRole("button", { name: "模型协议", exact: true });
  await protocol.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("listbox");
  await expectFullyVisible(menu, 10);
  const hitIsOption = await menu.getByRole("option").first().evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
  });
  expect(hitIsOption).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/preferences-refined-provider-menu-short-1100.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(protocol).toBeFocused();
  await expect(settings).toBeVisible();
  await protocol.click();
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
  await expect(settings.getByRole("textbox", { name: "API 根地址", exact: true })).toBeFocused();
  await settings.getByRole("button", { name: "探测模型", exact: true }).click();
  const model = settings.getByRole("button", { name: "模型名称", exact: true });
  await expect(model).toBeVisible();
  await model.click();
  await expectFullyVisible(menu, 10);
  await page.keyboard.press("End");
  const lastOption = menu.getByRole("option").last();
  await expect(lastOption).toBeFocused();
  await expectFullyVisible(lastOption, 10);
  await page.setViewportSize({ width: 390, height: 620 });
  await expectFullyVisible(menu, 10);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/preferences-refined-model-menu-mobile-390.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(model).toBeFocused();
  expect(preferences.discoveries).toBe(1);
  expect(preferences.writes).toEqual([]);
  expectIsolated(recorded);
});

test("preferences storage preview replaces the native disclosure without granting deletion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const { recorded, preferences } = await mockSettingsPreferences(page);
  await page.goto("/");
  await openAppMenuItem(page, "设置");
  const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
  await settings.getByRole("button", { name: "存储与缓存", exact: true }).click();
  await settings.getByRole("button", { name: "预览可清理文件", exact: true }).click();
  const disclosure = settings.getByRole("button", { name: "查看完整清单", exact: true });
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(settings.locator("details, summary")).toHaveCount(0);
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await expect(settings.getByText("D:\\data\\checkpoints\\expired-success.json · 2.0 KiB", { exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "确认清理", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(disclosure).toBeFocused();
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  expect(preferences.previews).toBe(1);
  expect(preferences.cleanups).toEqual([]);
  expectIsolated(recorded);
});

test("preferences usage reverse Tab stays inside its initially focused container", async ({ page }) => {
  const recorded = await mockWorkspace(page);
  await page.goto("/");
  const trigger = await openAppMenuItem(page, "用量统计");
  const usage = page.getByRole("dialog", { name: "API 用量统计", exact: true });
  await expect(usage).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expectActionableModalFocus(usage);
  await page.keyboard.press("Escape");
  await expect(usage).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expectIsolated(recorded);
});

for (const reducedMotion of [false, true]) {
  test(`preferences chat drawer keeps its portal menu focus and closes only the requested layer ${reducedMotion ? "reduced motion" : "normal motion"}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 440 });
    await page.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" });
    const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
    await page.goto(`/?series=${SERIES_ID}&video=video-1`);
    const openDrawer = page.getByRole("button", { name: "打开分析助手", exact: true });
    await expect(openDrawer).toBeVisible();
    const originalOverflow = await page.evaluate(() => document.body.style.overflow);
    await openDrawer.click();
    const drawer = page.getByRole("dialog", { name: "分析助手", exact: true });
    await expect(drawer).toBeVisible();
    const menuTrigger = drawer.getByRole("button", { name: "展开对话管理", exact: true });
    await menuTrigger.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "对话管理", exact: true });
    await expectMenuWithinViewport(menu);
    const firstSession = menu.getByRole("menuitemradio").first();
    await expect(firstSession).toBeFocused();
    expect(await menu.evaluate((element) => Number(getComputedStyle(element).zIndex)))
      .toBeGreaterThan(await drawer.evaluate((element) => Number(getComputedStyle(element).zIndex)));
    expect(await firstSession.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2));
    })).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/preferences-refined-chat-menu-390-${reducedMotion ? "reduce" : "normal"}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(menuTrigger).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(menu.getByRole("menuitem", { name: "新建话题", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expectActionableModalFocus(drawer);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(openDrawer).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe(originalOverflow);
    expectIsolated(recorded);
  });
}

for (const presentation of [{ width: 1440, height: 900, dark: false }, { width: 390, height: 844, dark: false }, { width: 1024, height: 900, dark: true }]) {
  test(`content tools visual acceptance ${presentation.width} ${presentation.dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width: presentation.width, height: presentation.height });
    const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
    await page.goto(`/?series=${SERIES_ID}&video=video-1`);
    if (presentation.dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
    const prefix = process.env.COOKIE_UI_BASELINE ? "content-before" : "content-refined";
    const suffix = `${presentation.width}-${presentation.dark ? "dark" : "light"}`;
    await page.getByRole("tab", { name: "知识卡片", exact: true }).click();
    await expect(page.getByRole("heading", { name: TOOL_CARDS[0].title, exact: true })).toBeVisible();
    const cards = page.getByRole("article").filter({ has: page.locator("h3") });
    await expect(cards).toHaveCount(3);
    expect(await cards.first().evaluate((card) => card.closest(".grid").scrollWidth <= card.closest(".grid").clientWidth)).toBe(true);
    for (const card of await cards.all()) expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const gridColumns = await cards.first().evaluate((card) => ({ width: card.parentElement.clientWidth, count: getComputedStyle(card.parentElement).gridTemplateColumns.split(" ").length }));
    expect(gridColumns.count).toBe(gridColumns.width >= 760 ? 2 : 1);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-cards-${suffix}.png`), animations: "disabled" });
    await page.getByRole("tab", { name: "笔记", exact: true }).click();
    const note = page.getByRole("button").filter({ hasText: TOOL_NOTE_TITLE });
    await expect(note).toBeVisible();
    await expect(page.getByText("共 2 条记录", { exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "阅读操作", exact: true })).toHaveCount(0);
    expect(await note.innerText()).not.toMatch(/\[\[IMG:|##|\*\*|```/);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-notes-${suffix}.png`), animations: "disabled" });
    await note.click();
    await expect(page.getByRole("heading", { level: 2, name: TOOL_NOTE_TITLE, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    for (const name of ["编辑", "删除笔记"]) {
      const action = page.getByRole("button", { name, exact: true });
      await expect(action).toContainText(name === "删除笔记" ? "删除" : name);
      expect(await action.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(40);
    }
    await expect(page.getByRole("heading", { name: "核心机制", exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "阅读操作", exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "视频画面（00:12）", exact: true })).toBeVisible();
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-note-detail-${suffix}.png`), animations: "disabled" });
    await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
    await expect(page.getByRole("heading", { name: "从发现到通信", exact: true })).toBeVisible();
    const userMessage = page.locator('[id^="chat-message-"]').filter({ hasText: TOOL_CHAT_PROMPT });
    await expect(userMessage).toHaveCount(1);
    const userBubble = userMessage.locator(".whitespace-pre-wrap");
    await expect(userBubble).toHaveText(TOOL_CHAT_PROMPT, { useInnerText: false });
    expect(await userBubble.evaluate((bubble) => ({ whitespace: getComputedStyle(bubble).whiteSpace, wrap: getComputedStyle(bubble).overflowWrap, overflow: bubble.scrollWidth > bubble.clientWidth + 1 }))).toEqual({ whitespace: "pre-wrap", wrap: "anywhere", overflow: false });
    await userMessage.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-chat-${suffix}.png`), animations: "disabled" });
    await page.getByRole("button", { name: "展开对话管理", exact: true }).click();
    await expectMenuWithinViewport(page.getByRole("menu", { name: "对话管理", exact: true }));
    await expect(page.getByRole("menuitemradio")).toHaveCount(18);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-sessions-${suffix}.png`), animations: "disabled" });
    expectIsolated(recorded);
  });
}

test("content tools remain usable inside narrow desktop split panes", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  const recorded = await mockWorkspace(page, { populatedTools: true });
  await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-layout:video", JSON.stringify({
    version: 2, sidebarWidth: 300, chatDrawerWidth: 480,
    studioLayout: { type: "split", direction: "row", children: ["knowledge-cards::narrow", "ai-chat::narrow"], splitPercentage: 35 },
    panelTools: {},
  })));
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=knowledge-cards`);
  await expect(page.getByRole("heading", { name: TOOL_CARDS[0].title, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "从发现到通信", exact: true })).toBeVisible();
  const firstCard = page.getByRole("article").filter({ has: page.getByRole("heading", { name: TOOL_CARDS[0].title, exact: true }) });
  const grid = await firstCard.evaluate((card) => ({ width: card.parentElement.clientWidth, columns: getComputedStyle(card.parentElement).gridTemplateColumns.split(" ").length }));
  expect(grid.width).toBeLessThan(760);
  expect(grid.columns).toBe(1);
  const userMessage = page.locator('[id^="chat-message-"]').filter({ hasText: TOOL_CHAT_PROMPT });
  await userMessage.scrollIntoViewIfNeeded();
  const prefix = process.env.COOKIE_UI_BASELINE ? "content-before" : "content-refined";
  await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-split-1440.png`), animations: "disabled" });
  await page.getByRole("button", { name: "展开对话管理", exact: true }).click();
  await expectMenuWithinViewport(page.getByRole("menu", { name: "对话管理", exact: true }));
  await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/${prefix}-split-sessions-1440.png`), animations: "disabled" });
  expectIsolated(recorded);
});

test("content tools session menu preserves natural keyboard order and remains visible in a short split pane", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  const recorded = await mockWorkspace(page, { populatedTools: true });
  await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-layout:video", JSON.stringify({
    version: 2, sidebarWidth: 300, chatDrawerWidth: 480,
    studioLayout: { type: "split", direction: "column", children: ["overview::content", "ai-chat::content"], splitPercentage: 60 }, panelTools: {},
  })));
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const trigger = page.getByRole("button", { name: "展开对话管理", exact: true });
  await expect(trigger).toBeVisible();
  await trigger.evaluate((button) => {
    const before = document.createElement("button");
    before.textContent = "会话之前的键盘控件";
    const after = document.createElement("button");
    after.textContent = "会话之后的键盘控件";
    button.before(before);
    button.after(after);
  });
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "对话管理", exact: true });
  await expectMenuWithinViewport(menu);
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("End");
  const newTopic = menu.getByRole("menuitem", { name: "新建话题", exact: true });
  await expect(newTopic).toBeFocused();
  expect(await newTopic.evaluate((item) => { const bounds = item.getBoundingClientRect(); const menuBounds = item.closest('[role="menu"]').getBoundingClientRect(); return bounds.top >= menuBounds.top && bounds.bottom <= menuBounds.bottom; })).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/content-refined-short-sessions-1440.png"), animations: "disabled" });
  await page.keyboard.press("Tab");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("button", { name: "会话之后的键盘控件", exact: true })).toBeFocused();
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("button", { name: "会话之前的键盘控件", exact: true })).toBeFocused();
  await trigger.focus();
  await page.keyboard.press("ArrowUp");
  await expect(newTopic).toBeFocused();
  await page.keyboard.press("ArrowUp");
  const lastSession = menu.getByRole("menuitemradio").last();
  await expect(lastSession).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect.poll(() => recorded.contentTools.recoveries.includes("discussion-17")).toBe(true);
  await trigger.click();
  await expect(menu.getByRole("menuitemradio").last()).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 390, height: 440 });
  await page.getByRole("button", { name: "AI 对话", exact: true }).click();
  await trigger.click();
  await expectMenuWithinViewport(menu);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/content-refined-short-sessions-390.png"), animations: "disabled" });
  await page.getByRole("button", { name: "收起对话管理", exact: true }).click();
  await expect(menu).toHaveCount(0);
  expectIsolated(recorded);
});

test("content tools mindmap read errors recover by GET and do not generate again", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true, mindmapReadFailure: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "思维导图", exact: true }).click();
  await expect(page.getByRole("heading", { name: "导图读取失败", exact: true })).toBeVisible();
  const initialVideoReads = recorded.contentTools.mindmapReads;
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/content-refined-mindmap-read-error-390.png"), animations: "disabled" });
  recorded.restoreMindmapRead();
  await page.getByRole("button", { name: "重新读取导图", exact: true }).click();
  await expect(page.getByRole("button", { name: "展开导图工具", exact: true })).toBeVisible();
  expect(recorded.contentTools.mindmapReads).toBe(initialVideoReads + 1);
  await page.getByRole("button", { name: "展开导图工具", exact: true }).click();
  await expect(page.getByRole("group", { name: "导图工具", exact: true })).toBeVisible();
  const depth = page.getByRole("button", { name: "生成层级", exact: true });
  await depth.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(depth).toBeFocused();
  await expect(page.getByRole("group", { name: "导图工具", exact: true })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "重新生成思维导图", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "展开导图工具", exact: true })).toBeFocused();
  await expect(page.getByRole("group", { name: "导图工具", exact: true })).toBeHidden();
  await expectMindmapLayout(page);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/content-refined-mindmap-390.png"), animations: "disabled" });
  recorded.contentTools.mindmapFailure = true;
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: "整个系列", exact: true }).click();
  await page.getByRole("tab", { name: "全局思维导图", exact: true }).click();
  await expect(page.getByRole("heading", { name: "系列导图读取失败", exact: true })).toBeVisible();
  const initialSeriesReads = recorded.contentTools.seriesMindmapReads;
  recorded.restoreMindmapRead();
  await page.getByRole("button", { name: "重新读取系列导图", exact: true }).click();
  await expect(page.getByRole("button", { name: "展开导图工具", exact: true })).toBeVisible();
  expect(recorded.contentTools.seriesMindmapReads).toBe(initialSeriesReads + 1);
  await page.getByRole("button", { name: "展开导图工具", exact: true }).click();
  await expect(page.getByRole("group", { name: "导图工具", exact: true })).toBeVisible();
  for (const label of ["生成层级", "重新生成全局思维导图", "导出 SVG"]) {
    const button = page.getByRole("button", { name: label, exact: true });
    const bounds = await button.evaluate((element) => ({ width: element.offsetWidth, height: element.offsetHeight }));
    expect(bounds.width).toBeGreaterThanOrEqual(40);
    expect(bounds.height).toBeGreaterThanOrEqual(40);
  }
  await expectMindmapLayout(page);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/content-refined-series-mindmap-390.png"), animations: "disabled" });
  expectIsolated(recorded);
});

for (const dark of [false, true]) {
  test(`content tools note editors keep visible keyboard focus and unmodified Markdown ${dark ? "dark" : "light"}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
    await page.goto(`/?series=${SERIES_ID}&video=video-1`);
    if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.getByRole("tab", { name: "笔记", exact: true }).click();
    await page.getByRole("button", { name: "记笔记", exact: true }).click();
    const title = page.getByRole("textbox", { name: "新笔记标题", exact: true });
    await title.focus();
    await expect(title).toBeFocused();
    expect(await title.evaluate((field) => field.matches(":focus-visible") && getComputedStyle(field).boxShadow !== "none")).toBe(true);
    await page.keyboard.press("Tab");
    const body = page.getByRole("textbox", { name: "新笔记正文", exact: true });
    await expect(body).toBeFocused();
    expect(await body.evaluate((field) => field.matches(":focus-visible") && getComputedStyle(field).boxShadow !== "none")).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/content-refined-note-focus-${dark ? "dark" : "light"}-390.png`), animations: "disabled" });
    await page.getByRole("button", { name: "返回列表", exact: true }).click();
    await page.getByRole("button").filter({ hasText: TOOL_NOTE_TITLE }).click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    const editing = page.getByRole("textbox", { name: "笔记正文", exact: true });
    await expect(editing).toHaveValue(TOOL_NOTE_CONTENT);
    await editing.focus();
    expect(await editing.evaluate((field) => field.matches(":focus-visible") && getComputedStyle(field).boxShadow !== "none")).toBe(true);
    expectIsolated(recorded);
  });
}

for (const width of [320, 390]) {
  test(`content note save stays reachable with a short viewport and preserves failed drafts ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 540 });
    const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
    const writes = [];
    let releaseSave;
    const pendingSave = new Promise((resolve) => { releaseSave = resolve; });
    await page.route(`**/api/videos/${SERIES_ID}/video-1/notes`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const body = route.request().postDataJSON();
      writes.push(body);
      if (writes.length === 1) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "保存暂不可用" }) });
      await pendingSave;
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ id: "new-note", ...body, created_at: CREATED_AT, updated_at: CREATED_AT, version: 1 }) });
    });
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=notes`);
    await page.getByRole("button", { name: "记笔记", exact: true }).click();
    const title = page.getByRole("textbox", { name: "新笔记标题", exact: true });
    const body = page.getByRole("textbox", { name: "新笔记正文", exact: true });
    await title.fill("小屏笔记草稿");
    await body.fill("## 保留原始 Markdown\n\n" + "第一步保留观察结果。\n".repeat(40));
    const toolbar = page.getByRole("group", { name: "笔记操作", exact: true });
    const save = toolbar.getByRole("button", { name: "保存笔记", exact: true });
    await expect(save).toBeEnabled();
    await page.locator(".workspace-reading-body").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const assertReachable = async () => {
      expect(await toolbar.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const buttons = [...element.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
        return bounds.left >= 0 && bounds.right <= window.innerWidth && bounds.top >= 0 && bounds.bottom <= window.innerHeight
          && buttons.every((button) => button.height >= 40 && Math.abs(button.top - buttons[0].top) < 1);
      })).toBe(true);
      expect(await save.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
      })).toBe(true);
      expect(await page.locator(".workspace-notes-detail").evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    };
    await assertReachable();
    await toolbar.getByRole("button", { name: "返回列表", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    expect(await save.evaluate((element) => element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none")).toBe(true);
    await page.keyboard.press("Enter");
    const error = page.locator(".workspace-notes-controls").getByRole("alert");
    await expect(error).toContainText("内容仍保留");
    await expect(body).toHaveValue(/## 保留原始 Markdown/);
    await assertReachable();
    await page.screenshot({ path: testInfo.outputPath(`note-save-error-${width}.png`), animations: "disabled" });
    await save.click();
    await expect(save).toHaveText("正在保存");
    await expect(save).toHaveAttribute("aria-busy", "true");
    await expect(save).toBeDisabled();
    await expect(body).toBeDisabled();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    await assertReachable();
    await page.screenshot({ path: testInfo.outputPath(`note-saving-${width}.png`), animations: "disabled" });
    releaseSave();
    await expect(page.getByRole("heading", { name: "全部笔记", exact: true })).toBeVisible();
    const saved = page.getByRole("button").filter({ hasText: "小屏笔记草稿" });
    await expect(saved).toBeVisible();
    await saved.click();
    await toolbar.getByRole("button", { name: "返回列表", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(toolbar.getByRole("button", { name: "编辑", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(toolbar.getByRole("button", { name: "删除笔记", exact: true })).toBeFocused();
    expect(await toolbar.evaluate((element) => {
      const buttons = [...element.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
      return buttons.every((button) => button.height >= 40 && button.left >= 0 && button.right <= window.innerWidth && Math.abs(button.top - buttons[0].top) < 1);
    })).toBe(true);
    await toolbar.getByRole("button", { name: "编辑", exact: true }).click();
    // The existing API view model trims the response's outer whitespace; internal Markdown remains intact.
    await expect(page.getByRole("textbox", { name: "笔记正文", exact: true })).toHaveValue(writes[0].content.trim());
    await expect(toolbar.getByRole("button", { name: "保存修改", exact: true })).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`note-edit-${width}.png`), animations: "disabled" });
    expectIsolated(recorded);
  });
}

async function expectMenuWithinViewport(menu) {
  await expect(menu).toBeVisible();
  await expect.poll(() => menu.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.left >= 15.5 && bounds.top >= 15.5
      && bounds.right <= window.innerWidth - 15.5
      && bounds.bottom <= window.innerHeight - 15.5;
  })).toBe(true);
  expect(await menu.evaluate((element) => element.parentElement === document.body)).toBe(true);
}

async function openPractice(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "打开 ROS 2 集成课程", exact: true }).click();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByText("先选择一个视频", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: VIDEO_TITLE, exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
}

async function expectCitationPlayback(page, seconds = 12) {
  await expect(page.getByRole("tab", { name: "视频预览", exact: true })).toHaveAttribute("aria-selected", "true");
  const video = page.locator("video:visible").first();
  await expect(video).toBeVisible();
  await expect.poll(() => video.evaluate((element) => element.currentTime)).toBeCloseTo(seconds, 0);
  await video.evaluate((element) => element.pause());
  await expect(page.getByText(SOURCE_TEXT, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^返回(?:AI 概括|学习检验|AI 对话|分析助手|AI 整理逐字稿)$/ })).toHaveCount(0);
}

test("real workspace seeks practice citations without opening their transcript", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { citationPreview: true });
  await openPractice(page);
  const citationMarker = page.locator("a.citation-marker:visible").first();
  await expect(citationMarker).toBeVisible();
  await citationMarker.click();
  await expectCitationPlayback(page);
  expect(recorded.reading.sources).toHaveLength(0);
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${NEXT_VIDEO_TITLE}`, exact: true }).click();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("button", { name: "生成练习题", exact: true })).toBeVisible();
  await expect(page.getByText("第一课理解检验", { exact: true })).toHaveCount(0);
  expectIsolated(recorded);
});

test("real workspace keeps explicit source buttons on transcript while chat citations seek playback", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { citationPreview: true });
  await openPractice(page);
  await page.getByRole("button", { name: "回看出处 · 0:12", exact: true }).click();
  await expect(page.getByText(SOURCE_TEXT, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
  await page.getByRole("button", { name: "返回视频工具", exact: true }).click();
  await page.getByRole("button", { name: "对话聊天", exact: true }).click();
  const explicitSourceReads = recorded.reading.sources.length;
  await page.locator("a.citation-marker").first().click();
  await expectCitationPlayback(page);
  expect(recorded.reading.sources).toHaveLength(explicitSourceReads);
  expectIsolated(recorded);
});

test("real mobile workspace uses an existing transcript pane and returns to practice", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { withOverview: true });
  await openPractice(page);
  await page.getByRole("button", { name: "回看出处 · 0:12", exact: true }).click();
  await expect(page.getByText(SOURCE_TEXT, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "返回学习检验", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-app-citation-390.png") });
  await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  expectIsolated(recorded);
});

test("real workspace closes the chat drawer to seek its series citation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { citationPreview: true });
  await page.goto("/");
  await page.getByRole("button", { name: "打开 ROS 2 集成课程", exact: true }).click();
  await page.getByRole("button", { name: "打开分析助手", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "分析助手", exact: true });
  await drawer.locator("a.citation-marker").click();
  await expect(drawer).not.toBeVisible();
  await expectCitationPlayback(page);
  expect(recorded.reading.sources).toHaveLength(0);
  expectIsolated(recorded);
});

test("real workspace seeks an AI summary citation without contaminating the next video", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { citationPreview: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.locator("a.citation-marker").first().click();
  await expectCitationPlayback(page);
  expect(recorded.reading.sources).toHaveLength(0);
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${NEXT_VIDEO_TITLE}`, exact: true }).click();
  await expectCitationPlayback(page, 0);
  await expect(page.getByRole("button", { name: "返回视频工具", exact: true })).toBeVisible();
  expectIsolated(recorded);
});

test("real workspace polls model verification into readiness without another download", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { ragDownloading: true });
  await page.goto("/");
  await openAppMenuItem(page, "设置");
  await page.getByRole("button", { name: "下载管理", exact: true }).click();
  await expect(page.getByText("正在校验已下载文件", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "嵌入模型 下载进度" })).not.toHaveAttribute("aria-valuenow");
  await expect(page.getByText("D:\\models\\embedding", { exact: true })).toBeVisible();
  recorded.finishModelDownload();
  await expect(page.getByText("校验完成，可开始检索", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "已就绪", exact: true })).toHaveCount(2);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  expectIsolated(recorded);
});

for (const terminalStatus of ["cancelled", "completed"]) {
  test(`real workspace recovers ASR after a closed stream and clears ${terminalStatus} progress`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const recorded = await mockWorkspace(page, { asrRecovery: true });
    await page.goto("/");
    await openAppMenuItem(page, "设置");
    await page.getByRole("button", { name: "AI 总结能力", exact: true }).click();
    await expect(page.getByText("D:\\models\\faster-whisper-small", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "下载", exact: true }).click();
    await page.getByRole("button", { name: "确认下载?", exact: true }).click();
    await expect(page.getByRole("progressbar", { name: "Small 下载进度", exact: true })).toBeVisible();
    await expect.poll(() => recorded.asr.streamRequests).toBe(1);
    await expect.poll(() => recorded.asr.pollsAfterStream).toBeGreaterThan(0);
    await page.getByRole("button", { name: "取消下载", exact: true }).click();
    await expect(page.getByRole("button", { name: "取消中", exact: true })).toBeDisabled();
    await expect(page.getByText("等待当前操作安全退出", { exact: true })).toBeVisible();
    const pollsBeforeTerminal = recorded.asr.pollsAfterStream;
    recorded.finishAsrDownload(terminalStatus);
    await expect.poll(() => recorded.asr.pollsAfterStream).toBeGreaterThan(pollsBeforeTerminal);
    await expect(page.getByRole("progressbar", { name: "Small 下载进度", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "取消中", exact: true })).toHaveCount(0);
    if (terminalStatus === "completed") {
      await expect(page.getByText("本地模型校验完成", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "使用", exact: true })).toBeVisible();
    } else {
      await expect(page.getByText("已取消，保留可续传文件", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "下载", exact: true })).toBeVisible();
    }
    expect(recorded.asr.downloadRequests).toBe(1);
    expect(recorded.asr.cancelRequests).toBe(1);
    expect(recorded.asr.streamRequests).toBe(1);
    expect(recorded.asr.settingsWrites).toBe(0);
    expectIsolated(recorded);
  });
}

test("real workspace preserves a new practice draft through history and browser reload", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page);
  await openPractice(page);
  await page.getByRole("button", { name: "再答一次", exact: true }).click();
  await page.getByRole("textbox", { name: "第 1 题的回答" }).fill("这是写到一半的新一轮解释，不应被历史覆盖。");
  await page.getByRole("button", { name: /作答记录 ·/ }).click();
  await page.getByRole("combobox", { name: "选择作答记录" }).selectOption("attempt-1");
  await expect(page.getByText("通过分布式发现。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "继续草稿", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "第 1 题的回答" })).toHaveValue("这是写到一半的新一轮解释，不应被历史覆盖。");
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "第 1 题的回答" })).toHaveValue("这是写到一半的新一轮解释，不应被历史覆盖。");
  await expect(page.getByRole("region", { name: "评阅结果" })).toHaveCount(0);
  expectIsolated(recorded);
});

test("real mobile workspace recovers completed practice reads without paying twice", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { practiceRecovery: true });
  await openPractice(page);
  await page.getByRole("button", { name: "再答一次", exact: true }).click();
  await page.getByRole("textbox", { name: "第 1 题的回答" }).fill("DDS 负责节点发现，并支持无中心通信。");
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  const recovery = page.getByRole("status", { name: "恢复已提交结果", exact: true });
  await expect(recovery).toBeVisible();
  await expect(page.getByRole("textbox", { name: "第 1 题的回答" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "提交并查看反馈", exact: true })).toBeDisabled();
  await recovery.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-read-recovery-390.png") });
  const retryResult = page.getByRole("button", { name: "重新读取反馈", exact: true });
  await expect(retryResult).toBeEnabled();
  await expect(page.getByRole("alert")).toContainText("临时无法读取已完成反馈");
  await retryResult.click();
  await expect.poll(() => recorded.practice.resultReads).toBeGreaterThan(1);
  expect(recorded.practice.submissions).toHaveLength(1);
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(recovery).toBeVisible();
  await expect(retryResult).toBeEnabled();
  await expect(page.getByRole("alert")).toContainText("临时无法读取已完成反馈");
  recorded.restorePracticeResult();
  await retryResult.click();
  await expect(page.getByText("已经恢复这次评阅，不需要再次提交。", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  await expect(recovery).toHaveCount(0);
  expect(recorded.practice.submissions).toHaveLength(1);
  expectIsolated(recorded);
});

test("real workspace changes summary style only after explicit regeneration confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "生成偏好", exact: true }).click();
  await page.getByRole("combobox", { name: "AI 概括生成模式", exact: true }).selectOption("detailed");
  expect(recorded.aiSummary.requests).toHaveLength(0);
  const regenerate = page.locator("[data-workspace-pane-id]").getByRole("button", { name: "重新生成 AI 概括", exact: true });
  await regenerate.click();
  const confirmation = page.getByRole("dialog", { name: "重新生成 AI 概括？", exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(recorded.aiSummary.requests).toHaveLength(0);
  await regenerate.click();
  await confirmation.getByRole("button", { name: "确认生成课程讲义", exact: true }).click();
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toEqual([{ template: "detailed", request_id: expect.any(String) }]);
  expect(recorded.aiSummary.jobReads).toBeGreaterThan(0);
  expectIsolated(recorded);
});

test("summary learning modes keeps only lecture and revision across mobile and sidebar entries", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, focusMode: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  const picker = page.getByRole("combobox", { name: "AI 概括生成模式", exact: true });
  await expect(picker).toHaveValue("detailed");
  expect(await picker.locator("option").allTextContents()).toEqual(["课程讲义", "快速回顾"]);
  await expect(page.getByText(/保留概念解释、推导步骤、例子和图片说明/)).toBeVisible();
  await expect(page.getByRole("region", { name: "写法建议" })).toHaveCount(0);
  await picker.selectOption("minimal");
  expect(recorded.aiSummary.requests).toHaveLength(0);
  await page.screenshot({ path: path.resolve("../../.cache/deploy/core-tools-20261129-r22/summary/modes-mobile-390.png"), animations: "disabled" });
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: "选择 AI 概括模式（当前：快速回顾）", exact: true }).click();
  const menu = page.getByRole("menu", { name: /选择 AI 概括模式/ });
  expect(await menu.getByRole("menuitemradio").allTextContents()).toEqual(["课程讲义", "快速回顾"]);
  await menu.getByRole("menuitemradio", { name: "课程讲义", exact: true }).click();
  expect(recorded.aiSummary.requests).toHaveLength(0);
  await page.getByRole("button", { name: "收起列表", exact: true }).click();
  await expect(picker).toHaveValue("detailed");
  await picker.selectOption("minimal");
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect.poll(() => recorded.aiSummary.requests.length).toBe(1);
  expect(recorded.aiSummary.requests[0]).toEqual({ template: "minimal", request_id: expect.any(String) });
  expectIsolated(recorded);
});

test("summary learning modes resumes a legacy template with its original identity", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, focusMode: true });
  const original = { template: "tutorial", request_id: "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5" };
  await page.addInitScript(({ seriesId, original }) => {
    localStorage.setItem("vsummary:local-installation:vsummary.ai-summary.pending", JSON.stringify({
      [`${seriesId}/video-1`]: { seriesId, videoId: "video-1", template: original.template, requestId: original.request_id, phase: "uncertain" },
    }));
  }, { seriesId: SERIES_ID, original });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  const picker = page.getByRole("combobox", { name: "AI 概括生成模式", exact: true });
  await expect(picker).toHaveValue("tutorial");await expect(picker).toBeDisabled();
  await expect(page.getByRole("region", { name: "AI 概括恢复" })).toContainText("原生成模式：操作教程");
  expect(recorded.aiSummary.requests).toHaveLength(0);
  await page.screenshot({ path: path.resolve("../../.cache/deploy/core-tools-20261129-r22/summary/modes-legacy-320.png"), animations: "disabled" });
  await page.getByRole("button", { name: "使用原请求恢复", exact: true }).click();
  await expect.poll(() => recorded.aiSummary.requests.length).toBe(1);
  expect(recorded.aiSummary.requests).toEqual([original]);
  expectIsolated(recorded);
});

for (const width of [1440, 390, 320]) {
  test(`summary learning modes import defaults to a full lecture at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 680 : 900 });
    const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, focusMode: true });
    const imports = [];
    await page.route("**/api/import/**", async (route) => {
      const request = route.request(), pathname = new URL(request.url()).pathname;
      if (request.method() === "POST" && pathname === "/api/import/local/select") {
        return route.fulfill({ json: { source_paths: [IMPORT_PATHS[1]], hardlink_available: true } });
      }
      if (request.method() === "POST" && pathname === `/api/import/local/series/${SERIES_ID}/from-paths`) {
        imports.push(request.postDataJSON());
        return route.fulfill({ json: [{ id: "video-1", title: VIDEO_TITLE, series_id: SERIES_ID }] });
      }
      return route.fallback();
    });
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
    await expect(page.getByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("detailed");
    if (width < 768) await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
    await page.getByRole("button", { name: "添加视频", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "添加视频到 ROS 2 集成课程", exact: true });
    await dialog.getByRole("button", { name: /未选择文件/ }).click();
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    const choices = dialog.getByRole("radiogroup", { name: "生成模式", exact: true });
    await expect(choices).toBeVisible();
    await expect(choices.getByRole("radio")).toHaveCount(2);
    const lecture = choices.getByRole("radio", { name: /^课程讲义/ });
    await expect(lecture).toHaveAttribute("aria-checked", "true");
    expect(recorded.aiSummary.requests).toHaveLength(0);
    await lecture.focus();
    await page.keyboard.press("ArrowRight");
    await expect(choices.getByRole("radio", { name: /^快速回顾/ })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(lecture).toBeFocused();
    expect(recorded.aiSummary.requests).toHaveLength(0);
    const generate = dialog.getByRole("button", { name: "开始生成概括", exact: true });
    await expectFullyVisible(generate);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/deploy/core-tools-20261129-r22/summary/modes-import-${width}.png`), animations: "disabled" });
    await generate.click();
    await expect.poll(() => recorded.aiSummary.requests.length).toBe(1);
    expect(recorded.aiSummary.requests).toEqual([{ template: "detailed", request_id: expect.any(String) }]);
    expect(imports).toEqual([{ source_paths: [IMPORT_PATHS[1]] }]);
    expectIsolated(recorded);
  });
}

test("real mobile practice explains rubric evidence and navigates to its verified source", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { rubricFeedback: true });
  await openPractice(page);
  await page.getByText("逐项评分依据 · 1 个要点", { exact: true }).click();
  await expect(page.getByText("你的作答依据（原话）", { exact: true })).toBeVisible();
  await expect(page.getByText("分布式发现", { exact: true })).toBeVisible();
  await expect(page.getByText("节点通过发现协议互相识别", { exact: true })).toBeVisible();
  const source = page.getByRole("button", { name: "原评分点出处 · 0:12", exact: true });
  await source.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-rubric-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await source.click();
  await expect(page.getByText(SOURCE_TEXT, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  expectIsolated(recorded);
});

test("real mobile practice opens the contradictory review source instead of the original rubric timestamp", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { groundingFeedback: true });
  await openPractice(page);
  await page.getByText("逐项评分依据 · 1 个要点", { exact: true }).click();
  const grounding = page.getByRole("region", { name: "本次复核依据", exact: true });
  await expect(grounding).toContainText(COUNTER_SOURCE_TEXT);
  await expect(grounding).toContainText("原文与这一评分条件存在冲突");
  const oldExamples = page.getByText("原题给出的表达（待复核，非正确答案）", { exact: true });
  await expect(oldExamples).toBeVisible();
  await expect(page.getByText("使用中位数计算结果", { exact: true })).toBeHidden();
  await expect(page.getByText(/可接受的等价表达举例/)).toHaveCount(0);
  await oldExamples.click();
  await expect(page.getByText("使用中位数计算结果", { exact: true })).toBeVisible();
  await expect(page.getByText(/不应作为标准答案或背诵依据/)).toBeVisible();
  await oldExamples.click();
  await expect(page.getByRole("button", { name: "原评分点出处 · 0:00", exact: true })).toBeVisible();
  const source = grounding.getByRole("button", { name: "复核原文 · 0:40", exact: true });
  await source.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-grounding-counterexample-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await source.click();
  await expect(page.locator('[aria-current="time"]').filter({ hasText: COUNTER_SOURCE_TEXT })).toBeVisible();
  await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  expect(recorded.practice.generations).toHaveLength(0);
  expect(recorded.practice.submissions).toHaveLength(0);
  expectIsolated(recorded);
});

test("real workspace retains its first generated summary when the follow-up tools read fails", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summaryToolsFailure: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByText("尚未生成 AI 概括", { exact: true })).toBeVisible();
  const failedToolsRead = page.waitForResponse((response) => response.url().endsWith(`/api/videos/${SERIES_ID}/video-1/tools`) && response.status() === 503);
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await failedToolsRead;
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible();
  await expect(page.getByText("尚未生成 AI 概括", { exact: true })).toHaveCount(0);
  await expect(page.locator("[data-workspace-pane-id]").getByRole("button", { name: "重新生成 AI 概括", exact: true })).toBeEnabled();
  expect(recorded.aiSummary.requests).toEqual([{ template: "detailed", request_id: expect.any(String) }]);
  expect(recorded.aiSummary.failedToolsReads).toBeGreaterThan(0);
  await expect(page.getByText("已生成，但部分结果读取失败", { exact: true })).toBeVisible();
  recorded.aiSummary.failTools = false;
  const restoredToolsRead = page.waitForResponse((response) => response.url().endsWith(`/api/videos/${SERIES_ID}/video-1/tools`) && response.status() === 200);
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await restoredToolsRead;
  await expect(page.getByText("已生成，但部分结果读取失败", { exact: true })).toHaveCount(0);
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  expectIsolated(recorded);
});

test("real workspace resumes an unread AI summary after browser reload without generating twice", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summaryReadFailure: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect(page.getByText("任务已完成，正在重新读取概括；不会重复调用 AI，请勿重新生成。", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  const jobReadsBeforeReload = recorded.aiSummary.jobReads;
  await page.reload();
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect.poll(() => recorded.aiSummary.jobReads).toBeGreaterThan(jobReadsBeforeReload);
  await expect(page.getByText("任务已完成，正在重新读取概括；不会重复调用 AI，请勿重新生成。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "正在生成", exact: true })).toBeDisabled();
  recorded.restoreSummaryResult();
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.locator("[data-workspace-pane-id]").getByRole("button", { name: "重新生成 AI 概括", exact: true })).toBeEnabled();
  expect(recorded.aiSummary.requests).toEqual([{ template: "detailed", request_id: expect.any(String) }]);
  expectIsolated(recorded);
});

test("real mobile workspace restores the same uncertain request after a lost response and reload", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summarySubmissionFailure: "lost-response" });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("combobox", { name: "AI 概括生成模式", exact: true }).selectOption("detailed");
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect(page.getByText("生成请求待确认", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "使用原请求恢复", exact: true })).toBeEnabled();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  const original = recorded.aiSummary.requests[0];
  expect(original).toEqual({ template: "detailed", request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  await page.reload();
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByText("生成请求待确认", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "AI 概括生成模式", exact: true })).toHaveValue("detailed");
  await expect(page.getByRole("combobox", { name: "AI 概括生成模式", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "请先恢复原请求", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "清除本地恢复记录", exact: true })).toHaveCount(0);
  expect(recorded.aiSummary.requests).toHaveLength(1);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/ai-summary-uncertain-390.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "使用原请求恢复", exact: true }).click();
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toEqual([original, original]);
  expect(recorded.aiSummary.logicalJobs.size).toBe(1);
  expectIsolated(recorded);
});

test("real workspace pauses a missing job, preserves old content and clears only after confirmation", async ({ page }) => {
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryJobStatus: 404 });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  const regenerate = page.locator("[data-workspace-pane-id]").getByRole("button", { name: "重新生成 AI 概括", exact: true });
  await regenerate.click();
  await page.getByRole("button", { name: "确认生成课程讲义", exact: true }).click();
  await expect(page.getByText("任务同步已暂停", { exact: true })).toBeVisible();
  await expect(page.getByText("课程解释了分布式发现", { exact: false })).toBeVisible();
  const pausedReads = recorded.aiSummary.jobReads;
  await page.waitForTimeout(4500);
  expect(recorded.aiSummary.jobReads).toBe(pausedReads);
  await page.getByRole("button", { name: "重新检查任务", exact: true }).click();
  await expect.poll(() => recorded.aiSummary.jobReads).toBeGreaterThan(pausedReads);
  await expect(page.getByText("任务同步已暂停", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清除本地恢复记录", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "仅清除本地恢复记录？", exact: true });
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(regenerate).toBeDisabled();
  await page.getByRole("button", { name: "清除本地恢复记录", exact: true }).click();
  await confirmation.getByRole("button", { name: "确认清除本地记录", exact: true }).click();
  await expect(regenerate).toBeEnabled();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  await page.reload();
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByText("任务同步已暂停", { exact: true })).toHaveCount(0);
  expect(recorded.aiSummary.requests).toHaveLength(1);
  expectIsolated(recorded);
});

test("real workspace pauses forbidden job reads and resumes with GET after permission recovery", async ({ page }) => {
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summaryJobStatus: 403 });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect(page.getByText("等待恢复访问权限", { exact: true })).toBeVisible();
  const pausedReads = recorded.aiSummary.jobReads;
  await page.reload();
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByText("等待恢复访问权限", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.jobReads).toBe(pausedReads);
  await expect(page.getByRole("button", { name: "清除本地恢复记录", exact: true })).toHaveCount(0);
  recorded.aiSummary.jobStatus = null;
  await page.getByRole("button", { name: "重新检查任务", exact: true }).click();
  await expect(page.getByText("课程讲义结果保留了原理、条件与步骤。", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  expectIsolated(recorded);
});

test("real workspace presents structured submission conflicts without retrying or rotating identity", async ({ page }) => {
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summarySubmissionFailure: 409 });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect(page.getByText("生成请求未获确认", { exact: true })).toBeVisible();
  await expect(page.getByText(/该视频已有AI概括任务正在执行/)).toBeVisible();
  await expect(page.getByRole("button", { name: "使用原请求恢复", exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByText("生成请求未获确认", { exact: true })).toBeVisible();
  expect(recorded.aiSummary.requests).toHaveLength(1);
  expect(recorded.aiSummary.logicalJobs.size).toBe(0);
  expectIsolated(recorded);
});

test("real workspace does not send a paid request when its recovery record cannot be stored", async ({ page }) => {
  const recorded = await mockWorkspace(page, { summaryGeneration: true, summaryInitiallyMissing: true, summaryStorageUnavailable: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "生成 AI 概括", exact: true }).click();
  await expect(page.getByText(/尚未发送生成请求：无法保存恢复记录/)).toBeVisible();
  await expect(page.getByRole("button", { name: "生成 AI 概括", exact: true })).toBeEnabled();
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expectIsolated(recorded);
});

test("real workspace sends the default mixed question plan only after explicit generation", async ({ page }) => {
  const recorded = await mockWorkspace(page, { emptyPractice: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  const generate = page.getByRole("button", { name: "生成练习题", exact: true });
  await expect(generate).toBeEnabled();
  for (const [name, count] of [["单选题", "2"], ["简答题", "2"], ["多选题", "1"]]) {
    const choice = page.getByRole("checkbox", { name, exact: true });
    await expect(choice).toBeChecked();
    await expect(choice.locator("..").locator(".practice-type-count")).toHaveText(count);
  }
  await page.getByRole("button", { name: "出题与评分说明", exact: true }).click();
  await expect(page.getByText(/2 道单选题 · 2 道简答题 · 1 道多选题/)).toBeVisible();
  expect(recorded.practice.generations).toHaveLength(0);
  await generate.click();
  await expect.poll(() => recorded.practice.generations.length).toBe(1);
  expect(recorded.practice.generations[0]).toEqual({ question_count: 5, difficulty: "intermediate", question_types: ["single_choice", "short_answer", "multiple_choice"], request_id: expect.any(String) });
  expectIsolated(recorded);
});

test("real workspace receives public mixed questions without answer keys and submits canonical strings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { mixedPractice: true });
  const questionResponse = page.waitForResponse((response) => response.url().endsWith(`/api/videos/${SERIES_ID}/video-1/practice/set-1`) && response.request().method() === "GET");
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  const payload = await (await questionResponse).json();
  for (const question of payload.questions) {
    expect(question).not.toHaveProperty("correct_option_ids");
    for (const option of question.options ?? []) expect(Object.keys(option).sort()).toEqual(["id", "text"]);
  }
  await page.getByRole("group", { name: "第 1 题的回答（单选题）", exact: true }).getByRole("radio", { name: "B. 使用 DDS 分布式发现", exact: true }).check();
  await page.getByRole("textbox", { name: "第 2 题的回答", exact: true }).fill("节点自行发现彼此");
  const multiple = page.getByRole("group", { name: "第 3 题的回答（多选题）", exact: true });
  await multiple.getByRole("checkbox", { name: "C. 节点能同时发布和订阅", exact: true }).check();
  await multiple.getByRole("checkbox", { name: "B. 使用 DDS 分布式发现", exact: true }).check();
  await expect(page.getByRole("region", { name: "选项反馈", exact: true })).toHaveCount(0);
  await expect(page.getByText(/正确选项：/)).toHaveCount(0);
  await expect(page.getByText("已作答 3 / 3 题", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  await expect.poll(() => recorded.practice.submissions.length).toBe(1);
  expect(recorded.practice.submissions[0].answers).toEqual([
    { question_id: "question-1", answer: "B" }, { question_id: "question-2", answer: "节点自行发现彼此" }, { question_id: "question-3", answer: "B,C" },
  ]);
  expect(recorded.practice.generations).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expectIsolated(recorded);
});

test("new workspace on a legacy backend visibly limits generation and preserves the old request body", async ({ page }) => {
  const recorded = await mockWorkspace(page, { emptyPractice: true, legacyPracticeBackend: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByText(/当前后端服务尚未启用混合题型/)).toBeVisible();
  for (const label of ["单选题", "多选题"]) {
    await expect(page.getByRole("checkbox", { name: label, exact: true })).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: label, exact: true })).not.toBeChecked();
  }
  await expect(page.getByRole("checkbox", { name: "简答题", exact: true })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "简答题", exact: true }).locator("..").locator(".practice-type-count")).toHaveText("5");
  await page.getByRole("button", { name: "出题与评分说明", exact: true }).click();
  await expect(page.getByText("5 道简答题", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await expect.poll(() => recorded.practice.generations.length).toBe(1);
  expect(recorded.practice.generations[0]).toEqual({ question_count: 5, difficulty: "intermediate", request_id: expect.any(String) });
  expectIsolated(recorded);
});

test("practice checks an uncertain generation after reload by GET without submitting again", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { emptyPractice: true, practiceSubmissionFailure: "lost-response" });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("combobox", { name: /难度/ }).selectOption("advanced");
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await expect(page.getByRole("region", { name: "恢复原练习请求", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: /难度/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "清除本地请求记录", exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByText(/原请求：5 道题.*挑战/)).toBeVisible();
  expect(recorded.practice.generations).toHaveLength(1);
  await page.getByRole("button", { name: "检查原请求", exact: true }).click();
  await expect.poll(() => recorded.practice.jobReads).toBeGreaterThan(0);
  expect(recorded.practice.lookupReads).toBe(1);
  expect(recorded.practice.generations).toHaveLength(1);
  expect(recorded.practice.logicalRequests.size).toBe(1);
  await expect(page.getByRole("button", { name: "使用原请求恢复", exact: true })).toHaveCount(0);
  expectIsolated(recorded);
});

test("practice lookup 404 retains the frozen grading body and explicit recovery reuses its UUID", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceSubmissionFailure: "lost-response", practiceLookupStatus: 404 });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("textbox", { name: "第 2 题的回答", exact: true }).fill("必须保留的原作答");
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  await expect(page.getByRole("region", { name: "恢复原练习请求", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "第 2 题的回答", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "删除这组练习", exact: true })).toBeDisabled();
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "第 2 题的回答", exact: true })).toHaveValue("必须保留的原作答");
  await page.getByRole("button", { name: "检查原请求", exact: true }).click();
  await expect(page.getByText(/目前没有查到可见的已提交请求/)).toBeVisible();
  expect(recorded.practice.submissions).toHaveLength(1);
  await expect(page.getByRole("button", { name: "清除本地请求记录", exact: true })).toHaveCount(0);
  await page.getByRole("region", { name: "恢复原练习请求", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-original-request-390.png") });
  await page.getByRole("button", { name: "使用原请求恢复", exact: true }).click();
  await expect.poll(() => recorded.practice.submissions.length).toBe(2);
  expect(recorded.practice.submissions[1]).toEqual(recorded.practice.submissions[0]);
  expect(recorded.practice.logicalRequests.size).toBe(1);
  expectIsolated(recorded);
});

test("practice on a legacy backend explicitly replays original generation without unsupported lookup", async ({ page }) => {
  const recorded = await mockWorkspace(page, { emptyPractice: true, legacyPracticeBackend: true, practiceSubmissionFailure: "lost-response" });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await expect(page.getByText(/当前服务不支持只读请求查询/)).toBeVisible();
  await expect(page.getByRole("button", { name: "检查原请求", exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("button", { name: "使用原请求恢复", exact: true }).click();
  await expect.poll(() => recorded.practice.generations.length).toBe(2);
  expect(recorded.practice.generations[1]).toEqual(recorded.practice.generations[0]);
  expect(recorded.practice.generations[0]).not.toHaveProperty("question_types");
  expect(recorded.practice.lookupReads).toBe(0);
  expectIsolated(recorded);
});

test("practice refuses a paid submission when recovery storage is unavailable while keeping draft editing", async ({ page }) => {
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceStorageUnavailable: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  const answer = page.getByRole("textbox", { name: "第 2 题的回答", exact: true });
  await answer.fill("仍可编辑的草稿");
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  await expect(page.getByText(/无法可靠保存请求恢复记录，尚未发送请求/)).toBeVisible();
  await expect(answer).toBeEnabled();
  await answer.fill("补充更多解释");
  expect(recorded.practice.submissions).toHaveLength(0);
  expectIsolated(recorded);
});

test("practice pauses inaccessible confirmed jobs and resumes only their GET without another POST", async ({ page }) => {
  const recorded = await mockWorkspace(page, { emptyPractice: true, practiceJobStatus: 404 });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("button", { name: "生成练习题", exact: true }).click();
  await expect(page.getByText("原任务同步已暂停", { exact: true })).toBeVisible();
  const reads = recorded.practice.jobReads;
  await page.waitForTimeout(4500);
  expect(recorded.practice.jobReads).toBe(reads);
  await expect(page.getByRole("button", { name: "使用原请求恢复", exact: true })).toHaveCount(0);
  recorded.practice.jobStatus = 403;
  await page.getByRole("button", { name: "重新检查原任务", exact: true }).click();
  await expect(page.getByText(/当前账号或权限无法访问原请求/)).toBeVisible();
  recorded.practice.jobStatus = null;
  await page.getByRole("button", { name: "重新检查原任务", exact: true }).click();
  await expect.poll(() => recorded.practice.jobReads).toBe(reads + 2);
  expect(recorded.practice.generations).toHaveLength(1);
  expectIsolated(recorded);
});

async function submitCancellablePractice(page) {
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await page.getByRole("textbox", { name: "第 2 题的回答", exact: true }).fill("原作答保留，不能因取消丢失。");
  await page.getByRole("button", { name: "提交并查看反馈", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止当前练习任务", exact: true })).toBeVisible();
}

test("real mobile practice preserves a lost cancel response across reload until GET confirms cancellation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceCancellation: true });
  await submitCancellablePractice(page);
  recorded.cancellation.response = "lost-response";
  await page.getByRole("button", { name: "停止当前练习任务", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "停止当前练习任务？" })).toContainText("不保证退费");
  expect(recorded.cancellation.posts).toBe(0);
  await page.getByRole("button", { name: "确认停止任务", exact: true }).click();
  await expect(page.getByText(/停止请求的结果尚未确认/)).toBeVisible();
  await expect(page.getByRole("dialog", { name: "停止当前练习任务？" })).toHaveCount(0);
  await page.getByText(/停止请求的结果尚未确认/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/practice-cancel-offline-390.png") });
  expect(recorded.cancellation.posts).toBe(1);
  await page.reload();
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByText(/停止请求已记录，正在核验最终状态/)).toBeVisible();
  await expect(page.getByRole("button", { name: "停止当前练习任务", exact: true })).toHaveCount(0);
  expect(recorded.practice.submissions).toHaveLength(1);
  recorded.cancellation.jobOffline = false;
  recorded.cancellation.state = "cancelled";
  await expect(page.getByText("这次评阅已取消", { exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByRole("button", { name: "继续草稿", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "第 2 题的回答", exact: true })).toHaveValue("原作答保留，不能因取消丢失。");
  expect(recorded.cancellation.posts).toBe(1);
  expect(recorded.practice.submissions).toHaveLength(1);
  expectIsolated(recorded);
});

test("real practice keeps a completed result when cancellation response arrives after completion", async ({ page }) => {
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceCancellation: true });
  await submitCancellablePractice(page);
  recorded.cancellation.response = "hold";
  await page.getByRole("button", { name: "停止当前练习任务", exact: true }).click();
  await page.getByRole("button", { name: "确认停止任务", exact: true }).click();
  await expect.poll(() => recorded.cancellation.posts).toBe(1);
  recorded.cancellation.state = "succeeded";
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible({ timeout: 10000 });
  recorded.cancellation.releasePost();
  await expect(page.getByRole("dialog", { name: "停止当前练习任务？" })).toHaveCount(0);
  await expect(page.getByText("参考得分 10 / 30", { exact: true })).toBeVisible();
  await expect(page.getByText(/停止请求已记录，正在核验最终状态/)).toHaveCount(0);
  expect(recorded.cancellation.posts).toBe(1);
  expect(recorded.practice.submissions).toHaveLength(1);
  expectIsolated(recorded);
});

test("real practice explicitly retries the same cancel when the first request never reached the server", async ({ page }) => {
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceCancellation: true });
  await submitCancellablePractice(page);
  recorded.cancellation.response = "not-delivered";
  await page.getByRole("button", { name: "停止当前练习任务", exact: true }).click();
  await page.getByRole("button", { name: "确认停止任务", exact: true }).click();
  await expect(page.getByText(/停止请求的结果尚未确认/)).toBeVisible();
  await expect(page.getByRole("button", { name: "再次请求停止", exact: true })).toHaveCount(0);
  recorded.cancellation.jobOffline = false;
  await expect(page.getByRole("button", { name: "再次请求停止", exact: true })).toBeVisible({ timeout: 10000 });
  expect(recorded.cancellation.posts).toBe(1);
  recorded.cancellation.response = "normal";
  await page.getByRole("button", { name: "再次请求停止", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "再次请求停止原任务？" })).toBeVisible();
  await page.getByRole("button", { name: "确认停止任务", exact: true }).click();
  await expect.poll(() => recorded.cancellation.posts).toBe(2);
  recorded.cancellation.state = "cancelled";
  await expect(page.getByText("这次评阅已取消", { exact: true })).toBeVisible({ timeout: 10000 });
  expect(recorded.practice.submissions).toHaveLength(1);
  expect(recorded.practice.generations).toHaveLength(0);
  expectIsolated(recorded);
});

test("real practice never cancels the prior video after navigation during task verification", async ({ page }) => {
  const recorded = await mockWorkspace(page, { mixedPractice: true, practiceCancellation: true });
  await submitCancellablePractice(page);
  recorded.cancellation.holdCheck = true;
  await page.getByRole("button", { name: "停止当前练习任务", exact: true }).click();
  await page.getByRole("button", { name: "确认停止任务", exact: true }).click();
  await expect.poll(() => recorded.cancellation.checkPending).toBe(true);
  await page.goto(`/?series=${SERIES_ID}&video=video-2`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  recorded.cancellation.holdCheck = false;
  recorded.cancellation.releaseCheck();
  await expect(page.getByRole("button", { name: "生成练习题", exact: true })).toBeEnabled();
  expect(recorded.cancellation.posts).toBe(0);
  expect(recorded.practice.submissions).toHaveLength(1);
  expectIsolated(recorded);
});

test("real library reads every active-task page and retains missing jobs through read failure", async ({ page }) => {
  const recorded = await mockWorkspace(page, { activeTasks: true });
  await page.goto("/");
  const tasks = page.getByRole("region", { name: "正在处理", exact: true });
  await expect(tasks).toContainText("活动任务 55");
  expect(recorded.tasks.requests.some((query) => query.status === "running" && query.offset === "50")).toBe(true);
  expect(recorded.tasks.requests.every((query) => ["queued", "running", "retrying", "cancelling"].includes(query.status))).toBe(true);
  await tasks.getByRole("button", { name: "显示其余 51 项任务", exact: true }).click();
  await expect(tasks.getByText(NEXT_VIDEO_TITLE, { exact: true })).toBeVisible();
  recorded.tasks.listed = false;
  recorded.tasks.getStatus = 503;
  await expect(tasks.getByText(/部分任务状态暂不可核验/)).toBeVisible({ timeout: 15000 });
  await expect(tasks).toContainText("活动任务 55");
  recorded.tasks.getStatus = 200;
  recorded.tasks.state = "succeeded";
  await expect(tasks).toHaveCount(0, { timeout: 20000 });
  expectIsolated(recorded);
});

for (const presentation of [{ width: 1440, dark: false }, { width: 390, dark: false }, { width: 1024, dark: true }]) {
  test(`document workspace visual acceptance ${presentation.width} ${presentation.dark ? "dark" : "light"}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: presentation.width, height: 900 });
    const recorded = await mockWorkspace(page, { mixedPractice: true, focusMode: true });
    await page.goto("/");
    await expect(page.getByRole("button", { name: "打开 ROS 2 集成课程", exact: true })).toBeVisible();
    await expect(page).toHaveTitle("cookie");
    await expect(page.locator(".workspace-product-name")).toHaveText("cookie");
    if (presentation.dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
    const suffix = `${presentation.width}-${presentation.dark ? "dark" : "light"}`;
    expect(await page.getByRole("searchbox", { name: "搜索系列或视频", exact: true }).evaluate((input) => parseFloat(getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(14);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/redesign-library-${suffix}.png`), animations: "disabled" });
    await page.getByRole("button", { name: "打开 ROS 2 集成课程", exact: true }).click();
    await page.getByRole("tab", { name: "学习检验", exact: true }).click();
    await page.getByRole("button", { name: VIDEO_TITLE, exact: true }).click();
    const firstQuestion = page.getByRole("article", { name: "第 1 题 · 单选题", exact: true });
    await expect(firstQuestion).toBeVisible();
    const firstChoice = firstQuestion.getByRole("radio").first();
    const metrics = await firstChoice.evaluate((input) => ({
      firstInputTop: input.getBoundingClientRect().top,
      viewportHeight: window.innerHeight,
      contentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      scrollbarWidth: getComputedStyle(document.body).scrollbarWidth,
      optionFontSize: parseFloat(getComputedStyle(input.closest("label")).fontSize),
    }));
    await testInfo.attach("first-action-layout", { body: JSON.stringify(metrics), contentType: "application/json" });
    await writeFile(path.resolve(`../../.cache/tests/elegance-layout-${suffix}.json`), JSON.stringify(metrics, null, 2));
    expect(metrics.contentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.firstInputTop).toBeLessThan(680);
    expect(metrics.scrollbarWidth).toBe("none");
    expect(metrics.optionFontSize).toBeGreaterThanOrEqual(15);
    await expect(page.locator(".workspace-practice aside")).toHaveCount(0);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/redesign-practice-${suffix}.png`), animations: "disabled" });
    await page.getByRole("tab", { name: "视频工具", exact: true }).click();
    await expect(page.getByRole("heading", { name: "视频工具", exact: true })).toBeVisible();
    await expect(page.locator('[data-workspace-tool-status="loading"]')).toHaveCount(0);
    const tools = page.getByRole("list", { name: "学习工具", exact: true });
    await expect(tools.getByRole("button")).toHaveCount(8);
    await expect(tools.getByRole("button", { name: "学习检验", exact: true })).toBeVisible();
    await expect(tools.getByRole("button", { name: "思维导图", exact: true })).toBeVisible();
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/redesign-tools-${suffix}.png`), animations: "disabled" });
    await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
    await expect(page.getByText("课程解释了分布式发现", { exact: false })).toBeVisible();
    const nextSettings = page.getByRole("button", { name: "生成偏好", exact: true });
    await expect(nextSettings).toHaveAttribute("aria-expanded", "false");
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/redesign-summary-${suffix}.png`), animations: "disabled" });
    await nextSettings.click();
    await expect(page.getByRole("combobox", { name: "AI 概括生成模式" })).toBeVisible();
    expect(recorded.aiSummary.requests).toHaveLength(0);
    expect(recorded.practice.generations).toHaveLength(0);
    expect(recorded.practice.submissions).toHaveLength(0);
    expectIsolated(recorded);
  });
}

test("cookie embedded workspace keeps its visible brand when no video context is available", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page);
  await page.goto("/?embed=video-scope");
  await expect(page).toHaveTitle("cookie");
  await expect(page.locator(".workspace-product-name")).toHaveText("cookie");
  await expect(page.getByRole("heading", { name: "当前页面不支持", exact: true })).toBeVisible();
  await expect(page.getByText("请在 Bilibili 视频播放页打开此侧边栏。", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-embedded-390.png"), animations: "disabled" });
  expectIsolated(recorded);
});

for (const viewport of [{ width: 320, height: 720 }, { width: 390, height: 844 }]) {
  test(`mobile header keeps a long lesson and direct actions from overlapping ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const recorded = await mockWorkspace(page, { focusMode: true });
    const longTitle = "第十一课：理解分布式节点发现、发布订阅与通信可靠性的取舍";
    await page.route("**/api/videos", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({
      workspace: { id: "test", title: "阅读验收" }, series: [{ id: SERIES_ID, title: "ROS 2 集成课程", videos: [
        { id: "video-1", title: longTitle, source_name: "video-1.mp4", status: "processed", processed: true, has_transcript: true },
      ] }],
    }) }));
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
    const title = page.locator(".workspace-learning-title");
    await expect(title).toHaveText(longTitle);
    const metrics = await title.evaluate((heading) => {
      const titleBox = heading.getBoundingClientRect();
      const header = heading.closest(".workspace-learning-header");
      const utilitiesBox = header.querySelector(".workspace-learning-utilities").getBoundingClientRect();
      return { titleHeight: titleBox.height, lineHeight: parseFloat(getComputedStyle(heading).lineHeight),
        titleBottom: titleBox.bottom, titleRight: titleBox.right, utilitiesLeft: utilitiesBox.left, utilitiesTop: utilitiesBox.top, viewportWidth: window.innerWidth,
        utilityButtons: [...header.querySelectorAll(".workspace-learning-utilities button")].map((button) => ({
          left: button.getBoundingClientRect().left, right: button.getBoundingClientRect().right,
        })), overflow: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(metrics.titleHeight).toBeGreaterThan(metrics.lineHeight * 1.5);
    expect(metrics.titleHeight).toBeLessThanOrEqual(metrics.lineHeight * 2 + 1);
    expect(metrics.utilitiesTop >= metrics.titleBottom || metrics.utilitiesLeft >= metrics.titleRight).toBe(true);
    expect(metrics.titleRight).toBeLessThanOrEqual(metrics.viewportWidth);
    for (const button of metrics.utilityButtons) {
      expect(button.left).toBeGreaterThanOrEqual(0);
      expect(button.right).toBeLessThanOrEqual(metrics.viewportWidth);
    }
    expect(metrics.overflow).toBe(false);
    await expect(page.getByText("课程解释了分布式发现", { exact: false })).toBeVisible();
    const exportButton = page.getByRole("button", { name: "导出当前内容", exact: true });
    await exportButton.click();
    const menu = page.getByRole("menu", { name: "导出选项", exact: true });
    await expectMenuWithinViewport(menu);
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/refinement-export-${viewport.width}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(exportButton).toHaveAttribute("aria-expanded", "false");
    await expect(exportButton).toBeFocused();
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/refinement-long-title-${viewport.width}.png`), animations: "disabled" });
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("button", { name: "复制当前学习位置链接", exact: true })).toBeFocused();
    await exportButton.focus();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("button", { name: "更多应用操作", exact: true })).toBeFocused();
    expect(recorded.aiSummary.requests).toHaveLength(0);
    expectIsolated(recorded);
  });
}

test("refined export menu escapes a short split pane and stays bounded when resized", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  const recorded = await mockWorkspace(page);
  await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-layout:video", JSON.stringify({
    version: 2, sidebarWidth: 300, chatDrawerWidth: 480,
    studioLayout: { type: "split", direction: "column", children: ["studio::menu", "overview::menu"], splitPercentage: 72 },
    panelTools: {},
  })));
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const paneHeader = page.locator('[data-workspace-panel-header="overview::menu"]');
  const exportButton = paneHeader.getByRole("button", { name: "导出当前内容", exact: true });
  await expect(exportButton).toBeEnabled();
  await exportButton.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "导出选项", exact: true });
  await expectMenuWithinViewport(menu);
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await expect(menu.getByRole("menuitem", { name: "概括与截图导出", exact: true })).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "转写导出", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  const lastItem = menu.getByRole("menuitem", { name: "混合导出", exact: true });
  await expect(lastItem).toBeFocused();
  expect(await lastItem.evaluate((item) => {
    const itemBounds = item.getBoundingClientRect();
    const menuBounds = item.closest('[role="menu"]').getBoundingClientRect();
    return itemBounds.top >= menuBounds.top && itemBounds.bottom <= menuBounds.bottom;
  })).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/refinement-export-split-1440.png"), animations: "disabled" });
  await page.setViewportSize({ width: 1100, height: 240 });
  await expectMenuWithinViewport(menu);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(exportButton).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expectMenuWithinViewport(menu);
  await expect(lastItem).toBeFocused();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/refinement-export-short-1100.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(exportButton).toHaveAttribute("aria-expanded", "false");
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expectIsolated(recorded);
});

test.describe("equal study panels and a collapsible learning dock", () => {
  test.use({ hasTouch: true, reducedMotion: "reduce" });
  for (const viewport of [{ width: 1366, height: 914 }, { width: 1024, height: 768 }, { width: 912, height: 684 }, { width: 390, height: 844 }]) {
    test(`paired learning layout ${viewport.width} keeps content clear and the video mounted`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      const recorded = await mockWorkspace(page, { populatedTools: true, roadmapReading: true });
      await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-layout:video", JSON.stringify({
        version: 2, sidebarWidth: 300, chatDrawerWidth: 480,
        studioLayout: { type: "split", direction: "row", children: ["preview::layout", "ai-summary::layout"], splitPercentages: [32, 68] }, panelTools: {},
      })));
      const json = (route, value) => route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      await page.context().route("**/api/videos/*/*/tools", route => {
        const tool = id => ({ id, title: id, available: true, generated: true, status: "ready" });
        return json(route, { series_id: SERIES_ID, video_id: "video-1", overview: tool("overview"), ai_summary: tool("ai-summary"),
          mindmap: tool("mindmap"), knowledge_cards: tool("knowledge-cards"), notes: tool("notes"),
          preview: { ...tool("preview"), preview_url: "/__layout-preview.mp4" } });
      });
      await page.context().route("**/__layout-preview.mp4", route => route.fulfill({ contentType: "video/mp4",
        path: path.resolve("tests/e2e/fixtures/layout-preview.mp4") }));
      const largeMap = process.env.WORKSPACE_BROWSER_MAP ? JSON.parse(await readFile(process.env.WORKSPACE_BROWSER_MAP, "utf8")) : { id: "root", title: "分布式通信的完整学习地图", children: Array.from({ length: 6 }, (_, branch) => ({
        id: `branch-${branch}`, title: `第 ${branch + 1} 章：机制与验证`, children: Array.from({ length: 8 }, (_, index) => ({
          id: `node-${branch}-${index}`, title: `要点 ${index + 1}：核对边界条件与实践步骤`, summary: "保留条件与观察结果，回到原文核验。", children: [],
        })),
      })) };
      const countNodes = node => 1 + (node.children ?? []).reduce((count, child) => count + countNodes(child), 0);
      const nodeCount = countNodes(largeMap);
      await page.context().route("**/api/videos/*/*/mindmap", route => json(route, largeMap));
      await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
      const dock = page.getByRole("complementary", { name: "学习导航", exact: true });
      await expect(dock).toBeVisible();
      await expect(page.locator(".workspace-learning-header")).toHaveCount(0);
      await expect(page.locator("video")).toHaveCount(1);
      await expect(page.getByRole("heading", { name: "分布式发现学习稿", exact: true })).toBeVisible();
      await page.evaluate(() => { window.__layoutVideo = document.querySelector("video"); });
      const panes = page.locator("[data-workspace-pane-id]");
      await expect(panes).toHaveCount(2);
      const measure = async () => page.evaluate(() => {
        const box = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
        return { panes: [...document.querySelectorAll("[data-workspace-pane-id]")].map(box),
          dock: box(document.querySelector(".workspace-learning-dock")), toolbar: box(document.querySelector(".workspace-app-toolbar")),
          noHorizontalOverflow: document.documentElement.scrollWidth <= innerWidth };
      });
      const initial = await measure();
      expect(initial.noHorizontalOverflow).toBe(true);
      expect(initial.toolbar.height).toBeLessThanOrEqual(44);
      if (viewport.width >= 640) {
        expect(Math.abs(initial.panes[0].width - initial.panes[1].width)).toBeLessThanOrEqual(2);
        expect(Math.abs(initial.panes[0].y - initial.panes[1].y)).toBeLessThanOrEqual(1);
        expect(initial.panes[0].y).toBeLessThanOrEqual(104);
        expect(initial.panes[1].right).toBeLessThanOrEqual(initial.dock.x + 1);
        expect(initial.panes[0].width).toBeGreaterThan(viewport.width * 0.44);
        await expect(dock.getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical");
        const railFits = await dock.locator(".workspace-learning-rail").evaluate((rail) => rail.scrollHeight <= rail.clientHeight + 2);
        expect(railFits).toBe(true);
        if (viewport.width <= 1280) {
          await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
          await expect(page.locator("[data-workspace-sidebar-backdrop]")).toBeVisible();
          const withDrawer = await measure();
          expect(Math.abs(withDrawer.panes[0].width - initial.panes[0].width)).toBeLessThanOrEqual(2);
          await page.keyboard.press("Escape");
          await expect(page.locator("[data-workspace-sidebar-backdrop]")).toHaveCount(0);
        }
      } else {
        await expect(dock.getByRole("tablist")).toHaveAttribute("aria-orientation", "horizontal");
      }
      await page.screenshot({ path: testInfo.outputPath("summary.png"), animations: "disabled" });
      await dock.getByRole("tab", { name: "思维导图", exact: true }).click();
      const map = page.getByRole("group", { name: "思维导图画布", exact: true });
      await expect(map).toBeVisible();
      expect(await map.evaluate((svg) => getComputedStyle(svg).touchAction)).toBe("none");
      await expect(page.locator("video")).toHaveCount(1);
      expect(await page.evaluate(() => document.querySelector("video") === window.__layoutVideo)).toBe(true);
      await expect(page.getByRole("button", { name: "重新生成思维导图", exact: true })).toBeHidden();
      const expectMapFits = async () => expect.poll(() => map.evaluate((svg, count) => {
        const bounds = svg.getBoundingClientRect();
        const labels = [...svg.querySelectorAll(".markmap-node foreignObject")];
        return labels.length === count && labels.every(label => {
          const r = label.getBoundingClientRect();
          return r.width > 0 && r.left >= bounds.left - 1 && r.right <= bounds.right + 1 && r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1;
        });
      }, nodeCount)).toBe(true);
      await expectMapFits();
      await page.screenshot({ path: testInfo.outputPath("mindmap.png"), animations: "disabled" });
      await page.getByRole("button", { name: "展开导图工具", exact: true }).click();
      await expect(page.getByRole("button", { name: "重新生成思维导图", exact: true })).toBeVisible();
      await expectMapFits();
      const tools = await page.locator(".workspace-mindmap-tools-panel").boundingBox();
      expect((await map.boundingBox()).y).toBeGreaterThanOrEqual(tools.y + tools.height - 1);
      await page.getByRole("button", { name: "收起导图工具", exact: true }).click();
      await dock.getByRole("button", { name: "折叠学习导航", exact: true }).click();
      await expect(dock.getByRole("button", { name: "展开学习导航", exact: true })).toHaveAttribute("aria-expanded", "false");
      const collapsed = await measure();
      if (viewport.width >= 640) {
        expect(collapsed.dock.width).toBeLessThan(initial.dock.width);
        expect(collapsed.panes[0].width).toBeGreaterThan(initial.panes[0].width);
        expect(Math.abs(collapsed.panes[0].width - collapsed.panes[1].width)).toBeLessThanOrEqual(2);
        const hit = await dock.getByRole("tab", { name: "思维导图", exact: true }).boundingBox();
        expect(hit.width).toBeGreaterThanOrEqual(39);
        expect(hit.height).toBeGreaterThanOrEqual(40);
        const collapsedComplete = await dock.locator(".workspace-learning-dock-progress .workspace-learning-completed").evaluate((btn) => {
          const label = btn.querySelector('span[aria-hidden="true"]:last-child');
          const r = btn.getBoundingClientRect();
          return { labelDisplay: label ? getComputedStyle(label).display : "none", width: r.width, height: r.height };
        });
        expect(collapsedComplete.labelDisplay).toBe("none");
        expect(collapsedComplete.height).toBeGreaterThanOrEqual(40);
        expect(collapsedComplete.height).toBeLessThanOrEqual(44);
      }
      await expectMapFits();
      await page.screenshot({ path: testInfo.outputPath("collapsed.png"), animations: "disabled" });
      await dock.getByRole("tab", { name: "学习检验", exact: true }).click();
      await expect(page.locator(".workspace-practice")).toBeVisible();
      expect(await page.evaluate(() => document.querySelector("video") === window.__layoutVideo)).toBe(true);
      await dock.getByRole("tab", { name: "AI 概括", exact: true }).click();
      await expect(page.getByRole("heading", { name: "分布式发现学习稿", exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.querySelector("video") === window.__layoutVideo)).toBe(true);
      await writeFile(testInfo.outputPath("geometry.json"), JSON.stringify({ viewport, initial, collapsed }, null, 2));
      expectIsolated(recorded);
    });
  }
});

for (const viewport of [{ width: 1024, height: 768 }, { width: 1366, height: 914 }, { width: 1440, height: 560 }]) {
  test(`immersive outline keeps expanded and collapsed dock clickable ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
    await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:vsummary.readingLayout.v1", "immersive"));
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
    const dock = page.getByRole("complementary", { name: "学习导航", exact: true });
    await expect(page.locator(".workspace-outline-minimap-trigger")).toBeVisible();
    const pane = page.locator(".workspace-focus-content");
    for (const collapsed of [false, true]) {
      if (collapsed) await dock.getByRole("button", { name: "折叠学习导航", exact: true }).click();
      const minimapBox = await page.locator(".workspace-outline-minimap-trigger").boundingBox();
      const paneBox = await pane.boundingBox();
      expect(minimapBox.x + minimapBox.width).toBeLessThanOrEqual(paneBox.x + paneBox.width);
      const tabs = dock.getByRole("tab");
      for (const tab of await tabs.all()) {
        await tab.scrollIntoViewIfNeeded();
        expect(await tab.evaluate(element => {
          const r = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        })).toBe(true);
      }
      await page.locator(".workspace-outline-minimap-trigger").click();
      await page.getByRole("button", { name: ROADMAP_HEADINGS[3], exact: true }).click();
      await expect(page.getByRole("heading", { name: ROADMAP_HEADINGS[3], exact: true })).toBeInViewport();
      await dock.getByRole("tab", { name: "笔记", exact: true }).click();
      await expect(dock.getByRole("tab", { name: "笔记", exact: true })).toHaveAttribute("aria-selected", "true");
      await dock.getByRole("tab", { name: "AI 概括", exact: true }).click();
      await expect(page.locator(".workspace-outline-minimap-trigger")).toBeVisible();
    }
    expectIsolated(recorded);
  });
}

test("shared learning navigation keeps keyboard targets visible in a short desktop and after resizing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  const dock = page.getByRole("tablist", { name: "本课学习功能", exact: true });
  await expect(dock).toHaveAttribute("aria-orientation", "vertical");
  const summaryTab = dock.getByRole("tab", { name: "AI 概括", exact: true });
  const transcriptTab = dock.getByRole("tab", { name: "AI 整理逐字稿", exact: true });
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");
  expect(await transcriptTab.locator("span").evaluate((label) => parseFloat(getComputedStyle(label).fontSize))).toBeGreaterThanOrEqual(12);
  await summaryTab.focus();
  await page.keyboard.press("ArrowDown");
  await expect(transcriptTab).toBeFocused();
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  const toolsTab = dock.getByRole("tab", { name: "视频工具", exact: true });
  await expect(toolsTab).toBeFocused();
  await expect(toolsTab).toBeInViewport();
  const visible = await toolsTab.evaluate((tab) => {
    const tabBox = tab.getBoundingClientRect();
    const dockBox = tab.closest('[role="tablist"]').getBoundingClientRect();
    return tabBox.top >= dockBox.top && tabBox.bottom <= dockBox.bottom && tabBox.bottom <= window.innerHeight;
  });
  expect(visible).toBe(true);
  await page.keyboard.press("Enter");
  const toolsHeading = page.getByRole("heading", { name: "视频工具", exact: true });
  await expect(toolsHeading).toBeVisible();
  await expect(toolsHeading).toBeFocused();
  await toolsTab.focus();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dock).toHaveAttribute("aria-orientation", "horizontal");
  await expect(toolsTab).toBeFocused();
  await expect(toolsTab).toBeInViewport();
  await page.keyboard.press("Home");
  await expect(summaryTab).toBeFocused();
  await expect(summaryTab).toBeInViewport();
  await expect(toolsTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expectIsolated(recorded);
});

test("a long document has one content scroller and its outline reaches the end", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  const headings = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 节：通信的条件与边界`);
  const content = headings.map((heading) => `## ${heading}\n\n${"系统设计需要结合可靠性、延迟和实际网络环境。".repeat(18)}\n\n课程解释了分布式发现[1]。`).join("\n\n");
  await page.route("**/api/videos/*/*/ai-summary", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ series_id: SERIES_ID, video_id: "video-1", title: "长课阅读验收", content, citations: [citation("video-1", "1")], created_at: CREATED_AT, updated_at: CREATED_AT }) }));
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByRole("heading", { name: "长课阅读验收", exact: true })).toBeVisible();
  const paragraphGap = await page.locator(".workspace-document .markdown-body h2").first().evaluate((heading) =>
    heading.nextElementSibling.getBoundingClientRect().top - heading.getBoundingClientRect().bottom);
  expect(paragraphGap).toBeGreaterThanOrEqual(8);
  expect(paragraphGap).toBeLessThan(24);
  const lastHeading = page.getByRole("heading", { name: headings.at(-1), exact: true });
  const lastOutlineItem = page.getByRole("button", { name: headings.at(-1), exact: true });
  await lastOutlineItem.click();
  await expect(lastHeading).toBeInViewport();
  await expect(lastOutlineItem).toHaveAttribute("aria-current", "location");
  const scrollContainers = await lastHeading.evaluate((heading) => {
    const containers = [];
    for (let element = heading.parentElement; element; element = element.parentElement) {
      if (["auto", "scroll"].includes(getComputedStyle(element).overflowY)) containers.push(element.className);
    }
    return containers;
  });
  expect(scrollContainers).toHaveLength(1);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/redesign-long-document-1440.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "打开正文目录", exact: true }).click();
  await page.getByRole("button", { name: headings[0], exact: true }).click();
  await expect(page.getByRole("heading", { name: headings[0], exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expectIsolated(recorded);
});

test("focus reading preserves custom split layouts and requires confirmation before discarding edits", async ({ page }) => {
  const recorded = await mockWorkspace(page, { focusMode: true });
  await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-layout:video", JSON.stringify({
    version: 2, sidebarWidth: 300, chatDrawerWidth: 480,
    studioLayout: { type: "split", direction: "row", children: ["ai-summary::kept", "studio::kept"], splitPercentage: 37 },
    panelTools: {},
  })));
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await expect(page.getByRole("tab", { name: "AI 概括", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("video")).toHaveCount(0);
  const savedLayout = await page.evaluate(() => localStorage.getItem("vsummary:local-installation:video-include.workspace-layout:video"));
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  await page.getByRole("button", { name: "回看出处 · 0:12", exact: true }).click();
  await expect(page.getByText(SOURCE_TEXT, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("vsummary:local-installation:video-include.workspace-layout:video"))).toBe(savedLayout);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await page.getByRole("button", { name: "编辑 AI 概括", exact: true }).click();
  await page.getByRole("textbox", { name: "AI 概括正文", exact: true }).fill("重要的未保存笔记");
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "离开未保存的编辑？", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "留在当前页面", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "AI 概括正文", exact: true })).toHaveValue("重要的未保存笔记");
  await page.getByRole("button", { name: "自由分屏", exact: true }).click();
  await page.getByRole("button", { name: "放弃修改并离开", exact: true }).click();
  await expect(page.getByRole("button", { name: "自由分屏", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-workspace-pane-id]")).toHaveCount(2);
  expect(await page.evaluate(() => localStorage.getItem("vsummary:local-installation:video-include.workspace-layout:video"))).toBe(savedLayout);
  await page.getByRole("button", { name: "专注学习", exact: true }).click();
  await expect(page.locator("[data-workspace-pane-id]")).toHaveCount(1);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  expect(recorded.practice.submissions).toHaveLength(0);
  expectIsolated(recorded);
});

for (const width of [320, 390]) {
  test(`summary editor keeps save reachable without reading-only controls at ${width}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 568 });
    const recorded = await mockWorkspace(page, { focusMode: true });
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
    const readingActions = page.getByRole("group", { name: "阅读操作", exact: true });
    await expect(readingActions).toBeVisible();
    await page.getByRole("button", { name: "编辑 AI 概括", exact: true }).click();
    await expect(readingActions).toHaveCount(0);
    const content = page.getByRole("textbox", { name: "AI 概括正文", exact: true });
    await content.fill("需要保留的编辑草稿\n\n" + "这一段将解释节点发现的适用条件。\n".repeat(30));
    await content.evaluate(element => { element.style.height = "1000px"; });
    await page.locator(".workspace-reading-body").first().evaluate(element => { element.scrollTop = 240; });
    const save = page.getByRole("button", { name: "保存", exact: true });
    await expect.poll(() => save.evaluate(element => {
      const r = element.getBoundingClientRect();
      return r.height >= 40 && element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`summary-edit-${width}.png`) });
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "放弃未保存的概括修改？", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "继续编辑", exact: true }).click();
    await expect(content).toHaveValue(/需要保留的编辑草稿/);
    await expect(readingActions).toHaveCount(0);
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: "放弃修改", exact: true }).click();
    await expect(readingActions).toBeVisible();
    await expect(page.getByRole("button", { name: "编辑 AI 概括", exact: true })).toBeVisible();
    expect(recorded.aiSummary.requests).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expectIsolated(recorded);
  });
}

test("mobile learning dock, preferences and course directory remain keyboard accessible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  const summaryTab = page.getByRole("tab", { name: "AI 概括", exact: true });
  await expect(summaryTab).toBeVisible();
  await summaryTab.focus();
  await page.keyboard.press("ArrowRight");
  const transcriptTab = page.getByRole("tab", { name: "AI 整理逐字稿", exact: true });
  await expect(transcriptTab).toBeFocused();
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(transcriptTab).toHaveAttribute("aria-selected", "true");
  await summaryTab.click();
  const preferences = page.getByRole("button", { name: "生成偏好", exact: true });
  await preferences.click();
  const style = page.getByRole("combobox", { name: "AI 概括生成模式", exact: true });
  await expect(style).toBeVisible();
  expect(await style.evaluate((element) => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(preferences).toHaveAttribute("aria-expanded", "false");
  await expect(preferences).toBeFocused();
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${NEXT_VIDEO_TITLE}`, exact: true }).click();
  await expect(page.getByRole("heading", { name: NEXT_VIDEO_TITLE, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "展开视频列表", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expectIsolated(recorded);
});

test("reliability stored placeholder images disappear while real frames and Markdown examples remain", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
  await page.route(`**/api/videos/${SERIES_ID}/video-1/ai-summary`, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify({ series_id: SERIES_ID, video_id: "video-1", title: "DDS 通信机制",
      content: "## ROS 2 架构\n\nDDS 正文保留。\n\n![ROS 2 架构示意](此处不插入图片标记)\n\n## QoS\n\n![命令行 QoS 演示](此处不插入图片标记)\n\n[[IMG:12.0]]\n\n`![语法示例](此处不插入图片标记)`",
      citations: [], created_at: CREATED_AT, updated_at: CREATED_AT }),
  }));
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  await expect(page.getByRole("heading", { name: "ROS 2 架构", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "QoS", exact: true })).toBeVisible();
  await expect(page.getByText("DDS 正文保留。", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "ROS 2 架构示意", exact: true })).toHaveCount(0);
  await expect(page.getByRole("img", { name: "命令行 QoS 演示", exact: true })).toHaveCount(0);
  const frame = page.locator('img[src$="/frames/12.jpg"]');
  await expect(frame).toBeVisible();
  await expect.poll(() => frame.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  await expect(page.getByText("![语法示例](此处不插入图片标记)", { exact: true })).toBeVisible();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-reliability-images-390.png"), animations: "disabled" });
  expectIsolated(recorded);
});

test("reliability chat drafts stay with their video and topic through reload and directory rediscovery", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  const composer = page.getByPlaceholder("向 AI 助手提问或下达指令...", { exact: true });
  await expect(composer).toBeEnabled();
  await composer.fill("第一课原话题的草稿，尚未发送。");
  const openSessions = () => page.getByRole("button", { name: "展开对话管理", exact: true }).click();
  const sessionMenu = page.getByRole("menu", { name: "对话管理", exact: true });
  await openSessions();
  await sessionMenu.getByRole("menuitem", { name: "新建话题", exact: true }).click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
  await composer.fill("第一课新话题的独立草稿。");
  await expect.poll(() => recorded.chatDirectory.imports.length).toBeGreaterThan(0);
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${NEXT_VIDEO_TITLE}`, exact: true }).click();
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
  await composer.fill("第二课自己的草稿。");
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${VIDEO_TITLE}`, exact: true }).click();
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  await expect(composer).toHaveValue("第一课新话题的独立草稿。");
  await openSessions();
  await sessionMenu.getByRole("menuitemradio", { name: "当前对话", exact: true }).click();
  await expect(composer).toHaveValue("第一课原话题的草稿，尚未发送。");
  await page.reload();
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  await expect(composer).toHaveValue("第一课原话题的草稿，尚未发送。");
  const savedIds = recorded.chatDirectory.sessionsByScope.get(`video|${SERIES_ID}|video-1`).map((entry) => entry.session_id);
  await page.evaluate(() => localStorage.removeItem("vsummary:local-installation:video-include.chat-sessions"));
  await page.reload();
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  await openSessions();
  await sessionMenu.getByRole("menuitemradio", { name: /^新对话/ }).click();
  await expect(composer).toHaveValue("第一课新话题的独立草稿。");
  expect(recorded.chatDirectory.sessionsByScope.get(`video|${SERIES_ID}|video-1`).map((entry) => entry.session_id)).toEqual(savedIds);
  expect(recorded.paidRequests).toEqual([]);
  expectIsolated(recorded);
});

test("reliability note conflicts retain the draft and merge only the explicitly compared version", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
  const writes = [];
  const currentNote = { id: "note-1", title: TOOL_NOTE_TITLE, content: "另一窗口已经保存的补充。",
    source: "agent", created_at: CREATED_AT, updated_at: CREATED_AT, version: 2 };
  await page.route(`**/api/videos/${SERIES_ID}/video-1/notes/note-1`, async (route) => {
    const body = route.request().postDataJSON();
    writes.push(body);
    if (writes.length === 1) return route.fulfill({ status: 409, contentType: "application/json",
      body: JSON.stringify({ detail: { code: "note_version_conflict", message: "笔记已在另一窗口更新。", current_note: currentNote } }) });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...currentNote, ...body, version: 3 }) });
  });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  await page.getByRole("button").filter({ hasText: TOOL_NOTE_TITLE }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const body = page.getByRole("textbox", { name: "笔记正文", exact: true });
  await body.fill("我的待保存修改。");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  const conflict = page.getByRole("region", { name: "笔记版本冲突", exact: true });
  await expect(conflict).toBeVisible();
  await expect(body).toHaveValue("我的待保存修改。");
  await expect(conflict.getByText("另一窗口已经保存的补充。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "保存修改", exact: true })).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(writes[0].expected_version).toBe(1);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-reliability-note-conflict-1440.png"), animations: "disabled" });
  await body.fill("另一窗口已经保存的补充。\n\n我的待保存修改。");
  await conflict.getByRole("button", { name: "确认合并并保存", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认保存合并稿？", exact: true });
  await expect(confirmation).toBeVisible();
  expect(writes).toHaveLength(1);
  await confirmation.getByRole("button", { name: "保存合并稿", exact: true }).click();
  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "笔记正文", exact: true })).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ expected_version: 2, content: "另一窗口已经保存的补充。\n\n我的待保存修改。" });
  expectIsolated(recorded);
});

test("roadmap learning reads leave an empty account untouched and never manufacture completion", async ({ page }) => {
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "搜索全文", exact: true })).toBeVisible();
  await expect.poll(() => recorded.learning.resumeReads).toBeGreaterThan(0);
  expect(recorded.learning.records.size).toBe(0);
  expect(recorded.learning.updates).toHaveLength(0);
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await expect(page.getByRole("button", { name: "标记已学完", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "分布式发现学习稿", exact: true })).toBeVisible();
  await page.waitForTimeout(2250);
  expect(recorded.learning.records.size).toBe(0);
  expect(recorded.learning.updates).toHaveLength(0);
  expect(recorded.reading.sources).toHaveLength(0);
  const marks = await openReadingMarks(page);
  await expect(marks.getByRole("region", { name: "摘录与书签教学练习", exact: true })).toBeVisible();
  await expect(marks.getByRole("button", { name: "选中这句示例", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await openAppMenuItem(page, "复习安排");
  await expect(page.getByRole("heading", { name: "还没有复习安排", exact: true })).toBeVisible();
  const reviewHelp = page.getByRole("button", { name: "如何使用", exact: true });
  await expect(reviewHelp).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("group", { name: "复习分类", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "去本课练习", exact: true })).toBeVisible();
  await reviewHelp.click();
  await expect(reviewHelp).toHaveAttribute("aria-expanded", "true");
  expect(recorded.learning.updates).toHaveLength(0);
  expect(recorded.reading.creates).toHaveLength(0);
  expectIsolated(recorded);
});

test("roadmap reading resumes its SQL-shaped anchor after reload and completion stays explicit", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await expect(page.getByRole("button", { name: "标记已学完", exact: true })).toBeEnabled();
  await expect(page.locator('[data-reading-source-kind="ai_summary"]')).toHaveAttribute("data-reading-content-version", /^sha256:/);
  await page.getByRole("button", { name: ROADMAP_HEADINGS[2], exact: true }).click();
  await expect.poll(() => recorded.learning.records.get("video-1")?.reading["ai-summary"]?.anchor_label).toBe(ROADMAP_HEADINGS[2]);
  expect(recorded.learning.records.get("video-1").completed).toBe(false);
  const savedWrites = recorded.learning.updates.length;
  await page.reload();
  await expect(page.getByRole("heading", { name: ROADMAP_HEADINGS[2], exact: true })).toBeInViewport();
  await page.waitForTimeout(2250);
  expect(recorded.learning.updates).toHaveLength(savedWrites);
  await page.getByRole("button", { name: "回到首页", exact: true }).click();
  const resume = page.getByRole("region", { name: "继续学习", exact: true });
  await expect(resume).toContainText(`上次读到 ${ROADMAP_HEADINGS[2]}`);
  await resume.getByRole("button", { name: "继续学习", exact: true }).click();
  await expect(page.getByRole("heading", { name: ROADMAP_HEADINGS[2], exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "标记已学完", exact: true }).click();
  await expect.poll(() => recorded.learning.records.get("video-1")?.completed).toBe(true);
  await expect(page.getByRole("button", { name: "已标记学完", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "回到首页", exact: true }).click();
  await expect(resume).toHaveCount(0);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  expectIsolated(recorded);
});

test("roadmap a lost learning response replays the same mutation after refresh instead of recording twice", async ({ page }) => {
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await expect(page.getByRole("button", { name: "标记已学完", exact: true })).toBeEnabled();
  recorded.learning.failNextUpdate = true;
  await page.getByRole("button", { name: "标记已学完", exact: true }).click();
  await expect(page.getByRole("button", { name: "重试同步", exact: true })).toBeVisible();
  expect(recorded.learning.records.get("video-1").version).toBe(1);
  const originalMutation = recorded.learning.updates[0].mutation_id;
  await page.reload();
  await expect(page.getByRole("button", { name: "已标记学完", exact: true })).toBeEnabled();
  await expect.poll(() => recorded.learning.updates.length).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("region", { name: "本课学习记录", exact: true })).toContainText("学习位置已保存");
  expect([...new Set(recorded.learning.updates.map((request) => request.mutation_id))]).toEqual([originalMutation]);
  expect(recorded.learning.mutations.size).toBe(1);
  expect(recorded.learning.records.get("video-1").version).toBe(1);
  expectIsolated(recorded);
});

test("roadmap mobile keyboard selection appends an attributed quote to the existing draft without sending AI", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  const composer = page.getByPlaceholder("向 AI 助手提问或下达指令...", { exact: true });
  await expect(composer).toBeEnabled();
  await composer.fill("我的原问题尚未发送，请不要替换它。");
  await page.getByRole("tab", { name: "AI 概括", exact: true }).click();
  const source = page.locator('[data-reading-source-kind="ai_summary"]');
  await expect(source).toHaveAttribute("data-reading-content-version", /^sha256:/);
  await selectReadingText(source.getByText(ROADMAP_QUOTE, { exact: true }));
  const toolbar = page.getByRole("region", { name: "选中文字操作", exact: true });
  const prepare = toolbar.getByRole("button", { name: "放进问题草稿", exact: true });
  await expect(prepare).toBeEnabled();
  await expectFullyVisible(toolbar, 8);
  await page.keyboard.press("Alt+Enter");
  await expect(toolbar.getByRole("button", { name: "保存摘录", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(toolbar.getByRole("button", { name: "存为书签", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(prepare).toBeFocused();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "分析助手", exact: true });
  await expect(drawer).toBeVisible();
  await expect(composer).toHaveValue(new RegExp(`^我的原问题尚未发送，请不要替换它。\\n\\n[\\s\\S]*来源：AI 概括 · ${ROADMAP_HEADINGS[0]}[\\s\\S]*${ROADMAP_QUOTE}$`));
  expect(recorded.reading.sources).toHaveLength(2);
  expect(recorded.reading.creates).toHaveLength(0);
  const draft = await composer.inputValue();
  await drawer.getByRole("button", { name: "关闭对话", exact: true }).click();
  await page.reload();
  await page.getByRole("tab", { name: "AI 对话", exact: true }).click();
  await expect(composer).toHaveValue(draft);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expect(recorded.practice.submissions).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expectIsolated(recorded);
});

test("roadmap transcript excerpts and bookmarks keep their own revision through refresh and source changes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "回看出处 · 0:12", exact: true }).click();
  const source = page.locator('[data-reading-source-kind="transcript"]').filter({ hasText: SOURCE_TEXT });
  await expect(source).toHaveAttribute("data-reading-content-version", /^sha256:/);
  await selectReadingText(source);
  await expect(page.getByRole("button", { name: "保存摘录", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "保存摘录", exact: true }).click();
  await expect.poll(() => recorded.reading.marks.size).toBe(1);
  await expect(page.getByRole("region", { name: "选中文字操作", exact: true })).toHaveCount(0);
  await selectReadingText(source);
  await expect(page.getByRole("button", { name: "存为书签", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "存为书签", exact: true }).click();
  await expect.poll(() => recorded.reading.marks.size).toBe(2);
  expect(recorded.reading.creates.map((request) => request.kind)).toEqual(["excerpt", "bookmark"]);
  for (const request of recorded.reading.creates) expect(request.reference).toMatchObject({ source_kind: "transcript", source_version: 7, start_seconds: 12, end_seconds: 20 });
  expect(recorded.reading.creates[0].reference.content_version).toBe(contentDigest(["12000", "20000", SOURCE_TEXT].join("\x1f")));
  recorded.reading.sourceVersions.set("transcript", 8);
  await page.reload();
  const marks = await openReadingMarks(page);
  await expect(marks.locator("blockquote")).toHaveCount(2);
  await expect(marks.getByText("正文已改版，将按同名小节、原文时间或摘录文字回找；不保证原锚点仍一致。", { exact: true })).toHaveCount(2);
  await marks.getByRole("button", { name: /^筛选与整理/ }).click();
  await marks.getByRole("button", { name: "摘录", exact: true }).click();
  await expect(marks.locator("blockquote")).toHaveCount(1);
  await marks.getByRole("button", { name: /^删除摘录：/ }).click();
  const confirmation = page.getByRole("dialog", { name: "删除这条摘录或书签？", exact: true });
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(recorded.reading.deletes).toHaveLength(0);
  await marks.getByRole("button", { name: "回看来源", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "摘录与书签", exact: true })).toHaveCount(0);
  await expect(source).toBeInViewport();
  await expect(page.getByText("正文已改版，已在当前正文中找到保存的文字；原位置可能变化。", { exact: true })).toBeVisible();
  expect(recorded.reading.marks.size).toBe(2);
  await page.getByRole("button", { name: "返回摘录与书签", exact: true }).click();
  await marks.getByRole("button", { name: /^筛选与整理/ }).click();
  await marks.getByRole("button", { name: "摘录", exact: true }).click();
  await marks.getByRole("button", { name: /^删除摘录：/ }).click();
  await confirmation.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect.poll(() => recorded.reading.deleted.size).toBe(1);
  expect(recorded.reading.deletes).toHaveLength(1);
  expect(recorded.reading.deletes[0]).toMatchObject({ expected_workspace_id: "test", expected_actor_id: "browser-student", expected_version: "1" });
  await marks.getByRole("button", { name: "书签", exact: true }).click();
  await expect(marks.locator("blockquote")).toHaveCount(1);
  await expect(marks.locator("blockquote")).toHaveText(SOURCE_TEXT);
  expect([...recorded.learning.records.values()].every((progress) => !progress.completed)).toBe(true);
  expectIsolated(recorded);
});

test("roadmap bookmark navigation cannot discard an unsaved note when the learner cancels", async ({ page }) => {
  const recorded = await mockWorkspace(page, { focusMode: true, populatedTools: true });
  const markId = "00000000-0000-4000-8000-000000000005";
  recorded.reading.marks.set(markId, { id: markId, series_id: SERIES_ID, video_id: "video-1", series_title: "ROS 2 集成课程", video_title: VIDEO_TITLE, kind: "bookmark", title: "下次练习", quote: "记录发现成功但没有收到数据时的现象，再核对服务质量配置。", version: 1, source_status: "current", created_at: CREATED_AT, reference: { source_kind: "manual_note", note_id: "note-2", source_version: 1, content_version: contentDigest(["需要补充验证的条件", MANUAL_NOTE_CONTENT].join("\x1f")), anchor: "note-outline-1", anchor_label: "下次练习", ordinal: 0, start_seconds: null, end_seconds: null } });
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "笔记", exact: true }).click();
  await page.getByRole("button").filter({ hasText: TOOL_NOTE_TITLE }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "笔记正文", exact: true });
  await editor.fill("尚未保存的独立补充，不能被其他书签替换。");
  const marks = await openReadingMarks(page);
  await marks.getByRole("button", { name: "回看来源", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "离开未保存的编辑？", exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "留在当前页面", exact: true }).click();
  await expect(marks).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveValue("尚未保存的独立补充，不能被其他书签替换。");
  expect(recorded.reading.creates).toHaveLength(0);
  expect(recorded.reading.deletes).toHaveLength(0);
  expect(recorded.reading.marks.get(markId).reference.note_id).toBe("note-2");
  expectIsolated(recorded);
});

test("roadmap mobile full-text keyboard search opens a bounded saved-source window and restores the query", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await expect(page.getByRole("button", { name: "查找课程内容", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  const searchDialog = page.getByRole("dialog", { name: "搜索课程全文", exact: true });
  const query = searchDialog.getByRole("textbox", { name: "搜索关键词", exact: true });
  await expect(query).toBeFocused();
  await query.fill("条件 边界");
  await page.keyboard.press("Enter");
  await expect(searchDialog.locator(".workspace-search-result")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(searchDialog.locator(".workspace-search-result")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(searchDialog).toHaveCount(0);
  const previewTrigger = page.getByRole("button", { name: "查看保存的命中原文", exact: true });
  await expect(previewTrigger).toBeVisible();
  await expect(page.locator('[data-reading-source-kind="structured_summary"]').getByText(SAVED_SOURCE_QUOTE, { exact: false })).toHaveCount(0);
  expect(recorded.search.previews).toHaveLength(0);
  await previewTrigger.click();
  const preview = page.getByRole("dialog", { name: "保存原文片段", exact: true });
  await expect(preview.getByRole("region", { name: "当前保存原文窗口", exact: true })).toContainText(SAVED_SOURCE_QUOTE);
  await expect(preview).toContainText("此前还有保存正文");
  await expect(preview).toContainText("此后还有保存正文");
  await expectFullyVisible(preview, 12);
  expect(recorded.search.previews).toHaveLength(1);
  expect(recorded.search.previews[0]).toMatchObject({ result_id: "structured_summary:summary-1", query: "条件 边界", source_version: 9, reference: { field: "markdown" }, expected_excerpt: SAVED_SOURCE_QUOTE });
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/roadmap-search-source-390.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(previewTrigger).toBeFocused();
  await page.getByRole("button", { name: "返回搜索结果", exact: true }).click();
  await expect(query).toHaveValue("条件 边界");
  await expect(searchDialog.locator(".workspace-search-result")).toHaveCount(1);
  expect(recorded.search.previews).toHaveLength(1);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  expectIsolated(recorded);
});

test("roadmap narrow overlays retain keyboard focus and fit the screen after resizing", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  const source = page.locator('[data-reading-source-kind="ai_summary"]');
  await expect(source).toHaveAttribute("data-reading-content-version", /^sha256:/);
  await selectReadingText(source.getByText(ROADMAP_QUOTE, { exact: true }));
  const toolbar = page.getByRole("region", { name: "选中文字操作", exact: true });
  await expect(toolbar.getByRole("button", { name: "放进问题草稿", exact: true })).toBeEnabled();
  await expectFullyVisible(toolbar, 8);
  const targetSizes = await toolbar.locator('[role="toolbar"] button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
  expect(targetSizes.every((height) => height >= 32)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(toolbar).toHaveCount(0);
  const summaryTab = page.getByRole("tab", { name: "AI 概括", exact: true });
  await summaryTab.focus();
  await page.keyboard.press("Control+k");
  const searchDialog = page.getByRole("dialog", { name: "搜索课程全文", exact: true });
  await expect(searchDialog).toBeVisible();
  for (let step = 0; step < 7; step += 1) {
    await page.keyboard.press(step % 2 ? "Tab" : "Shift+Tab");
    expect(await searchDialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(summaryTab).toBeFocused();
  const menuTrigger = page.getByRole("button", { name: "更多应用操作", exact: true });
  await menuTrigger.focus();
  await page.keyboard.press("ArrowDown");
  const appMenu = page.getByRole("menu", { name: "更多应用操作", exact: true });
  for (const label of ["复习安排", "摘录与书签", "练习疑问", "下载与生成任务"]) {
    await expect(appMenu.getByRole("menuitem", { name: label, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("menuitem", { name: "复习安排", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "摘录与书签", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  const marks = page.getByRole("dialog", { name: "摘录与书签", exact: true });
  await expectFullyVisible(marks, 12);
  await page.keyboard.press("Shift+Tab");
  expect(await marks.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/roadmap-reading-overlays-320.png"), animations: "disabled" });
  await page.setViewportSize({ width: 900, height: 500 });
  await expectFullyVisible(marks, 12);
  await page.keyboard.press("Escape");
  await expect(menuTrigger).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(recorded.reading.creates).toHaveLength(0);
  expect(recorded.search.previews).toHaveLength(0);
  expectIsolated(recorded);
});

async function openReaderPreferences(page) {
  const trigger = page.getByRole("button", { name: "阅读设置", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "阅读设置", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "正文字号：18px", exact: true })).toBeEnabled();
  return { dialog, trigger };
}

async function openReviewQueue(page) {
  await openAppMenuItem(page, "复习安排");
  const dialog = page.getByRole("dialog", { name: "复习安排", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

function seedReviewQueue(recorded, count = 1) {
  recorded.reviews.items = Array.from({ length: count }, (_, index) => ({
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, key: `set-1:review-question-${index + 1}`,
    version: 2, queued: true, due_at: "2026-11-20T01:00:00Z", is_due: true, set_id: "set-1", set_title: "第一课理解检验",
    question_id: `review-question-${index + 1}`, series_id: SERIES_ID, series_title: "ROS 2 集成课程", video_id: "video-1",
    video_title: `复习课程 ${index + 1}`, question: { id: `review-question-${index + 1}`, prompt: `第 ${index + 1} 个条件怎样影响发现与通信？` },
    attempt_id: "attempt-1", assessment_status: "weak", weak_points: [{ focus_id: `focus-${index + 1}`, description: "说明发现与通信的区别" }], citations: [],
  }));
}

function seedPrivateMarks(recorded, count = 105) {
  for (let index = 0; index < count; index += 1) {
    const matches = index < 45;
    const sourceKind = matches ? "ai_summary" : "transcript";
    const id = `20000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    recorded.reading.marks.set(id, { id, series_id: matches ? SERIES_ID : "other-series", video_id: "video-1",
      series_title: matches ? "ROS 2 集成课程" : "另一门验证课程", video_title: VIDEO_TITLE, kind: "excerpt", title: `私有长摘录 ${index + 1}`,
      quote: `${"保留这段完整的学习记录，不应只导出屏幕预览。".repeat(65)}${matches ? "尾部校验词" : "另一段保存的原文"}`,
      version: 1, source_status: "current", created_at: CREATED_AT,
      reference: { source_kind: sourceKind, note_id: null, source_version: sourceKind === "ai_summary" ? 42 : 7,
        content_version: sourceKind === "ai_summary" ? contentDigest(["分布式发现学习稿", ROADMAP_CONTENT].join("\x1f"))
          : contentDigest(["12000", "20000", SOURCE_TEXT].join("\x1f")), anchor: null, anchor_label: null, ordinal: 0,
        start_seconds: sourceKind === "transcript" ? 12 : null, end_seconds: sourceKind === "transcript" ? 20 : null } });
  }
}

for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`continue reader settings preserve content, selection and anchors at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
    await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
    const source = page.locator('[data-reading-source-kind="ai_summary"]');
    await expect(source).toHaveAttribute("data-reading-content-version", /^sha256:/);
    const contentVersion = await source.getAttribute("data-reading-content-version");
    const originalText = await source.innerText();
    const paragraph = source.getByText(ROADMAP_QUOTE, { exact: true });
    const { dialog, trigger } = await openReaderPreferences(page);
    await dialog.getByRole("button", { name: "正文字号：18px", exact: true }).click();
    await dialog.getByRole("button", { name: "行间距：宽松", exact: true }).click();
    await dialog.getByRole("button", { name: "正文行宽：窄", exact: true }).click();
    await expect.poll(() => paragraph.evaluate((element) => getComputedStyle(element).fontSize)).toBe("18px");
    await expect.poll(() => paragraph.evaluate((element) => getComputedStyle(element).lineHeight)).toBe("36.9px");
    expect(recorded.reader.updates).toHaveLength(0);
    expect(recorded.reader.reads).toBe(1);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press(step % 2 ? "Tab" : "Shift+Tab");
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }
    await expectFullyVisible(dialog, 12);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/cookie-continue-20261122/reader-settings-${viewport.width}.png`), animations: "disabled" });
    await dialog.getByRole("button", { name: "保存阅读设置", exact: true }).click();
    await expect(dialog.getByText("阅读设置已保存到当前账号的工作区。", { exact: true })).toBeVisible();
    expect(recorded.reader.updates).toHaveLength(1);
    expect(recorded.reader.updates[0]).toEqual({ mutation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), expected_workspace_id: "test",
      expected_actor_id: "browser-student", expected_version: 0, preferences: { font_size: 18, line_height: 2.05, line_width_px: 640 } });
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(source).toHaveAttribute("data-reading-content-version", contentVersion);
    expect(await source.innerText()).toBe(originalText);
    await selectReadingText(paragraph);
    const selection = page.getByRole("region", { name: "选中文字操作", exact: true });
    await expect(selection.getByRole("button", { name: "放进问题草稿", exact: true })).toBeEnabled();
    await page.keyboard.press("Alt+Enter");
    await expect(selection.getByRole("button", { name: "保存摘录", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(selection.getByRole("button", { name: "存为书签", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(selection.getByRole("button", { name: "放进问题草稿", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    if (!await page.getByRole("button", { name: ROADMAP_HEADINGS[2], exact: true }).count()) {
      await page.getByRole("button", { name: "打开正文目录", exact: true }).click();
    }
    await page.getByRole("button", { name: ROADMAP_HEADINGS[2], exact: true }).click();
    await expect.poll(() => recorded.learning.records.get("video-1")?.reading["ai-summary"]?.anchor_label).toBe(ROADMAP_HEADINGS[2]);
    await page.reload();
    await expect(page.getByRole("heading", { name: ROADMAP_HEADINGS[2], exact: true })).toBeInViewport();
    await expect.poll(() => source.getByText(ROADMAP_QUOTE, { exact: true }).evaluate((element) => getComputedStyle(element).fontSize)).toBe("18px");
    expect(recorded.reader.updates).toHaveLength(1);
    expect(recorded.aiSummary.requests).toHaveLength(0);
    expect(recorded.practice.generations).toHaveLength(0);
    expect(recorded.reading.creates).toHaveLength(0);
    expect([...recorded.learning.records.values()].every((progress) => !progress.completed)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.evaluate(() => Object.keys(localStorage).some((key) => /reader.preferences|reader-preferences/.test(key)))).toBe(false);
    expectIsolated(recorded);
  });
}

test("continue reader settings share a draft in dark CSS layout zoom and 200 percent equivalent reflow", async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  await page.getByRole("button", { name: "标记已学完", exact: true }).waitFor();
  await page.evaluate(() => { document.documentElement.classList.add("dark"); document.documentElement.style.zoom = "200%"; });
  const { dialog, trigger } = await openReaderPreferences(page);
  await dialog.getByRole("button", { name: "正文字号：20px", exact: true }).click();
  await expectFullyVisible(dialog, 12);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/reader-settings-dark-200.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.evaluate(() => { document.documentElement.style.zoom = ""; });
  await page.setViewportSize({ width: 720, height: 500 });
  await openAppMenuItem(page, "设置");
  const settings = page.getByRole("dialog", { name: "界面设置", exact: true });
  await settings.getByRole("navigation", { name: "设置分类", exact: true }).getByRole("button", { name: "阅读", exact: true }).click();
  await expect(settings.getByRole("button", { name: "正文字号：20px", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByRole("button", { name: "恢复默认设置", exact: true })).toHaveCount(0);
  await expectFullyVisible(settings.locator(".workspace-settings-shell"), 12);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/reader-local-settings-dark-reflow-720.png"), animations: "disabled" });
  expect(recorded.reader.updates).toHaveLength(0);
  expect(recorded.asr.settingsWrites).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expectIsolated(recorded);
});

test("continue reader lost-response replay retains its UUID and compares a newer save instead of overwriting it", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  await page.goto(`/?series=${SERIES_ID}&video=video-1&tool=ai-summary`);
  const { dialog } = await openReaderPreferences(page);
  await dialog.getByRole("button", { name: "正文字号：18px", exact: true }).click();
  recorded.reader.failNextUpdate = true;
  await dialog.getByRole("button", { name: "保存阅读设置", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "再次确认原保存", exact: true })).toBeEnabled();
  const original = structuredClone(recorded.reader.updates[0]);
  recorded.reader.preferences.font_size = 20;
  recorded.reader.version = 2;
  await dialog.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "正文字号：18px", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(recorded.reader.updates).toHaveLength(1);
  await dialog.getByRole("button", { name: "再次确认原保存", exact: true }).click();
  await expect(dialog.getByText("当前保存值", { exact: true })).toBeVisible();
  expect(recorded.reader.updates).toEqual([original, original]);
  expect(recorded.reader.preferences.font_size).toBe(20);
  await dialog.getByRole("button", { name: "使用当前保存值", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "正文字号：20px", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(recorded.reader.updates).toHaveLength(2);
  expect(recorded.reader.mutations.size).toBe(1);
  expectIsolated(recorded);
});

test("continue review filters keep course and time labels on one line at 390px and 320px", async ({ page }, testInfo) => {
  test.setTimeout(60000);
  const recorded = await mockWorkspace(page, { focusMode: true });
  const layoutSamples = [];
  seedReviewQueue(recorded);
  recorded.reviews.items[0].series_title = "ROS 2 分布式发现、发布订阅与服务质量兼容性完整课程";
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 720 }]) {
    await page.setViewportSize(viewport);
    const dialog = await openReviewQueue(page);
    const course = dialog.getByRole("combobox", { name: "筛选复习课程", exact: true });
    await course.selectOption(SERIES_ID);
    await expect(dialog.getByRole("article", { name: "复习课程 1的复习题", exact: true })).toBeVisible();
    for (const control of [{ name: "筛选复习课程", label: "课程" }, { name: "筛选复习到期时间", label: "时间" }]) {
      const select = dialog.getByRole("combobox", { name: control.name, exact: true });
      const layout = await select.evaluate((element) => {
        const label = element.closest("label");
        const text = label.querySelector("span");
        const range = document.createRange();
        range.selectNodeContents(text);
        const textStyle = getComputedStyle(text);
        const selectStyle = getComputedStyle(element);
        const labelBounds = label.getBoundingClientRect();
        const textBounds = text.getBoundingClientRect();
        const selectBounds = element.getBoundingClientRect();
        const rowBounds = label.parentElement.getBoundingClientRect();
        return { text: text.textContent, text_classes: [...text.classList], white_space: textStyle.whiteSpace,
          flex_shrink: textStyle.flexShrink, line_height: Number.parseFloat(textStyle.lineHeight),
          line_count: range.getClientRects().length, text_height: range.getBoundingClientRect().height,
          select_min_width: selectStyle.minWidth, select_width: selectBounds.width,
          available_select_width: labelBounds.width, text_bottom: textBounds.bottom, select_top: selectBounds.top,
          select_left: selectBounds.left, select_right: selectBounds.right,
          label_left: labelBounds.left, label_right: labelBounds.right, row_left: rowBounds.left, row_right: rowBounds.right };
      });
      expect(layout.text).toBe(control.label);
      expect(layout.line_count).toBe(1);
      expect(layout.text_height).toBeLessThanOrEqual(layout.line_height + 1);
      expect(layout.select_top).toBeGreaterThanOrEqual(layout.text_bottom);
      expect(layout.select_min_width).toBe("0px");
      expect(layout.select_width).toBeGreaterThan(0);
      expect(layout.select_width).toBeLessThanOrEqual(layout.available_select_width + 1);
      expect(layout.select_left).toBeGreaterThanOrEqual(layout.label_left);
      expect(layout.select_right).toBeLessThanOrEqual(layout.label_right + 1);
      expect(layout.label_left).toBeGreaterThanOrEqual(layout.row_left);
      expect(layout.label_right).toBeLessThanOrEqual(layout.row_right + 1);
      if (control.label === "课程") expect(layout.select_width).toBeLessThan(256);
      layoutSamples.push({ viewport, ...layout });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.resolve(`../../.cache/ui-ref/cookie-continue-20261122/review-filters-polish-isolated-${viewport.width}.png`), animations: "disabled" });
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await testInfo.attach("Review filter single-line layout", { body: JSON.stringify(layoutSamples, null, 2), contentType: "application/json" });
  expect(recorded.reviews.adds).toHaveLength(0);
  expect(recorded.reviews.updates).toHaveLength(0);
  expect(recorded.reviews.removes).toHaveLength(0);
  expect(recorded.reader.updates).toHaveLength(0);
  expect(recorded.studyPacks.requests).toHaveLength(0);
  expect(recorded.practice.submissions).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  expectIsolated(recorded);
});

test("continue review quick dates and one confirmed undo remain scope-bound while next question only moves focus", async ({ page }) => {
  test.setTimeout(60000);
  const recorded = await mockWorkspace(page, { focusMode: true });
  seedReviewQueue(recorded, 22);
  const original = recorded.reviews.items[0].due_at;
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const dialog = await openReviewQueue(page);
  const first = dialog.getByRole("article", { name: "复习课程 1的复习题", exact: true });
  await expect(first).toBeVisible();
  const readsBeforeNext = recorded.reviews.reads.length;
  await first.getByRole("button", { name: "下一题", exact: true }).click();
  await expect(dialog.getByRole("article", { name: "复习课程 2的复习题", exact: true })).toBeFocused();
  expect(recorded.reviews.reads).toHaveLength(readsBeforeNext);
  expect(recorded.reviews.updates).toHaveLength(0);
  await first.getByRole("button", { name: "调整原复习安排", exact: true }).click();
  await first.getByRole("button", { name: "安排到明天 09:00", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "撤销上次改期", exact: true })).toBeEnabled();
  const request = recorded.reviews.updates[0];
  expect(request).toMatchObject({ expected_workspace_id: "test", expected_actor_id: "browser-student", expected_version: 2 });
  expect(await page.evaluate((value) => { const date = new Date(value); return [date.getHours(), date.getMinutes()]; }, request.due_at)).toEqual([9, 0]);
  await dialog.getByRole("button", { name: "撤销上次改期", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  expect(recorded.reviews.items[0].due_at).toBe(original);
  expect(recorded.reviews.updates[1]).toMatchObject({ due_at: original, expected_version: 3, expected_workspace_id: "test", expected_actor_id: "browser-student" });
  await dialog.getByRole("article", { name: "复习课程 20的复习题", exact: true }).getByRole("button", { name: "下一题", exact: true }).click();
  await expect(dialog.getByRole("article", { name: "复习课程 21的复习题", exact: true })).toBeFocused();
  expect(recorded.reviews.reads.at(-1)).toMatchObject({ offset: "20", limit: "20" });
  expect(recorded.reviews.updates).toHaveLength(2);
  expect(recorded.reviews.adds).toHaveLength(0);
  expect(recorded.reviews.removes).toHaveLength(0);
  expect(recorded.practice.submissions).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  expect([...recorded.learning.records.values()].every((progress) => !progress.completed)).toBe(true);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/review-next-page-1440.png"), animations: "disabled" });
  expectIsolated(recorded);
});

test("continue mobile review lost responses offer no undo and stale-version rescheduling requires explicit comparison", async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true });
  seedReviewQueue(recorded);
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const dialog = await openReviewQueue(page);
  const article = dialog.getByRole("article", { name: "复习课程 1的复习题", exact: true });
  recorded.reviews.failNextUpdate = true;
  await article.getByRole("button", { name: "调整原复习安排", exact: true }).click();
  await article.getByRole("button", { name: "安排到3 天后 09:00", exact: true }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "保存结果未确认" })).toBeVisible();
  await expect(article.getByRole("status")).toContainText("填写的时间已保留");
  await expect(dialog.getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  expect(recorded.reviews.updates).toHaveLength(1);
  await dialog.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(article.getByRole("button", { name: "保留已保存的安排", exact: true })).toBeEnabled();
  await article.getByRole("button", { name: "保留已保存的安排", exact: true }).click();
  const date = article.getByLabel("下次复习时间（本地时区）", { exact: true });
  await date.fill("2026-12-15T09:00");
  recorded.reviews.items[0].version += 1;
  recorded.reviews.items[0].due_at = "2026-12-17T01:00:00Z";
  await article.getByRole("button", { name: "保存安排", exact: true }).click();
  await expect(article.getByText("另一窗口已修改安排", { exact: true })).toBeVisible();
  await expect(date).toHaveValue("2026-12-15T09:00");
  await expect(article.getByRole("button", { name: "保存安排", exact: true })).toBeDisabled();
  expect(recorded.reviews.updates).toHaveLength(1);
  await article.getByRole("button", { name: "确认改为我填写的时间", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "撤销上次改期", exact: true })).toBeEnabled();
  expect(recorded.reviews.updates[1].expected_version).toBe(4);
  recorded.reviews.items[0].version += 1;
  recorded.reviews.items[0].due_at = "2026-12-18T01:00:00Z";
  await dialog.getByRole("button", { name: "撤销上次改期", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "撤销上次改期", exact: true })).toHaveCount(0);
  await expect(article.getByText("另一窗口已修改安排", { exact: true })).toBeVisible();
  expect(recorded.reviews.items[0].due_at).toBe("2026-12-18T01:00:00Z");
  expect(recorded.practice.generations).toHaveLength(0);
  await expectFullyVisible(dialog, 12);
  await article.getByText("已保存：", { exact: false }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/review-conflict-390.png"), animations: "disabled" });
  expectIsolated(recorded);
});

test("continue private study pack exports all applied full-quote matches rather than the loaded twenty records", async ({ page }) => {
  test.setTimeout(60000);
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  seedPrivateMarks(recorded);
  const downloads = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const marks = await openReadingMarks(page);
  await expect(marks.getByText("105 条保存", { exact: true })).toBeVisible();
  await expect(marks.locator("blockquote")).toHaveCount(20);
  await marks.getByRole("button", { name: /^筛选与整理/ }).click();
  await marks.getByRole("combobox", { name: /^课程/ }).selectOption(SERIES_ID);
  await marks.getByRole("combobox", { name: /^来源/ }).selectOption("ai_summary");
  await marks.getByRole("combobox", { name: /^整理方式/ }).selectOption("course");
  const query = marks.getByRole("textbox", { name: "搜索摘录标题和全文", exact: true });
  await query.fill("尾部校验词");
  await marks.getByRole("button", { name: "导出为文件", exact: true }).click();
  const exportButton = marks.getByRole("button", { name: "导出全部筛选结果（Markdown + JSON）", exact: true });
  await expect(exportButton).toBeDisabled();
  await query.press("Enter");
  await expect(marks.getByText("45 条保存", { exact: true })).toBeVisible();
  await expect(marks.locator("blockquote")).toHaveCount(20);
  await exportButton.click();
  await expect(marks.getByText(/已完整保存 45 条私有记录/)).toBeVisible();
  expect(recorded.studyPacks.requests).toEqual([{ expected_workspace_id: "test", expected_actor_id: "browser-student",
    filters: { series_id: SERIES_ID, video_id: null, kind: null, source_kind: "ai_summary", q: "尾部校验词" } }]);
  expect(recorded.studyPacks.replies[0].export.total).toBe(45);
  await expect(marks.getByRole("button", { name: "复制Markdown文件路径", exact: true })).toBeVisible();
  await expect(marks.getByRole("button", { name: "复制JSON文件路径", exact: true })).toBeVisible();
  await expect(marks.getByRole("button", { name: "复制校验清单文件路径", exact: true })).toBeVisible();
  await expect(marks).toContainText("study-pack.md");
  await expect(marks).toContainText("study-pack.json");
  await expect(marks).toContainText("manifest.json");
  expect(downloads).toEqual([]);
  expect(recorded.reading.creates).toHaveLength(0);
  expect(recorded.reading.deletes).toHaveLength(0);
  expect(recorded.aiSummary.requests).toHaveLength(0);
  expect(recorded.practice.generations).toHaveLength(0);
  await marks.locator(".workspace-reading-mark-export-result").scrollIntoViewIfNeeded();
  await expectFullyVisible(marks.locator(".workspace-reading-mark-export-result"), 12);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/private-study-pack-complete.png"), animations: "disabled" });
  expectIsolated(recorded);
});

test("continue private export cancellation and filter or actor changes ignore delayed completed paths", async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 390, height: 844 });
  const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
  seedPrivateMarks(recorded, 45);
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  const marks = await openReadingMarks(page);
  await expectFullyVisible(marks, 12);
  await page.screenshot({ path: path.resolve("../../.cache/ui-ref/cookie-continue-20261122/private-marks-390.png"), animations: "disabled" });
  await marks.getByRole("button", { name: /^筛选与整理/ }).click();
  await marks.getByRole("button", { name: "导出为文件", exact: true }).click();
  const exportButton = marks.getByRole("button", { name: "导出全部筛选结果（Markdown + JSON）", exact: true });
  const cancelled = controlledResponse();
  const filtered = controlledResponse();
  const actorChanged = controlledResponse();
  try {
    recorded.studyPacks.nextGate = cancelled;
    await exportButton.click();
    await expect(marks.getByRole("button", { name: "取消导出", exact: true })).toBeEnabled();
    await marks.getByRole("button", { name: "取消导出", exact: true }).click();
    await expect(marks.getByText(/已取消导出请求/)).toBeVisible();
    cancelled.release();
    await expect.poll(() => recorded.studyPacks.replies.length).toBe(1);
    await expect(marks.getByText(/已完整保存/)).toHaveCount(0);
    await expect(marks.getByText(/study-pack-20261122/)).toHaveCount(0);
    recorded.studyPacks.nextGate = filtered;
    await exportButton.click();
    await expect(marks.getByRole("button", { name: "取消导出", exact: true })).toBeEnabled();
    await marks.getByRole("combobox", { name: /^来源/ }).selectOption("transcript");
    filtered.release();
    await expect.poll(() => recorded.studyPacks.replies.length).toBe(2);
    await expect(marks.getByText(/已完整保存/)).toHaveCount(0);
    await expect(marks.getByText(/study-pack-20261122/)).toHaveCount(0);
    await marks.getByRole("combobox", { name: /^来源/ }).selectOption("");
    await expect(marks.getByText("45 条保存", { exact: true })).toBeVisible();
    await expect(marks.locator("blockquote")).toHaveCount(20);
    recorded.studyPacks.nextGate = actorChanged;
    await exportButton.click();
    await expect(marks.getByRole("button", { name: "取消导出", exact: true })).toBeEnabled();
    recorded.owner.actor_id = "other-browser-student";
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => recorded.learning.resumeReads).toBeGreaterThan(1);
    actorChanged.release();
    await expect.poll(() => recorded.studyPacks.replies.length).toBe(3);
    await expect(marks.getByText(/已完整保存/)).toHaveCount(0);
    await expect(marks.getByText(/study-pack-20261122/)).toHaveCount(0);
    await expect(marks.locator("blockquote")).toHaveCount(0);
    expect(recorded.studyPacks.requests).toHaveLength(3);
    expect(recorded.studyPacks.requests.every((request) => request.expected_actor_id === "browser-student")).toBe(true);
    expect(recorded.reading.deletes).toHaveLength(0);
    expect(recorded.aiSummary.requests).toHaveLength(0);
    expect(recorded.practice.generations).toHaveLength(0);
    expectIsolated(recorded);
  } finally {
    cancelled.release();
    filtered.release();
    actorChanged.release();
  }
});

for (const total of [21, 41]) {
  test(`continue private confirmed deletion refills the loaded ${total - 1} of ${total} records without losing the shifted tail`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const recorded = await mockWorkspace(page, { focusMode: true, roadmapReading: true });
    seedPrivateMarks(recorded, total);
    await page.goto(`/?series=${SERIES_ID}&video=video-1`);
    const marks = await openReadingMarks(page);
    await expect(marks.getByText(`${total} 条保存`, { exact: true })).toBeVisible();
    await expect(marks.locator("blockquote")).toHaveCount(20);
    if (total === 41) {
      await marks.getByRole("button", { name: "加载更多", exact: true }).click();
      await expect(marks.getByText("41 条保存", { exact: true })).toBeVisible();
      await expect(marks.locator("blockquote")).toHaveCount(40);
    }
    const query = marks.getByRole("textbox", { name: "搜索摘录标题和全文", exact: true });
    await query.fill("尚未提交的全文查询草稿");
    const readsBeforeDelete = recorded.reading.lists.length;
    await marks.getByRole("button", { name: "删除摘录：私有长摘录 1", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "删除这条摘录或书签？", exact: true });
    await confirmation.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(marks.getByText(`${total - 1} 条保存`, { exact: true })).toBeVisible();
    await expect(marks.locator("blockquote")).toHaveCount(total - 1);
    await expect(marks.getByRole("button", { name: "删除摘录：私有长摘录 1", exact: true })).toHaveCount(0);
    await expect(marks.getByRole("button", { name: `删除摘录：私有长摘录 ${total}`, exact: true })).toHaveCount(1);
    await expect(marks.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0);
    await expect(query).toHaveValue("尚未提交的全文查询草稿");
    expect(recorded.reading.lists.slice(readsBeforeDelete).map((request) => [request.page, request.page_size])).toEqual(
      total === 21 ? [["1", "20"]] : [["1", "20"], ["2", "20"]]);
    expect(recorded.reading.deletes).toEqual([{ id: "20000000-0000-4000-8000-000000000001", expected_version: "1",
      expected_workspace_id: "test", expected_actor_id: "browser-student" }]);
    expect(recorded.reading.creates).toHaveLength(0);
    expect(recorded.studyPacks.requests).toHaveLength(0);
    expect(recorded.practice.generations).toHaveLength(0);
    expectIsolated(recorded);
  });
}

const REVIEW_FEEDBACK_DESCRIPTIONS = ["说明发现机制", "说明互相识别"];
const REVIEW_FEEDBACK_NOTICE = "保存意见，非确认成绩 · 查看不调用 AI";
const REVIEW_FEEDBACK_LONG_COMMENT = String.raw`保存的意见应逐项核对，不应把引文存在当作判断正确。

\`\`\`python
from collections.abc import Mapping, Sequence
def describe_participants(participants: Sequence[tuple[str, Mapping[str, tuple[str, Sequence[tuple[int, float, str]]]]]]) -> Mapping[str, Sequence[tuple[str, str, float]]]:
    return {"discovery": [("participant", "matching_requires_separate_checks", 0.0)]}
\`\`\`

$$
\operatorname{DiscoveryEvidence}(p_1,p_2,p_3,p_4,p_5,p_6,p_7,p_8,p_9,p_{10},p_{11},p_{12}) \not\Rightarrow \operatorname{ConfirmedCorrectness}(p_1,p_2,p_3,p_4,p_5,p_6)
$$`.replaceAll("\\`", "`");

function savedReviewFeedback({ state = "disagreed", historical = false, noTime = false, longContent = false, type = "short_answer", unanswered = false } = {}) {
  const question = { id: "question-1", type, prompt: "在没有中心服务器的情况下，说明 DDS 的发现作用与节点互相识别的作用。", max_score: 10 };
  if (type === "single_choice") question.options = [{ id: "A", text: "通过中心服务器发现" }, { id: "B", text: "通过 DDS 分布式发现" }];
  const rawPoint = (index, earnedPoints, stage) => ({ rubric_id: `review-point-${index + 1}`, earned_points: earnedPoints,
    evidence_quote: index ? "节点互相识别" : "DDS",
    feedback: longContent && index === 0 && stage === "初评" ? REVIEW_FEEDBACK_LONG_COMMENT : `${stage}保存意见：区分发现机制与互相识别，不作最终结论。`,
    grounding: { assessment: "supported", reason: "该评阅使用已保存的课程摘录核对条件。", given_assumptions: ["在没有中心服务器的情况下"],
      sources: [{ segment_id: "source-1", quote: SOURCE_TEXT }] } });
  const initialRaw = { question_id: question.id, needs_review: false, confidence: 0.9, score: 987654,
    feedback: "RAW_UNVALIDATED_BATCH", rubric_scores: [3, 3].map((score, index) => rawPoint(index, score, "初评")) };
  const independentRaw = { ...structuredClone(initialRaw), answer_consistency: "consistent",
    rubric_scores: [2, 4].map((score, index) => rawPoint(index, score, "独立复核")) };
  const validatedPoint = (point, index) => {
    const location = { slot: 1, target_type: "video", series_id: SERIES_ID, video_id: "video-1", video_title: VIDEO_TITLE,
      start_seconds: 12, end_seconds: 20, text: SOURCE_TEXT };
    if (noTime) delete location.start_seconds;
    return { ...structuredClone(point), description: REVIEW_FEEDBACK_DESCRIPTIONS[index], max_points: 5, needs_review: false,
      grounding: { ...structuredClone(point.grounding), citations: [{ id: "source-1", source_type: "transcript", search_scope: "video", slots: [location,
        { ...location, video_id: "video-2" }, { ...location, text: "UNBOUND_SOURCE_MUST_NOT_RENDER" },
        { ...location, target_type: "document" }, { ...location, start_seconds: "12" }, { ...location, series_id: "another-series" }] }] } };
  };
  const initialValidated = { question_id: question.id, source_version: 3, needs_review: false, confidence: 0.9, score: 6,
    rubric_scores: initialRaw.rubric_scores.map((point, index) => validatedPoint(point, index)) };
  const independentValidated = { ...structuredClone(initialValidated),
    rubric_scores: independentRaw.rubric_scores.map((point, index) => validatedPoint(point, index)) };
  const result = { question_id: question.id, question_type: type, answer: unanswered ? "" : type === "single_choice" ? "B" : "DDS 进行分布式发现，节点互相识别。",
    score: null, max_score: 10, needs_review: true, assessment_status: unanswered ? "unanswered" : "needs_review",
    feedback: "本题保留已保存的复核记录，请对照原话与课程。", correct_points: [], missing_points: [],
    reference_answer: "REVIEW_REFERENCE_ANSWER_MUST_STAY_FOLDED", citations: [],
    rubric_scores: initialValidated.rubric_scores.map((point) => ({ ...structuredClone(point), earned_points: null, needs_review: true })),
    grading_review: { status: state, reason: "保存的复核说明只用于追溯意见，不恢复本题分数。", source_version: 3,
      agreement_is_correctness_proof: false, review_error: state === "failed" ? "invalid_response" : null,
      initial_judgment: initialRaw, independent_judgments: [independentRaw], initial_validated_judgment: initialValidated,
      independent_validated_judgment: independentValidated } };
  if (["missing", "failed"].includes(state)) {
    result.grading_review.independent_judgments = [];
    result.grading_review.independent_validated_judgment = null;
  }
  const attempt = { id: "attempt-1", attempt_id: "attempt-1", set_id: "set-1", status: "succeeded", score: null, max_score: 10,
    needs_review: true, answers: [result] };
  const set = { id: "set-1", title: "发现机制复核检验", status: "ready", difficulty: "intermediate", source_version: 3,
    stale: historical, questions: [question], attempts: [{ id: attempt.id, created_at: CREATED_AT, status: "succeeded", score: null, max_score: 10 }] };
  return { set, attempt };
}

async function mockSavedReviewFeedback(page, options = {}) {
  const recorded = await mockWorkspace(page, { focusMode: true });
  const saved = savedReviewFeedback(options);
  const reads = { gets: [], nonPersistentBackgroundPosts: [], expectedBackgroundProgress: [], blockedWrites: [], sourceOpened: false, phase: "startup" };
  const practicePath = `/api/videos/${SERIES_ID}/video-1/practice`;
  await page.addInitScript(() => localStorage.setItem("vsummary:local-installation:video-include.workspace-presentation",
    JSON.stringify({ mode: "focus", tools: { video: "practice", series: "series-overview" } })));
  for (const videoId of ["video-1", "video-2"]) recorded.learning.records.set(videoId, {
    series_id: SERIES_ID, video_id: videoId, series_title: "ROS 2 集成课程", video_title: videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE,
    version: 0, current_source_version: 42, source_version: 42, duration_seconds: 60, position_seconds: 0, reading: {},
    last_tool: "practice", completed: false, last_studied_at: null, updated_at: null, stale_reading: [],
  });
  await page.route("**/api/**", async (route) => {
    const ticket = Symbol("saved-review-route");
    recorded.activeRoutes.add(ticket);
    try {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== "http://127.0.0.1:4174") {
        recorded.unexpected.push(request.url());
        return await route.abort();
      }
      if (!address.pathname.startsWith("/api/")) return await route.fallback();
      if (request.method() !== "GET") {
        if (request.method() === "POST" && ["/api/agent/session/recover", "/api/agent/context/usage"].includes(address.pathname)) {
          reads.nonPersistentBackgroundPosts.push(`${request.method()} ${address.pathname}`);
          const body = request.postDataJSON();
          const payload = address.pathname === "/api/agent/session/recover" ? { session_id: body.session_id, restored: true, messages: [] }
            : { session_id: body.session_id, scope_type: "video", memory_key: "test", estimated_total_tokens: 100, window_tokens: 1000000,
              reserved_output_tokens: 1000, warning_threshold_tokens: 800000, compact_threshold_tokens: 900000, blocking_threshold_tokens: 999000,
              remaining_tokens: 998900, usage_percent: 0.01, level: "normal", sources: [] };
          return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
        }
        const body = request.postDataJSON();
        const position = body?.reading?.overview;
        const safeProgress = request.method() === "PUT" && address.pathname === `/api/videos/${SERIES_ID}/video-1/learning-progress`
          && reads.sourceOpened && body && Object.keys(body).every((key) => ["mutation_id", "expected_workspace_id", "expected_actor_id",
            "expected_version", "source_version", "last_tool", "reading"].includes(key))
          && typeof body.mutation_id === "string" && /^[0-9a-f-]{36}$/i.test(body.mutation_id)
          && body.expected_workspace_id === "test" && body.expected_actor_id === "browser-student"
          && Number.isSafeInteger(body.expected_version) && body.expected_version >= 0 && body.source_version === 42
          && [undefined, "overview", "practice"].includes(body.last_tool)
          && body.reading && Object.keys(body.reading).length === 1 && position
          && Object.keys(position).every((key) => ["anchor_id", "anchor_label", "content_version", "ordinal", "offset_ratio"].includes(key))
          && typeof position.anchor_id === "string" && position.anchor_id.length <= 256
          && typeof position.anchor_label === "string" && position.anchor_label.length <= 512
          && typeof position.content_version === "string" && position.content_version.length <= 192
          && Number.isSafeInteger(position.ordinal) && position.ordinal >= 0
          && Number.isFinite(position.offset_ratio) && position.offset_ratio >= 0 && position.offset_ratio <= 1;
        if (safeProgress) {
          reads.expectedBackgroundProgress.push({ method: "PUT", path: address.pathname, phase: reads.phase, fixtureFake: true, body });
          const progress = { ...structuredClone(recorded.learning.records.get("video-1")), version: body.expected_version + 1,
            reading: { overview: { ...position, source_version: 42 } }, last_tool: body.last_tool ?? "overview", last_studied_at: CREATED_AT, updated_at: CREATED_AT };
          return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ scope: recorded.owner, progress }) });
        }
        reads.blockedWrites.push({ method: request.method(), path: address.pathname, phase: reads.phase, body });
        recorded.unexpected.push(`${request.method()} ${address.pathname}`);
        return await route.abort("blockedbyclient");
      }
      reads.gets.push(`${address.pathname}${address.search}`);
      let payload;
      if (address.pathname === practicePath) payload = { scope: recorded.owner, sets: [{ id: saved.set.id, title: saved.set.title, question_count: 1, status: "ready" }],
        active_job_id: null, supported_question_types: ["single_choice", "short_answer", "multiple_choice"], supports_request_lookup: true };
      if (address.pathname === `${practicePath}/set-1`) payload = { ...saved.set, scope: recorded.owner };
      if (address.pathname === `${practicePath}/set-1/attempts/attempt-1`) payload = { ...saved.attempt, scope: recorded.owner };
      if (address.pathname === "/api/settings" && options.dark) payload = { theme: "dark", show_takeaways: true, asr_provider: "aliyun_bailian",
        asr_model_quality: "large-v3-turbo", window_tokens: 1000000, auto_generate_artifacts: [] };
      if (payload) return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
      return await route.fallback();
    } finally { recorded.activeRoutes.delete(ticket); }
  });
  return { recorded, reads, saved };
}

function expectSavedReviewReadOnly(recorded, reads) {
  expect(reads.blockedWrites).toEqual([]);
  expect(recorded.practice.generations).toEqual([]);
  expect(recorded.practice.submissions).toEqual([]);
  expect(recorded.aiSummary.requests).toEqual([]);
  expect(recorded.reviews.adds).toEqual([]);
  expect(recorded.reviews.updates).toEqual([]);
  expect(recorded.reviews.removes).toEqual([]);
  expect(recorded.reader.updates).toEqual([]);
  expect(recorded.learning.updates).toEqual([]);
  expect(recorded.reading.creates).toEqual([]);
  expect(recorded.reading.deletes).toEqual([]);
  expect(recorded.studyPacks.requests).toEqual([]);
  expect(recorded.asr.settingsWrites).toBe(0);
  expectIsolated(recorded);
}

async function openSavedReviewFeedback(page) {
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  await expect(page.getByRole("region", { name: "评阅结果", exact: true })).toBeVisible();
}

async function finishSavedReviewFeedback(page, testInfo, name, recorded, reads) {
  await page.goto("http://127.0.0.1:4174/__isolated-workspace-teardown.html");
  await page.waitForTimeout(100);
  await expect.poll(() => recorded.activeRoutes.size).toBe(0);
  expectSavedReviewReadOnly(recorded, reads);
  const details = { fixtureFake: true, realProviderCalls: 0, realBackendWrites: 0, reads, activeRoutes: recorded.activeRoutes.size };
  const reportPath = process.env.PRACTICE_REVIEW_EVIDENCE_ROOT
    ? path.join(process.env.PRACTICE_REVIEW_EVIDENCE_ROOT, `${name}.json`) : testInfo.outputPath(`${name}.json`);
  await writeFile(reportPath, JSON.stringify(details, null, 2), { flag: "wx" });
  await testInfo.attach("Saved review final requests including teardown", { path: reportPath, contentType: "application/json" });
}

async function saveReviewFeedbackEvidence(page, testInfo, name, details) {
  const evidencePath = (suffix) => process.env.PRACTICE_REVIEW_EVIDENCE_ROOT
    ? path.join(process.env.PRACTICE_REVIEW_EVIDENCE_ROOT, `${name}.${suffix}`) : testInfo.outputPath(`${name}.${suffix}`);
  const screenshotPath = evidencePath("png");
  await writeFile(screenshotPath, await page.screenshot({ animations: "disabled" }), { flag: "wx" });
  await testInfo.attach(name, { path: screenshotPath, contentType: "image/png" });
  const metricsPath = evidencePath("json");
  await writeFile(metricsPath, JSON.stringify(details, null, 2), { flag: "wx" });
  await testInfo.attach(`${name} measured layout and read-only API`, { path: metricsPath, contentType: "application/json" });
}

async function reviewFeedbackLayout(card) {
  return card.evaluate((element) => {
    const bounds = (target) => {
      const rect = target.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const trigger = element.querySelector(".practice-grading-review-disclosure > button");
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    const stages = [...element.querySelectorAll("li > section")].map((stage) => ({ label: stage.getAttribute("aria-label"), ...bounds(stage) }));
    const markdown = [...element.querySelectorAll("pre, .katex-display")].map((block) => ({ tag: block.tagName,
      displayMath: block.classList.contains("katex-display"), scrollWidth: block.scrollWidth, clientWidth: block.clientWidth,
      overflowX: getComputedStyle(block).overflowX, ...bounds(block) }));
    return { viewportWidth: window.innerWidth, pageScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth, bodyClientWidth: document.body.clientWidth,
      card: { ...bounds(element), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth },
      content: { scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth },
      trigger: { ...bounds(trigger), label: trigger.innerText, expanded: trigger.getAttribute("aria-expanded"),
        controls: trigger.getAttribute("aria-controls"), id: trigger.id },
      panel: { hidden: panel.hidden, role: panel.getAttribute("role"), labelledBy: panel.getAttribute("aria-labelledby") }, stages, markdown };
  });
}

async function probeReviewMathScroll(card) {
  return card.locator(".katex-display").evaluate((element) => {
    const initialScrollLeft = element.scrollLeft;
    element.scrollLeft = element.scrollWidth;
    const movedScrollLeft = element.scrollLeft;
    element.scrollLeft = initialScrollLeft;
    return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, initialScrollLeft, movedScrollLeft,
      restoredScrollLeft: element.scrollLeft };
  });
}

for (const width of [1440, 390]) {
  test(`review feedback saved point disagreements remain folded and read-only at ${width}`, async ({ page }, testInfo) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { recorded, reads } = await mockSavedReviewFeedback(page, { longContent: true });
    await openSavedReviewFeedback(page);
    const card = page.getByRole("region", { name: "复核意见对照", exact: true });
    await expect(card).toHaveAttribute("data-review-state", "disagreed");
    const trigger = card.getByRole("button", { name: /^2 个要点的评分意见不同/ });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toHaveAccessibleName(/2 个要点的评分意见不同，暂不确认分数.*保存意见，非确认成绩 · 查看不调用 AI/);
    await expect(card.getByText(REVIEW_FEEDBACK_NOTICE, { exact: true })).toBeVisible();
    await expect(card.getByText(/两次一致都不证明判断正确/)).not.toBeVisible();
    await expect(card.getByText(REVIEW_FEEDBACK_DESCRIPTIONS[0], { exact: true })).not.toBeVisible();
    await expect(page.getByText("REVIEW_REFERENCE_ANSWER_MUST_STAY_FOLDED", { exact: true })).not.toBeVisible();
    await trigger.scrollIntoViewIfNeeded();
    const folded = await reviewFeedbackLayout(card);
    expect(folded.panel).toEqual({ hidden: true, role: "region", labelledBy: folded.trigger.id });
    expect(folded.trigger.height).toBeGreaterThanOrEqual(40);
    expect(folded.pageScrollWidth).toBeLessThanOrEqual(width);
    expect(folded.bodyScrollWidth).toBeLessThanOrEqual(width);
    expect(folded.card.scrollWidth).toBeLessThanOrEqual(folded.card.clientWidth + 1);
    await saveReviewFeedbackEvidence(page, testInfo, `saved-disagreement-folded-${width}`, { folded, reads });
    await expect.poll(() => recorded.activeRoutes.size).toBe(0);
    const backgroundPostsBeforeDetails = reads.nonPersistentBackgroundPosts.length;
    const backgroundProgressBeforeDetails = reads.expectedBackgroundProgress.length;
    const getsBeforeDetails = reads.gets.length;
    reads.phase = "card_details";
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByText(/两次一致都不证明判断正确/)).toBeVisible();
    await expect(card.getByRole("region", { name: `初评意见 · ${REVIEW_FEEDBACK_DESCRIPTIONS[0]}`, exact: true })).toContainText("3 / 5 · 评阅意见");
    await expect(card.getByRole("region", { name: `独立复核意见 · ${REVIEW_FEEDBACK_DESCRIPTIONS[0]}`, exact: true })).toContainText("2 / 5 · 评阅意见");
    await expect(card.getByRole("region", { name: `独立复核意见 · ${REVIEW_FEEDBACK_DESCRIPTIONS[1]}`, exact: true })).toContainText("4 / 5 · 评阅意见");
    await expect(card.getByRole("button", { name: "复核原文 · 0:12", exact: true })).toHaveCount(4);
    await expect(card.locator("pre")).toHaveCount(1);
    await expect(card.locator(".katex-display")).toHaveCount(1);
    await expect(card).not.toContainText("RAW_UNVALIDATED");
    await expect(card).not.toContainText("987654");
    await expect(card).not.toContainText("UNBOUND_SOURCE_MUST_NOT_RENDER");
    const reviewSummary = page.getByRole("region", { name: "评阅结果", exact: true });
    await expect(reviewSummary).toContainText("1 题需要复核");
    await expect(reviewSummary).toContainText("先核对逐题反馈");
    await expect(reviewSummary).not.toContainText(/参考得分\s*\d/);
    const expanded = await reviewFeedbackLayout(card);
    expect(expanded.panel).toEqual({ hidden: false, role: "region", labelledBy: expanded.trigger.id });
    expect(expanded.pageScrollWidth).toBeLessThanOrEqual(width);
    expect(expanded.bodyScrollWidth).toBeLessThanOrEqual(width);
    expect(expanded.card.scrollWidth).toBeLessThanOrEqual(expanded.card.clientWidth + 1);
    expect(expanded.content.scrollWidth).toBeLessThanOrEqual(expanded.content.clientWidth + 1);
    expect(expanded.stages[1].top).toBeGreaterThanOrEqual(expanded.stages[0].bottom);
    expect(Math.abs(expanded.stages[0].left - expanded.stages[1].left)).toBeLessThanOrEqual(1);
    for (const block of expanded.markdown) {
      expect(block.left).toBeGreaterThanOrEqual(expanded.card.left);
      expect(block.right).toBeLessThanOrEqual(expanded.card.right + 1);
      if (block.displayMath) expect(block.overflowX).toBe("auto");
      else expect(block.scrollWidth).toBeLessThanOrEqual(block.clientWidth + 1);
    }
    const mathScroll = await probeReviewMathScroll(card);
    if (width === 390) {
      expect(mathScroll.scrollWidth).toBeGreaterThan(mathScroll.clientWidth);
      expect(mathScroll.movedScrollLeft).toBeGreaterThan(mathScroll.initialScrollLeft);
      expect(mathScroll.restoredScrollLeft).toBe(mathScroll.initialScrollLeft);
    }
    await card.locator("pre").scrollIntoViewIfNeeded();
    await saveReviewFeedbackEvidence(page, testInfo, `saved-disagreement-expanded-${width}`, { expanded, mathScroll, reads });
    expect(reads.nonPersistentBackgroundPosts).toHaveLength(backgroundPostsBeforeDetails);
    expect(reads.expectedBackgroundProgress).toHaveLength(backgroundProgressBeforeDetails);
    expect(reads.gets).toHaveLength(getsBeforeDetails);
    reads.phase = "source_navigation";
    reads.sourceOpened = true;
    await card.getByRole("button", { name: "复核原文 · 0:12", exact: true }).first().click();
    await expect(page.locator('[aria-current="time"]').filter({ hasText: SOURCE_TEXT })).toBeVisible();
    await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
    reads.phase = "source_return_and_teardown";
    const returnedTrigger = page.getByRole("region", { name: "复核意见对照", exact: true }).getByRole("button", { name: /^2 个要点的评分意见不同/ });
    await expect(returnedTrigger).toBeVisible();
    if (await returnedTrigger.getAttribute("aria-expanded") === "false") await returnedTrigger.click();
    await returnedTrigger.press("Escape");
    await expect(returnedTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(returnedTrigger).toBeFocused();
    await expect.poll(() => recorded.activeRoutes.size).toBe(0);
    expectSavedReviewReadOnly(recorded, reads);
    await testInfo.attach("Saved review API isolation after source navigation", { body: JSON.stringify({ reads, activeRoutes: recorded.activeRoutes.size }, null, 2), contentType: "application/json" });
    await finishSavedReviewFeedback(page, testInfo, `saved-disagreement-final-requests-${width}`, recorded, reads);
  });
}

test("review feedback historical long code and math reflow in a narrow dark view without current scores", async ({ page }, testInfo) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const { recorded, reads } = await mockSavedReviewFeedback(page, { historical: true, longContent: true, dark: true });
  await openSavedReviewFeedback(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  const card = page.getByRole("region", { name: "历史复核意见对照", exact: true });
  await expect(card).toHaveAttribute("data-review-state", "historical");
  const trigger = card.getByRole("button", { expanded: false });
  await expect(trigger).toHaveAccessibleName(/课程已更新，以下只对照历史复核意见.*保存意见，非确认成绩 · 查看不调用 AI/);
  await trigger.click();
  await expect(card.getByText("复核记录对应历史来源版本 3", { exact: true })).toBeVisible();
  await expect(card).not.toContainText(/\d+ \/ 5 · 评阅意见/);
  await expect(card.getByRole("button", { name: "历史复核出处 · 0:12", exact: true })).toHaveCount(4);
  await expect(page.getByRole("button", { name: "历史参考回答（课程已更新）", exact: true })).toHaveAttribute("aria-expanded", "false");
  await card.locator("pre").scrollIntoViewIfNeeded();
  const layout = await reviewFeedbackLayout(card);
  expect(layout.pageScrollWidth).toBeLessThanOrEqual(320);
  expect(layout.bodyScrollWidth).toBeLessThanOrEqual(320);
  expect(layout.card.scrollWidth).toBeLessThanOrEqual(layout.card.clientWidth + 1);
  expect(layout.content.scrollWidth).toBeLessThanOrEqual(layout.content.clientWidth + 1);
  expect(layout.markdown).toHaveLength(2);
  for (const block of layout.markdown) {
    expect(block.right).toBeLessThanOrEqual(layout.card.right + 1);
    if (!block.displayMath) expect(block.scrollWidth).toBeLessThanOrEqual(block.clientWidth + 1);
  }
  const mathScroll = await probeReviewMathScroll(card);
  expect(mathScroll.scrollWidth).toBeGreaterThan(mathScroll.clientWidth);
  expect(mathScroll.movedScrollLeft).toBeGreaterThan(mathScroll.initialScrollLeft);
  expect(mathScroll.restoredScrollLeft).toBe(mathScroll.initialScrollLeft);
  await expect.poll(() => recorded.activeRoutes.size).toBe(0);
  expectSavedReviewReadOnly(recorded, reads);
  await saveReviewFeedbackEvidence(page, testInfo, "saved-historical-dark-320", { layout, mathScroll, reads });
  await finishSavedReviewFeedback(page, testInfo, "saved-historical-final-requests-320", recorded, reads);
});

test("review feedback missing failed no-time choice and unanswered records preserve safety boundaries", async ({ page }, testInfo) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { recorded, reads, saved } = await mockSavedReviewFeedback(page, { state: "missing" });
  for (const boundary of [{ label: "missing", state: "missing" }, { label: "failed", state: "failed" },
    { label: "no-time", noTime: true }, { label: "choice", type: "single_choice" }, { label: "unanswered", unanswered: true }]) {
    await test.step(boundary.label, async () => {
      Object.assign(saved, savedReviewFeedback(boundary));
      await openSavedReviewFeedback(page);
      if (boundary.type === "single_choice" || boundary.unanswered) {
        await expect(page.getByRole("region", { name: /复核意见对照/ })).toHaveCount(0);
        await expect(page.getByText("REVIEW_REFERENCE_ANSWER_MUST_STAY_FOLDED", { exact: true })).not.toBeVisible();
        if (boundary.unanswered) {
          await expect(page.getByRole("article", { name: "第 1 题反馈 · 简答题", exact: true })).toContainText("未作答");
          await expect(page.getByRole("button", { name: /参考回答/ })).toHaveCount(0);
        }
      } else {
        const card = page.getByRole("region", { name: "复核意见对照", exact: true });
        await expect(card).toHaveAttribute("data-review-state", boundary.state ?? "disagreed");
        await card.getByRole("button", { expanded: false }).click();
        if (boundary.noTime) {
          await expect(card.getByText(SOURCE_TEXT, { exact: true })).toHaveCount(4);
          await expect(card.getByText("课程摘录已保留，暂无可核验的时间定位", { exact: true })).toHaveCount(4);
          await expect(card.getByRole("button", { name: /^复核原文/ })).toHaveCount(0);
          await expect(card).not.toContainText("UNBOUND_SOURCE_MUST_NOT_RENDER");
        } else {
          await expect(card).not.toContainText(/\d+ \/ 5 · 评阅意见/);
          await expect(card).not.toContainText("答错");
          await expect(card.getByRole("region", { name: `独立复核意见 · ${REVIEW_FEEDBACK_DESCRIPTIONS[0]}`, exact: true })).toContainText("尚无绑定本题版本的校验后意见");
          await expect(card.getByText(boundary.state === "missing" ? "本题缺少完整的独立复核，暂不确认分数" : "复核输出未通过结构校验，暂不确认分数", { exact: true })).toBeVisible();
        }
      }
      await expect.poll(() => recorded.activeRoutes.size).toBe(0);
      expectSavedReviewReadOnly(recorded, reads);
    });
  }
  await testInfo.attach("Saved review boundary requests", { body: JSON.stringify({ reads, activeRoutes: recorded.activeRoutes.size }, null, 2), contentType: "application/json" });
  await finishSavedReviewFeedback(page, testInfo, "saved-review-boundary-final-requests", recorded, reads);
});

import { createPracticeTransferFixture } from "../../../../tests/fixtures/practiceTransferComparison.js";

const TRANSFER_FOCUS_DESCRIPTION = "说明发现条件与后续匹配的核对步骤";
const TRANSFER_ORIGINAL_ANSWER = "DDS 发现让节点互相识别；通信前还需要核对主题、消息类型和服务质量。";
const TRANSFER_LONG_COMMENT = `**保存的评阅意见，不是最终结论。**

这条意见认为解释应区分发现过程与数据链路验证，仍需逐项核对适用条件。

- 先观察参与者是否出现
- 再检查主题、消息类型与服务质量配置

\`\`\`text
${"DiscoveryAndQualityOfServiceCompatibilityCondition".repeat(15)}
\`\`\`

$$
\\operatorname{DiscoveryEvidence}(p_1,p_2,p_3,p_4,p_5,p_6,p_7,p_8,p_9,p_{10},p_{11},p_{12}) \\not\\Rightarrow \\operatorname{CompatibleDataLink}(p_1,p_2,p_3,p_4,p_5,p_6,p_7,p_8)
$$`;

function savedLearningTransfer({ historical = false, longContent = false, invalidSecond = false, missingThird = false } = {}) {
  const saved = createPracticeTransferFixture();
  saved.owner = { workspace_id: "test", actor_id: "browser-student" };
  saved.seriesId = SERIES_ID;
  saved.videoId = "video-1";
  for (const record of [saved.practiceSet, saved.attempt, saved.originSet, saved.originAttempt]) record.scope = { ...saved.owner };
  const original = saved.originSet.questions[0];
  original.prompt = "在没有中心服务器的情况下，说明 DDS 的发现作用与后续匹配的验证步骤。";
  original.learning_objective = "区分发现成功与数据链路验证";
  saved.originSet.title = "发现机制原练习";
  const target = saved.practiceSet.variant_origin.points[0];
  target.description = TRANSFER_FOCUS_DESCRIPTION;
  target.learning_objective = original.learning_objective;
  target.original_prompt = original.prompt;
  saved.practiceSet.variant_origin.title = saved.originSet.title;
  saved.practiceSet.title = "发现条件的变式解释";
  saved.practiceSet.stale = historical;
  const scenarios = ["在局域网中双方已互相发现", "在存在网络隔离的环境中", "在两端使用不同服务质量配置时"];
  saved.practiceSet.questions.forEach((question, index) => {
    question.variant.scenario = scenarios[index];
    question.prompt = `${scenarios[index]}，说明发现与数据传输的区别，以及还需要核对哪些条件。`;
    question.learning_objective = "在新情景中说明条件与验证步骤";
  });
  saved.originAttempt.answers[0].answer = TRANSFER_ORIGINAL_ANSWER;
  saved.attempt.answers.forEach((answer, index) => { answer.answer = `情景 ${index + 1} 的保存解释：我会先观察参与者，再核对主题、消息类型与服务质量，而不是只凭发现成功判断通信成立。`; });
  for (const answer of [...saved.originAttempt.answers, ...saved.attempt.answers]) {
    answer.reference_answer = "TRANSFER_PRIVATE_REFERENCE_MUST_NOT_RENDER";
    const savedQuestion = [original, ...saved.practiceSet.questions].find((question) => question.id === answer.question_id);
    const savedCondition = savedQuestion.variant?.scenario ?? "在没有中心服务器的情况下";
    const trace = answer.grading_review;
    const initial = longContent ? TRANSFER_LONG_COMMENT : "初评保存意见：解释发现条件与数据链路的核对步骤。";
    const independent = "独立复核保存意见：这条解释仍需与已保存课程逐项核对。";
    const reviseRows = (rows, comment, validated) => {
      for (const row of rows) {
        if (validated) row.description = TRANSFER_FOCUS_DESCRIPTION;
        row.evidence_quote = answer.answer;
        row.feedback = comment;
        row.grounding.reason = "该评阅使用已保存的课程摘录核对条件。";
        row.grounding.given_assumptions = [savedCondition];
        row.grounding.sources = [{ segment_id: "source-1", quote: SOURCE_TEXT }];
        if (validated) row.grounding.citations = [{ id: "source-1", source_type: "transcript", slots: [
          { target_type: "video", series_id: SERIES_ID, video_id: "video-1", start_seconds: 12, end_seconds: 20, text: SOURCE_TEXT },
          { target_type: "video", series_id: SERIES_ID, video_id: "video-2", start_seconds: 12, end_seconds: 20, text: SOURCE_TEXT },
          { target_type: "video", series_id: SERIES_ID, video_id: "video-1", start_seconds: 12, end_seconds: 20, text: "TRANSFER_UNBOUND_SOURCE_POISON" },
        ] }];
      }
    };
    reviseRows(answer.rubric_scores, initial, true);
    reviseRows(trace.initial_judgment.rubric_scores, initial, false);
    reviseRows(trace.initial_validated_judgment.rubric_scores, initial, true);
    reviseRows(trace.independent_judgments[0].rubric_scores, independent, false);
    reviseRows(trace.independent_validated_judgment.rubric_scores, independent, true);
  }
  if (invalidSecond) {
    saved.practiceSet.questions[1].type = "single_choice";
    saved.practiceSet.questions[1].options = [{ id: "A", text: "发现后直接认定通信成立" }, { id: "B", text: "继续核对链路条件" }];
    saved.attempt.answers[1].question_type = "single_choice";
    saved.attempt.answers[1].answer = " Z ";
  }
  if (missingThird) saved.attempt.answers.splice(2, 1);
  return saved;
}

async function mockLearningTransfer(page, options = {}) {
  const recorded = await mockWorkspace(page, { focusMode: true });
  const saved = savedLearningTransfer(options);
  const reads = { gets: [], nonPersistentBackgroundPosts: [], expectedBackgroundProgress: [], blockedWrites: [], sourceOpened: false, phase: "startup" };
  const behavior = { originStatus: 200, holdOrigin: false, releaseOrigin: null };
  const practicePath = `/api/videos/${SERIES_ID}/video-1/practice`;
  await page.addInitScript(({ seriesId }) => {
    localStorage.setItem("vsummary:local-installation:video-include.workspace-presentation", JSON.stringify({ mode: "focus", tools: { video: "practice", series: "series-overview" } }));
    localStorage.setItem(`vsummary:local-installation:vsummary.practice.draft:${seriesId}:video-1:variant-set`, JSON.stringify({ "variant-question-1": "正在写的新草稿，不能被原解释替换。" }));
    localStorage.setItem(`vsummary:local-installation:vsummary.practice.view:${seriesId}:video-1:variant-set`, JSON.stringify({ mode: "history", attemptId: "variant-attempt" }));
  }, { seriesId: SERIES_ID });
  for (const videoId of ["video-1", "video-2"]) recorded.learning.records.set(videoId, {
    series_id: SERIES_ID, video_id: videoId, series_title: "ROS 2 集成课程", video_title: videoId === "video-1" ? VIDEO_TITLE : NEXT_VIDEO_TITLE,
    version: 0, current_source_version: 42, source_version: 42, duration_seconds: 60, position_seconds: 0, reading: {},
    last_tool: "practice", completed: false, last_studied_at: null, updated_at: null, stale_reading: [],
  });
  await page.route("**/api/**", async (route) => {
    const ticket = Symbol("learning-transfer-route");
    recorded.activeRoutes.add(ticket);
    try {
      const request = route.request();
      const address = new URL(request.url());
      if (address.origin !== "http://127.0.0.1:4174") { recorded.unexpected.push(request.url()); return await route.abort(); }
      if (request.method() !== "GET") {
        if (request.method() === "POST" && ["/api/agent/session/recover", "/api/agent/context/usage"].includes(address.pathname)) {
          reads.nonPersistentBackgroundPosts.push({ method: "POST", path: address.pathname, phase: reads.phase });
          const body = request.postDataJSON();
          const payload = address.pathname === "/api/agent/session/recover" ? { session_id: body.session_id, restored: true, messages: [] }
            : { session_id: body.session_id, scope_type: "video", memory_key: "test", estimated_total_tokens: 100, window_tokens: 1000000,
              reserved_output_tokens: 1000, warning_threshold_tokens: 800000, compact_threshold_tokens: 900000, blocking_threshold_tokens: 999000,
              remaining_tokens: 998900, usage_percent: 0.01, level: "normal", sources: [] };
          return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
        }
        const body = request.postDataJSON();
        const position = body?.reading?.overview;
        const safeProgress = request.method() === "PUT" && address.pathname === `/api/videos/${SERIES_ID}/video-1/learning-progress`
          && reads.sourceOpened && body && Object.keys(body).every((key) => ["mutation_id", "expected_workspace_id", "expected_actor_id",
            "expected_version", "source_version", "last_tool", "reading"].includes(key))
          && typeof body.mutation_id === "string" && /^[0-9a-f-]{36}$/i.test(body.mutation_id)
          && body.expected_workspace_id === recorded.owner.workspace_id && body.expected_actor_id === recorded.owner.actor_id
          && Number.isSafeInteger(body.expected_version) && body.expected_version >= 0 && body.source_version === 42
          && [undefined, "overview", "practice"].includes(body.last_tool)
          && body.reading && Object.keys(body.reading).length === 1 && position
          && Object.keys(position).every((key) => ["anchor_id", "anchor_label", "content_version", "ordinal", "offset_ratio"].includes(key))
          && typeof position.anchor_id === "string" && position.anchor_id.length <= 256
          && typeof position.anchor_label === "string" && position.anchor_label.length <= 512
          && typeof position.content_version === "string" && position.content_version.length <= 192
          && Number.isSafeInteger(position.ordinal) && position.ordinal >= 0
          && Number.isFinite(position.offset_ratio) && position.offset_ratio >= 0 && position.offset_ratio <= 1;
        if (safeProgress) {
          reads.expectedBackgroundProgress.push({ method: "PUT", path: address.pathname, phase: reads.phase, fixtureFake: true, body });
          const progress = { ...structuredClone(recorded.learning.records.get("video-1")), version: body.expected_version + 1,
            reading: { overview: { ...position, source_version: 42 } }, last_tool: body.last_tool ?? "overview", last_studied_at: CREATED_AT, updated_at: CREATED_AT };
          recorded.learning.records.set("video-1", progress);
          return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ scope: recorded.owner, progress }) });
        }
        reads.blockedWrites.push({ method: request.method(), path: address.pathname, phase: reads.phase, body });
        recorded.unexpected.push(`${request.method()} ${address.pathname}`);
        return await route.abort("blockedbyclient");
      }
      reads.gets.push({ path: `${address.pathname}${address.search}`, phase: reads.phase });
      let payload;
      if (address.pathname === practicePath) payload = { scope: recorded.owner, sets: [
        { id: saved.practiceSet.id, title: saved.practiceSet.title, question_count: 3, status: "succeeded" },
        { id: saved.originSet.id, title: saved.originSet.title, question_count: 1, status: "succeeded" },
      ], active_job_id: null, supported_question_types: ["single_choice", "short_answer", "multiple_choice"], supports_request_lookup: true };
      if (address.pathname === `${practicePath}/variant-set`) payload = saved.practiceSet;
      if (address.pathname === `${practicePath}/variant-set/attempts/variant-attempt`) payload = saved.attempt;
      if (address.pathname === `${practicePath}/variant-set/review-focus`) payload = { points: [], reason: "这次保存作答暂无可核验的薄弱点；原反馈和草稿仍保留。" };
      if (address.pathname === `${practicePath}/origin-set`) {
        if (behavior.holdOrigin) await new Promise((resolve) => { behavior.releaseOrigin = resolve; });
        if (behavior.originStatus !== 200) return await route.fulfill({ status: behavior.originStatus, contentType: "application/json", body: JSON.stringify({ detail: "Synthetic origin read unavailable" }) });
        payload = saved.originSet;
      }
      if (address.pathname === `${practicePath}/origin-set/attempts/origin-attempt`) payload = saved.originAttempt;
      if (address.pathname === "/api/settings" && options.dark) payload = { theme: "dark", show_takeaways: true, asr_provider: "aliyun_bailian",
        asr_model_quality: "large-v3-turbo", window_tokens: 1000000, auto_generate_artifacts: [] };
      if (payload) return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payload) });
      return await route.fallback();
    } finally { recorded.activeRoutes.delete(ticket); }
  });
  return { recorded, reads, saved, behavior };
}

function transferOriginReads(reads) {
  const prefix = `/api/videos/${SERIES_ID}/video-1/practice/origin-set`;
  return reads.gets.filter((entry) => entry.path.startsWith(prefix));
}

function expectTransferReadOnly(recorded, reads) {
  expect(reads.blockedWrites).toEqual([]);
  expect(recorded.practice.generations).toEqual([]);
  expect(recorded.practice.submissions).toEqual([]);
  expect(recorded.aiSummary.requests).toEqual([]);
  expect(recorded.reviews.adds).toEqual([]);
  expect(recorded.reviews.updates).toEqual([]);
  expect(recorded.reviews.removes).toEqual([]);
  expect(recorded.reader.updates).toEqual([]);
  expect(recorded.learning.updates).toEqual([]);
  expect(recorded.reading.creates).toEqual([]);
  expect(recorded.reading.deletes).toEqual([]);
  expect(recorded.studyPacks.requests).toEqual([]);
  expect(recorded.asr.settingsWrites).toBe(0);
  expectIsolated(recorded);
}

async function openLearningTransfer(page, { ownerMismatch = false } = {}) {
  await page.goto(`/?series=${SERIES_ID}&video=video-1`);
  await page.getByRole("tab", { name: "学习检验", exact: true }).click();
  if (ownerMismatch) {
    await expect(page.getByRole("alert").filter({ hasText: "账号或工作区已变化" })).toBeVisible();
    await expect(page.getByRole("region", { name: "学习迁移对照", exact: true })).toHaveCount(0);
    return;
  }
  await expect(page.getByRole("region", { name: "学习迁移对照", exact: true })).toBeVisible();
}

async function transferStoredPractice(page) {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((key) => /vsummary\.practice\.(draft|selection|view):/.test(key))
    .sort().map((key) => [key, localStorage.getItem(key)])));
}

async function measuredTransferLayout(card) {
  return card.evaluate((element) => {
    const bounds = (target) => {
      const rect = target.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const trigger = element.querySelector(".practice-transfer-disclosure > button");
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    let scrollPane = element.parentElement;
    while (scrollPane && !["auto", "scroll"].includes(getComputedStyle(scrollPane).overflowY)) scrollPane = scrollPane.parentElement;
    const pair = element.querySelector(".practice-transfer-pair");
    return { viewportWidth: window.innerWidth, pageScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth, bodyClientWidth: document.body.clientWidth,
      card: { ...bounds(element), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth },
      content: { scrollWidth: panel.scrollWidth, clientWidth: panel.clientWidth },
      scrollPane: scrollPane ? { scrollWidth: scrollPane.scrollWidth, clientWidth: scrollPane.clientWidth } : null,
      trigger: { ...bounds(trigger), expanded: trigger.getAttribute("aria-expanded"), controls: trigger.getAttribute("aria-controls"), id: trigger.id },
      panel: { hidden: panel.hidden, role: panel.getAttribute("role"), labelledBy: panel.getAttribute("aria-labelledby") },
      columns: pair ? getComputedStyle(pair).gridTemplateColumns : "",
      records: pair ? [...pair.children].map((record) => ({ label: record.getAttribute("aria-label"), ...bounds(record) })) : [],
      scenarioButtons: [...element.querySelectorAll(".practice-transfer-scenario")].map((button) => ({ ...bounds(button), pressed: button.getAttribute("aria-pressed"), label: button.innerText })),
      markdown: [...element.querySelectorAll("pre, .katex-display")].filter((block) => block.getClientRects().length > 0).map((block) => ({ ...bounds(block), displayMath: block.classList.contains("katex-display"),
        scrollWidth: block.scrollWidth, clientWidth: block.clientWidth, overflowX: getComputedStyle(block).overflowX })) };
  });
}

function expectTransferGeometry(layout, width) {
  expect(layout.pageScrollWidth).toBeLessThanOrEqual(width);
  expect(layout.bodyScrollWidth).toBeLessThanOrEqual(width);
  expect(layout.card.scrollWidth).toBeLessThanOrEqual(layout.card.clientWidth + 1);
  expect(layout.content.scrollWidth).toBeLessThanOrEqual(layout.content.clientWidth + 1);
  if (layout.scrollPane) expect(layout.scrollPane.scrollWidth).toBeLessThanOrEqual(layout.scrollPane.clientWidth + 1);
  expect(layout.trigger.height).toBeGreaterThanOrEqual(40);
  for (const button of layout.scenarioButtons) expect(button.height).toBeGreaterThanOrEqual(40);
  if (layout.records.length === 2) {
    if (width === 1440) {
      expect(Math.abs(layout.records[0].top - layout.records[1].top)).toBeLessThanOrEqual(1);
      expect(layout.records[1].left).toBeGreaterThanOrEqual(layout.records[0].right);
    } else {
      expect(layout.records[1].top).toBeGreaterThanOrEqual(layout.records[0].bottom);
      expect(Math.abs(layout.records[0].left - layout.records[1].left)).toBeLessThanOrEqual(1);
    }
  }
  for (const block of layout.markdown) {
    expect(block.left).toBeGreaterThanOrEqual(layout.card.left);
    expect(block.right).toBeLessThanOrEqual(layout.card.right + 1);
    if (block.displayMath) expect(block.overflowX).toBe("auto");
    else expect(block.scrollWidth).toBeLessThanOrEqual(block.clientWidth + 1);
  }
}

async function transferMathScroll(card) {
  return card.locator(".katex-display").first().evaluate((element) => {
    const initialScrollLeft = element.scrollLeft;
    element.scrollLeft = element.scrollWidth;
    const movedScrollLeft = element.scrollLeft;
    element.scrollLeft = initialScrollLeft;
    return { scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, initialScrollLeft, movedScrollLeft, restoredScrollLeft: element.scrollLeft };
  });
}

async function saveTransferEvidence(page, testInfo, name, details) {
  const evidencePath = (suffix) => process.env.PRACTICE_TRANSFER_EVIDENCE_ROOT
    ? path.join(process.env.PRACTICE_TRANSFER_EVIDENCE_ROOT, `${name}.${suffix}`) : testInfo.outputPath(`${name}.${suffix}`);
  const screenshotPath = evidencePath("png");
  await writeFile(screenshotPath, await page.screenshot({ animations: "disabled" }), { flag: "wx" });
  await testInfo.attach(name, { path: screenshotPath, contentType: "image/png" });
  const metricsPath = evidencePath("json");
  await writeFile(metricsPath, JSON.stringify({ fixtureFake: true, ...details }, null, 2), { flag: "wx" });
  await testInfo.attach(`${name} measured geometry and requests`, { path: metricsPath, contentType: "application/json" });
}

async function finishTransferEvidence(page, testInfo, name, recorded, reads) {
  reads.phase = "teardown";
  await page.goto("http://127.0.0.1:4174/__isolated-workspace-teardown.html");
  await page.waitForTimeout(100);
  await expect.poll(() => recorded.activeRoutes.size).toBe(0);
  expectTransferReadOnly(recorded, reads);
  const reportPath = process.env.PRACTICE_TRANSFER_EVIDENCE_ROOT
    ? path.join(process.env.PRACTICE_TRANSFER_EVIDENCE_ROOT, `${name}.json`) : testInfo.outputPath(`${name}.json`);
  await writeFile(reportPath, JSON.stringify({ fixtureFake: true, realProviderCalls: 0, realBackendWrites: 0, reads, activeRoutes: recorded.activeRoutes.size }, null, 2), { flag: "wx" });
  await testInfo.attach("Learning-transfer final requests including teardown", { path: reportPath, contentType: "application/json" });
}

for (const width of [1440, 390]) {
  test(`learning transfer compares one saved scenario at a time without extra reads at ${width}`, async ({ page }, testInfo) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { recorded, reads, saved } = await mockLearningTransfer(page, { longContent: true });
    await openLearningTransfer(page);
    const card = page.getByRole("region", { name: "学习迁移对照", exact: true });
    const trigger = card.getByRole("button", { name: /^学习迁移对照/ });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(transferOriginReads(reads)).toEqual([]);
    await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toHaveCount(0);
    const storedBefore = await transferStoredPractice(page);
    const folded = await measuredTransferLayout(card);
    expectTransferGeometry(folded, width);
    expect(folded.panel.hidden).toBe(true);
    expect(folded.panel.labelledBy).toBe(folded.trigger.id);
    await card.scrollIntoViewIfNeeded();
    if (width === 390) await saveTransferEvidence(page, testInfo, "learning-transfer-folded-390", { folded, reads });
    reads.phase = "comparison_open";
    await trigger.click();
    await expect(card).toHaveAttribute("data-transfer-state", "ready");
    await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toContainText(TRANSFER_ORIGINAL_ANSWER);
    await expect(card.getByRole("button", { name: "情景 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByRole("region", { name: /^这次变式作答/ })).toHaveCount(1);
    await expect(card.getByRole("region", { name: /^这次变式作答/ })).toContainText(saved.attempt.answers[0].answer);
    await expect(card.getByText(saved.attempt.answers[1].answer, { exact: true })).toHaveCount(0);
    expect(transferOriginReads(reads).map((entry) => entry.path).sort()).toEqual([
      `/api/videos/${SERIES_ID}/video-1/practice/origin-set`, `/api/videos/${SERIES_ID}/video-1/practice/origin-set/attempts/origin-attempt`,
    ]);
    const expanded = await measuredTransferLayout(card);
    expectTransferGeometry(expanded, width);
    await card.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
    await saveTransferEvidence(page, testInfo, `learning-transfer-expanded-${width}`, { expanded, reads, storedBefore });
    if (width === 390) {
      await card.getByRole("region", { name: /^这次变式作答/ }).evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
      await saveTransferEvidence(page, testInfo, "learning-transfer-variant-answer-390", { expanded, reads, storedBefore });
    }
    await expect.poll(() => recorded.activeRoutes.size).toBe(0);
    const beforeDetails = { gets: reads.gets.length, posts: reads.nonPersistentBackgroundPosts.length, progress: reads.expectedBackgroundProgress.length };
    reads.phase = "scenario_switch_and_cache";
    await card.getByRole("button", { name: "情景 2", exact: true }).click();
    await expect(card.getByRole("region", { name: /^这次变式作答/ })).toContainText(saved.attempt.answers[1].answer);
    await expect(card.getByText(saved.attempt.answers[0].answer, { exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "情景 3", exact: true }).click();
    await expect(card.getByRole("region", { name: /^这次变式作答/ })).toContainText(saved.attempt.answers[2].answer);
    await card.getByRole("button", { name: "情景 1", exact: true }).click();
    await trigger.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toBeFocused();
    await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toHaveCount(0);
    await trigger.click();
    await expect(card.getByRole("button", { name: "情景 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    const original = card.getByRole("region", { name: /^生成时的原作答/ });
    const variant = card.getByRole("region", { name: /^这次变式作答/ });
    await original.getByRole("button", { name: "保存的评阅意见与条件", exact: true }).click();
    await variant.getByRole("button", { name: "保存的评阅意见与条件", exact: true }).click();
    await expect(original.getByText("评阅提取的题面条件（含义仍需核对）", { exact: true })).toHaveCount(2);
    await expect(card.getByRole("button", { name: "保存记录出处 · 0:12", exact: true })).toHaveCount(4);
    expect(await card.innerHTML()).not.toMatch(/TRANSFER_PRIVATE_REFERENCE|TRANSFER_UNBOUND_SOURCE_POISON|\d+\s*\/\s*10|分数提升|已补足条件|已掌握/);
    expect(await card.locator(".katex-error").count()).toBe(0);
    const opinions = await measuredTransferLayout(card);
    expectTransferGeometry(opinions, width);
    const mathScroll = await transferMathScroll(card);
    expect(mathScroll.scrollWidth).toBeGreaterThan(mathScroll.clientWidth);
    expect(mathScroll.movedScrollLeft).toBeGreaterThan(mathScroll.initialScrollLeft);
    expect(mathScroll.restoredScrollLeft).toBe(mathScroll.initialScrollLeft);
    expect(reads.gets).toHaveLength(beforeDetails.gets);
    expect(reads.nonPersistentBackgroundPosts).toHaveLength(beforeDetails.posts);
    expect(reads.expectedBackgroundProgress).toHaveLength(beforeDetails.progress);
    expect(await transferStoredPractice(page)).toEqual(storedBefore);
    if (width === 390) {
      await original.locator("pre").scrollIntoViewIfNeeded();
      await saveTransferEvidence(page, testInfo, "learning-transfer-saved-opinions-390", { opinions, mathScroll, reads });
    } else {
      reads.phase = "source_navigation";
      reads.sourceOpened = true;
      await original.getByRole("button", { name: "保存记录出处 · 0:12", exact: true }).first().click();
      await expect(page.locator('[aria-current="time"]').filter({ hasText: SOURCE_TEXT })).toBeVisible();
      await page.getByRole("button", { name: "返回学习检验", exact: true }).click();
      await expect(page.getByRole("region", { name: "学习迁移对照", exact: true }).getByRole("button", { name: /^学习迁移对照/ })).toHaveAttribute("aria-expanded", "false");
      expect(await transferStoredPractice(page)).toEqual(storedBefore);
    }
    expectTransferReadOnly(recorded, reads);
    await finishTransferEvidence(page, testInfo, `learning-transfer-final-requests-${width}`, recorded, reads);
  });
}

test("learning transfer historical explanations and malformed choices reflow in a narrow dark view", async ({ page }, testInfo) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { recorded, reads } = await mockLearningTransfer(page, { historical: true, longContent: true, invalidSecond: true, missingThird: true, dark: true });
  await openLearningTransfer(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  const card = page.getByRole("region", { name: "学习迁移对照", exact: true });
  const trigger = card.getByRole("button", { name: /^学习迁移对照/ });
  expect(transferOriginReads(reads)).toEqual([]);
  const storedBefore = await transferStoredPractice(page);
  await trigger.click();
  await expect(card).toHaveAttribute("data-transfer-state", "historical");
  await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toContainText("历史作答 · 来源已变化");
  const expanded = await measuredTransferLayout(card);
  expectTransferGeometry(expanded, 320);
  await card.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
  await saveTransferEvidence(page, testInfo, "learning-transfer-historical-expanded-dark-320", { expanded, reads });
  const originCount = transferOriginReads(reads).length;
  await card.getByRole("button", { name: "情景 2", exact: true }).click();
  const invalid = card.getByRole("region", { name: /^这次变式作答/ });
  await expect(invalid).toContainText("历史作答 · 来源已变化");
  await expect(invalid.getByText("Z", { exact: true })).toBeVisible();
  expect(await invalid.getByText("Z", { exact: true }).textContent()).toBe(" Z ");
  await expect(invalid).toContainText("不当作未作答，也不据此判断对错");
  await expect(invalid.getByRole("button", { name: "保存的评阅意见与条件", exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "情景 3", exact: true }).click();
  await expect(card.getByRole("region", { name: /^这次变式作答/ })).toContainText("记录中缺少这题作答");
  await expect(card.getByRole("region", { name: /^这次变式作答/ }).getByText("当时提交的原话", { exact: true })).toHaveCount(0);
  await card.getByRole("button", { name: "情景 1", exact: true }).click();
  const original = card.getByRole("region", { name: /^生成时的原作答/ });
  await original.getByRole("button", { name: "保存的评阅意见与条件", exact: true }).click();
  await expect(original.getByRole("button", { name: "历史记录定位（内容可能已更新） · 0:12", exact: true })).toHaveCount(2);
  const layout = await measuredTransferLayout(card);
  expectTransferGeometry(layout, 320);
  const mathScroll = await transferMathScroll(card);
  expect(mathScroll.scrollWidth).toBeGreaterThan(mathScroll.clientWidth);
  expect(mathScroll.movedScrollLeft).toBeGreaterThan(0);
  expect(mathScroll.restoredScrollLeft).toBe(mathScroll.initialScrollLeft);
  expect(await card.innerHTML()).not.toMatch(/TRANSFER_PRIVATE_REFERENCE|TRANSFER_UNBOUND_SOURCE_POISON|\d+\s*\/\s*10|确认成绩|已掌握/);
  await original.locator("pre").scrollIntoViewIfNeeded();
  await saveTransferEvidence(page, testInfo, "learning-transfer-historical-dark-320", { layout, mathScroll, reads });
  expect(transferOriginReads(reads)).toHaveLength(originCount);
  expect(await transferStoredPractice(page)).toEqual(storedBefore);
  await trigger.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  expectTransferReadOnly(recorded, reads);
  await finishTransferEvidence(page, testInfo, "learning-transfer-historical-final-requests-320", recorded, reads);
});

test("learning transfer keeps missing lineage, permission scope, retry and late replies read-only", async ({ page }, testInfo) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { recorded, reads, saved, behavior } = await mockLearningTransfer(page);
  behavior.originStatus = 404;
  await openLearningTransfer(page);
  let card = page.getByRole("region", { name: "学习迁移对照", exact: true });
  await card.getByRole("button", { name: /^学习迁移对照/ }).click();
  await expect(card.getByRole("alert")).toContainText("已删除");
  expect(transferOriginReads(reads)).toHaveLength(2);
  await card.getByRole("button", { name: /^学习迁移对照/ }).click();
  await card.getByRole("button", { name: /^学习迁移对照/ }).click();
  expect(transferOriginReads(reads)).toHaveLength(2);
  behavior.originStatus = 200;
  await card.getByRole("button", { name: "重新读取原作答", exact: true }).click();
  await expect(card).toHaveAttribute("data-transfer-state", "ready");
  expect(transferOriginReads(reads)).toHaveLength(4);
  const cases = [
    { name: "old_question_lineage", change: (fixture) => { fixture.practiceSet.questions[0].prompt = fixture.originSet.questions[0].prompt; delete fixture.practiceSet.questions[0].variant; }, reason: "题级变式关联" },
    { name: "current_owner_mismatch", change: (fixture) => { fixture.attempt.scope.actor_id = "another-student"; }, ownerMismatch: true },
    { name: "malformed_origin_points", change: (fixture) => { fixture.practiceSet.variant_origin.points = null; }, reason: "缺少唯一" },
  ];
  for (const boundary of cases) {
    await test.step(boundary.name, async () => {
      await expect.poll(() => recorded.activeRoutes.size).toBe(0);
      Object.assign(saved, savedLearningTransfer());
      boundary.change(saved);
      reads.phase = boundary.name;
      const before = transferOriginReads(reads).length;
      await openLearningTransfer(page, boundary);
      if (boundary.ownerMismatch) {
        await expect(page.getByText(saved.attempt.answers[0].answer, { exact: true })).toHaveCount(0);
        await expect(page.getByText(TRANSFER_ORIGINAL_ANSWER, { exact: true })).toHaveCount(0);
        expect(transferOriginReads(reads)).toHaveLength(before);
        expectTransferReadOnly(recorded, reads);
        return;
      }
      card = page.getByRole("region", { name: "学习迁移对照", exact: true });
      await card.getByRole("button", { name: /^学习迁移对照/ }).click();
      await expect(card).toHaveAttribute("data-transfer-state", "unavailable");
      await expect(card).toContainText(boundary.reason);
      await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toHaveCount(0);
      expect(transferOriginReads(reads)).toHaveLength(before);
      expectTransferReadOnly(recorded, reads);
    });
  }
  Object.assign(saved, savedLearningTransfer());
  saved.originAttempt.scope.actor_id = "another-student";
  reads.phase = "loaded_origin_owner_mismatch";
  await openLearningTransfer(page);
  card = page.getByRole("region", { name: "学习迁移对照", exact: true });
  await card.getByRole("button", { name: /^学习迁移对照/ }).click();
  await expect(card.getByRole("alert")).toContainText("不匹配");
  await expect(card.getByRole("region", { name: /^生成时的原作答/ })).toHaveCount(0);
  Object.assign(saved, savedLearningTransfer());
  behavior.holdOrigin = true;
  reads.phase = "late_reply_after_video_switch";
  await openLearningTransfer(page);
  card = page.getByRole("region", { name: "学习迁移对照", exact: true });
  await card.getByRole("button", { name: /^学习迁移对照/ }).click();
  await expect(card.getByRole("status")).toContainText("正在读取生成时选定的原作答");
  await expect.poll(() => typeof behavior.releaseOrigin).toBe("function");
  await page.getByRole("button", { name: "展开视频列表", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${NEXT_VIDEO_TITLE}`, exact: true }).click();
  await expect(page.getByRole("heading", { name: NEXT_VIDEO_TITLE, exact: true })).toBeVisible();
  behavior.holdOrigin = false;
  behavior.releaseOrigin();
  await expect.poll(() => recorded.activeRoutes.size).toBe(0);
  await expect(page.getByRole("region", { name: "学习迁移对照", exact: true })).toHaveCount(0);
  await expect(page.getByText(TRANSFER_ORIGINAL_ANSWER, { exact: true })).toHaveCount(0);
  expectTransferReadOnly(recorded, reads);
  await finishTransferEvidence(page, testInfo, "learning-transfer-boundary-final-requests", recorded, reads);
});

test.describe("UI style presets", () => {
  const viewports = [
    { width: 320, height: 844 },
    { width: 390, height: 844 },
    { width: 1100, height: 740 },
    { width: 1440, height: 900 },
  ];

  for (const style of Object.keys(UI_STYLE_PRESETS)) {
    for (const viewport of viewports) {
      test(`${style} keeps the library and course within ${viewport.width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await page.emulateMedia({ reducedMotion: "reduce" });
        const recorded = await mockWorkspace(page);
        await page.addInitScript((styleId) => localStorage.setItem("vsummary:ui-style", styleId), style);

        const measureSurface = () => page.evaluate(() => {
          const root = getComputedStyle(document.documentElement);
          return {
            accent: root.getPropertyValue("--workspace-accent-color").trim(),
            bodyScrollWidth: document.body.scrollWidth,
            canvas: root.getPropertyValue("--canvas").trim(),
            radius: root.getPropertyValue("--ui-radius-card").trim(),
            style: document.documentElement.dataset.uiStyle,
            viewportWidth: window.innerWidth,
            documentScrollWidth: document.documentElement.scrollWidth,
          };
        });

        await page.goto("/");
        await expect(page.getByRole("button", { name: "打开 ROS 2 集成课程", exact: true })).toBeVisible();
        const library = await measureSurface();
        expect(library).toMatchObject({ style, ...UI_STYLE_PRESETS[style] });
        expect(library.documentScrollWidth).toBeLessThanOrEqual(library.viewportWidth);
        expect(library.bodyScrollWidth).toBeLessThanOrEqual(library.viewportWidth);

        await page.goto(`/?series=${SERIES_ID}&video=video-1`);
        await expect(page.getByRole("heading", { name: VIDEO_TITLE, exact: true })).toBeVisible();
        await expect(page.getByRole("heading", { name: "章节导读", exact: true })).toBeVisible();
        const course = await measureSurface();
        expect(course).toMatchObject({ style, ...UI_STYLE_PRESETS[style] });
        expect(course.documentScrollWidth).toBeLessThanOrEqual(course.viewportWidth);
        expect(course.bodyScrollWidth).toBeLessThanOrEqual(course.viewportWidth);

        const metrics = { course, library, viewport };
        await testInfo.attach("responsive theme metrics", { body: JSON.stringify(metrics, null, 2), contentType: "application/json" });
        await page.screenshot({
          path: path.resolve(`../../.cache/ui-style-presets/${style}-${viewport.width}.png`),
          animations: "disabled",
        });
        await expect.poll(() => recorded.activeRoutes.size).toBe(0);
        expectIsolated(recorded);
      });
    }
  }
});
