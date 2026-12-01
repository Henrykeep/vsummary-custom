import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import {
  ChevronLeft,
  ArrowDown,
  Search,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  CircleDashed,
  Link2,
  ExternalLink,
  Trash2,
  Square,
  CheckSquare,
  X,
  Pencil,
  FileArchive,
  Captions,
  LayoutGrid,
  Network,
  Download,
  ChevronDown,
  Check,
  ListOrdered,
  Plus,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { createPortal } from "react-dom";
import { useEffect, useId, useMemo, useState } from "react";
import { buildVideoKey } from "../model/workspaceControllerUtils";
import { isBilibiliInboxSeries, isPlaygroundSeries } from "../model/workspaceControllerConstants";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";
import { WorkspaceSelectionBar } from "./shared/WorkspaceSelectionControls";
import { formatDuration } from "./shared/WorkspaceCover";
import { getCourseDisplayTitle } from "./shared/courseDisplayTitle";
import { AI_SUMMARY_TEMPLATES, DEFAULT_AI_SUMMARY_TEMPLATE, getAiSummaryTemplate } from "../model/aiSummaryTemplates";
import "./workspaceLibraryPanel.css";
import "./workspaceTemplateMenu.css";

function lessonDisplayTitle(title, ordinal) {
  const numbered = String(title ?? "").match(/^\s*(\d{1,3})(?:[.．、)]|）)\s*(?=[^\d\s])/);
  return numbered && Number(numbered[1]) === ordinal ? title.slice(numbered[0].length) : title;
}

function AiSummaryTemplateMenu({ value, onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const descriptionId = useId();
  const selectedTemplate = getAiSummaryTemplate(value);
  const [previewId, setPreviewId] = useState(selectedTemplate.id);
  const previewTemplate = getAiSummaryTemplate(previewId);

  function changeOpen(nextOpen) {
    setOpen(nextOpen);
    if (nextOpen) setPreviewId(selectedTemplate.id);
  }

  return (
    <WorkspaceOverflowMenu
      open={open}
      onOpenChange={changeOpen}
      disabled={disabled}
      label={`选择 AI 概括模式（当前：${selectedTemplate.label}）`}
      placement="top"
      menuClassName="workspace-template-menu"
      triggerClassName="workspace-course-template-trigger inline-flex min-h-9 shrink-0 items-center gap-1 border-l border-line/70 px-2.5 transition-colors hover:bg-muted/70 active:bg-soft disabled:cursor-not-allowed disabled:opacity-50"
      triggerContent={
        <ChevronDown
          size={15}
          strokeWidth={1.7}
          className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      }
    >
      <div className="workspace-template-menu-options" onPointerLeave={(event) => {
        const focusedOption = event.currentTarget.contains(document.activeElement) ? document.activeElement?.dataset?.templateId : null;
        setPreviewId(focusedOption || selectedTemplate.id);
      }}>
      {AI_SUMMARY_TEMPLATES.map((template) => {
        const selected = template.id === selectedTemplate.id;
        return (
          <button
            key={template.id}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            aria-describedby={descriptionId}
            data-template-id={template.id}
            onFocus={() => setPreviewId(template.id)}
            onPointerEnter={() => setPreviewId(template.id)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              const options = Array.from(event.currentTarget.parentElement.querySelectorAll('[role="menuitemradio"]'));
              const index = options.indexOf(event.currentTarget);
              options[(index + (event.key === "ArrowRight" ? 1 : -1) + options.length) % options.length]?.focus();
            }}
            onClick={() => {
              onChange?.(template.id);
              setOpen(false);
            }}
            className={`workspace-template-menu-option ${selected
              ? "bg-accent/10 text-accent font-bold"
              : "text-body hover:bg-muted"
              }`}
          >
            <span>{template.label}</span>
            {selected ? <Check size={14} className="text-accent shrink-0" strokeWidth={2.5} /> : null}
          </button>
        );
      })}
      </div>
      <div id={descriptionId} className="workspace-template-menu-description">
        <p className="text-[11px] font-medium text-body">{previewTemplate.label}<span className="ml-2 font-normal text-faint">{previewTemplate.id === selectedTemplate.id ? "当前模式" : "模式说明"}</span></p>
        <p className="mt-1 text-[11px] leading-relaxed text-subtle">{previewTemplate.description}</p>
      </div>
      <p className="workspace-template-menu-notice">点击生成才调用 AI，已有内容不变。</p>
    </WorkspaceOverflowMenu>
  );
}

function ProcessingModeMenu({ mode, onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const targetMode = mode === "transcript" ? "summary" : "transcript";
  const targetLabel = targetMode === "transcript" ? "字幕模式" : "概括模式";

  return (
    <WorkspaceOverflowMenu
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
      label="切换处理模式"
      menuClassName="min-w-[148px]"
    >
      <ProcessingModeMenuItem
        mode={targetMode}
        label={targetLabel}
        onSelect={() => {
          onChange?.(targetMode);
          setOpen(false);
        }}
      />
    </WorkspaceOverflowMenu>
  );
}

function ProcessingModeMenuItem({ mode, label, onSelect }) {
  const Icon = mode === "transcript" ? Captions : Sparkles;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold text-body transition-colors hover:bg-muted"
    >
      <Icon size={15} className="text-accent" />
      {label}
    </button>
  );
}

function VideoIndexBadge({ state, rebuilding, onRebuild }) {
  const labels = { missing: "索引缺失", stale: "索引已过期", failed: "索引不可用" };
  if (!labels[state]) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
        <AlertTriangle size={12} />
        {labels[state]}
      </span>
      <button type="button" onClick={(event) => { event.stopPropagation(); onRebuild(); }}
        disabled={rebuilding} title={rebuilding ? "正在重建检索索引" : "重建检索索引"}
        aria-label="重建检索索引"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-warning transition-colors hover:bg-warning/15 disabled:cursor-wait disabled:opacity-50">
        <RefreshCw size={13} className={rebuilding ? "animate-spin" : ""} />
      </button>
    </span>
  );
}

