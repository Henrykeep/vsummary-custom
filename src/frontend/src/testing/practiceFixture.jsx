import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider, useWorkspaceRuntime } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspacePracticeView } from "../../packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const mode = new URLSearchParams(location.search).get("mode") ?? "result";
const owner = { workspace_id: "practice-fixture", actor_id: "fixture-student" };
if (new URLSearchParams(location.search).has("dark")) document.documentElement.classList.add("dark");
const questions = [
  { id: "question-1", type: "short_answer", prompt: "为什么 ROS 2 不再依赖中心化的 Master？这会怎样改变节点之间的通信？", learning_objective: "解释去中心化发现与通信机制", max_score: 5 },
  { id: "question-2", type: "short_answer", prompt: "机器人传感器持续发布数据时，你会如何在可靠性和实时性之间选择？", learning_objective: "比较不同 QoS 策略的适用条件", max_score: 5 },
  { id: "question-3", type: "short_answer", prompt: "同一个节点可以同时发布和订阅消息吗？请给出一个具体场景。", learning_objective: "将发布订阅机制应用到实际系统", max_score: 5 },
];
const citations = [{ id: "1", label: "原文解释", source_type: "video", search_scope: "video", slots: [{ slot: 1, target_type: "video", video_id: "demo-video", video_title: "ROS 2 入门：从节点到通信", start_seconds: 142, end_seconds: 172, text: "ROS 2 使用 DDS 发现节点并建立点对点通信，不再依赖单独的 Master。" }] }];
const attempt = { id: "attempt-1", attempt_id: "attempt-1", set_id: "set-1", scope: owner, source_version: 3, status: "succeeded", score: 12, max_score: 15, needs_review: false, stale: mode === "stale", answers: [
  { question_id: "question-1", answer: "这样就不用配置 Master，节点之间可以直接通信，某个节点断开时其他节点还可以工作。", score: 3, max_score: 5, feedback: "你解释了去中心化的价值，但还可以补充：节点如何找到彼此？把 **自动发现** 和通信解耦的关系讲清楚，回答会更完整。", correct_points: ["指出不再依赖单一中心节点", "理解局部故障不会直接影响所有通信"], missing_points: ["补充 DDS 的分布式发现机制", "区分节点发现与具体数据传输"], reference_answer: "ROS 2 借助 DDS 的分布式发现，让节点自动发现彼此并建立通信。它去掉了 ROS 1 对 Master 的中心化依赖，但仍需要匹配的主题、类型和 QoS 配置。[1]", citations },
  { question_id: "question-2", answer: "传感器数据强调新鲜度，通常可以选 best effort，偶尔丢帧比积压旧数据更好；控制命令则要考虑 reliable。", score: 4, max_score: 5, feedback: "你抓住了实时性与可靠性的取舍。还应考虑网络条件和系统是否能容忍丢失。", correct_points: ["区分不同数据的可靠性需求"], missing_points: ["补充网络与容错条件"], reference_answer: "根据数据的重要性、频率和网络条件选择可靠性策略，同时设置合适的历史深度，避免旧数据积压。", citations },
  { question_id: "question-3", answer: "可以。定位节点订阅激光雷达和里程计数据，计算以后再发布位姿供导航节点使用。", score: 5, max_score: 5, feedback: "解释清楚，例子也合理：订阅输入、计算处理、发布结果三步形成了完整的数据流。", correct_points: ["明确同一节点可以兼任发布者和订阅者", "场景具体，数据输入输出完整"], missing_points: [], reference_answer: "一个节点可以同时创建发布者和订阅者，例如定位节点订阅传感器消息并发布估计位姿。", citations },
] };
const set = { id: "set-1", scope: owner, source_version: 3, status: "succeeded", title: "ROS 2 · 节点与通信", difficulty: "intermediate", questions, attempts: ["answer", "many-answer", "loading", "first-failed", "first-cancelled", "cancelled-with-older"].includes(mode) ? [] : [{ id: "attempt-1", created_at: "2026-11-20T03:00:00Z", score: 12, max_score: 15, status: "succeeded" }], stale: mode === "stale" };
if (mode === "long-title") set.title = "ROS 2 分布式通信、节点发现、服务质量策略与机器人实时控制系统中的可靠性取舍和故障恢复综合练习";
if (mode === "unbroken-title") set.title = `ROS2_${"DistributedDiscoveryQualityOfService".repeat(8)}`;
if (mode === "many-answer") {
  for (let index = questions.length; index < 10; index += 1) {
    questions.push({ ...questions[index % 3], id: `question-${index + 1}` });
  }
}
const mixed = mode.startsWith("mixed-");
const recorded = { generationRequests: [], submissions: [], sourceReferences: [] };
window.practiceFixture = recorded;
if (mixed) {
  const options = [{ id: "A", text: "依赖唯一的中心 Master" }, { id: "B", text: "使用 DDS 分布式发现节点" }, { id: "C", text: "同一节点可以发布并订阅消息" }];
  questions.splice(0, questions.length,
    { id: "question-1", type: "single_choice", prompt: "ROS 2 主要通过什么机制发现节点？", options, max_score: 5 },
    { id: "question-2", type: "short_answer", prompt: "请用自己的话解释分布式发现。", max_score: 5 },
    { id: "question-3", type: "multiple_choice", prompt: "根据课程，哪些描述是正确的？", options, max_score: 5 });
  attempt.answers = [
    { question_id: "question-1", question_type: "single_choice", answer: "A", selected_option_ids: ["A"], correct_option_ids: ["B"], options: options.map((option) => ({ ...option, explanation: `${option.id} 的解析：需要对照 DDS 发现机制理解。[1]` })), score: 0, max_score: 5, needs_review: false, feedback: "本题只有一个正确选项。", citations },
    { question_id: "question-2", answer: "节点自动发现彼此", score: 4, max_score: 5, needs_review: false, reference_answer: "DDS 提供分布式发现。", citations },
    { question_id: "question-3", question_type: "multiple_choice", answer: "A,B", selected_option_ids: ["A", "B"], correct_option_ids: ["B", "C"], options: options.map((option) => ({ ...option, explanation: `${option.id} 的多选解析：回看课程中的通信关系。[1]` })), score: 0, max_score: 5, needs_review: mode === "mixed-review", feedback: "多选需要全部选对，漏选或错选均为 0 分。", citations },
  ];
  set.stale = mode === "mixed-stale";
  attempt.stale = set.stale;
  attempt.needs_review = mode === "mixed-review";
}
questions.forEach((question) => { question.max_score = 10; });
attempt.score = 24;
attempt.max_score = 30;
attempt.answers.forEach((answer) => { answer.score *= 2; answer.max_score = 10; });
set.attempts.forEach((item) => { item.score = 24; item.max_score = 30; });
const reviewAttempt = { ...attempt, id: "attempt-2", attempt_id: "attempt-2", score: 12, answers: attempt.answers.map((answer) => ({ ...answer, score: 4 })) };
const secondSet = { ...set, id: "set-2", title: "ROS 2 · QoS 练习", attempts: [],
  questions: [{ ...questions[1], prompt: "传感器数据允许丢帧时，该如何选择 QoS？" }] };
