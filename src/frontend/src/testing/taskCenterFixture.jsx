import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceTaskCenter } from "../../packages/workspace-ui/src/workspace/ui/views/WorkspaceTaskCenter";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const scenario = new URLSearchParams(location.search).get("scenario") ?? "populated";
const longTitle = `第二课：发布订阅的匹配条件与验证步骤 · ${"DistributedParticipantDiscovery".repeat(4)}`;
const failureDetail = `服务连接超时，请核对请求地址和本地服务状态。\n诊断记录：${"ConnectionTimeoutWhileReadingResponse".repeat(14)}\n诊断结束：已保存的资料仍然保留。`;
const createdAt = "2026-11-28T06:24:00Z";
const library = { workspace: { id: "task-fixture" }, series: [{ id: "course", title: "ROS 2 分布式通信与验证", videos: [
  { id: "video-1", title: "第一课：理解分布式发现" },
  { id: "video-2", title: longTitle },
] }] };
const task = (job_id, operation, status, resource, extra = {}) => ({ job_id, operation, status, resource, created_at: createdAt, ...extra });
const tasks = [
  task("download-job", "download_linked_video", "running", { type: "video", id: "video-1" }, { latest_event: { stage: "download", stage_progress: 55, detail: "正在下载视频文件" } }),
  task("transcript-job", "generate_transcript", "queued", { type: "video", id: "video-2" }, { latest_event: { stage: "queued", detail: "等待可用的转写进程" } }),
  task("model-job", "prepare_asr_model", "retrying", { type: "model", id: "asr" }, { latest_event: { stage: "prepare", detail: "等待下一次连接尝试" } }),
  task("series-job", "generate_series_batch", "waiting_children", { type: "series", id: "course" }, { latest_event: { stage: "wait", stage_progress: 75, detail: "等待课程内的课节完成" } }),
  task("failed-job", "generate_video_ai_summary", "failed", { type: "video", id: "video-2" }, { failure_code: "network_timeout", failure_detail: failureDetail, attempt_count: 2 }),
  task("cancelled-job", "generate_transcript", "cancelled", { type: "video", id: "video-1" }),
  task("complete-job", "generate_video_knowledge_cards", "succeeded", { type: "video", id: "video-1" }),
  task("complete-map-job", "generate_video_mindmap", "succeeded", { type: "video", id: "video-2" }),
];
const calls = [];
let failRead = scenario === "error";
const states = { active: new Set(["queued", "running", "retrying", "waiting_children", "cancelling"]), attention: new Set(["failed", "cancelled"]), completed: new Set(["succeeded"]) };
const api = {
  async loadJobs(args) {
    calls.push({ operation: "loadJobs", args: structuredClone(args) });
    if (failRead) throw new Error("任务服务暂时无法连接，已有任务未重新提交。");
    const selected = scenario === "empty" ? [] : tasks.filter(item => states[args.view].has(item.status));
    return { items: structuredClone(selected.slice(args.offset, args.offset + args.limit)), total: selected.length };
  },
  async cancelDurableJob(id) {
    calls.push({ operation: "cancelDurableJob", id });
    const selected = tasks.find(item => item.job_id === id);
    if (selected) selected.status = "cancelling";
    return { status: "cancelling" };
  },
  dispose() {},
};
const host = { api, storage: {} };
window.__taskCenterFixture = {
  calls: () => structuredClone(calls),
  longTitle,
  failureDetail,
  setReadFailure: value => { failRead = value; },
};
function Fixture() {
  const [open, setOpen] = useState(true);
  const trigger = useRef(null);
  const record = operation => value => calls.push({ operation, value: structuredClone(value) });
  return <WorkspaceProvider host={host}>
    <main className="min-h-screen bg-canvas p-6 text-body">
      <h1 className="text-xl font-semibold">cookie · 任务中心</h1>
      <p className="my-4 text-sm text-subtle">合成数据 · 不连接服务 · 不调用 AI</p>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} className="rounded-lg border border-line bg-surface px-4 py-2">打开任务中心</button>
    </main>
    <WorkspaceTaskCenter open={open} onClose={() => setOpen(false)} returnFocusRef={trigger} library={library}
      onOpenResource={record("openResource")} onOpenSettings={record("openSettings")} onStartLearning={() => record("startLearning")()} />
  </WorkspaceProvider>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