function VideoBadge({ video, activity }) {
  if (activity) {
    const activeLabel = activity === "cancelling" ? "正在取消" : activity === "queued" || activity === "retrying" ? "排队中" : "处理中";
    return <span className="workspace-course-status text-accent"><LoaderCircle size={10} className="animate-spin" />{activeLabel}</span>;
  }
  if (video.status === "source_missing") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium text-warning"
        title="原始媒体文件当前不可访问，请重新链接媒体。"
      >
        <Link2 size={12} />
        链接丢失
      </span>
    );
  }
  if (!video.processed && (video.isLinked || video.status === "linked")) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
        <Link2 size={11} />
        仅链接
      </span>
    );
  }
  if (video.status === "downloading") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-accent">
        <ArrowDown size={11} />
        下载中
      </span>
    );
  }
  if (video.status === "untranscribable") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium text-warning"
        title="没有可供转写使用的信息"
      >
        <AlertTriangle size={12} />
        无可转写信息
      </span>
    );
  }
  if (video.processed) {
    return (
      <span
        role="img"
        aria-label="已生成概括"
        title="已生成概括"
        className="inline-flex items-center gap-1 text-[11px] font-normal text-faint"
      >
        <CheckCircle2 size={11} />
        已生成
      </span>
    );
  }
  if (video.hasTranscript) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-subtle">
        <Captions size={12} />
        已有字幕
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-normal text-faint">
      <CircleDashed size={12} />
      未处理
    </span>
  );
}

export function getVideoGenerationButtonState({
  isGeneratingSeries,
  isGeneratingSelectedVideo,
  modelNeedsDownload,
  processed,
  hasTranscript = false,
  processingMode = "summary",
  sourceMissing = false,
}) {
  if (isGeneratingSeries) {
    return {
      disabled: true,
      label: "正在处理整个系列",
      tone: "busy",
    };
  }
  if (isGeneratingSelectedVideo) {
    return {
      disabled: false,
      label: processingMode === "transcript" ? "取消字幕获取" : "取消当前视频生成",
      tone: "danger",
    };
  }
  if (sourceMissing) {
    return {
      disabled: false,
      label: "链接媒体",
      tone: "primary",
    };
  }
  if (modelNeedsDownload) {
    return {
      disabled: false,
      label: "下载语音模型",
      tone: "primary",
    };
  }
  return {
    disabled: false,
    label: processingMode === "transcript"
      ? (hasTranscript ? "重新获取字幕" : "获取字幕文件")
      : (processed ? "重新生成 AI 概括" : "生成 AI 概括"),
    tone: "primary",
  };
}

export function getDeleteButtonState({ isGeneratingSeries, isGeneratingSelectedVideo }) {
  if (isGeneratingSeries || isGeneratingSelectedVideo) {
    return {
      disabled: true,
      label: "处理中",
    };
  }
  return {
    disabled: false,
    label: "删除当前视频",
  };
}

export function getSourceViewLabel(provider) {
  const labels = {
    bilibili: "在 Bilibili 中查看",
    douyin: "在抖音中查看",
    youtube: "在 YouTube 中查看",
  };
  return labels[provider] ?? "查看原媒体";
}

export function getVideoMediaIdentifier(video) {
  return video.sourceId || video.sourceName;
}

function generatedCountLabel(videos, mode) {
  const count = videos.filter((video) => mode === "transcript" ? video.hasTranscript : video.processed).length;
  return `${count} / ${videos.length} ${mode === "transcript" ? "已有字幕" : "已生成"}`;
}