const failedSet = { id: "set-failed", scope: owner, source_version: 3, status: "failed", title: "学习检验", difficulty: "intermediate",
  questions: [], attempts: [], error: "选择题独立复核未通过，已停止保存这组题目。" };
if (mode === "history") set.attempts.push({ id: reviewAttempt.id, created_at: "2026-11-20T03:01:00Z", score: reviewAttempt.score, max_score: 30, status: "succeeded" });
if (mode === "time") set.attempts[0] = { ...set.attempts[0], submission_started_at: "2026-11-20T03:04:05+00:00", submission_time_source: "job_id" };
const storage = { getItem: (key) => localStorage.getItem(`practice-fixture:${mode}:${key}`), setItem: (key, value) => localStorage.setItem(`practice-fixture:${mode}:${key}`, value), removeItem: (key) => localStorage.removeItem(`practice-fixture:${mode}:${key}`) };
let retrySetReady = false;
const api = {
  dispose() {},
  resourceUrl: (value) => value,
  loadVideoPractice: async () => ({
    scope: owner,
    sets: mode === "empty" || mode === "mixed-empty" ? []
      : mode === "first-failed" || mode === "first-cancelled" ? (retrySetReady ? [
        { id: "set-1", title: set.title, status: "succeeded", question_count: questions.length, job_id: "fixture-retry-job" },
      ] : [])
        : mode === "cancelled-with-older" ? [
          ...(retrySetReady ? [{ id: "set-1", title: set.title, status: "succeeded", question_count: questions.length, job_id: "fixture-retry-job" }] : []),
          { id: secondSet.id, title: secondSet.title, status: "succeeded", question_count: secondSet.questions.length },
        ]
          : mode === "failed" ? [
            { id: failedSet.id, title: failedSet.title, status: failedSet.status, question_count: 0 },
            { id: secondSet.id, title: secondSet.title, status: "succeeded", question_count: secondSet.questions.length },
          ] : [
            { id: "set-1", title: set.title, question_count: questions.length },
            ...(mode === "records" ? [{ id: secondSet.id, title: secondSet.title, question_count: secondSet.questions.length }] : []),
          ],
    supported_question_types: ["single_choice", "short_answer", "multiple_choice"],
    ...(mode === "loading" ? { active_job_id: "fixture-job" } : {}),
  }),
  loadPracticeSet: async (_seriesId, _videoId, setId) => setId === failedSet.id ? failedSet : setId === secondSet.id ? secondSet : set,
  loadPracticeAttempt: async (_seriesId, _videoId, _setId, attemptId) => attemptId === reviewAttempt.id ? reviewAttempt : attempt,
  loadJob: async (jobId) => {
    if (jobId === "fixture-failed-job") {
      return { job_id: "fixture-failed-job", status: "failed", failure_detail: "模型校验未通过，未保存题目", resource: { type: "video", id: "demo-video" }, operation: "generate_video_practice", cancel_requested: false };
    }
    if (jobId === "fixture-cancelled-job") {
      return { job_id: "fixture-cancelled-job", status: "cancelled", resource: { type: "video", id: "demo-video" }, operation: "generate_video_practice", cancel_requested: true };
    }
    if (jobId === "fixture-retry-job") {
      return { job_id: "fixture-retry-job", status: "succeeded", resource: { type: "video", id: "demo-video" }, operation: "generate_video_practice", cancel_requested: false };
    }
    return { job_id: "fixture-job", status: "running", resource: { type: "video", id: "demo-video" }, operation: "generate_video_practice", cancel_requested: false };
  },
  cancelDurableJob: async () => ({ job_id: "fixture-job", status: "cancelling", cancel_requested: true }),
  subscribeDurableJobProgress: () => () => {},
  generateVideoPractice: async (_seriesId, _videoId, request) => {
    recorded.generationRequests.push(request);
    if (mode === "first-failed") {
      if (recorded.generationRequests.length === 1) return { job_id: "fixture-failed-job" };
      retrySetReady = true;
      return { job_id: "fixture-retry-job", set_id: "set-1" };
    }
    if (mode === "first-cancelled" || mode === "cancelled-with-older") {
      if (recorded.generationRequests.length === 1) return { job_id: "fixture-cancelled-job" };
      retrySetReady = true;
      return { job_id: "fixture-retry-job", set_id: "set-1" };
    }
    return { job_id: "fixture-job" };
  },
  submitPracticeAttempt: async (_seriesId, _videoId, _setId, request) => { recorded.submissions.push(request); return { job_id: "fixture-grade", attempt_id: "attempt-1" }; },
  deletePracticeSet: async () => null,
};
const host = { api, storage };

