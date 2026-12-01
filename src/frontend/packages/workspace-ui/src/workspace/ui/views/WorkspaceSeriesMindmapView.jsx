import { useId, useState, useRef } from "react";
import { LoaderCircle, Network, Download, RefreshCw } from "lucide-react";

import { MINDMAP_DEPTH_OPTIONS } from "../../model/mindmapDepthOptions";
import { MindmapCanvas } from "../MindmapCanvas";
import { WorkspaceProviderSelect } from "../shared/WorkspaceSettingsControls";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceGenerationStatus } from "../shared/WorkspaceGenerationStatus";
import { exportMindmapAsSVG } from "../mindmapSVGExport";
import "./workspaceMindmapControls.css";

export function WorkspaceSeriesMindmapView({
  seriesId,
  seriesMindmap,
  seriesMindmapAvailable,
  seriesMindmapLoading,
  seriesMindmapError = "",
  onRetrySeriesMindmap,
  generatingSeriesMindmap,
  selectedNode,
  onFocusNode,
  onGenerateSeriesMindmap,
  mindmapGenerationProgress,
  theme,
}) {
  const [maxDepth, setMaxDepth] = useState(null);
  const [depthChangedFor, setDepthChangedFor] = useState(null);
  const depthHintId = useId();
  const markmapRef = useRef(null);
  const hasMindmap = Boolean(seriesMindmap);

  function changeGenerationDepth(value) {
    const nextDepth = value === "auto" ? null : Number(value);
    if (nextDepth !== maxDepth) setDepthChangedFor(seriesMindmap);
    setMaxDepth(nextDepth);
  }

  if (!hasMindmap && seriesMindmapLoading) {
    return (
      <WorkspaceStateBlock
        title="载入思维导图"
        description="正在读取已生成的导图。"
        loading
      />
    );
  }

  if (!hasMindmap && seriesMindmapError) {
    return (
      <WorkspaceStateBlock
        title="系列导图读取失败"
        description={seriesMindmapError}
        actionLabel="重新读取系列导图"
        actionIcon={<RefreshCw size={15} aria-hidden="true" />}
        onAction={onRetrySeriesMindmap}
      >
        <p className="text-xs leading-relaxed text-faint">重新读取已有导图，不会启动新的 AI 生成。</p>
      </WorkspaceStateBlock>
    );
  }

  if (!hasMindmap && !seriesMindmapAvailable) {
    return (
      <WorkspaceStateBlock
        title="需要先生成 AI 概括"
        description="系列导图要用到每个视频的 AI 概括，先把它们生成出来。"
      />
    );
  }

  if (!hasMindmap) {
    return (
      <WorkspaceStateBlock
        title="导图未生成"
        description="根据系列中已整理课节的主题和章节结构，梳理跨课节的知识关系。选中知识点可阅读解释。"
      >
        <div className="flex flex-wrap items-center justify-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm font-medium text-subtle">
            生成层级
            <WorkspaceProviderSelect
              ariaLabel="生成层级"
              value={maxDepth === null ? "auto" : String(maxDepth)}
              onChange={changeGenerationDepth}
              options={MINDMAP_DEPTH_OPTIONS}
              disabled={generatingSeriesMindmap}
              hideGroupLabels
              className="w-24"
            />
          </label>
          <button
            type="button"
            onClick={() => onGenerateSeriesMindmap(maxDepth)}
            disabled={generatingSeriesMindmap}
            className={`inline-flex items-center gap-2 rounded-2xl px-5 py-3 text-sm font-semibold transition-all ${
              generatingSeriesMindmap
                ? "motion-busy-button cursor-not-allowed bg-softer text-subtle"
                : "bg-accent text-on-accent shadow-sm hover:bg-accent/90"
            }`}
          >
            {generatingSeriesMindmap ? (
              <>
                <LoaderCircle size={16} strokeWidth={2.2} className="animate-spin" />
                正在生成
              </>
            ) : (
              <>
                <Network size={16} strokeWidth={2.2} />
                生成系列导图
              </>
            )}
          </button>
        </div>
        {generatingSeriesMindmap ? (
          <WorkspaceGenerationStatus snapshot={mindmapGenerationProgress} label="正在生成系列思维导图" />
        ) : null}
      </WorkspaceStateBlock>
    );
  }

  const actionBar = (
    <div className="workspace-mindmap-controls" role="group" aria-label="导图工具">
      <label className="workspace-mindmap-depth">
        <span>生成层级</span>
        <WorkspaceProviderSelect ariaLabel="生成层级" aria-describedby={depthHintId} value={maxDepth === null ? "auto" : String(maxDepth)} onChange={changeGenerationDepth} options={MINDMAP_DEPTH_OPTIONS} disabled={generatingSeriesMindmap} hideGroupLabels className="workspace-mindmap-depth-select" />
      </label>
      <button type="button" onClick={() => onGenerateSeriesMindmap(maxDepth)} disabled={generatingSeriesMindmap} className="workspace-mindmap-control-action" aria-label={generatingSeriesMindmap ? "正在重新生成全局思维导图" : "重新生成全局思维导图"}>
        <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" className={generatingSeriesMindmap ? "animate-spin" : ""} /><span>{generatingSeriesMindmap ? "生成中" : "重新生成"}</span>
      </button>
      <button type="button" className="workspace-mindmap-control-action" onClick={() => markmapRef.current && exportMindmapAsSVG(markmapRef.current, `series-mindmap-${seriesId}.svg`)} aria-label="导出 SVG">
        <Download size={14} strokeWidth={1.8} aria-hidden="true" /><span>导出 SVG</span>
      </button>
      <span id={depthHintId} className={depthChangedFor === seriesMindmap ? "workspace-mindmap-depth-hint" : "sr-only"} role={depthChangedFor === seriesMindmap ? "status" : undefined}>重新生成时使用，不改变当前导图。</span>
    </div>
  );
  return (
    <div className="workspace-mindmap-view">
      {seriesMindmapLoading || seriesMindmapError ? (
        <div role={seriesMindmapLoading ? "status" : "alert"} className="workspace-muted-panel mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-xs text-subtle">
          {seriesMindmapLoading ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
          <span className="min-w-0 flex-1 break-words">{seriesMindmapLoading ? "正在重新读取系列导图，当前画布保持可用。" : seriesMindmapError}</span>
          {!seriesMindmapLoading && typeof onRetrySeriesMindmap === "function" ? (
            <button type="button" onClick={onRetrySeriesMindmap} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 font-medium text-body transition-colors hover:bg-soft">
              <RefreshCw size={13} aria-hidden="true" />重新读取系列导图
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1 w-full overflow-hidden">
        <MindmapCanvas root={seriesMindmap} selectedNodeId={selectedNode?.id ?? null} onSelectNode={onFocusNode} markmapRef={markmapRef} theme={theme} controls={actionBar} sourceNavigation={false} />
      </div>
    </div>
  );
}
