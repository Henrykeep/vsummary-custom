import { useId, useState, useRef } from "react";
import { LoaderCircle, Network, Download, RefreshCw } from "lucide-react";

import { MINDMAP_DEPTH_OPTIONS } from "../../model/mindmapDepthOptions";
import { MindmapCanvas } from "../MindmapCanvas";
import { exportMindmapAsSVG } from "../mindmapSVGExport";
import { WorkspaceProviderSelect } from "../shared/WorkspaceSettingsControls";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceGenerationStatus } from "../shared/WorkspaceGenerationStatus";
import { WorkspacePipelineProgressBar } from "../shared/WorkspacePipelineProgressBar";
import "./workspaceMindmapControls.css";

export function WorkspaceMindmapView({
  tools,
  mindmap,
  selectedNode,
  mindmapLoading,
  mindmapError = "",
  onRetryMindmap,
  isGeneratingMindmapSelectedVideo,
  onFocusNode,
  onGenerateMindmap,
  seriesId,
  videoId,
  mindmapGenerationProgress,
  pipeline = null,
  onRetryPipelineStage = null,
  theme,
}) {
  const hasMindmap = Boolean(mindmap);

  const [maxDepth, setMaxDepth] = useState(null);
  const [depthChangedFor, setDepthChangedFor] = useState(null);
  const depthHintId = useId();
  const markmapRef = useRef(null);

  function changeGenerationDepth(value) {
    const nextDepth = value === "auto" ? null : Number(value);
    if (nextDepth !== maxDepth) setDepthChangedFor(mindmap);
    setMaxDepth(nextDepth);
  }

  if (!hasMindmap && mindmapLoading) {
    return (
      <WorkspaceStateBlock
        title="载入思维导图"
        description="正在读取已生成的导图。"
        loading
      />
    );
  }

  if (!hasMindmap && mindmapError) {
    return (
      <WorkspaceStateBlock
        title="导图读取失败"
        description={mindmapError}
        actionLabel="重新读取导图"
        actionIcon={<RefreshCw size={15} aria-hidden="true" />}
        onAction={onRetryMindmap}
      >
        <p className="text-xs leading-relaxed text-faint">重新读取已有导图，不会启动新的 AI 生成。</p>
      </WorkspaceStateBlock>
    );
  }

  if (!hasMindmap && !tools?.mindmap?.available) {
    return (
      <WorkspaceStateBlock
        title="需要先生成 AI 概括"
        description="先生成 AI 概括，再回来生成导图。"
      />
    );
  }

  if (!hasMindmap && !tools?.mindmap?.generated) {
    return (
      <WorkspaceStateBlock
        title="导图未生成"
        description="根据完整原文和章节要点梳理知识关系，画面内容按生成设置纳入。生成后可选中知识点阅读解释，并回到对应原文。"
      >
        {pipeline ? (
          <div className="mb-3 w-full max-w-2xl">
            <WorkspacePipelineProgressBar pipeline={pipeline} onRetryStage={onRetryPipelineStage} />
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm font-medium text-subtle">
            生成层级
            <WorkspaceProviderSelect
              ariaLabel="生成层级"
              value={maxDepth === null ? "auto" : String(maxDepth)}
              onChange={changeGenerationDepth}
              options={MINDMAP_DEPTH_OPTIONS}
              disabled={isGeneratingMindmapSelectedVideo}
              hideGroupLabels
              className="w-24"
            />
          </label>
          <button
            type="button"
            onClick={() => onGenerateMindmap(maxDepth)}
            disabled={isGeneratingMindmapSelectedVideo}
            className={`inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold transition-all ${
              isGeneratingMindmapSelectedVideo
                ? "motion-busy-button cursor-not-allowed bg-softer text-subtle"
                : "bg-accent text-on-accent shadow-sm hover:bg-accent/90"
            }`}
          >
            {isGeneratingMindmapSelectedVideo ? (
              <>
                <LoaderCircle size={16} strokeWidth={2.2} className="animate-spin" />
                正在生成
              </>
            ) : (
              <>
                <Network size={16} strokeWidth={2.2} />
                生成思维导图
              </>
            )}
          </button>
        </div>
        {isGeneratingMindmapSelectedVideo ? (
          <WorkspaceGenerationStatus snapshot={mindmapGenerationProgress} label="正在生成思维导图" />
        ) : null}
      </WorkspaceStateBlock>
    );
  }

  if (!hasMindmap) {
    return (
      <WorkspaceStateBlock
        title="导图暂未读取到"
        description="导图记录已存在，但当前没有读取到内容。先重新读取已有导图，不会重新生成。"
        actionLabel="重新读取导图"
        actionIcon={<RefreshCw size={15} aria-hidden="true" />}
        onAction={onRetryMindmap}
      />
    );
  }

  const actionBar = (
    <div className="workspace-mindmap-controls" role="group" aria-label="导图工具">
      <label className="workspace-mindmap-depth">
        <span>生成层级</span>
        <WorkspaceProviderSelect ariaLabel="生成层级" aria-describedby={depthHintId} value={maxDepth === null ? "auto" : String(maxDepth)} onChange={changeGenerationDepth} options={MINDMAP_DEPTH_OPTIONS} disabled={isGeneratingMindmapSelectedVideo} hideGroupLabels className="workspace-mindmap-depth-select" />
      </label>
      <button type="button" onClick={() => onGenerateMindmap(maxDepth)} disabled={isGeneratingMindmapSelectedVideo} className="workspace-mindmap-control-action" aria-label={isGeneratingMindmapSelectedVideo ? "正在重新生成思维导图" : "重新生成思维导图"}>
        <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" className={isGeneratingMindmapSelectedVideo ? "animate-spin" : ""} /><span>{isGeneratingMindmapSelectedVideo ? "生成中" : "重新生成"}</span>
      </button>
      <button type="button" className="workspace-mindmap-control-action" onClick={() => markmapRef.current && exportMindmapAsSVG(markmapRef.current, `mindmap-${videoId}.svg`)} aria-label="导出 SVG">
        <Download size={14} strokeWidth={1.8} aria-hidden="true" /><span>导出 SVG</span>
      </button>
      <span id={depthHintId} className={depthChangedFor === mindmap ? "workspace-mindmap-depth-hint" : "sr-only"} role={depthChangedFor === mindmap ? "status" : undefined}>重新生成时使用，不改变当前导图。</span>
    </div>
  );
  return (
    <div className="workspace-mindmap-view">
      {pipeline && (!pipeline.complete || pipeline.hasFailedStage) ? (
        <div className="mb-2 shrink-0">
          <WorkspacePipelineProgressBar pipeline={pipeline} onRetryStage={onRetryPipelineStage} />
        </div>
      ) : null}
      {mindmap.generationWarnings?.length ? <div role="status" className="mb-2 shrink-0 rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-relaxed text-body">
        {mindmap.generationWarnings.map((warning) => <p key={warning}>{warning}</p>)}
      </div> : null}
      {mindmapLoading || mindmapError ? (
        <div role={mindmapLoading ? "status" : "alert"} className="workspace-muted-panel mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs text-subtle">
          {mindmapLoading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
          <span className="min-w-0 flex-1 break-words">{mindmapLoading ? "正在重新读取导图，当前画布保持可用。" : mindmapError}</span>
          {!mindmapLoading && typeof onRetryMindmap === "function" ? (
            <button type="button" onClick={onRetryMindmap} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 font-medium text-body transition-colors hover:bg-soft">
              <RefreshCw size={13} aria-hidden="true" />重新读取导图
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 w-full overflow-hidden">
        <MindmapCanvas root={mindmap} selectedNodeId={selectedNode?.id ?? null} onSelectNode={onFocusNode} markmapRef={markmapRef} theme={theme} controls={actionBar} />
      </div>
    </div>
  );
}
