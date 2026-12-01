import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";
import { WorkspaceSearchDialog } from "../../packages/workspace-ui/src/workspace/ui/WorkspaceSearchDialog";
import { WorkspaceSearchSourcePreview } from "../../packages/workspace-ui/src/workspace/ui/WorkspaceSearchSourcePreview";

const parameters = new URLSearchParams(location.search);
const mode = parameters.get("mode") ?? "results";
if (parameters.has("dark")) document.documentElement.classList.add("dark");
const longTitle = "分布式节点发现、主题匹配与服务质量配置：从机器人课堂实验到网络异常定位的完整记录";
const results = Array.from({ length: 23 }, (_, index) => ({
  id: `source-${index + 1}`, source_kind: ["transcript", "manual_note", "ai_summary"][index % 3],
  title: index === 0 ? longTitle : index === 1 ? `QualityOfServiceCompatibility${"AndParticipantDiscovery".repeat(3)}` : `第 ${index + 1} 条：如何确认 DDS 通信条件`,
  series_id: "fixture-course", series_title: "ROS 2 入门与机器人系统工程实践 · 完整系列课程",
  video_id: "fixture-video", video_title: "第四课：发现参与者、匹配主题和服务质量的实验记录",
  excerpt: index === 0 ? "DDS 发现机制让节点识别彼此，但发现成功还不等于能够传输数据。需要进一步核对主题名称、消息类型与服务质量设置，保留每一步的观察结果。" : "先检查参与者发现，再检查发布者与订阅者是否匹配。\n**这些是原文中的 Markdown 符号**，并不是新生成的解释。",
  start_ms: index % 3 === 0 ? 100000 + index * 15000 : null, end_ms: 120000 + index * 15000,
  source_version: 3, note_id: index % 3 === 1 ? `note-${index}` : null,
  reference: { field: index % 3 === 0 ? "segments.text" : "content", ordinal: null, segment_id: null, part_id: "content", match_offset: 500, excerpt_offset: 420 },
}));
const recorded = { searches: [], previews: [], selected: [], releases: [], failureCount: 0 };
window.searchFixture = recorded;
const api = {
  async searchWorkspace({ query, page, pageSize, signal }) {
    recorded.searches.push({ query, page, pageSize });
    if (mode === "loading") await new Promise((resolve, reject) => {
      recorded.releases.push(resolve);
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
    if (mode === "error" && recorded.failureCount++ === 0) throw new Error("暂时无法读取搜索索引，请稍后重试。输入的关键词已保留。");
    const matches = mode === "empty" ? [] : results;
    return { query, page, page_size: pageSize, total: matches.length, has_more: page * pageSize < matches.length, results: matches.slice((page - 1) * pageSize, page * pageSize) };
  },
  async loadWorkspaceSearchSourcePreview({ result, query }) {
    recorded.previews.push({ id: result.id, query });
    if (mode === "preview-error" && recorded.failureCount++ === 0) throw new Error("原文暂时无法读取，请保留当前引用后重试。");
    return {
      id: result.id, query, source_kind: result.source_kind, title: result.title, series_title: result.series_title, video_title: result.video_title,
      available: mode !== "preview-missing", changed: mode === "preview-changed" || mode === "preview-missing",
      notice: mode === "preview-missing" ? "该来源仍存在，但已不含全部原检索关键词。原命中片段已失效，请重新检索。" : mode === "preview-changed" ? "来源版本或命中位置已变化。以下重新读取当前原文片段，不是旧版本或完整全文。" : "该命中位于已保存原文的其他字段。以下是当前原文片段，不是完整全文。",
      match: mode === "preview-missing" ? null : result,
      window_text: mode === "preview-missing" ? "" : "## DDS 发现与数据传输\n\n" + "发现参与者只是第一步。需要记录主题名称、消息类型以及服务质量策略，再通过实际数据验证发布与订阅是否匹配。\n\n".repeat(13),
      window_offset: 500, field_length: 10000, has_before: true, has_after: true,
    };
  },
};

function SearchFixture() {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const previewMode = mode.startsWith("preview");
  return <main className="min-h-screen bg-canvas p-6 text-body">
    <button className="rounded-lg border border-line bg-surface px-4 py-2 text-sm" ref={trigger} onClick={() => setOpen(true)}>{previewMode ? "打开保存原文" : "打开课程搜索"}</button>
    {previewMode ? <WorkspaceSearchSourcePreview open={open} api={api} result={results[0]} query="DDS" onClose={() => setOpen(false)} returnFocusRef={trigger} />
      : <WorkspaceSearchDialog open={open} api={mode === "unavailable" ? {} : api} onClose={() => setOpen(false)} returnFocusRef={trigger}
        debounceMs={0} onSelect={async (result, context) => { recorded.selected.push({ id: result.id, context }); return mode !== "declined"; }} />}
  </main>;
}
createRoot(document.getElementById("root")).render(<SearchFixture />);
