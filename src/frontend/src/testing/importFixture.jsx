import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceImportModal } from "../local-features/workspace/ui/WorkspaceImportModal";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

const parameters = new URLSearchParams(location.search);
const scenario = parameters.get("scenario") ?? "default";
const total = scenario === "many" ? 28 : 4;
const paths = Array.from({ length: total }, (_, index) => `D:\\courses\\分布式通信与发布订阅完整课程\\${String(index + 1).padStart(2, "0")}-${index === 0 ? "DistributedParticipantDiscoveryAndQualityOfService".repeat(3) : `验证参与者和消息类型第${index + 1}课`}.mp4`);
const items = paths.map((path, index) => ({ id: `lesson-${index + 1}`, title: path.split("\\").at(-1), duration_seconds: index === 1 ? 0 : 120 + index * 71 }));
const longError = `解析暂时失败，请核对链接后重试。\n诊断内容：${"PreviewUnavailableWithoutDuplicateImport".repeat(9)}\n诊断结尾：本次没有提交导入。`;
const courses = Array.from({ length: 14 }, (_, index) => ({ courseKey: `course-${index + 1}`, title: `第 ${index + 1} 章：分布式通信与发布订阅${index === 0 ? "完整课程及验证条件".repeat(4) : ""}`, teacher: "课程教师", openTime: "2026年秋季学期" }));
const calls = [];
let rejectPreview = scenario === "error";
let rejectCommit = scenario === "commit-error";
let heldCommit;
const imported = selected => ({ id: "new-course", title: "分布式通信与验证课程", videos: selected.map((id, index) => ({ id, title: items[index]?.title ?? "新课节", status: "ready" })) });
const api = {
  async fetchJson(path, options = {}) {
    calls.push({ operation: "fetchJson", path, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    if (options.method === "DELETE") return;
    if (path === "/api/import/linked/preview") {
      if (rejectPreview) throw new Error(longError);
      return { token: "fixture-preview", items: structuredClone(items) };
    }
    throw new Error(`Unexpected fixture API: ${path}`);
  },
  dispose() {},
};
function record(operation, result) {
  return async (...args) => { calls.push({ operation, args: args.filter(arg => typeof arg !== "function") }); return structuredClone(result); };
}
async function commit(operation, args, ids) {
  calls.push({ operation, args: structuredClone(args) });
  if (rejectCommit) throw new Error(longError.replace("解析暂时失败", "提交响应暂不可用"));
  if (scenario === "pending") await new Promise(resolve => { heldCommit = resolve; });
  return imported(ids);
}
const host = { api, storage: {} };
window.__importFixture = {
  calls: () => structuredClone(calls), paths, items, longError,
  setPreviewError: value => { rejectPreview = value; },
  setCommitError: value => { rejectCommit = value; },
  releaseCommit: () => { heldCommit?.(); },
};
if (parameters.has("dark")) document.documentElement.classList.add("dark");
function Fixture() {
  const [open, setOpen] = useState(true);
  const trigger = useRef(null);
  return <WorkspaceProvider host={host}>
    <main className="min-h-screen bg-canvas p-6 text-body"><h1 className="text-xl font-semibold">cookie · 导入课程</h1>
      <p className="my-4 text-sm text-subtle">合成数据 · 不连接服务 · 不调用 AI</p>
      <button ref={trigger} onClick={() => setOpen(true)} className="rounded-lg border border-line bg-surface px-4 py-2">打开导入</button></main>
    {open ? <WorkspaceImportModal onClose={() => { calls.push({ operation: "close" }); setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); }}
      onSelectLocalMedia={record("selectLocal", { sourcePaths: paths, hardlinkAvailable: scenario !== "cross-disk" })}
      onImportLocalSeries={(title, paths, storageMode) => commit("importLocal", { title, paths, storageMode }, paths)}
      onResolveSeries={(provider, url, selection) => commit("resolveSeries", { provider, url, selection }, selection.selectedVideoIds)}
      onInitExternalCookie={record("initCookie", { configured: true })}
      onLoadChaoxingStatus={record("chaoxingStatus", { initialized: true })}
      onLoadChaoxingCourses={record("chaoxingCourses", courses)}
      onInitChaoxing={record("chaoxingLogin", { initialized: true })}
      onCancelChaoxingInit={record("cancelLogin", {})}
      onCancelChaoxingImport={record("cancelCourse", { status: "cancelled" })}
      onImportChaoxingCourse={key => commit("importCourse", { key }, [key])}
      onOpenImportedContent={record("openImported", true)} /> : null}
  </WorkspaceProvider>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
