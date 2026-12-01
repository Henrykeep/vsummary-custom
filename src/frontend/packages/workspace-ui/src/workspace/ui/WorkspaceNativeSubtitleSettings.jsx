import { createPortal } from "react-dom";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { RotateCcw, Settings2, X } from "lucide-react";

import { WorkspaceToggleSwitch } from "./shared/WorkspaceSettingsControls";
import { getFloatingPosition } from "../../shared/lib/floatingPosition";
import { getFocusTrapLayer } from "../../shared/lib/useFocusTrap";
import { useOutsidePointerUp } from "../../shared/lib/useOutsidePointerUp";
import "./workspaceSubtitleSettings.css";

export const DEFAULT_SUBTITLE_STYLE = {
  color: "#ffffff",
  backgroundColor: "#111827",
  fontScale: 4.2,
  position: 82,
};

export function WorkspaceNativeSubtitleSettings({
  subtitlesEnabled,
  onSubtitlesEnabledChange,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange,
  style,
  onStyleChange,
  open: openProp,
  onOpenChange,
  anchorRef = null,
  hideTrigger = false,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp === undefined ? internalOpen : openProp;
  const setOpen = (next) => {
    if (openProp === undefined) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };
  const [panelPosition, setPanelPosition] = useState(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const focusedOnOpenRef = useRef(false);
  const panelId = useId();
  const returnFocusRef = anchorRef ?? triggerRef;
  const updateStyle = (next) => onStyleChange({ ...style, ...next });
  const colorControls = [
    { id: "color", label: "文字颜色", value: style.color },
    { id: "backgroundColor", label: "背景颜色", value: style.backgroundColor },
  ];

  useLayoutEffect(() => {
    if (!open) {
      setPanelPosition(null);
      return undefined;
    }

    const updatePanelPosition = () => {
      const anchor = returnFocusRef.current;
      const bounds = anchor?.getBoundingClientRect();
      const panel = panelRef.current;
      if (!bounds || !panel) return;
      const panelWidth = Math.min(320, window.innerWidth - 32);
      const body = panel.querySelector(".workspace-subtitle-settings-body");
      const panelHeight = panel.offsetHeight + Math.max(0, (body?.scrollHeight ?? 0) - (body?.clientHeight ?? 0));
      const next = { ...getFloatingPosition({ triggerBounds: bounds, menuWidth: panelWidth, menuHeight: panelHeight,
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, align: "end" }),
        width: panelWidth, zIndex: getFocusTrapLayer(anchor) };
      setPanelPosition((current) => current && Object.keys(next).every((key) => current[key] === next[key]) ? current : next);
    };
    updatePanelPosition();
    window.addEventListener("resize", updatePanelPosition);
    window.addEventListener("scroll", updatePanelPosition, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updatePanelPosition);
    if (returnFocusRef.current) observer?.observe(returnFocusRef.current);
    if (panelRef.current) observer?.observe(panelRef.current);
    return () => {
      window.removeEventListener("resize", updatePanelPosition);
      window.removeEventListener("scroll", updatePanelPosition, true);
      observer?.disconnect();
    };
  }, [open, returnFocusRef]);

  useLayoutEffect(() => {
    if (!open) {
      focusedOnOpenRef.current = false;
      return;
    }
    if (!panelPosition || focusedOnOpenRef.current) return;
    panelRef.current?.focus({ preventScroll: true });
    focusedOnOpenRef.current = true;
  }, [open, panelPosition]);

  useOutsidePointerUp(open, [returnFocusRef, panelRef], () => setOpen(false));

  function closeAndRestoreFocus() {
    setOpen(false);
    returnFocusRef.current?.focus({ preventScroll: true });
  }

  function handlePanelKeyDown(event) {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
    } else if (event.key === "Tab") {
      const controls = [...panelRef.current.querySelectorAll('button:not([disabled]),input:not([disabled])')];
      const focused = document.activeElement;
      // This is a non-modal popover: leaving either end resumes the page's Tab order.
      if (event.shiftKey && (focused === controls[0] || focused === panelRef.current)
        || !event.shiftKey && focused === controls.at(-1)) closeAndRestoreFocus();
    }
  }

  return (
    <div>
      {hideTrigger ? null : (
        <button
          ref={triggerRef}
          type="button"
          aria-label="字幕设置"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? panelId : undefined}
          title="字幕设置"
          onClick={() => setOpen(!open)}
          className="workspace-subtitle-settings-trigger"
        >
          <Settings2 size={15} aria-hidden="true" /><span>字幕</span>
        </button>
      )}
      {open ? createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="字幕设置"
          tabIndex={-1}
          onKeyDown={handlePanelKeyDown}
          className="workspace-subtitle-settings"
          style={{ ...panelPosition, visibility: panelPosition ? undefined : "hidden" }}
        >
          <header className="workspace-subtitle-settings-header">
            <h2>字幕设置</h2>
            <button type="button" onClick={closeAndRestoreFocus} aria-label="关闭字幕设置"><X size={17} aria-hidden="true" /></button>
          </header>
          <div className="workspace-subtitle-settings-body">
          <div className="workspace-subtitle-settings-row">
            <div>
              <p>显示字幕</p>
              <p className="workspace-subtitle-settings-description">在播放器中显示当前字幕</p>
            </div>
            <WorkspaceToggleSwitch
              checked={subtitlesEnabled}
              onChange={() => onSubtitlesEnabledChange(!subtitlesEnabled)}
              ariaLabel="显示或隐藏字幕"
            />
          </div>
          {onFollowOverviewPlaybackChange ? (
            <div className="workspace-subtitle-settings-row">
              <div>
                <p>原文跟随播放</p>
                <p className="workspace-subtitle-settings-description">播放时自动定位当前原文</p>
              </div>
              <WorkspaceToggleSwitch
                checked={followOverviewPlayback}
                onChange={() => onFollowOverviewPlaybackChange(!followOverviewPlayback)}
                ariaLabel="原文跟随播放"
              />
            </div>
          ) : null}
          <section className="workspace-subtitle-settings-appearance" aria-label="字幕外观">
            <h3>字幕外观</h3>
            <div className="workspace-subtitle-settings-colors">
              {colorControls.map(({ id, label, value }) => (
                <label key={id}>
                  <span>{label}</span>
                  <span className="workspace-subtitle-settings-color" style={{ backgroundColor: value }}>
                    <input
                      aria-label={`字幕${label}`}
                      type="color"
                      value={value}
                      onChange={(event) => updateStyle({ [id]: event.target.value })}
                    />
                  </span>
                </label>
              ))}
            </div>
            <label className="workspace-subtitle-settings-range">
              <span><span>字体大小</span><span>{style.fontScale}%</span></span>
              <input aria-label="字幕字体大小" type="range" min="1" max="8" step="0.1" value={style.fontScale} onChange={(event) => updateStyle({ fontScale: Number(event.target.value) })} />
            </label>
            <label className="workspace-subtitle-settings-range">
              <span><span>字幕位置</span><span>{Math.round(style.position)}%</span></span>
              <input aria-label="字幕位置" type="range" min="8" max="92" value={style.position} onChange={(event) => updateStyle({ position: Number(event.target.value) })} />
            </label>
          </section>
          </div>
          <footer className="workspace-subtitle-settings-footer">
            <button type="button" onClick={() => onStyleChange(DEFAULT_SUBTITLE_STYLE)} aria-label="恢复默认字幕样式"><RotateCcw size={14} aria-hidden="true" />恢复默认样式</button>
          </footer>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
