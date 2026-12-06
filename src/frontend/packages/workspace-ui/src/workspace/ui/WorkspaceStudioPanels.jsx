import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrainCircuit, FileText, GraduationCap, GripVertical, ListChecks, MessageSquare, Network, PanelBottom, PanelRight, PlaySquare, Plus, StickyNote, X } from "lucide-react";
import { DraggableTab, getNodeAtPath, Mosaic, MosaicContext, MosaicWindow } from "react-mosaic-component";
import "react-mosaic-component/react-mosaic-component.css";

import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";
import { createPanelId, getPanelType, getStudioPanelIds } from "./workspaceLayout";
import { activateStudioPanel, getVideoStudyPanelPair, hasStudioLayoutStructureChanged } from "./workspacePanelNavigation";
import "./workspaceStudioPanels.css";

const PANEL_META = {
  studio: { label: "工具页", icon: FileText },
  preview: { label: "视频预览", icon: PlaySquare },
  overview: { label: "AI 整理逐字稿", icon: FileText },
  "ai-summary": { label: "AI 概括", icon: ListChecks },
  mindmap: { label: "思维导图", icon: Network },
  "knowledge-cards": { label: "知识卡片", icon: BrainCircuit },
  practice: { label: "学习检验", icon: GraduationCap },
  notes: { label: "笔记", icon: StickyNote },
  "ai-chat": { label: "AI 对话", icon: MessageSquare },
  "series-overview": { label: "全局 AI 概括", icon: FileText },
  "series-mindmap": { label: "全局思维导图", icon: Network },
};

const StudioTabContext = createContext({ panelTools: {}, contextLabel: "工具页" });

function resolveStudioTabMeta(panelId, tabs, panelTools, contextLabel) {
  const type = panelTools[panelId] ?? getPanelType(panelId);
  const meta = PANEL_META[type] ?? PANEL_META.studio;
  const sameType = tabs.filter((tab) => (panelTools[tab] ?? getPanelType(tab)) === type);
  const ordinal = sameType.length > 1 ? ` ${sameType.indexOf(panelId) + 1}` : "";
  return { ...meta, label: (type === "studio" ? contextLabel : meta.label) + ordinal };
}

function useStudioTabMeta(panelId, tabs = []) {
  const { panelTools, contextLabel } = useContext(StudioTabContext);
  return resolveStudioTabMeta(panelId, tabs, panelTools, contextLabel);
}

function WorkspaceMosaicTab({ tabKey, index, isActive, path, mosaicId, onTabClick, mosaicActions, onTabClose, tabs }) {
  const { label, icon: Icon } = useStudioTabMeta(tabKey, tabs);
  function moveTabFocus(event) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.closest(".mosaic-tab-bar-tabs").querySelectorAll('[role="tab"]')];
    const current = buttons.indexOf(event.currentTarget);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
    buttons[next]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
  return <DraggableTab tabKey={tabKey} tabIndex={index} tabContainerPath={path} mosaicActions={mosaicActions} mosaicId={mosaicId}>
    {({ isDragging, connectDragSource, connectDragPreview }) => <div className={`workspace-mosaic-tab ${isActive ? "is-active" : ""} ${isDragging ? "is-dragging" : ""}`} ref={(node) => { connectDragPreview(node); }}>
      <button type="button" role="tab" aria-selected={isActive} aria-label={`切换到${label}面板`} title={label} tabIndex={isActive ? 0 : -1}
        className="mosaic-tab-button workspace-mosaic-tab-select" onClick={onTabClick} onKeyDown={moveTabFocus} ref={(node) => { connectDragSource(node); }}>
        <Icon size={14} aria-hidden="true" /><span>{label}</span>
      </button>
      {tabs.length > 1 ? <button type="button" className="workspace-mosaic-action workspace-mosaic-tab-close" data-workspace-mosaic-close aria-label={`关闭${label}标签`} title={`关闭${label}标签`} onClick={() => onTabClose?.(tabKey, index)}><X size={14} aria-hidden="true" /></button> : null}
    </div>}
  </DraggableTab>;
}