function VideoActions({ selectedVideo, sourceViewLabel, onRename, onDelete, deleteDisabled, processingMode, onChangeProcessingMode }) {
  return <div className="workspace-course-video-actions">
    <div className="workspace-course-footer-label"><span title={selectedVideo.title}>当前课节</span>
      {onChangeProcessingMode ? <select aria-label="当前视频处理模式" value={processingMode} onChange={event => onChangeProcessingMode(event.target.value)}>
        <option value="summary">概括模式</option><option value="transcript">字幕模式</option>
      </select> : null}
    </div>
    <div className="workspace-course-actions-row" role="group" aria-label="当前视频操作">
      <button type="button" onClick={onRename} aria-label="重命名视频"><Pencil size={13} aria-hidden="true" />重命名</button>
      {selectedVideo.sourceUrl && selectedVideo.provider !== "chaoxing" ? <a href={selectedVideo.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={sourceViewLabel} title={sourceViewLabel}><ExternalLink size={13} aria-hidden="true" />原视频</a> : null}
      <button type="button" onClick={onDelete} disabled={deleteDisabled} aria-label="删除当前视频" className="is-danger"><Trash2 size={13} aria-hidden="true" />删除</button>
    </div>
  </div>;
}

function PanelFooter({
  allowSourceRegeneration = true,
  summaryStyleInFooter = true,
  selectedContextType,
  selectedVideo,
  aiSummaryTemplate: controlledAiSummaryTemplate,
  onAiSummaryTemplateChange,
  isGeneratingSelectedVideo,
  isGeneratingSeries,
  seriesGenerationQueue,
  downloadingVideoKey,
  activeSeries,
  currentAsrModel,
  ragModels,
  downloadProgress,
  downloadError,
  downloadErrorKey,
  onGenerateVideo,
  onProcessLinkedVideo,
  onRelinkVideo,
  onGenerateSeries,
  onCancelGeneration,
  onDownloadVideo,
  onAddPlaygroundVideo,
  onRequestRenameCurrentVideo,
  onRequestDeleteCurrentVideo,
  onOpenSettings,
  processingMode,
  onChangeProcessingMode,
}) {
  const isPlayground = isPlaygroundSeries(activeSeries);
  const modelNeedsDownload = currentAsrModel != null && !currentAsrModel.downloaded;
  const embeddingModel = ragModels?.find((model) => model.key === "embedding") ?? null;
  const embeddingNeedsDownload = embeddingModel != null && !embeddingModel.downloaded;
  const selectedVideoIsDownloading =
    activeSeries?.id && selectedVideo?.id && downloadingVideoKey === buildVideoKey(activeSeries.id, selectedVideo.id);
  const sourceViewLabel = getSourceViewLabel(selectedVideo?.provider);
  const hasSelectedVideoDownloadError =
    activeSeries?.id && selectedVideo?.id && downloadErrorKey === buildVideoKey(activeSeries.id, selectedVideo.id);
  const [localAiSummaryTemplate, setLocalAiSummaryTemplate] = useState(DEFAULT_AI_SUMMARY_TEMPLATE);
  const aiSummaryTemplate = controlledAiSummaryTemplate ?? localAiSummaryTemplate;
  const setAiSummaryTemplate = onAiSummaryTemplateChange ?? setLocalAiSummaryTemplate;

  if (selectedContextType === "playground" || (isPlayground && !selectedVideo)) {
    return (
      <div className="workspace-course-footer">
        <p className="text-xs leading-relaxed text-subtle">添加或选择一个视频，开始阅读。</p>
      </div>
    );
  }

  if (selectedContextType === "series") {
    const queueMatchesSeries =
      seriesGenerationQueue != null &&
      seriesGenerationQueue.seriesId === activeSeries?.id;
    const queueIsActive =
      queueMatchesSeries &&
      (seriesGenerationQueue.status === "running" || seriesGenerationQueue.status === "cancelling");
    const queueHasResult =
      queueMatchesSeries &&
      (seriesGenerationQueue.status === "failed" || seriesGenerationQueue.status === "cancelled");
    const queueLabel = queueIsActive
      ? `已结束 ${seriesGenerationQueue.finished ?? seriesGenerationQueue.completed}/${seriesGenerationQueue.total}`
      : queueHasResult
        ? `已结束 ${seriesGenerationQueue.finished ?? seriesGenerationQueue.completed}/${seriesGenerationQueue.total}`
        : null;
    const queueResultSummary = queueHasResult
      ? [
          typeof seriesGenerationQueue.succeeded === "number" ? `成功 ${seriesGenerationQueue.succeeded}` : null,
          typeof seriesGenerationQueue.failed === "number" ? `失败 ${seriesGenerationQueue.failed}` : null,
          typeof seriesGenerationQueue.cancelled === "number" && seriesGenerationQueue.cancelled > 0
            ? `已取消 ${seriesGenerationQueue.cancelled}`
            : null,
        ].filter(Boolean).join(" · ")
      : null;
    const seriesVideos = activeSeries?.videos ?? [];
    const seriesComplete = seriesVideos.length > 0 && seriesVideos.every((video) =>
      processingMode === "transcript" ? video.hasTranscript : video.processed);
    return (
      <div className="workspace-course-footer">
        <div className="workspace-course-footer-label"><span>整个课程</span><span>{generatedCountLabel(seriesVideos, processingMode)}</span></div>
        {embeddingNeedsDownload ? <p className="mt-1 text-xs leading-relaxed text-warning">检索模型还没下载，下载后才能针对整个系列提问。</p> : null}
        <div className="mt-2">
          {queueIsActive || queueHasResult ? (
            <div className={`mb-3 rounded-md px-3 py-2 text-xs text-subtle ${queueHasResult ? "border border-danger-border/60 bg-danger-subtle/70" : "border border-accent/20 bg-accent/[0.08]"}`}>
              <div className={`flex items-center justify-between gap-2 font-semibold ${queueHasResult ? "text-danger" : "text-accent"}`}>
                <span>{queueIsActive
                  ? (seriesGenerationQueue.status === "cancelling" ? "正在取消全部处理" : processingMode === "transcript" ? "正在获取全部字幕" : "正在处理全部视频")
                  : (seriesGenerationQueue.status === "failed" ? "上次系列处理有失败" : "上次系列处理已取消")}</span>
                <span>{queueLabel}</span>
              </div>
              {queueResultSummary ? <p className="mt-1 leading-relaxed">{queueResultSummary}</p> : null}
            </div>
          ) : null}
          {embeddingNeedsDownload ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="mb-2 w-full inline-flex items-center justify-center gap-2 rounded-md border border-warning-border/80 bg-warning-subtle/80 px-4 py-2.5 text-sm font-semibold text-warning transition-colors hover:bg-warning/15"
            >
              <ArrowDown size={16} strokeWidth={2.5} />
              下载 RAG 向量模型
            </button>
          ) : null}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={isGeneratingSeries ? onCancelGeneration : onGenerateSeries}
              disabled={isGeneratingSeries ? !onCancelGeneration : seriesComplete}
              className={`min-w-0 flex-1 inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-semibold transition-colors ${isGeneratingSeries
                ? "btn-danger-ghost border border-danger-border text-danger"
                : seriesComplete
                  ? "cursor-default border border-line text-faint"
                  : "border border-accent/40 bg-accent/[0.08] text-accent hover:bg-accent/[0.14] hover:border-accent/60"
                }`}
            >
              {isGeneratingSeries ? (
                <>
                  <LoaderCircle size={16} className="animate-spin" />
                  {onCancelGeneration ? "取消处理整个系列" : "正在处理整个系列"}
                </>
              ) : (
                <>
                  {seriesComplete ? <Check size={16} strokeWidth={2.5} /> : processingMode === "transcript" ? <Captions size={16} strokeWidth={2.5} /> : <Sparkles size={16} strokeWidth={2.5} />}
                  {seriesComplete
                    ? (processingMode === "transcript" ? "全部字幕已获取" : "系列已全部生成")
                    : processingMode === "transcript" ? "获取全部视频字幕" : "处理全部系列视频"}
                </>
              )}
            </button>
            {onChangeProcessingMode ? <ProcessingModeMenu mode={processingMode} onChange={onChangeProcessingMode} disabled={isGeneratingSeries} /> : null}
          </div>
        </div>
      </div>
    );
  }

  if (!selectedVideo) {
    return (
      <div className="workspace-course-footer">
        <p className="text-xs leading-relaxed text-faint">选择一节课程，开始阅读与练习。</p>
      </div>
    );
  }

  if (selectedVideo.status === "downloading") {
    const hasDownloadProgress = selectedVideoIsDownloading && typeof downloadProgress === "number" && Number.isFinite(downloadProgress) && downloadProgress > 0;
    const pct = hasDownloadProgress ? Math.max(0, Math.min(100, downloadProgress)) : null;
    return (
      <div className="workspace-course-footer">
        <div className="workspace-course-footer-label"><span title={selectedVideo.title}>当前课节</span><span className="shrink-0 text-accent">下载中</span></div>
        <div className="relative w-full overflow-hidden rounded-full bg-softer h-2.5 mb-1.5">
          {hasDownloadProgress ? (
            <div
              className="bg-accent h-2.5 rounded-full transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          ) : (
            <div className="workspace-progress-indeterminate absolute inset-y-0 left-0 w-1/3 rounded-full bg-accent" />
          )}
        </div>
        <p className="text-xs text-subtle font-medium">
          {hasDownloadProgress ? `${pct.toFixed(0)}% 完成` : "下载中"}
        </p>
        <button
          type="button"
          onClick={() => onDownloadVideo?.(selectedVideo)}
          className="btn-danger-ghost mt-3 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold"
        >
          <X size={15} />
          取消下载
        </button>
      </div>
    );
  }

  if (selectedVideo.status !== "source_missing" && !selectedVideo.processed && (selectedVideo.isLinked || selectedVideo.status === "linked")) {
    return (
      <div className="workspace-course-footer">
        <VideoActions selectedVideo={selectedVideo} sourceViewLabel={sourceViewLabel} onRename={onRequestRenameCurrentVideo}
          onDelete={onRequestDeleteCurrentVideo} deleteDisabled={isGeneratingSeries || isGeneratingSelectedVideo || selectedVideoIsDownloading}
          processingMode={processingMode} onChangeProcessingMode={onChangeProcessingMode} />
        <button
          type="button"
          className={`w-full inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors ${selectedVideoIsDownloading || isGeneratingSelectedVideo
              ? "btn-danger-ghost border border-danger-border text-danger"
              : "border border-accent/40 bg-accent/[0.08] text-accent hover:bg-accent/[0.14] hover:border-accent/60"
            }`}
          onClick={isGeneratingSelectedVideo
            ? onCancelGeneration
            : () => onDownloadVideo?.(selectedVideo)}
          disabled={isGeneratingSelectedVideo && !onCancelGeneration}
        >
          {isGeneratingSelectedVideo || selectedVideoIsDownloading ? <X size={16} strokeWidth={2.5} /> : <ArrowDown size={16} strokeWidth={2.5} />}
          {isGeneratingSelectedVideo ? (onCancelGeneration ? "取消当前处理" : "正在处理") : selectedVideoIsDownloading ? "取消下载" : "下载视频"}
        </button>
        {hasSelectedVideoDownloadError && downloadError ? (
          <div role="alert" className="mt-3 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2.5 text-xs leading-5 text-danger">
            <p className="font-semibold">下载失败</p>
            <p className="mt-0.5">{downloadError}</p>
          </div>
        ) : null}
      </div>
    );
  }

  const videoGenerationButton = getVideoGenerationButtonState({
    isGeneratingSeries,
    isGeneratingSelectedVideo,
    modelNeedsDownload,
    processed: selectedVideo.processed,
    hasTranscript: selectedVideo.hasTranscript,
    processingMode,
    sourceMissing: selectedVideo.status === "source_missing",
  });
  const regenerationLocked = !allowSourceRegeneration && selectedVideo.processed && !isGeneratingSelectedVideo;
  if (regenerationLocked) {
    videoGenerationButton.disabled = true;
    videoGenerationButton.label = '产物已生成';
  }
  const deleteButton = getDeleteButtonState({
    isGeneratingSeries,
    isGeneratingSelectedVideo,
  });

  // Hosts that ask before generating (Cloud) choose the style in that confirmation instead.
  const showAiSummaryTemplateMenu = summaryStyleInFooter && processingMode === "summary" && selectedVideo.status !== "source_missing" && !regenerationLocked;
  const generationControlClass = videoGenerationButton.tone === "danger"
    ? "btn-danger-ghost border border-danger-border text-danger"
    : videoGenerationButton.tone === "busy"
      ? "motion-busy-button border border-line bg-softer text-subtle"
      : selectedVideo.processed
        ? "border border-line/85 bg-surface text-body shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.05)] dark:shadow-[inset_0_1px_0_rgb(255_250_242/0.07),0_2px_6px_rgb(0_0_0/0.3)]"
        : "border border-transparent bg-inverse text-on-inverse shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_2px_8px_-2px_rgb(20_19_17/0.25)]";

  return (
    <div className="workspace-course-footer">
      <VideoActions selectedVideo={selectedVideo} sourceViewLabel={sourceViewLabel} onRename={onRequestRenameCurrentVideo}
        onDelete={onRequestDeleteCurrentVideo} deleteDisabled={deleteButton.disabled}
        processingMode={processingMode} onChangeProcessingMode={onChangeProcessingMode} />
      {modelNeedsDownload ? (
        <div className="mb-3 rounded-md border border-warning-border/80 bg-warning-subtle/80 px-4 py-3 text-xs leading-6 text-warning">
          当前语音模型 `{currentAsrModel.label}` 尚未下载，请先到设置中下载后再生成 AI 概括。
        </div>
      ) : null}
      <div className={`flex w-full overflow-hidden rounded-[10px] ${generationControlClass}`}>
        <button
          type="button"
          className={`min-w-0 flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2 text-sm font-medium transition-colors ${videoGenerationButton.tone === "primary" ? (selectedVideo.processed ? "hover:bg-muted/70 hover:text-strong" : "hover:opacity-90") : "disabled:cursor-not-allowed"}`}
          onClick={
            videoGenerationButton.tone === "danger"
              ? onCancelGeneration
              : selectedVideo.status === "source_missing"
                ? onRelinkVideo
                : modelNeedsDownload
                  ? onOpenSettings
                  : () => onGenerateVideo?.(aiSummaryTemplate)
          }
          disabled={videoGenerationButton.disabled || (isGeneratingSelectedVideo && !onCancelGeneration)}
        >
          {videoGenerationButton.tone === "danger" || videoGenerationButton.tone === "busy" ? (
            <>
              <LoaderCircle size={15} strokeWidth={1.7} className="animate-spin" />
              {isGeneratingSelectedVideo && !onCancelGeneration ? "正在处理" : videoGenerationButton.label}
            </>
          ) : modelNeedsDownload && selectedVideo.status !== "source_missing" ? (
            <>
              <ArrowDown size={15} strokeWidth={1.7} />
              {videoGenerationButton.label}
            </>
          ) : (
            <>
              {selectedVideo.status === "source_missing" ? <Link2 size={15} strokeWidth={1.7} /> : <Sparkles size={15} strokeWidth={1.65} />}
              {videoGenerationButton.label}
            </>
          )}
        </button>
        {showAiSummaryTemplateMenu ? (
          <AiSummaryTemplateMenu
            value={aiSummaryTemplate}
            onChange={setAiSummaryTemplate}
            disabled={videoGenerationButton.disabled || modelNeedsDownload}
          />
        ) : null}
      </div>
      {processingMode === "transcript" ? (
        <p className="mt-1.5 text-[10px] leading-relaxed text-faint">仅获取字幕</p>
      ) : null}
    </div>
  );
}
export function WorkspaceLibraryPanel({
  allowSourceRegeneration = true,
  summaryStyleInFooter = true,
  activeSeries,
  indexSnapshot = null,
  selectedContextType,
  selectedVideo,
  summary = null,
  aiSummaryTemplate,
  onAiSummaryTemplateChange,
  isGeneratingSelectedVideo,
  isGeneratingSeries,
  seriesGenerationQueue,
  downloadingVideoKey,
  currentAsrModel,
  ragModels,
  onEnterLibraryHome,
  onSelectSeriesContext,
  onSelectVideo,
  onGenerateVideo,
  onProcessLinkedVideo,
  onRelinkVideo,
  onGenerateSeries,
  onCancelGeneration,
  onDownloadVideo,
  onAddPlaygroundVideo,
  onAddSeriesVideo,
  onDeleteSeries,
  onRequestRenameSeries,
  onRequestRenameCurrentVideo,
  onRequestDeleteCurrentVideo,
  onRequestDeleteSeries,
  onRequestBulkDelete,
  seriesHasActiveWork = false,
  activeWorkSummary = "",
  bulkDeleteResult = null,
  downloadProgress,
  downloadError,
  downloadErrorKey,
  onOpenSettings,
  processingMode = "summary",
  onChangeProcessingMode,
}) {
 const {api}=useWorkspaceRuntime();
  const [indexRebuildPending, setIndexRebuildPending] = useState(false);
  const [indexRebuildError, setIndexRebuildError] = useState(null);
  useEffect(() => { setIndexRebuildPending(false); }, [indexSnapshot]);
  const rebuildIndex = async () => {
    setIndexRebuildPending(true);
    setIndexRebuildError(null);
    try {
      await api.fetchJson("/api/workspace/index/refresh", { method: "POST" });
    } catch (error) {
      setIndexRebuildPending(false);
      setIndexRebuildError(error instanceof Error ? error.message : "提交重建任务失败");
    }
  };
  const videos = activeSeries?.videos ?? [];
  const isPlayground = isPlaygroundSeries(activeSeries);
  const isBilibiliInbox = isBilibiliInboxSeries(activeSeries);
  const isLinkedSeries = Boolean(activeSeries?.isLinked);
  const [filterText, setFilterText] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedVideoIds, setSelectedVideoIds] = useState([]);
  const [seriesExportOpen, setSeriesExportOpen] = useState(false);
  const [seriesExportScope, setSeriesExportScope] = useState("all");
  useEffect(() => {
    const existingIds = new Set(videos.map((video) => video.id));
    setSelectedVideoIds((current) => current.filter((videoId) => existingIds.has(videoId)));
  }, [videos]);
  const normalizedFilter = filterText.trim().toLowerCase();
  const isVideoCompleteForMode = (video) => processingMode === "transcript" ? video.hasTranscript : video.processed;
  const generatedCount = useMemo(() => videos.filter(isVideoCompleteForMode).length, [processingMode, videos]);
  const pendingCount = useMemo(() => videos.filter((video) => !isVideoCompleteForMode(video)).length, [processingMode, videos]);
  const filteredVideos = useMemo(() => {
    return videos.filter((video) => {
      if (statusFilter === "generated" && !isVideoCompleteForMode(video)) {
        return false;
      }
      if (statusFilter === "pending" && isVideoCompleteForMode(video)) {
        return false;
      }
      if (!normalizedFilter) {
        return true;
      }
      const haystacks = [video.title, video.sourceName, video.sourceUrl, video.coreProblem]
        .filter((value) => typeof value === "string")
        .map((value) => value.toLowerCase());
      return haystacks.some((value) => value.includes(normalizedFilter));
    });
  }, [normalizedFilter, processingMode, statusFilter, videos]);
  const selectedVideoSet = useMemo(() => new Set(selectedVideoIds), [selectedVideoIds]);
  const selectedCount = selectedVideoIds.length;
  const toggleVideoSelection = (videoId) => {
    setSelectedVideoIds((current) => current.includes(videoId)
      ? current.filter((id) => id !== videoId)
      : [...current, videoId]);
  };
  const selectFilteredVideos = () => {
    setSelectedVideoIds(filteredVideos.map((video) => video.id));
  };
  const seriesDeleteButton = getDeleteButtonState({
    isGeneratingSeries,
    isGeneratingSelectedVideo: false,
  });

  const videoOrdinals = new Map(videos.map((video, index) => [video.id, index + 1]));
  const activeQueue = seriesGenerationQueue?.seriesId === activeSeries?.id && ["running", "cancelling"].includes(seriesGenerationQueue.status) ? seriesGenerationQueue : null;
  const activityFor = (video) => {
    const queuedJob = activeQueue?.activeJobs?.find((job) => (job.videoId ?? job.video_id) === video.id);
    if (queuedJob) {
      if (["succeeded", "failed", "cancelled", "completed"].includes(queuedJob.status)) return null;
      return activeQueue.status === "cancelling" ? "cancelling" : queuedJob.status ?? "running";
    }
    if (activeQueue?.activeVideos?.some((item) => item.id === video.id) || activeQueue?.currentVideoId === video.id) return activeQueue.status;
    return isGeneratingSelectedVideo && selectedVideo?.id === video.id ? "running" : null;
  };

  return (
    <section className="workspace-library-panel workspace-course-directory" aria-label="课程目录">

      {/* Sidebar Header */}
      <div className="workspace-course-header">
        <div className="workspace-course-back-row">
          <button
            type="button"
            className="workspace-library-home-link workspace-course-back"
            onClick={onEnterLibraryHome}
            aria-label="首页"
          >
            <ChevronLeft size={14} strokeWidth={1.7} />
            课程库
          </button>
          <span className="workspace-course-origin">
            {isPlayground ? "独立学习" : isBilibiliInbox ? "B站导入" : isLinkedSeries ? "链接课程" : "本地课程"}
          </span>
        </div>
        <div className="workspace-course-heading">
          <h2 title={activeSeries?.title}>{activeSeries ? getCourseDisplayTitle(activeSeries).title : "未选择系列"}</h2>
          <p className="workspace-course-meta">{videos.length} 节内容<span aria-hidden="true">·</span>{generatedCount} 节{processingMode === "transcript" ? "已有字幕" : "已生成"}</p>
        </div>
        {isPlayground && onAddPlaygroundVideo ? (
          <div className="workspace-course-tools">
            <button
              type="button"
              onClick={onAddPlaygroundVideo}
              className="workspace-course-import"
            >
              <ArrowDown size={15} strokeWidth={1.8} />
              添加 Playground 媒体
            </button>
          </div>
        ) : null}

        {!isPlayground ? (
          <div className="workspace-course-discovery">
            <div className="workspace-course-search-row">
              <div className="workspace-course-search">
                <Search size={13} strokeWidth={1.7} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(event) => setFilterText(event.target.value)}
                  placeholder="搜索视频"
                  aria-label="搜索视频"
                  className="workspace-search-input"
                />
                {filterText ? (
                  <button
                    type="button"
                    onClick={() => setFilterText("")}
                    className="workspace-search-clear absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-faint transition-colors hover:bg-soft hover:text-body"
                    aria-label="清空搜索"
                    title="清空搜索"
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => onAddSeriesVideo?.()}
                aria-label="添加视频"
                title="添加视频"
                className="workspace-library-add-video workspace-course-add-trigger"
              >
                <Plus size={15} strokeWidth={1.8} /><span>添加</span>
              </button>
            </div>
            <div className="workspace-course-actions-row" role="group" aria-label="课程操作">
              <button type="button" onClick={onRequestRenameSeries} aria-label="重命名系列"><Pencil size={13} aria-hidden="true" />重命名</button>
              <button type="button" onClick={() => { setSeriesExportScope("all"); setSeriesExportOpen(true); }}><FileArchive size={13} aria-hidden="true" />批量导出</button>
              <button type="button" onClick={onRequestDeleteSeries} disabled={seriesDeleteButton.disabled} aria-label="删除整个系列" className="is-danger"><Trash2 size={13} aria-hidden="true" />删除</button>
            </div>
            <div className="workspace-course-filters" role="group" aria-label="视频状态筛选">
              {[
                ["all", "全部", videos.length],
                ["generated", processingMode === "transcript" ? "已获取" : "已生成", generatedCount],
                ["pending", processingMode === "transcript" ? "未获取" : "未处理", pendingCount],
              ].map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setStatusFilter(value)}
                  aria-pressed={statusFilter === value}
                  className="workspace-course-filter"
                >
                  {label}
                  <span className="ml-1 text-[11px] font-normal tabular-nums opacity-70">{count}</span>
                </button>
              ))}
            </div>
            {bulkDeleteResult ? (
              <div className="rounded-xl border border-line bg-muted px-3 py-2 text-xs leading-relaxed text-body">
                已删除 {bulkDeleteResult.deleted.length} 项{bulkDeleteResult.failed.length ? `，${bulkDeleteResult.failed.length} 项未删除。` : "。"}
                {bulkDeleteResult.failed.length ? (
                  <ul className="mt-1 list-disc pl-4">
                    {bulkDeleteResult.failed.map((item) => <li key={item.videoId}>{item.title}：{item.error}</li>)}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

      </div>

      {/* Video / Source List */}
      <div className="workspace-course-scroll" aria-label="视频列表">
        {indexRebuildError ? <p role="alert" className="px-4 pt-3 text-xs text-danger">{indexRebuildError}</p> : null}
        <div className={`workspace-course-lessons ${selectedCount > 0 ? "pb-20" : ""}`}>
          {!isPlayground ? (
            <button
              type="button"
              onClick={onSelectSeriesContext}
              aria-current={selectedContextType === "series" ? "true" : undefined}
              className="workspace-course-overview"
            >
              {/* The card header above already prints the source label + the full
                  series title, so this card used to repeat that title verbatim
                  and then add a sentence explaining what "series scope" means.
                  Both carried no new information: the title was a copy, and the
                  explanation only restated what the user reveals by clicking.

                  What survives is the scope statement itself — `整个系列` — which
                  is the one thing this card is here to distinguish from the
                  per-video cards below it. The badge keeps it scannable next to
                  those video rows without re-printing a title that is already on
                  screen one block above. */}
              <div className="flex items-center justify-between w-full gap-2">
                <span className="inline-flex items-center gap-2 text-xs font-medium text-strong">
                  <ListOrdered size={14} className="text-subtle" />
                  整个系列
                </span>
                {selectedContextType === "series" ? <span className="inline-flex items-center text-[11px] font-normal text-faint">当前范围</span> : null}
              </div>
            </button>
          ) : null}
          <div className="workspace-course-list-label"><span>课程目录</span><span>{normalizedFilter || statusFilter !== "all" ? `${filteredVideos.length} / ` : ""}{videos.length} 节</span></div>

          {filteredVideos.map((video) => {
            const isActive = video.id === selectedVideo?.id && selectedContextType !== "series";
            const mediaIdentifier = getVideoMediaIdentifier(video);
            return (
              <div
                key={video.id}
                className={`workspace-library-video-row workspace-course-lesson ${isActive ? "is-active" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectVideo(activeSeries.id, video.id)}
                  aria-current={isActive ? "true" : undefined}
                  aria-label={`打开 ${video.title}`}
                  className={`workspace-course-lesson-open ${isPlayground ? "is-playground" : ""}`}
                >
                  <span className="workspace-course-ordinal" aria-hidden="true">{String(videoOrdinals.get(video.id)).padStart(2, "0")}</span>
                    <div className="workspace-course-lesson-content" title={mediaIdentifier || undefined}>
                      <strong
                        className="workspace-course-lesson-title"
                        title={video.title}
                      >
                        {lessonDisplayTitle(video.title, videoOrdinals.get(video.id))}
                      </strong>
                      <span className="workspace-course-lesson-meta"><VideoBadge video={video} activity={activityFor(video)} />{formatDuration(video.durationSeconds) ? <span className="workspace-course-duration">{formatDuration(video.durationSeconds)}</span> : null}</span>
                      <span className="sr-only">{mediaIdentifier}</span>
                    </div>
                </button>
                <div className="workspace-course-index-note empty:hidden">
                  <VideoIndexBadge
                    state={indexSnapshot?.seriesId === activeSeries?.id ? indexSnapshot.videoStates?.[video.id] : null}
                    rebuilding={indexRebuildPending || indexSnapshot?.status === "running"}
                    onRebuild={rebuildIndex}
                  />
                </div>
                {!isPlayground ? (
                  <button
                    type="button"
                    disabled={seriesHasActiveWork}
                    onClick={() => toggleVideoSelection(video.id)}
                    className="workspace-video-select workspace-course-select"
                    aria-label={selectedVideoSet.has(video.id) ? `取消选择 ${video.title}` : `选择 ${video.title}`}
                    aria-pressed={selectedVideoSet.has(video.id)}
                  >
                    {selectedVideoSet.has(video.id) ? <CheckSquare size={16} /> : <Square size={16} />}
                  </button>
                ) : null}
              </div>
            );
          })}
          {!isPlayground && filteredVideos.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs leading-6 text-subtle">
              当前筛选条件下没有匹配的视频。
            </div>
          ) : null}
        </div>

        {/* Bulk action bar: mt-auto parks it at the bottom of a short list; sticky keeps it there while a long one scrolls. */}
        <AnimatePresence>
          {!isPlayground && selectedCount > 0 && (
            <motion.div
              initial={{ y: 16, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 16, opacity: 0 }}
              transition={{ type: "spring", stiffness: 400, damping: 28 }}
              className="sticky bottom-3 z-20 mx-4 mb-3 mt-auto"
            >
              <WorkspaceSelectionBar
                surface="raised"
                label="批量选择视频"
                selectedCount={selectedCount}
                selectAllDisabled={seriesHasActiveWork || filteredVideos.length === 0}
                onSelectAll={selectFilteredVideos}
                onClear={() => setSelectedVideoIds([])}
                extra={
                  <button
                    type="button"
                    disabled={seriesHasActiveWork}
                    onClick={() => onRequestBulkDelete?.(selectedVideoIds)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-danger-subtle px-3 py-1.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/15 disabled:cursor-not-allowed disabled:opacity-50"
                    title={seriesHasActiveWork ? activeWorkSummary || "系列中有任务正在处理，暂不能批量删除" : "删除所选视频"}
                  >
                    <Trash2 size={14} />
                    删除
                  </button>
                }
              />
              {seriesHasActiveWork ? (
                <p className="mt-1.5 px-2 text-xs leading-relaxed text-warning">{activeWorkSummary || "系列中有任务正在处理，暂不能批量删除。"}</p>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <PanelFooter
        key={`${activeSeries?.id ?? ""}/${selectedVideo?.id ?? selectedContextType}`}
        allowSourceRegeneration={allowSourceRegeneration}
        summaryStyleInFooter={summaryStyleInFooter}
        selectedContextType={selectedContextType}
        selectedVideo={selectedVideo}
        aiSummaryTemplate={aiSummaryTemplate}
        onAiSummaryTemplateChange={onAiSummaryTemplateChange}
        isGeneratingSelectedVideo={isGeneratingSelectedVideo}
        isGeneratingSeries={isGeneratingSeries}
        seriesGenerationQueue={seriesGenerationQueue}
        downloadingVideoKey={downloadingVideoKey}
        activeSeries={activeSeries}
        currentAsrModel={currentAsrModel}
        ragModels={ragModels}
        downloadProgress={downloadProgress}
        downloadError={downloadError}
        downloadErrorKey={downloadErrorKey}
        onGenerateVideo={onGenerateVideo}
        onProcessLinkedVideo={onProcessLinkedVideo}
        onRelinkVideo={onRelinkVideo}
        onGenerateSeries={onGenerateSeries}
        onCancelGeneration={onCancelGeneration}
        onDownloadVideo={onDownloadVideo}
        onAddPlaygroundVideo={onAddPlaygroundVideo}
        onRequestRenameCurrentVideo={onRequestRenameCurrentVideo}
        onRequestDeleteCurrentVideo={onRequestDeleteCurrentVideo}
        onOpenSettings={onOpenSettings}
        processingMode={processingMode}
        onChangeProcessingMode={onChangeProcessingMode}
      />
      <SeriesExportPanel
        open={seriesExportOpen}
        seriesId={activeSeries?.id}
        selectedVideoIds={selectedVideoIds}
        videoCount={videos.length}
        scope={seriesExportScope}
        onScopeChange={setSeriesExportScope}
        onClose={() => setSeriesExportOpen(false)}
      />
    </section>
  );
}

function SeriesExportPanel({ open, seriesId, selectedVideoIds, videoCount, scope, onScopeChange, onClose }) {
  const {api}=useWorkspaceRuntime();
  const selectedCount = selectedVideoIds.length;
  const selectedAvailable = selectedCount > 0;
  const useSelected = scope === "selected" && selectedAvailable;
  const query = useSelected
    ? `?video_ids=${encodeURIComponent(selectedVideoIds.join(","))}`
    : "";
  const actions = [
    ["mixed", "AI 概括混合包", "Markdown · 概括、要点与逐字稿", Sparkles],
    ["knowledge-cards", "知识卡片", "Markdown · 逐条知识卡片", LayoutGrid],
    ["mindmaps", "思维导图", "Markdown · 章节层级导图", Network],
    ["srt", "SRT 字幕", "SRT · 标准字幕，可直接导入播放器", Captions],
  ];
  if (typeof document === "undefined") {
    return null;
  }
  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/20 p-4 backdrop-blur-md sm:items-center sm:p-8"
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="series-export-title"
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 360, damping: 28 }}
            onClick={(event) => event.stopPropagation()}
            className="max-h-[85dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-5 shadow-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3 id="series-export-title" className="mt-1 text-xl font-bold tracking-tight text-strong">批量导出</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-faint">选好范围后，点击内容包即可开始下载。</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-faint transition-colors hover:bg-soft hover:text-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                aria-label="关闭批量导出"
              >
                <X size={17} />
              </button>
            </div>

            <section className="mt-6">
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-faint">导出范围</p>
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <ScopeOption
                  selected={scope === "all"}
                  onSelect={() => onScopeChange("all")}
                  label="全部视频"
                  hint={videoCount ? `${videoCount} 个` : null}
                />
                <ScopeOption
                  selected={useSelected}
                  disabled={!selectedAvailable}
                  onSelect={() => onScopeChange("selected")}
                  label="已选视频"
                  hint={selectedAvailable ? `${selectedCount} 个` : null}
                />
              </div>
              {!selectedAvailable ? (
                <p className="mt-2.5 text-xs leading-relaxed text-faint">
                  想按选中项导出，先在左侧列表勾选视频。
                </p>
              ) : null}
            </section>

            <section className="mt-6">
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-faint">导出内容</p>
              <div className="mt-2.5 flex flex-col gap-2.5">
                {actions.map(([kind, label, meta, Icon]) => (
                  <a
                    key={kind}
                    href={api.resourceUrl(`/api/series/${encodeURIComponent(seriesId)}/exports/${kind}.zip${query}`)}
                    download
                    onClick={onClose}
                    className="group flex items-center gap-3 rounded-md border border-line bg-surface px-3.5 py-2.5 transition-colors hover:border-accent/40 hover:bg-accent/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent dark:hover:border-accent/40 dark:hover:bg-accent/10"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center text-subtle">
                      <Icon size={17} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-body">{label}</span>
                      <span className="mt-0.5 block truncate text-xs text-faint">{meta}</span>
                    </span>
                    <Download size={16} className="shrink-0 text-faint transition-colors group-hover:text-accent" />
                  </a>
                ))}
              </div>
            </section>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

function ScopeOption({ selected, disabled = false, onSelect, label, hint }) {
  const stateClass = disabled
    ? "cursor-not-allowed border-dashed border-line bg-muted"
    : selected
      ? "border-accent/50 bg-accent/[0.08]"
      : "border-line bg-surface hover:border-line-strong hover:bg-muted";

  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${stateClass}`}
    >
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${selected && !disabled ? "border-accent" : "border-line-strong"}`}
      >
        {selected && !disabled ? <span className="h-2 w-2 rounded-full bg-accent" /> : null}
      </span>
      <span className={`min-w-0 flex-1 truncate text-sm font-semibold ${disabled ? "text-faint" : "text-body"}`}>
        {label}
      </span>
      {hint ? (
        <span className="shrink-0 text-xs tabular-nums text-faint">{hint}</span>
      ) : null}
    </button>
  );
}
