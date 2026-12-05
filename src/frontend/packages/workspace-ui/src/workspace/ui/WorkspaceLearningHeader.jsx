import { BookOpen, ChevronLeft, ChevronRight, Columns2, Equal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { usePhoneViewport } from "../../shared/lib/useNarrowViewport";
import { getCourseDisplayTitle } from "./shared/courseDisplayTitle";
import { SERIES_LEARNING_TOOLS, VIDEO_LEARNING_TOOLS } from "./workspaceLearningTools";
import "./workspaceLearning.css";

const STUDIO_CORE_VIDEO_TABS = new Set(["ai-summary", "overview", "preview"]);

export function WorkspaceLearningNavigation({ scope, toolId, mediaPreviewEnabled, onSelectTool, rail = false, readingLayout = "compact", collapsed = false, id }) {
  const isSeries = scope === "series";
  const phone = usePhoneViewport();
  const vertical = rail && !phone;
  const navigationRef = useRef(null);
  const [overflowEdge, setOverflowEdge] = useState({ start: false, end: false });
  const tabs = (isSeries ? SERIES_LEARNING_TOOLS : VIDEO_LEARNING_TOOLS).filter((tab) => mediaPreviewEnabled || tab.id !== "preview");
  const activeTab = tabs.find((tab) => tab.id === toolId) ?? tabs[0];

  useEffect(() => {
    const navigation = navigationRef.current;
    const focusedTab = navigation?.contains(document.activeElement) && document.activeElement.getAttribute("role") === "tab"
      ? document.activeElement : null;
    (focusedTab ?? navigation?.querySelector('[aria-selected="true"]'))?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [toolId, vertical]);

  useEffect(() => {
    if (!rail) return undefined;
    const navigation = navigationRef.current;
    if (!navigation) return undefined;
    const measureOverflow = () => {
      const start = vertical ? navigation.scrollTop > 2 : navigation.scrollLeft > 2;
      const end = vertical
        ? navigation.scrollTop + navigation.clientHeight < navigation.scrollHeight - 2
        : navigation.scrollLeft + navigation.clientWidth < navigation.scrollWidth - 2;
      setOverflowEdge((current) => (current.start === start && current.end === end ? current : { start, end }));
    };
    measureOverflow();
    navigation.addEventListener("scroll", measureOverflow, { passive: true });
    let observer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(measureOverflow);
      observer.observe(navigation);
    }
    window.addEventListener("resize", measureOverflow, { passive: true });
    return () => {
      navigation.removeEventListener("scroll", measureOverflow);
      observer?.disconnect();
      window.removeEventListener("resize", measureOverflow);
    };
  }, [rail, vertical, collapsed, tabs.length]);

  function moveTab(event) {
    const directionalKeys = vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    const keys = [...directionalKeys, "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('[role="tab"]')];
    const currentIndex = buttons.indexOf(document.activeElement);
    const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (currentIndex + (event.key === directionalKeys[1] ? 1 : -1) + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
    buttons[nextIndex]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  return <div id={id} ref={navigationRef} className={`workspace-learning-tabs ${rail ? "workspace-learning-rail" : ""} ${collapsed ? "is-collapsed" : ""}`} data-learning-scope={scope} data-overflow-start={rail && overflowEdge.start ? "true" : undefined} data-overflow-end={rail && overflowEdge.end ? "true" : undefined} role="tablist" aria-label={isSeries ? "课程学习功能" : "本课学习功能"} aria-orientation={vertical ? "vertical" : "horizontal"} onKeyDown={moveTab}>
    {tabs.map(({ id, label, name, icon: Icon, group }, index) => {
      const groupChanged = index > 0 && tabs[index - 1].group !== group;
      const isStudioSecondary = !rail && readingLayout === "studio" && !isSeries && !STUDIO_CORE_VIDEO_TABS.has(id);
      return <span key={id} className="contents">
        {groupChanged ? <span className={rail ? "workspace-learning-rail-divider" : "workspace-learning-tab-divider"} aria-hidden="true" /> : null}
        <button type="button" role="tab" id={`learning-tab-${id}`} aria-label={name} title={name} aria-selected={toolId === id} aria-controls="workspace-learning-content" tabIndex={activeTab.id === id ? 0 : -1} className={isStudioSecondary ? "is-studio-secondary" : undefined} onClick={() => onSelectTool(id)}>
          <Icon size={rail ? 17 : 15} strokeWidth={toolId === id ? 1.8 : 1.55} aria-hidden="true" /><span>{label}</span>
        </button>
      </span>;
    })}
  </div>;
}

export function WorkspaceLearningModes({ mode, onModeChange }) {
  return <div className="workspace-learning-modes" role="group" aria-label="工作区布局">
    <button type="button" aria-label="专注学习" aria-pressed={mode === "focus"} onClick={() => onModeChange("focus")} title="专注学习"><BookOpen size={16} strokeWidth={1.8} /><span>专注</span></button>
    <button type="button" aria-label="自由分屏" aria-pressed={mode === "split"} onClick={() => onModeChange("split")} title="自由分屏"><Columns2 size={16} strokeWidth={1.8} /><span>分屏</span></button>
  </div>;
}

const DOCK_COLLAPSED_KEY = "video-include.learning-dock-collapsed";

export function WorkspaceLearningDock({ scope, toolId, mediaPreviewEnabled, onSelectTool, mode, onModeChange, onEqualize, storage, progress }) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return storage?.getItem(DOCK_COLLAPSED_KEY) === "true"; } catch { return false; }
  });
  const navigationId = useId();
  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    try { storage?.setItem(DOCK_COLLAPSED_KEY, String(next)); } catch { /* Navigation remains available without storage. */ }
  }
  return <aside className={`workspace-learning-dock${collapsed ? " is-collapsed" : ""}`} aria-label="学习导航">
    <button type="button" className="workspace-learning-dock-toggle" aria-label={collapsed ? "展开学习导航" : "折叠学习导航"}
      title={collapsed ? "展开学习导航" : "折叠学习导航"} aria-expanded={!collapsed} aria-controls={navigationId} onClick={toggleCollapsed}>
      {collapsed ? <ChevronLeft size={17} aria-hidden="true" /> : <ChevronRight size={17} aria-hidden="true" />}
    </button>
    <WorkspaceLearningNavigation id={navigationId} scope={scope} toolId={toolId} mediaPreviewEnabled={mediaPreviewEnabled}
      onSelectTool={onSelectTool} rail collapsed={collapsed} />
    <div className="workspace-learning-dock-layout">
      {progress ? <div className="workspace-learning-dock-progress">{progress}</div> : null}
      {onEqualize ? <button type="button" className="workspace-learning-equalize" aria-label="左右等分" title="将两个面板恢复为左右等宽" onClick={onEqualize}><Equal size={17} aria-hidden="true" /><span>等分</span></button> : null}
      <WorkspaceLearningModes mode={mode} onModeChange={onModeChange} />
    </div>
  </aside>;
}