function WorkspaceMosaicTabControls({ tabs, activeTabIndex, path }) {
  const { mosaicActions } = useContext(MosaicContext);
  const controls = useRef(null);
  const { label } = useStudioTabMeta(tabs[activeTabIndex], tabs);
  useLayoutEffect(() => {
    const bar = controls.current?.closest(".mosaic-tab-bar");
    const tabList = bar?.querySelector(".mosaic-tab-bar-tabs");
    tabList?.setAttribute("role", "tablist");
    tabList?.setAttribute("aria-label", "分屏面板");
    // Mosaic owns this drag connector and its drop targets. Only localize its label.
    const drag = bar?.querySelector(".mosaic-tab-drag-button");
    drag?.setAttribute("type", "button");
    drag?.setAttribute("title", "拖动面板组");
    drag?.setAttribute("aria-label", "拖动面板组");
  });
  function splitGroup(direction) {
    const current = getNodeAtPath(mosaicActions.getRoot(), path);
    if (!current || current.type !== "tabs") return;
    mosaicActions.replaceWith(path, { type: "split", direction, splitPercentages: [50, 50], children: [current, createPanelId("studio")] });
  }
  return <div ref={controls} className="workspace-mosaic-tab-controls" role="group" aria-label={`${label}所在面板组操作`}>
    <button type="button" className="workspace-mosaic-action" aria-label="添加工具标签" title="添加工具标签" onClick={() => mosaicActions.addTab(path)}><Plus size={15} aria-hidden="true" /></button>
    <button type="button" className="workspace-mosaic-action" aria-label="在面板组右侧拆分" title="在面板组右侧拆分" onClick={() => splitGroup("row")}><PanelRight size={15} aria-hidden="true" /></button>
    <button type="button" className="workspace-mosaic-action" aria-label="在面板组下方拆分" title="在面板组下方拆分" onClick={() => splitGroup("column")}><PanelBottom size={15} aria-hidden="true" /></button>
    <button type="button" className="workspace-mosaic-action" data-workspace-mosaic-close aria-label="关闭整个面板组" title="关闭整个面板组" onClick={() => mosaicActions.remove(path)}><X size={15} aria-hidden="true" /></button>
  </div>;
}

