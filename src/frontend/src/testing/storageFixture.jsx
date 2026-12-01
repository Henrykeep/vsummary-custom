import React from "react";
import { createRoot } from "react-dom/client";
import { WorkspaceStoragePanel } from "../local-features/workspace/ui/WorkspaceStoragePanel";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";

if (new URLSearchParams(location.search).has("dark")) document.documentElement.classList.add("dark");
const gib = 1024 ** 3;
const snapshot = {
  volumes: [{ path: "D:\\", free_bytes: 188 * gib, total_bytes: 931 * gib, low_space: false }, { path: "C:\\", free_bytes: 3.2 * gib, total_bytes: 237 * gib, low_space: true }],
  locations: [
    { id: "app", label: "应用程序与依赖", path: "D:\\event\\vsummary\\runtime", bytes: 7.2 * gib, complete: true, exists: true },
    { id: "models", label: "语音识别与检索模型", path: "D:\\event\\vsummary\\data\\models", bytes: 4.8 * gib, complete: true, exists: true },
    { id: "data", label: "课程与生成内容", path: "D:\\event\\vsummary\\data", bytes: 28.6 * gib, complete: false, exists: true },
    { id: "checkpoint", label: "可复用步骤检查点", path: "D:\\event\\vsummary\\data\\cache\\generation-stages", bytes: 1.4 * gib, complete: true, exists: true },
    { id: "db", label: "应用数据库", path: "D:\\event\\vsummary\\data\\vsummary.sqlite3", included_in: "data", complete: true, exists: true },
  ],
  warnings: ["系统盘可用空间偏少。新模型、依赖和课程数据应继续保存在 D 盘。"],
  note: "目录统计采用限时扫描；“至少”表示已扫描部分。嵌套目录不重复计算，不代表系统盘全部软件占用。",
};
const preview = { token: "fixture-only", bytes: 15 * 1024 ** 2, files: [{ path: "D:\\event\\vsummary\\data\\cache\\generation-stages\\video-demo\\summary-document\\manifest.json", bytes: 15 * 1024 ** 2 }] };
window.fetch = async (url, options = {}) => {
  if (options.method === "POST") return new Response(JSON.stringify({ detail: "这是隔离演示，不执行任何文件删除。" }), { status: 400 });
  return new Response(JSON.stringify(String(url).endsWith("cleanup-preview") ? preview : snapshot), { status: 200, headers: { "Content-Type": "application/json" } });
};
createRoot(document.getElementById("root")).render(<div className="min-h-screen bg-canvas px-4 py-6 sm:py-10"><main className="workspace-panel mx-auto w-full max-w-3xl rounded-3xl border p-5 sm:p-7"><p className="mb-6 text-xs text-faint">设置 / 存储与缓存 · 隔离验收，不执行真实删除</p><WorkspaceStoragePanel /></main></div>);
