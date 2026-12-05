import { createContext, useContext, useEffect, useState } from "react";
import { AlignCenter, Columns3, PanelRight } from "lucide-react";
import { READING_LAYOUT_MODES, useReadingLayoutMode } from "../../model/readingLayoutMode";
import { SERIES_LEARNING_TOOLS, VIDEO_LEARNING_TOOLS } from "../workspaceLearningTools";
import "./workspaceReadingLayout.css";

const WIDE_STUDIO_QUERY = "(min-width: 1120px)";

export function useWideStudioViewport() {
  const [wide, setWide] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
    return window.matchMedia(WIDE_STUDIO_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mql = window.matchMedia(WIDE_STUDIO_QUERY);
    const update = () => setWide(mql.matches);
    update();
    mql.addEventListener?.("change", update);
    return () => mql.removeEventListener?.("change", update);
  }, []);

  return wide;
}

const MODE_ICONS = {
  compact: PanelRight,
  immersive: AlignCenter,
  studio: Columns3,
};

export const ReadingLayoutOutlineContext = createContext({
  layout: "compact",
  storage: null,
  studioOutlineEl: null,
  hasStudioOutline: false,
  setHasStudioOutline: null,
});

export function useReadingLayoutOutlineContext() {
  return useContext(ReadingLayoutOutlineContext);
}

export function WorkspaceReadingLayoutSwitcher({ variant = "segmented", value, onChange, storage }) {
  const outlineContext = useContext(ReadingLayoutOutlineContext);
  const [storedMode, setStoredMode] = useReadingLayoutMode(storage ?? outlineContext.storage ?? null);
  const activeMode = value ?? storedMode;
  const selectMode = onChange ?? setStoredMode;

  if (variant === "cards") {
    return (
      <section aria-label="阅读布局模式" className="workspace-reading-layout-cards">
        <div className="workspace-reading-layout-cards-head">
          <h3>阅读布局</h3>
          <span>实时切换，保存在本机</span>
        </div>
        <div className="workspace-reading-layout-card-grid" role="group" aria-label="选择阅读布局">
          {READING_LAYOUT_MODES.map((item) => {
            const Icon = MODE_ICONS[item.id];
            const active = activeMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectMode(item.id)}
                className={`workspace-reading-layout-card${active ? " is-active" : ""}`}
              >
                <span className="workspace-reading-layout-card-top">
                  <Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                  <strong>{item.fullLabel}</strong>
                </span>
                <span className="workspace-reading-layout-card-desc">{item.description}</span>
              </button>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <div className="workspace-reading-layout-segmented" role="group" aria-label="阅读布局模式">
      {READING_LAYOUT_MODES.map((item) => {
        const Icon = MODE_ICONS[item.id];
        const active = activeMode === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-label={`${item.fullLabel}：${item.description}`}
            aria-pressed={active}
            title={`${item.fullLabel}：${item.description}`}
            onClick={() => selectMode(item.id)}
            className={active ? "is-active" : ""}
          >
            <Icon size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const CORE_VIDEO_TOOL_IDS = new Set(["ai-summary", "overview", "preview"]);

export function WorkspaceStudyCompanionRail({
  scope,
  toolId,
  mediaPreviewEnabled = true,
  onSelectTool,
  outlineSlotRef,
  hasOutline = false,
  showTools = true,
}) {
  const isSeries = scope === "series";
  const allTools = (isSeries ? SERIES_LEARNING_TOOLS : VIDEO_LEARNING_TOOLS).filter(
    (item) => mediaPreviewEnabled || item.id !== "preview",
  );
  const companionTools = isSeries
    ? allTools.filter((item) => item.id !== "series-overview")
    : allTools.filter((item) => !CORE_VIDEO_TOOL_IDS.has(item.id));

  return (
    <aside className="workspace-study-companion" aria-label="学习工作室伴随栏">
      {showTools ? <section className="workspace-study-companion-section" aria-label="学习工具箱">
        <div className="workspace-study-companion-head">
          <h2>学习工具箱</h2>
          <span>{companionTools.length} 项</span>
        </div>
        <div className="workspace-study-companion-list">
          {companionTools.map(({ id, label, name, icon: Icon }) => {
            const active = toolId === id;
            return (
              <button
                key={id}
                type="button"
                aria-label={name}
                aria-pressed={active}
                onClick={() => onSelectTool?.(id)}
                className={`workspace-study-companion-row${active ? " is-active" : ""}`}
              >
                <Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                <span>{name === "AI 整理逐字稿" ? label : name === "视频工具" ? "全部工具" : name}</span>
              </button>
            );
          })}
        </div>
      </section> : null}

      <section
        className={`workspace-study-companion-section workspace-study-companion-outline-section${hasOutline ? "" : " is-empty"}`}
        aria-label="当前页面目录"
      >
        <div ref={outlineSlotRef} className="workspace-study-companion-outline-slot" />
        {!hasOutline ? (
          <p className="workspace-study-companion-empty">当前工具没有章节目录；切换到「概括」后可在此快速定位小节。</p>
        ) : null}
      </section>
    </aside>
  );
}