export function WorkspaceLearningHeader({ activeSeries, selectedVideo, scope, mode, toolId, panelId, mediaPreviewEnabled, onSelectTool, onModeChange, leadingActions, actions, trailingActions, menuActions = null, progress = null, layoutControl = null, readingLayout = "compact", showNavigation = true, showModes = true }) {
  const isSeries = scope === "series";
  const videos = activeSeries?.videos ?? [];
  const title = isSeries ? getCourseDisplayTitle(activeSeries).title : selectedVideo?.title;
  const processedCount = videos.filter((video) => video.processed).length;

  return (
    <header className={`workspace-learning-header ${showNavigation ? "has-navigation" : ""}`} data-workspace-panel-header={mode === "focus" ? panelId : undefined}>
      <div className="workspace-learning-heading">
        <div className="workspace-learning-title-row">
          <div className="workspace-learning-title-group">
            <h1 className="workspace-learning-title" tabIndex={-1} data-workspace-pane-title title={title}>{title || "选择内容，开始学习"}</h1>
            {isSeries ? <span className="workspace-learning-context">{videos.length} 节内容 · {processedCount} 节已整理</span> : null}
          </div>
        </div>
        <div className="workspace-learning-utilities">
          {progress ? <div className="workspace-learning-progress-slot">{progress}</div> : null}
          {mode === "focus" && (actions || trailingActions) ? <div className="workspace-learning-actions">{actions}{trailingActions}</div> : null}
          {mode === "focus" && menuActions ? <div className="workspace-learning-menu">{menuActions}</div> : null}
          {mode === "focus" && layoutControl ? <div className="workspace-learning-layout-slot">{layoutControl}</div> : null}
          {showModes ? <WorkspaceLearningModes mode={mode} onModeChange={onModeChange} /> : null}
        </div>
      </div>
      {leadingActions ? <div className="workspace-learning-return">{leadingActions}</div> : null}
      {showNavigation ? <WorkspaceLearningNavigation scope={scope} toolId={toolId} mediaPreviewEnabled={mediaPreviewEnabled} onSelectTool={onSelectTool} readingLayout={readingLayout} /> : null}
    </header>
  );
}
