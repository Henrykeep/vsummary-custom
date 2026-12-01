import { AlertCircle, Check, Clock, LoaderCircle, RotateCcw } from "lucide-react";
import { formatCheckpointProgressLabel } from "../../model/aiSummaryPipeline";
import { getAiSummaryTemplate } from "../../model/aiSummaryTemplates";

const STAGE_TITLES = {
  ai_summary: "AI 概括",
  mindmap: "思维导图",
  knowledge_cards: "知识卡片",
};

function currentStageSummary(pipeline) {
  if (!pipeline) return "";
  if (pipeline.currentStage === "completed") return "全部阶段已完成";
  if (pipeline.currentStage === "failed") return "部分阶段失败，可单独重试失败步骤";
  const stage = pipeline.stages?.find((item) => item.id === pipeline.currentStage);
  return `当前阶段：${stage?.label || STAGE_TITLES[pipeline.currentStage] || "生成中"}`;
}

function stageStatusText(stage) {
  if (stage.status === "succeeded") return "已完成";
  if (stage.status === "failed") return "失败";
  if (stage.status === "cancelled") return "已取消";
  if (stage.status === "skipped") return "未开始";
  if (stage.status === "running" || stage.status === "retrying") {
    return `${stage.progress}%`;
  }
  if (stage.status === "queued") return "排队中";
  return "等待中";
}

function StageStatusIcon({ status }) {
  if (status === "succeeded") return <Check size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-strong" />;
  if (status === "failed") return <AlertCircle size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-danger" />;
  if (status === "running" || status === "retrying") return <LoaderCircle size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0 animate-spin text-accent" />;
  return <Clock size={14} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-faint" />;
}

export function WorkspacePipelineProgressBar({
  pipeline = null,
  checkpoint = null,
  onRetryStage = null,
  onResumeCheckpoint = null,
  retryingStage = null,
  busy = false,
}) {
  const showPipeline = Boolean(pipeline?.stages?.length);
  const showResumeBanner = !showPipeline && Boolean(checkpoint?.resumable);
  if (!showPipeline && !showResumeBanner) return null;

  if (showResumeBanner) {
    const progressLabel = formatCheckpointProgressLabel(checkpoint) || "已保存部分生成进度";
    const templateLabel = checkpoint.template ? getAiSummaryTemplate(checkpoint.template).label : null;
    return (
      <section
        role="status"
        aria-label="断点续跑提示"
        className="flex flex-col gap-3 rounded-[10px] border border-line bg-surface px-4 py-3.5 text-left"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <RotateCcw size={15} strokeWidth={1.6} aria-hidden="true" className="shrink-0 text-accent" />
            <span className="text-[13px] font-medium text-strong">检测到上次中断的生成进度</span>
            <span className="rounded-[6px] border border-line-soft bg-sunken px-2 py-0.5 text-[11px] font-medium tabular-nums text-subtle">
              {progressLabel}
            </span>
            {templateLabel ? (
              <span className="text-[11px] text-faint">模式：{templateLabel}</span>
            ) : null}
          </div>
          {onResumeCheckpoint ? (
            <button
              type="button"
              onClick={() => onResumeCheckpoint(checkpoint.template || undefined)}
              disabled={busy}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-on-accent transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
            >
              <RotateCcw size={14} strokeWidth={1.7} aria-hidden="true" />
              <span>继续生成（{progressLabel}）</span>
            </button>
          ) : null}
        </div>
        <p className="text-[12px] leading-relaxed text-subtle">
          已完成的章节检查点已保存在服务端，点击继续将直接接着剩余章节生成，不会从头重跑。
        </p>
      </section>
    );
  }

  const aiStage = pipeline.stages.find((item) => item.id === "ai_summary");
  const chapterLabel = formatCheckpointProgressLabel(aiStage?.checkpoint);
  const activeDetail = pipeline.stages.find((item) => item.id === pipeline.currentStage)?.detail || aiStage?.detail || "";

  return (
    <section
      role="status"
      aria-label="统一生成进度"
      className="flex flex-col gap-3 rounded-[10px] border border-line bg-surface px-4 py-3.5 text-left"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium text-strong">{currentStageSummary(pipeline)}</span>
          {chapterLabel ? (
            <span className="rounded-[6px] border border-line-soft bg-sunken px-2 py-0.5 text-[11px] font-medium tabular-nums text-subtle">
              {chapterLabel}
            </span>
          ) : null}
        </div>
        <span className="text-[13px] font-medium tabular-nums text-strong">{pipeline.overallProgress}%</span>
      </div>

      <div className="h-[3px] w-full overflow-hidden rounded-full bg-soft" aria-hidden="true">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-150 ease-out"
          style={{ width: `${pipeline.overallProgress}%` }}
        />
      </div>

      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="生成阶段列表">
        {pipeline.stages.map((stage, index) => {
          const isCurrent = pipeline.currentStage === stage.id;
          const canRetry = stage.status === "failed" && typeof onRetryStage === "function";
          const stageRetrying = retryingStage === stage.id;
          return (
            <li
              key={stage.id}
              data-pipeline-stage={stage.id}
              data-stage-status={stage.status}
              className={`flex flex-col gap-1.5 rounded-[8px] border px-3 py-2 transition-colors duration-150 ${
                stage.status === "failed"
                  ? "border-danger/35 bg-danger-subtle/30"
                  : isCurrent
                    ? "border-accent/45 bg-sunken/70"
                    : "border-line-soft bg-transparent"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-strong">
                  <StageStatusIcon status={stage.status} />
                  <span className="truncate">{index + 1}. {stage.label}</span>
                </span>
                <span className={`shrink-0 text-[11px] font-medium tabular-nums ${
                  stage.status === "failed" ? "text-danger" : stage.status === "succeeded" ? "text-subtle" : "text-faint"
                }`}>
                  {stageStatusText(stage)}
                </span>
              </div>
              {stage.status === "failed" ? (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] text-danger" title={stage.error || "生成失败"}>
                    {stage.error || "该步骤生成失败"}
                  </span>
                  {canRetry ? (
                    <button
                      type="button"
                      disabled={busy || stageRetrying}
                      onClick={() => onRetryStage(stage.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-line px-2 py-0.5 text-[11px] font-medium text-strong transition-colors duration-150 hover:border-line-strong hover:bg-sunken disabled:opacity-50"
                    >
                      <RotateCcw size={11} strokeWidth={1.8} aria-hidden="true" />
                      <span>重试{stage.label}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>

      {activeDetail && !pipeline.complete ? (
        <p className="text-[12px] leading-relaxed text-subtle">{activeDetail}</p>
      ) : null}
    </section>
  );
}
