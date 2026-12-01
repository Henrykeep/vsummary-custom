import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider, useWorkspaceRuntime } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspacePracticeView } from "../../packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView";
import { WorkspaceReviewQueue } from "../../packages/workspace-ui/src/workspace/ui/views/WorkspaceReviewQueue";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const scenario = new URLSearchParams(location.search).get("scenario") ?? "recall";
const ids = {
  series: "synthetic-course",
  video: "synthetic-video",
  set: "10000000-0000-4000-8000-000000000001",
  short: "20000000-0000-4000-8000-000000000001",
  single: "20000000-0000-4000-8000-000000000002",
  multiple: "20000000-0000-4000-8000-000000000003",
  attemptA: "30000000-0000-4000-8000-000000000001",
  attemptB: "30000000-0000-4000-8000-000000000002",
  review: "40000000-0000-4000-8000-000000000001",
};
const scopes = {
  A: { workspace_id: "synthetic-workspace-A", actor_id: "synthetic-actor-A" },
  B: { workspace_id: "synthetic-workspace-B", actor_id: "synthetic-actor-B" },
};
const options = [
  { id: "A", text: "所有节点始终依赖一个中心 Master" },
  { id: "B", text: "通过 DDS 分布式发现寻找通信端点" },
  { id: "C", text: "一个节点可以同时发布并订阅消息" },
  { id: "D", text: "任何 QoS 配置都能无条件互相通信" },
];
const questions = [
  { id: ids.short, type: "short_answer", max_score: 10, learning_objective: "解释发现、数据传输和可靠性取舍",
    prompt: "为什么 ROS 2 不依赖中心化的 Master？请解释 **分布式发现**、通信端点与可靠性取舍，并说明 $p=1-(1-r)^n$ 的适用条件。" },
  ...(scenario === "choices" ? [
    { id: ids.single, type: "single_choice", max_score: 10, learning_objective: "识别 DDS 的分布式发现机制", prompt: "ROS 2 的通信端点主要通过什么机制发现彼此？", options },
    { id: ids.multiple, type: "multiple_choice", max_score: 10, learning_objective: "区分发布订阅能力与通信兼容条件", prompt: "哪些描述符合 ROS 2 的发布订阅机制？请选择所有成立的项。", options },
  ] : []),
];
const originalAnswer = [
  "完整原始回答开始：发现节点与传输数据是两个不同阶段，不能把自动发现理解成所有配置都兼容。",
  ...Array.from({ length: 70 }, (_, index) => `第 ${index + 1} 层推理：DDS 负责分布式发现通信端点，主题、消息类型及 QoS 仍需匹配。传感器连续发布时，应根据网络条件、截止时间和丢失容忍度选择 best effort 或 reliable；不能因为一次成功收到了消息就宣称长期可靠，也不能把局部节点离线等同于整个系统失效。对独立重复尝试的概率表达式，要先说明每次成功率相同、尝试之间独立以及重试次数有限的假设。`),
  `无空格条件标识：${"context-boundary".repeat(64)}`,
  `完整来源地址：https://example.invalid/${"source-condition-".repeat(50)}`,
  "完整原始回答结束：保留所有条件、反例和推理步骤，不截断为摘要，也不把一次表现当作长期掌握。",
].join("\n\n");
const feedback = "你讲清了 **发现和数据传输的区别**。概率模型 $p=1-(1-r)^n$ 必须先声明独立性。\n\n```python\ndef success_probability(rate, retries):\n    return 1 - (1 - rate) ** retries\n```\n\n这只是安排时保存的合成反馈，不是实际 AI 质量评估。";
const referenceAnswer = "### 对照推理\n\n1. DDS 提供分布式发现；端点需要匹配主题、类型和 QoS。\n2. 对实时传感器数据，要结合截止时间和丢失容忍度取舍。\n3. 重试模型为 $p=1-(1-r)^n$，只有在假设成立时才适用。\n\n```text\ndiscovery -> matched endpoints -> data transfer\n```\n\n一次讲清不等于长期记住。";
const recorded = [];
const memoryStorage = new Map();
const listeners = new Set();
const nextHolds = new Map();
const held = new Map();
const lostWrites = new Set();
let ownerName = "A";
let apiName = "A";
let sequence = 0;

function copy(value) {
  return structuredClone(value);
}

function defaultStatus() {
  return scenario === "primary-weak" ? "weak" : scenario === "primary-review" ? "needs_review"
    : scenario === "primary-unanswered" ? "unanswered" : "consolidated";
}

