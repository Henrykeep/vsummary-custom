import { BookOpen, Columns2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useNarrowViewport } from "../../shared/lib/useNarrowViewport";
import { getCourseDisplayTitle } from "./shared/courseDisplayTitle";
import { SERIES_LEARNING_TOOLS, VIDEO_LEARNING_TOOLS } from "./workspaceLearningTools";
import "./workspaceLearning.css";

export function WorkspaceLearningNavigation({ scope, toolId, mediaPreviewEnabled, onSelectTool, rail = false }) {
  const isSeries = scope === "series";
  const narrow = useNarrowViewport();
  const vertical = rail && !narrow;
  const navigationRef = useRef(null);
  const tabs = (isSeries ? SERIES_LEARNING_TOOLS : VIDEO_LEARNING_TOOLS).filter((tab) => mediaPreviewEnabled || tab.id !== "preview");
  const activeTab = tabs.find((tab) => tab.id === toolId) ?? tabs[0];

  useEffect(() => {
    const navigation = navigationRef.current;
    const focusedTab = navigation?.contains(document.activeElement) && document.activeElement.getAttribute("role") === "tab"
      ? document.activeElement : null;
    (focusedTab ?? navigation?.querySelector('[aria-selected="true"]'))?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [toolId, vertical]);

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

  return <div ref={navigationRef} className={`workspace-learning-tabs ${rail ? "workspace-learning-rail" : ""}`} data-learning-scope={scope} role="tablist" aria-label={isSeries ? "课程学习功能" : "本课学习功能"} aria-orientation={vertical ? "vertical" : "horizontal"} onKeyDown={moveTab}>
    {tabs.map(({ id, label, name, icon: Icon, group }, index) => {
      const showDivider = rail && index > 0 && tabs[index - 1].group !== group;
      return <span key={id} className="contents">
        {showDivider ? <span className="workspace-learning-rail-divider" aria-hidden="true" /> : null}
        <button type="button" role="tab" id={`learning-tab-${id}`} aria-label={name} aria-selected={toolId === id} aria-controls="workspace-learning-content" tabIndex={activeTab.id === id ? 0 : -1} onClick={() => onSelectTool(id)}>
          <Icon size={rail ? 17 : 15} strokeWidth={toolId === id ? 1.8 : 1.55} aria-hidden="true" /><span>{label}</span>
        </button>
      </span>;
    })}
  </div>;
}

export function WorkspaceLearningHeader({ activeSeries, selectedVideo, scope, mode, toolId, panelId, mediaPreviewEnabled, onSelectTool, onModeChange, leadingActions, actions, trailingActions, menuActions = null, progress = null, showNavigation = true }) {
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
          <div className="workspace-learning-modes" role="group" aria-label="工作区布局">
            <button type="button" aria-label="专注学习" aria-pressed={mode === "focus"} onClick={() => onModeChange("focus")} title="专注学习"><BookOpen size={14} strokeWidth={1.8} /><span>专注</span></button>
            <button type="button" aria-label="自由分屏" aria-pressed={mode === "split"} onClick={() => onModeChange("split")} title="自由分屏"><Columns2 size={14} strokeWidth={1.8} /><span>分屏</span></button>
          </div>
        </div>
      </div>
      {leadingActions ? <div className="workspace-learning-return">{leadingActions}</div> : null}
      {showNavigation ? <WorkspaceLearningNavigation scope={scope} toolId={toolId} mediaPreviewEnabled={mediaPreviewEnabled} onSelectTool={onSelectTool} /> : null}
    </header>
  );
}