export function WorkspaceStudioPanels({ layout, panelTools, focusedPanel, onFocus, onClose, onSplit, onAddPanel, onLayoutChange, onRequestNavigation, renderPanel, renderPanelActions, renderPanelLeadingActions, renderPanelTrailingActions, narrow = false, contextLabel = "工具页" }) {
  const [mosaicLayout, setMosaicLayout] = useState(layout);
  const currentLayout = useRef(layout);
  const pendingLayout = useRef(null);
  const ignoredRelease = useRef(null);
  const surface = useRef(null);
  const restoreCloseFocus = useRef(null);

  useEffect(() => {
    const source = restoreCloseFocus.current;
    if (!source) return;
    restoreCloseFocus.current = null;
    if (source.isConnected) return;
    const leavingDialog = document.activeElement?.closest('[role="dialog"]');
    const restore = () => {
      if (leavingDialog?.isConnected) return false;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return true;
      const target = surface.current?.querySelector('[role="tab"][aria-selected="true"], [data-workspace-pane-title], [data-workspace-add-panel]');
      target?.focus({ preventScroll: true });
      return true;
    };
    if (restore()) return;
    const observer = new MutationObserver(() => { if (restore()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [mosaicLayout]);

  useEffect(() => {
    currentLayout.current = layout;
    pendingLayout.current = null;
    setMosaicLayout(layout);
  }, [layout]);

  useEffect(() => () => { pendingLayout.current = null; }, []);

  function applyLayout(next) {
    currentLayout.current = next;
    setMosaicLayout(next);
  }

  function requestLayoutChange(next) {
    const request = { next };
    const focusSource = document.activeElement?.hasAttribute("data-workspace-mosaic-close") ? document.activeElement : null;
    pendingLayout.current = request;
    ignoredRelease.current = { next };
    applyLayout(layout);
    const apply = () => {
      if (pendingLayout.current !== request) return;
      pendingLayout.current = null;
      restoreCloseFocus.current = focusSource;
      applyLayout(next);
      onLayoutChange?.(next);
    };
    if (onRequestNavigation) onRequestNavigation(apply);
    else apply();
  }

  function changeMosaicLayout(next) {
    if (hasStudioLayoutStructureChanged(currentLayout.current, next)) requestLayoutChange(next);
    else applyLayout(next);
  }

  function releaseMosaicLayout(next) {
    if (ignoredRelease.current?.next === next) {
      ignoredRelease.current = null;
      return;
    }
    if (hasStudioLayoutStructureChanged(currentLayout.current, next)) requestLayoutChange(next);
    else {
      applyLayout(next);
      onLayoutChange?.(next);
    }
  }

  const addPanel = (
    <button type="button" data-workspace-add-panel onClick={onAddPanel} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent/90">
      <Plus size={16} aria-hidden="true" />
      添加一个面板
    </button>
  );
  const zeroState = (
    <WorkspaceStateBlock title="暂无打开的面板" description="添加一个面板以开始工作。" dashed>
      {addPanel}
    </WorkspaceStateBlock>
  );

  function renderPaneNavigation({ panelId, type, meta, leadingActions = null, showGrip }) {
    const Icon = meta.icon;
    const label = type === "studio" ? contextLabel : meta.label;
    return (
      <div className="workspace-pane-breadcrumb flex min-w-0 items-center gap-1">
        {leadingActions ? (
          <>
            <div className="workspace-pane-leading-actions shrink-0" onPointerDown={(event) => event.stopPropagation()}>
              {leadingActions}
            </div>
            <span className="workspace-pane-breadcrumb-separator shrink-0 px-0.5 text-xs text-ghost" aria-hidden="true">/</span>
          </>
        ) : null}
        <button
          type="button"
          onClick={() => onFocus(panelId)}
          data-workspace-pane-title
          className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-left text-xs font-medium text-strong transition-colors hover:bg-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
          aria-current="page"
        >
          {showGrip ? <GripVertical size={15} className="workspace-pane-drag-handle shrink-0 text-ghost" aria-hidden="true" /> : null}
          <Icon size={15} className="shrink-0 text-subtle" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </button>
      </div>
    );
  }

  if (narrow) {
    const panelIds = getStudioPanelIds(layout);
    if (!panelIds.length) {
      return <div className="workspace-studio-surface flex h-full w-full min-w-0 bg-surface p-4">{zeroState}</div>;
    }
    const activePanelId = panelIds.includes(focusedPanel) ? focusedPanel : panelIds[0];
    const studyPair = getVideoStudyPanelPair(activateStudioPanel(layout, activePanelId), panelTools);
    function renderMobilePaneHeader(panelId, type) {
      const meta = PANEL_META[type] ?? PANEL_META.studio;
      return (
        <header data-workspace-panel-header={panelId} className="workspace-pane-header flex h-12 shrink-0 items-center gap-2 border-b border-line/70 bg-surface px-2">
          <div className="flex min-w-0 flex-1 items-center">
            {renderPaneNavigation({ panelId, type, meta, leadingActions: renderPanelLeadingActions?.(panelId, type), showGrip: false })}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-1">
            {renderPanelActions?.(panelId, type)}
            {renderPanelTrailingActions?.(panelId, type)}
            {panelIds.length > 1 ? <button type="button" onClick={() => onClose(panelId)} className="workspace-mosaic-action text-faint hover:bg-danger-subtle hover:text-danger dark:hover:text-danger" title={`关闭${meta.label}`} aria-label={`关闭${meta.label}`}><X size={15} /></button> : null}
          </div>
        </header>
      );
    }
    const panelTabs = panelIds.length > (studyPair ? 2 : 1) ? (
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-line/60 bg-surface px-2 py-1">
            {panelIds.map((panelId) => {
              const type = panelTools[panelId] ?? getPanelType(panelId);
              const panelMeta = resolveStudioTabMeta(panelId, panelIds, panelTools, contextLabel);
              const PanelIcon = panelMeta.icon;
              const active = panelId === activePanelId;
              return (
                  <button key={panelId} type="button" onClick={() => onFocus(panelId)} aria-pressed={active} title={panelMeta.label}
                  className={`workspace-mobile-panel-tab inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${active ? "bg-accent/10 text-accent" : "text-subtle hover:bg-soft"}`}>
                  <PanelIcon size={15} className="shrink-0" aria-hidden="true" />
                  <span className="max-w-[9rem] truncate">{panelMeta.label}</span>
                </button>
              );
            })}
          </div>
    ) : null;
    const activeType = panelTools[activePanelId] ?? getPanelType(activePanelId);
    return (
      <div className="workspace-studio-surface @container flex h-full w-full min-w-0 flex-col bg-surface">
        {studyPair ? <>
          {panelTabs}
          <div className="workspace-mobile-study-panes">
            {[studyPair.videoPanelId, studyPair.readingPanelId].map((panelId) => {
              const type = panelTools[panelId] ?? getPanelType(panelId);
              return <div key={panelId} className="flex min-h-0 min-w-0 flex-col">
                {renderMobilePaneHeader(panelId, type)}
                <div data-workspace-pane-id={panelId} className="min-h-0 flex-1 overflow-hidden">{renderPanel(panelId, type)}</div>
              </div>;
            })}
          </div>
        </> : <>
          {renderMobilePaneHeader(activePanelId, activeType)}
          {panelTabs}
          <div data-workspace-pane-id={activePanelId} className="min-h-0 flex-1 overflow-hidden">{renderPanel(activePanelId, activeType)}</div>
        </>}
      </div>
    );
  }

  return (
    <div ref={surface} className="workspace-studio-surface flex h-full w-full min-w-0 bg-surface">
      <StudioTabContext.Provider value={{ panelTools, contextLabel }}>
      <Mosaic
        value={mosaicLayout}
        onChange={changeMosaicLayout}
        onRelease={releaseMosaicLayout}
        className="workspace-mosaic"
        resize={{ minimumPaneSizePercentage: 12 }}
        zeroStateView={zeroState}
        createNode={() => createPanelId("studio")}
        renderTabTitle={({ tabKey }) => {
          const type = panelTools[tabKey] ?? getPanelType(tabKey);
          return type === "studio" ? contextLabel : (PANEL_META[type] ?? PANEL_META.studio).label;
        }}
        renderTabButton={WorkspaceMosaicTab}
        canClose={() => "canClose"}
        renderTabToolbarControls={(properties) => <WorkspaceMosaicTabControls {...properties} />}
        renderTile={(panelId, path) => {
          const type = panelTools[panelId] ?? getPanelType(panelId);
          const meta = PANEL_META[type] ?? PANEL_META.studio;
          const Icon = meta.icon;
          const panelActions = renderPanelActions?.(panelId, type);
          const panelLeadingActions = renderPanelLeadingActions?.(panelId, type);
          const panelTrailingActions = renderPanelTrailingActions?.(panelId, type);
          const isFocused = focusedPanel === panelId;

          return (
            <MosaicWindow
              path={path}
              title={meta.label}
              className={`workspace-mosaic-window @container ${isFocused ? "workspace-mosaic-window-focused" : ""}`}
              onDragStart={() => onFocus(panelId)}
              renderPreview={() => <div className="workspace-mosaic-drag-preview" aria-hidden="true" />}
              renderToolbar={() => (
                <header data-workspace-panel-header={panelId} className="workspace-pane-header workspace-desktop-pane-header flex w-full min-w-0 items-center justify-between gap-2 border-b border-line/70 px-3">
                  <div className="workspace-pane-navigation flex min-w-0 items-center gap-1.5">
                    {renderPaneNavigation({ panelId, type, meta, leadingActions: panelLeadingActions, showGrip: true })}
                  </div>
                  <div className="workspace-pane-actions ml-auto flex min-w-0 items-center" onPointerDown={(event) => event.stopPropagation()}>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      {panelActions}
                      <div className="workspace-pane-split-actions flex items-center gap-1">
                        <button type="button" onClick={() => onSplit(panelId, "row")} className="workspace-mosaic-action" title="在右侧拆分面板" aria-label="在右侧拆分面板"><PanelRight size={15} /></button>
                        <button type="button" onClick={() => onSplit(panelId, "column")} className="workspace-mosaic-action" title="在下方拆分面板" aria-label="在下方拆分面板"><PanelBottom size={15} /></button>
                      </div>
                      <button type="button" onClick={() => onClose(panelId)} className="workspace-mosaic-action text-faint hover:bg-danger-subtle hover:text-danger dark:hover:text-danger" title={`关闭${meta.label}`} aria-label={`关闭${meta.label}`}><X size={15} /></button>
                    </div>
                    {panelTrailingActions ? <div className="ml-1.5 shrink-0">{panelTrailingActions}</div> : null}
                  </div>
                </header>
              )}
            >
              <div data-workspace-pane-id={panelId} className="h-full min-h-0 overflow-hidden">{renderPanel(panelId, type)}</div>
            </MosaicWindow>
          );
        }}
      />
      </StudioTabContext.Provider>
    </div>
  );
}
