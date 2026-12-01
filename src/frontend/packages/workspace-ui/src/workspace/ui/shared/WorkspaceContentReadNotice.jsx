import { LoaderCircle, RotateCcw } from "lucide-react";

const PART_LABELS = { library: "课程状态", tools: "工具状态", summary: "整理逐字稿", aiSummary: "AI 概括" };

export function getRelevantContentReadParts(toolId) {
  return ["library", "tools", ...(toolId === "overview" ? ["summary"] : toolId === "ai-summary" ? ["aiSummary"] : [])];
}

export function WorkspaceContentReadNotice({ record, toolId, generated = false, onRetry }) {
  const failedParts = getRelevantContentReadParts(toolId).filter((part) => record?.parts?.[part]?.error);
  if (!failedParts.length) return null;
  const retrying = failedParts.some((part) => record.parts[part].status === "loading");
  return (
    <div role="status" className="mb-4 shrink-0 border-l-2 border-line-strong py-1 pl-3 text-[12.5px] leading-relaxed text-subtle">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="font-medium text-strong">{record.generationCompleted || generated ? "已生成，但部分结果读取失败" : "部分内容暂时无法读取"}</p>
        <button type="button" disabled={retrying || !onRetry} onClick={() => onRetry(failedParts)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line px-3 py-1 text-[12px] font-medium text-body transition-colors hover:bg-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-wait disabled:opacity-60">
          {retrying ? <LoaderCircle size={13} className="animate-spin" /> : <RotateCcw size={13} />}
          {retrying ? "正在重新读取" : "重新读取"}
        </button>
      </div>
      <p className="mt-1">当前保留已有内容；只重新读取，不会重新生成或调用 AI。</p>
      {failedParts.map((part) => <p key={part} className="mt-1 break-words">{PART_LABELS[part]}：{record.parts[part].error}</p>)}
    </div>
  );
}