function createMemory() {
  const latest = scenario === "schedule" ? "B" : "A";
  const schedules = new Map();
  if (["recall", "choices", "schedule"].includes(scenario)) questions.forEach((question, index) => schedules.set(question.id, {
    id: `40000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    version: 1,
    due_at: "2026-11-21T01:00:00.000Z",
    purpose: scenario === "schedule" ? "remediation" : "retention",
    origin_attempt_id: ids.attemptA,
    schedule_source_version: 1,
  }));
  return { latest, sourceVersion: 1, statuses: { A: defaultStatus(), B: "consolidated" }, schedules };
}

const memories = { A: createMemory(), B: createMemory() };

function latestAttemptId(memory) {
  return memory.latest === "B" ? ids.attemptB : ids.attemptA;
}

function assessmentStatus(memory) {
  return memory.sourceVersion === 1 ? memory.statuses[memory.latest] : "stale";
}

function queueItems(name = ownerName, clientName = apiName) {
  const memory = memories[name];
  const assessment = assessmentStatus(memory);
  const attemptId = latestAttemptId(memory);
  return questions.map((question) => {
    const saved = memory.schedules.get(question.id);
    const eligible = assessment === "consolidated";
    const active = Boolean(saved && saved.schedule_source_version === memory.sourceVersion
      && (saved.purpose === "retention" ? eligible && saved.origin_attempt_id === attemptId : assessment === "weak"));
    return {
      key: `${ids.set}:${question.id}`,
      set_id: ids.set,
      question_id: question.id,
      series_id: ids.series,
      video_id: ids.video,
      series_title: `合成课程 · 账号 ${name}`,
      video_title: `发现与通信 · 账号 ${name} · API ${clientName}`,
      question: copy(question),
      weak_points: assessment === "weak" ? [{ focus_id: `${question.id}:condition`, description: "补充通信端点的兼容条件及判断依据" }] : [],
      citations: [],
      queued: Boolean(saved),
      id: saved?.id ?? null,
      version: saved?.version ?? null,
      due_at: saved?.due_at ?? null,
      purpose: saved?.purpose ?? (eligible ? "retention" : "remediation"),
      schedule_active: active,
      source_version: memory.sourceVersion,
      schedule_source_version: saved?.schedule_source_version ?? null,
      attempt_id: attemptId,
      origin_attempt_id: saved?.origin_attempt_id ?? null,
      retention_eligible: eligible,
      assessment_status: assessment,
      is_due: active && Date.parse(saved.due_at) <= Date.now(),
    };
  });
}

function savedAttempt(name, attemptId) {
  const memory = memories[name];
  const attemptName = attemptId === ids.attemptB ? "B" : "A";
  const status = memory.statuses[attemptName];
  const score = status === "weak" ? 6 : status === "unanswered" ? 0 : status === "needs_review" || status === "pending" ? null : 10;
  return {
    scope: copy(scopes[name]), id: attemptId, attempt_id: attemptId, set_id: ids.set, status: "succeeded",
    source_version: 1, stale: memory.sourceVersion !== 1, needs_review: status === "needs_review",
    score: score === null ? null : score * questions.length, max_score: 10 * questions.length,
    answers: questions.map((question) => ({
      question_id: question.id, question_type: question.type,
      answer: status === "unanswered" ? "" : question.type === "single_choice" ? "B" : question.type === "multiple_choice" ? "B,C"
        : attemptName === "A" ? originalAnswer : `新一次作答 B：${originalAnswer}`,
      score, max_score: 10, needs_review: status === "needs_review", feedback,
      reference_answer: referenceAnswer, correct_points: ["区分发现和通信", "声明概率模型的前提"],
      missing_points: status === "weak" ? ["补充通信端点的兼容条件及判断依据"] : [], citations: [],
      ...(question.type === "short_answer" ? {} : {
        options: copy(options), selected_option_ids: question.type === "single_choice" ? ["B"] : ["B", "C"],
        correct_option_ids: question.type === "single_choice" ? ["B"] : ["B", "C"],
      }),
    })),
  };
}

function savedSet(name) {
  const memory = memories[name];
  const names = memory.latest === "B" ? ["B", "A"] : ["A"];
  return {
    scope: copy(scopes[name]), id: ids.set, title: "ROS 2 · 发现、通信与可靠性", status: "succeeded",
    source_version: 1, stale: memory.sourceVersion !== 1, difficulty: "intermediate", questions: copy(questions),
    attempts: names.map((nameOfAttempt) => {
      const result = savedAttempt(name, nameOfAttempt === "B" ? ids.attemptB : ids.attemptA);
      return { id: result.id, status: result.status, score: result.score, max_score: result.max_score,
        created_at: nameOfAttempt === "B" ? "2026-11-21T02:00:00Z" : "2026-11-20T02:00:00Z" };
    }),
  };
}

function receipt(name, questionId) {
  const item = queueItems(name).find((entry) => entry.question_id === questionId);
  return { scope: copy(scopes[name]), id: item.id, set_id: item.set_id, question_id: questionId,
    version: item.version, due_at: item.due_at, purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
    source_version: item.schedule_source_version, schedule_active: item.schedule_active };
}

function failure(message, status, code, detail) {
  return Object.assign(new Error(message), { status, code, ...(detail ? { detail } : {}) });
}

function checkWriteOwner(name, request) {
  if (request.expected_workspace_id !== scopes[name].workspace_id || request.expected_actor_id !== scopes[name].actor_id) {
    throw failure("合成记录所属账号不一致，未提交。", 409, "review_scope_changed");
  }
}

function checkPurpose(name, questionId, purpose, attemptId) {
  const item = queueItems(name).find((entry) => entry.question_id === questionId);
  if (!item || attemptId !== item.attempt_id || (purpose === "retention" ? !item.retention_eligible : item.assessment_status !== "weak")) {
    throw failure("合成候选与当前作答不一致，未绑定。", 422, "synthetic_invalid_baseline");
  }
}

async function invoke(clientName, operation, args, produce) {
  const name = ownerName;
  recorded.push({ api: clientName, owner: name, operation, args: copy(args), sequence: ++sequence });
  let result;
  let error;
  try {
    result = copy(produce(name));
    if (lostWrites.delete(operation)) error = failure("合成网络中断：保存已受理，但响应未确认。", undefined, "synthetic_lost_response");
  } catch (caught) { error = caught; }
  const token = nextHolds.get(operation);
  if (token) {
    nextHolds.delete(operation);
    await new Promise((resolve) => held.set(token, { operation, resolve }));
  }
  if (error) throw error;
  return result;
}

function createApi(clientName) {
  return {
    dispose() {},
    resourceUrl: (value) => value,
    fetchJson: (url, request = {}) => invoke(clientName, "readerPreferences", [url, { method: request.method ?? "GET" }], (name) => {
      if (url !== "/api/learning/reader-preferences" || request.method && request.method !== "GET") {
        throw failure("隔离验收禁止真实 HTTP 请求。", 403, "synthetic_network_blocked");
      }
      return { scope: copy(scopes[name]), preferences: { font_size: 16, line_height: 1.88, line_width_px: 768 }, version: 0, updated_at: null };
    }),
    loadReviewQueue: (filters = {}) => invoke(clientName, "loadReviewQueue", [filters], (name) => {
      let items = queueItems(name, clientName).filter((item) => (!filters.series_id || item.series_id === filters.series_id)
        && (!filters.set_id || item.set_id === filters.set_id)
        && (filters.view === "weak" ? item.assessment_status === "weak" : filters.view === "retention"
          ? item.retention_eligible || item.queued && item.purpose === "retention" : item.queued)
        && (filters.due === "due" ? item.is_due : filters.due === "upcoming" ? item.schedule_active && !item.is_due : true));
      const total = items.length;
      const offset = filters.offset ?? 0;
      const limit = filters.limit ?? 20;
      items = items.slice(offset, offset + limit);
      return { scope: copy(scopes[name]), items, courses: [{ id: ids.series, title: `合成课程 · 账号 ${name}` }], total,
        has_more: offset + items.length < total };
    }),
    loadVideoPractice: (seriesId, videoId) => invoke(clientName, "loadVideoPractice", [seriesId, videoId], (name) => {
      const practiceSet = savedSet(name);
      return { sets: [{ id: ids.set, title: practiceSet.title, question_count: questions.length }],
        supported_question_types: ["short_answer", "single_choice", "multiple_choice"] };
    }),
    loadPracticeSet: (seriesId, videoId, setId) => invoke(clientName, "loadPracticeSet", [seriesId, videoId, setId], savedSet),
    loadPracticeAttempt: (seriesId, videoId, setId, attemptId) => invoke(clientName, "loadPracticeAttempt", [seriesId, videoId, setId, attemptId], (name) => savedAttempt(name, attemptId)),
    loadPracticeReviewFocus: (seriesId, videoId, setId, attemptId) => invoke(clientName, "loadPracticeReviewFocus", [seriesId, videoId, setId, attemptId], (name) => ({
      scope: copy(scopes[name]), set_id: setId, attempt_id: attemptId, source_version: 1,
      reason: "隔离验收不生成额外薄弱点。",
      points: assessmentStatus(memories[name]) === "weak" ? queueItems(name, clientName).map((item, index) => ({
        question_id: item.question_id, question_number: index + 1, point_id: "condition", focus_id: `${item.question_id}:condition`,
        description: "补充通信端点的兼容条件及判断依据", queued: item.queued,
        queued_purpose: item.queued ? item.purpose : null, queued_origin_attempt_id: item.queued ? item.origin_attempt_id : null,
      })) : [],
    })),
    addReviewItem: (request) => invoke(clientName, "addReviewItem", [request], (name) => {
      checkWriteOwner(name, request);
      const memory = memories[name];
      const purpose = request.purpose ?? "remediation";
      checkPurpose(name, request.question_id, purpose, request.attempt_id);
      const existing = memory.schedules.get(request.question_id);
      if (existing) {
        if (existing.purpose !== purpose || existing.origin_attempt_id !== request.attempt_id) {
          throw failure("另一窗口已有不同安排，请先比较。", 409, "review_version_conflict", { current: receipt(name, request.question_id) });
        }
        return receipt(name, request.question_id);
      }
      const position = questions.findIndex((question) => question.id === request.question_id);
      memory.schedules.set(request.question_id, {
        id: `40000000-0000-4000-8000-${String(position + 1).padStart(12, "0")}`, version: 1,
        due_at: request.due_at ?? new Date(Date.now() + 86400000).toISOString(), purpose,
        origin_attempt_id: request.attempt_id, schedule_source_version: memory.sourceVersion,
      });
      return receipt(name, request.question_id);
    }),
    scheduleReviewItem: (reviewId, request) => invoke(clientName, "scheduleReviewItem", [reviewId, request], (name) => {
      checkWriteOwner(name, request);
      const memory = memories[name];
      const item = queueItems(name, clientName).find((entry) => entry.id === reviewId);
      if (!item) throw failure("合成复习安排不存在。", 404, "synthetic_review_missing");
      const existing = memory.schedules.get(item.question_id);
      if (request.expected_version !== existing.version) {
        throw failure("另一窗口已修改安排，请先比较。", 409, "review_version_conflict", { current: receipt(name, item.question_id) });
      }
      if (request.purpose) checkPurpose(name, item.question_id, request.purpose, request.attempt_id);
      memory.schedules.set(item.question_id, { ...existing, version: existing.version + 1, due_at: request.due_at,
        ...(request.purpose ? { purpose: request.purpose, origin_attempt_id: request.attempt_id, schedule_source_version: memory.sourceVersion } : {}) });
      return receipt(name, item.question_id);
    }),
    removeReviewItem: (reviewId, expectedVersion, scope) => invoke(clientName, "removeReviewItem", [reviewId, expectedVersion, scope], (name) => {
      const memory = memories[name];
      const item = queueItems(name, clientName).find((entry) => entry.id === reviewId);
      if (!item || item.version !== expectedVersion) {
        throw failure("另一窗口已修改安排，请先比较。", 409, "review_version_conflict", item ? { current: receipt(name, item.question_id) } : null);
      }
      memory.schedules.delete(item.question_id);
      return { scope: copy(scopes[name]), id: reviewId, removed: true, version: expectedVersion };
    }),
    generatePracticeVariants: (...args) => invoke(clientName, "generatePracticeVariants", args, () => {
      throw failure("隔离验收仅记录生成请求，没有调用 AI。", 422, "synthetic_ai_disabled");
    }),
    generateVideoPractice: (...args) => invoke(clientName, "generateVideoPractice", args, () => {
      throw failure("隔离验收仅记录生成请求，没有调用 AI。", 422, "synthetic_ai_disabled");
    }),
    submitPracticeAttempt: (...args) => invoke(clientName, "submitPracticeAttempt", args, () => {
      throw failure("隔离验收仅记录提交请求，没有调用 AI。", 422, "synthetic_ai_disabled");
    }),
    loadJob: (jobId) => invoke(clientName, "loadJob", [jobId], () => ({ status: "failed", detail: "隔离验收没有执行 AI 任务。" })),
    subscribeDurableJobProgress: () => () => {},
  };
}

const apis = { A: createApi("A"), B: createApi("B") };
const storage = {
  getItem: (key) => memoryStorage.get(key) ?? null,
  setItem: (key, value) => memoryStorage.set(key, value),
  removeItem: (key) => memoryStorage.delete(key),
};

function fixtureState() {
  const memory = memories[ownerName];
  return copy({ ids, owner: ownerName, api: apiName, scope: scopes[ownerName], scenario,
    items: queueItems(), set: savedSet(ownerName), attempt: savedAttempt(ownerName, latestAttemptId(memory)),
    originalAnswer, sourceVersion: memory.sourceVersion, latestAttemptId: latestAttemptId(memory),
    heldTokens: [...held.keys()], storage: [...memoryStorage.entries()], aiCalls: 0 });
}

function notify() {
  for (const listener of listeners) listener({ ownerName, apiName });
}

window.__retentionFixture = {
  calls: () => copy(recorded),
  state: fixtureState,
  command(name, args = {}) {
    if (name === "holdNext") {
      if (!args.operation || !args.token || held.has(args.token)) throw new Error("合成延迟请求缺少有效 operation/token。");
      nextHolds.set(args.operation, args.token);
    } else if (name === "release") {
      const pending = held.get(args.token);
      if (!pending) throw new Error("合成延迟请求尚未发出。");
      held.delete(args.token);
      pending.resolve();
    } else if (name === "setApi" || name === "setOwner") {
      if (!["A", "B"].includes(args.name)) throw new Error("隔离验收只支持合成账号/API A 与 B。");
      if (name === "setApi") apiName = args.name;
      else ownerName = args.name;
      notify();
    } else if (name === "loseNextWrite") {
      if (!["addReviewItem", "scheduleReviewItem", "removeReviewItem"].includes(args.operation)) throw new Error("只允许模拟复习保存响应丢失。");
      lostWrites.add(args.operation);
    } else if (name === "bumpSchedule") {
      const memory = memories[ownerName];
      const questionId = args.questionId ?? ids.short;
      const saved = memory.schedules.get(questionId);
      if (!saved) throw new Error("合成安排不存在，无法模拟另一窗口改期。");
      memory.schedules.set(questionId, { ...saved, version: saved.version + 1,
        due_at: new Date(Date.parse(saved.due_at) + 3600000).toISOString() });
    } else if (name === "setLatest") {
      if (!["A", "B"].includes(args.name) || !["consolidated", "weak", "pending", "needs_review", "unanswered"].includes(args.status)) {
        throw new Error("合成最新作答参数无效。");
      }
      const memory = memories[ownerName];
      memory.latest = args.name;
      memory.statuses[args.name] = args.status;
    } else if (name === "setSource") {
      if (!Number.isSafeInteger(args.version) || args.version < 1) throw new Error("合成来源版本无效。");
      memories[ownerName].sourceVersion = args.version;
    } else if (name === "theme") {
      document.documentElement.classList.toggle("dark", args.value === "dark");
    } else throw new Error(`未知隔离验收命令：${name}`);
    return fixtureState();
  },
};
if (new URLSearchParams(location.search).has("dark")) document.documentElement.classList.add("dark");

function OwnerBridge({ owner }) {
  const runtime = useWorkspaceRuntime();
  useEffect(() => { runtime.setReaderOwner(owner); }, [runtime.setReaderOwner, owner]);
  return null;
}

function Fixture() {
  const [binding, setBinding] = useState({ ownerName, apiName });
  useEffect(() => { listeners.add(setBinding); return () => listeners.delete(setBinding); }, []);
  const host = useMemo(() => ({ api: apis[binding.apiName], storage }), [binding.apiName]);
  const owner = scopes[binding.ownerName];
  const practice = scenario.startsWith("primary-");
  const recordNavigation = (operation) => (value) => recorded.push({ api: apiName, owner: ownerName, operation, args: [copy(value)], sequence: ++sequence });
  return <WorkspaceProvider host={host}>
    <OwnerBridge owner={owner} />
    <div className="min-h-screen bg-canvas text-body">
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-surface px-4 py-3 sm:px-6">
        <p className="text-sm font-semibold text-strong">cookie <span className="ml-2 font-normal text-faint">/ 学习与复习</span></p>
        <span className="text-xs text-faint">合成数据 · 不连接服务 · 不调用 AI</span>
      </header>
      <main className="@container mx-auto min-w-0 max-w-6xl py-4 sm:py-6">
        {practice ? <div className="mx-auto min-w-0 max-w-3xl px-4 sm:px-6"><WorkspacePracticeView
          seriesId={ids.series} selectedVideo={{ id: ids.video, title: "ROS 2 · 发现与通信", duration_seconds: 600 }}
          initialSetId={ids.set} initialAttemptId={latestAttemptId(memories[binding.ownerName])} initialMode="history"
          onOpenCitationReference={recordNavigation("openCitation")} /></div>
          : <WorkspaceReviewQueue onOpenPractice={recordNavigation("openPractice")} onOpenCitationReference={recordNavigation("openCitation")} />}
      </main>
    </div>
  </WorkspaceProvider>;
}

createRoot(document.getElementById("root")).render(<Fixture />);
