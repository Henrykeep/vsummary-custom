import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Bookmark, Check, Copy, MessageCircle, RefreshCw, X } from "lucide-react";
import { isFocusTrapInteractionAllowed, useFocusTrapInteraction } from "../../../shared/lib/useFocusTrap";
import "../workspaceReadingMarks.css";

export function WorkspaceReadingSelectionToolbar({ selectionState, canPrepareQuestion = true, onOpenReadingMarks }) {
  const toolbarRef = useRef(null);
  const sourceRef = useRef(null);
  const { selection, selectionActive = true, loading, saving, error, saveConflict } = selectionState;
  if (selection?.sourceElement) sourceRef.current = selection.sourceElement;
  const { allowed: trapAllowed, layer } = useFocusTrapInteraction(sourceRef.current ?? toolbarRef.current);
  const interactionRef = useRef(selectionActive);
  interactionRef.current = selectionActive;
  const allowed = selectionActive && trapAllowed;
  const canInteract = () => interactionRef.current && isFocusTrapInteractionAllowed(sourceRef.current ?? toolbarRef.current);
  const guardInteraction = event => {
    if (!canInteract()) { event.preventDefault(); event.stopPropagation(); }
  };
  const suspendedTabIndex = allowed ? undefined : -1;
  const layerStyle = { zIndex: layer, opacity: allowed ? undefined : 0, pointerEvents: allowed ? undefined : "none" };
  useEffect(() => {
    if (!selection) return undefined;
    const focus = (event) => {
      if (event.altKey && event.key === "Enter" && !event.defaultPrevented && canInteract()) {
        event.preventDefault();
        (toolbarRef.current?.querySelector('[role="toolbar"] button:not([disabled])')
          ?? toolbarRef.current?.querySelector("button:not([disabled])"))?.focus();
      }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, [selection]);
  if (!selection) {
    if (!selectionState.notice || !["excerpt", "bookmark"].includes(selectionState.noticeKind)) return null;
    return createPortal(<section ref={toolbarRef} data-reading-ui className="workspace-selection-toolbar workspace-selection-saved" aria-label="保存成功"
      aria-hidden={allowed ? undefined : true} style={layerStyle} onClickCapture={guardInteraction}>
      <Check size={17} aria-hidden="true" /><p role="status">{selectionState.noticeKind === "excerpt" ? "摘录已保存" : "书签已保存"}</p>
      {onOpenReadingMarks ? <button type="button" tabIndex={suspendedTabIndex} onClick={() => { selectionState.dismissNotice(); onOpenReadingMarks(); }}>查看已保存</button> : null}
      <button type="button" tabIndex={suspendedTabIndex} aria-label="关闭保存提示，继续阅读" onClick={selectionState.dismissNotice}><X size={15} aria-hidden="true" /></button>
    </section>, document.body);
  }
  const ready = Boolean(selection.scope && !loading && !saving);
  return createPortal(<section ref={toolbarRef} data-reading-ui className="workspace-selection-toolbar" aria-label="选中文字操作"
    aria-hidden={allowed ? undefined : true} style={layerStyle} onClickCapture={guardInteraction}
    onPointerDown={(event) => { if (canInteract() && event.pointerType !== "touch") event.preventDefault(); }}>
    <div className="workspace-selection-quote-row"><p className="workspace-selection-quote">{selection.quote}</p>
      <button type="button" tabIndex={suspendedTabIndex} aria-label="关闭选段操作" disabled={Boolean(saving)} onClick={() => selectionState.clear()}><X size={15} aria-hidden="true" /></button></div>
    <div role="toolbar" aria-label="选段动作" className="workspace-selection-actions">
      <button type="button" tabIndex={suspendedTabIndex} disabled={!ready || saveConflict} onClick={() => void selectionState.saveExcerpt()}><Copy size={13} aria-hidden="true" />{saving === "excerpt" ? "正在保存" : "保存摘录"}</button>
      <button type="button" tabIndex={suspendedTabIndex} disabled={!ready || saveConflict} onClick={() => void selectionState.saveBookmark()}><Bookmark size={13} aria-hidden="true" />{saving === "bookmark" ? "正在保存" : "存为书签"}</button>
      {canPrepareQuestion ? <button type="button" tabIndex={suspendedTabIndex} disabled={!ready} onClick={() => void selectionState.prepareQuestion()}><MessageCircle size={13} aria-hidden="true" />放进问题草稿</button> : null}
    </div>
    <p role="status" className="workspace-selection-hint">{loading ? "正在确认这段文字的出处…" : saving === "question" ? "正在准备草稿，不会自动发送…"
      : saving ? `正在保存${saving === "excerpt" ? "摘录" : "书签"}和出处…` : "摘录留下文字，书签记住位置。Alt + Enter 进入操作。"}</p>
    {canPrepareQuestion && !loading && !saving ? <p className="workspace-selection-hint">提问只放入草稿，不会自动发送。</p> : null}
    {error ? <div className="workspace-selection-error"><p role="alert">{error}</p>
      {saveConflict && onOpenReadingMarks ? <button type="button" tabIndex={suspendedTabIndex} disabled={!ready} onClick={() => void selectionState.viewSaved(onOpenReadingMarks)}><BookOpen size={12} aria-hidden="true" />查看已保存记录</button> : null}
      {!selection.scope ? <button type="button" tabIndex={suspendedTabIndex} disabled={loading || Boolean(saving)} onClick={() => void selectionState.retrySource()}><RefreshCw size={12} aria-hidden="true" />重新核对来源</button> : null}</div> : null}
  </section>, document.body);
}