function FixtureOwner({ children }) {
  const { setReaderOwner } = useWorkspaceRuntime();
  useEffect(() => { setReaderOwner(owner); }, [setReaderOwner]);
  return children;
}

function Fixture() {
  const [reference, setReference] = useState(null);
  useEffect(() => { if (!reference) return; const timeout = window.setTimeout(() => setReference(null), 1800); return () => window.clearTimeout(timeout); }, [reference]);
  return <WorkspaceProvider host={host}><FixtureOwner><div className="min-h-screen bg-canvas text-body"><header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line/70 bg-surface/95 px-5 backdrop-blur"><p className="text-sm font-semibold text-strong">VSummary <span className="ml-2 font-normal text-faint">/ 视频工具 / 学习检验</span></p><span className="rounded-full border border-line px-2 py-1 text-[10px] text-faint">隔离验收 · 不调用 AI</span></header><main className="@container mx-auto max-w-7xl p-4 sm:p-8"><WorkspacePracticeView seriesId="demo-series" selectedVideo={{ id: "demo-video", title: "ROS 2 入门：从节点到通信" }} onOpenCitationReference={(value) => { recorded.sourceReferences.push(value); setReference(value); }} /></main>{reference ? <div role="status" className="pointer-events-none fixed right-4 top-16 rounded-xl border border-line bg-surface p-3 text-sm shadow-lg">已定位原文 {reference.seconds} 秒</div> : null}</div></FixtureOwner></WorkspaceProvider>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
