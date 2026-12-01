import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isFocusTrapInteractionAllowed } from "../../shared/lib/useFocusTrap";
import { createReadingMarksApi } from "./readingMarksApi";
import { captureReadingSelection, clearOwnedReadingSelection, readingSelectionRequest, selectionIdentity } from "./readingSelection";

export function useReadingSelection({ api: workspaceApi, containerRef, seriesId, videoId, enabled = true, sourceIdentity, onPrepareQuestion }) {
  const api = useMemo(() => createReadingMarksApi(workspaceApi), [workspaceApi]);
  const [selection, setSelection] = useState(null);
  const [selectionActive, setSelectionActive] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState("");
  const [saveConflict, setSaveConflict] = useState(null);
  const [notice, setNotice] = useState("");
  const [noticeKind, setNoticeKind] = useState(null);
  const latest = useRef(null);
  latest.current = { seriesId, videoId, enabled, sourceIdentity, onPrepareQuestion };
  const revision = useRef(0);
  const candidateRef = useRef(null);
  const requests = useRef(new Map());
  const pendingAction = useRef(null);
  const saveConflictRef = useRef(null);
  const selectionActiveRef = useRef(true);

  const activateSelection = useCallback(active => {
    if (selectionActiveRef.current === active) return;
    selectionActiveRef.current = active;
    setSelectionActive(active);
  }, []);

  const clear = useCallback((removeRange = true) => {
    revision.current += 1;
    candidateRef.current = null;
    pendingAction.current = null;
    requests.current.clear();
    saveConflictRef.current = null;
    setSaveConflict(null);
    activateSelection(true);
    if (removeRange) clearOwnedReadingSelection(containerRef.current);
    setSelection(null);
    setLoading(false);
    setSaving(null);
    setError("");
  }, [containerRef, activateSelection]);

  const resolve = useCallback(async (candidate) => {
    const token = ++revision.current;
    candidateRef.current = candidate;
    saveConflictRef.current = null;
    setSaveConflict(null);
    activateSelection(true);
    setSelection(candidate);
    setLoading(true);
    setError("");
    setNotice("");
    setNoticeKind(null);
    try {
      const result = await api.source(candidate.seriesId, candidate.videoId, candidate.sourceKind, candidate.noteId,
        candidate.sourceKind === "transcript" ? { startSeconds: candidate.startSeconds, endSeconds: candidate.endSeconds } : {});
      if (token !== revision.current || !latest.current.enabled || candidate.seriesId !== latest.current.seriesId || candidate.videoId !== latest.current.videoId) return false;
      const source = result.source;
      const serverDisplayedVersion = candidate.sourceKind === "transcript" ? source.selected_content_version : source.content_version;
      if (source.series_id !== candidate.seriesId || source.video_id !== candidate.videoId || source.source_kind !== candidate.sourceKind
        || (source.note_id ?? null) !== candidate.noteId) throw new Error("正文来源与当前课节不一致，请重新选择。");
      if (!candidate.displayedContentVersion || candidate.sourceElement.dataset.readingContentVersion !== candidate.displayedContentVersion)
        throw new Error("正文版本校验尚未完成，请稍后重新选择或重新读取来源；选中文字仍保留。");
      if (serverDisplayedVersion !== candidate.displayedContentVersion) throw new Error("当前显示的正文已不是服务器最新版本，请重新读取课程后再选择；不会把旧选段标为新来源。");
      const confirmed = { ...candidate, scope: result.scope, sourceVersion: source.source_version, contentVersion: source.content_version };
      candidateRef.current = confirmed;
      setSelection(confirmed);
      return true;
    } catch (failure) {
      if (token === revision.current) setError(failure instanceof Error ? failure.message : "无法核对正文来源，请重试。");
      return false;
    } finally {
      if (token === revision.current) setLoading(false);
    }
  }, [api, activateSelection]);

  useEffect(() => {
    clear();
    setNotice("");
    setNoticeKind(null);
    const container = containerRef.current;
    if (!enabled || !container || !seriesId || !videoId) return undefined;
    let debounce = null;
    let selectingPointer = null;
    let pointerSource = null;
    let cancelledSelection = null;
    const inspectSelection = (ownershipOnly = false) => {
        if (selectingPointer !== null || (!ownershipOnly && pendingAction.current !== null)
          || (ownershipOnly && !saveConflictRef.current && pendingAction.current === null)) return;
        try {
          const browserSelection = window.getSelection?.();
          const range = browserSelection?.rangeCount === 1 ? browserSelection.getRangeAt(0) : null;
          if (cancelledSelection && range && range.startContainer === cancelledSelection.startContainer
            && range.startOffset === cancelledSelection.startOffset && range.endContainer === cancelledSelection.endContainer
            && range.endOffset === cancelledSelection.endOffset) return;
          cancelledSelection = null;
          const candidate = captureReadingSelection(browserSelection, container, { seriesId, videoId });
          if (!candidate) {
            if (saveConflictRef.current || ownershipOnly && pendingAction.current !== null) {
              const start = range?.startContainer.nodeType === 1 ? range.startContainer : range?.startContainer.parentElement;
              const end = range?.endContainer.nodeType === 1 ? range.endContainer : range?.endContainer.parentElement;
              const source = start?.closest("[data-reading-source-kind]");
              if (source && source === end?.closest("[data-reading-source-kind]") && isFocusTrapInteractionAllowed(source)) {
                let foreignSelection = null;
                if (!container.contains(source) && source.parentElement) {
                  try { foreignSelection = captureReadingSelection(browserSelection, source.parentElement, { seriesId, videoId }); }
                  catch { foreignSelection = null; }
                }
                if (foreignSelection) activateSelection(false);
                else if (range.collapsed && start?.closest("[data-reading-text]") && end?.closest("[data-reading-text]")
                  && !start.closest("button,a,input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-reading-ui]")) {
                  if (!container.contains(source)) activateSelection(false);
                  else if (pointerSource === source) activateSelection(true);
                }
              }
            } else if (candidateRef.current && isFocusTrapInteractionAllowed(candidateRef.current.sourceElement)) clear(false);
            pointerSource = null;
            return;
          }
          if (!isFocusTrapInteractionAllowed(candidate.sourceElement)) return;
          pointerSource = null;
          activateSelection(true);
          if (ownershipOnly) return;
          if (selectionIdentity(candidate) !== selectionIdentity(candidateRef.current)) {
            requests.current.clear();
            void resolve(candidate);
          }
        } catch (failure) {
          if (ownershipOnly) return;
          clear(false);
          setError(failure.message);
        }
    };
    const inspect = (event) => {
      if (event?.type === "keyup") cancelledSelection = null;
      clearTimeout(debounce);
      if (candidateRef.current && !isFocusTrapInteractionAllowed(candidateRef.current.sourceElement)) return;
      if (selectingPointer !== null) return;
      debounce = setTimeout(inspectSelection, 100);
    };
    const beginPointerSelection = (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (!["mouse", "pen", "touch"].includes(event.pointerType) || event.button !== 0 || event.isPrimary === false || event.defaultPrevented
        || selectingPointer !== null || pendingAction.current !== null || !target
        || !isFocusTrapInteractionAllowed(target)
        || target.closest("button,a,input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-reading-ui]")) return;
      cancelledSelection = null;
      pointerSource = target.closest("[data-reading-text]") ? target.closest("[data-reading-source-kind]") : null;
      if (event.pointerType === "touch") return;
      clearTimeout(debounce);
      selectingPointer = event.pointerId;
    };
    const finishPointerSelection = (event) => {
      if (selectingPointer === null || event.pointerId !== selectingPointer) return;
      selectingPointer = null;
      cancelledSelection = null;
      inspect();
    };
    const cancelPointerSelection = (event) => {
      if (selectingPointer === null || event.pointerId !== selectingPointer) return;
      selectingPointer = null;
      pointerSource = null;
      clearTimeout(debounce);
      const browserSelection = window.getSelection?.();
      const range = browserSelection?.rangeCount === 1 && !browserSelection.isCollapsed ? browserSelection.getRangeAt(0) : null;
      cancelledSelection = range ? { startContainer: range.startContainer, startOffset: range.startOffset,
        endContainer: range.endContainer, endOffset: range.endOffset } : null;
    };
    const escape = (event) => {
      if (event.key === "Escape" && !event.defaultPrevented && candidateRef.current && selectionActiveRef.current
        && isFocusTrapInteractionAllowed(candidateRef.current.sourceElement)) clear();
    };
    const selectionChanged = event => {
      inspect(event);
      inspectSelection(true);
    };
    document.addEventListener("selectionchange", selectionChanged);
    container.addEventListener("pointerdown", beginPointerSelection);
    container.addEventListener("pointerup", inspect);
    document.addEventListener("pointerup", finishPointerSelection);
    document.addEventListener("pointercancel", cancelPointerSelection);
    container.addEventListener("keyup", inspect);
    document.addEventListener("keydown", escape);
    return () => {
      clearTimeout(debounce);
      selectingPointer = null;
      pointerSource = null;
      cancelledSelection = null;
      revision.current += 1;
      candidateRef.current = null;
      pendingAction.current = null;
      requests.current.clear();
      saveConflictRef.current = null;
      clearOwnedReadingSelection(container);
      document.removeEventListener("selectionchange", selectionChanged);
      container.removeEventListener("pointerdown", beginPointerSelection);
      container.removeEventListener("pointerup", inspect);
      document.removeEventListener("pointerup", finishPointerSelection);
      document.removeEventListener("pointercancel", cancelPointerSelection);
      container.removeEventListener("keyup", inspect);
      document.removeEventListener("keydown", escape);
    };
  }, [clear, containerRef, enabled, seriesId, videoId, sourceIdentity, resolve, activateSelection]);

  const actOnSelection = async (kind) => {
    const candidate = candidateRef.current;
    if (!candidate?.scope || !selectionActiveRef.current || (kind !== "question" && saveConflictRef.current) || pendingAction.current !== null || loading || !latest.current.enabled || candidate.seriesId !== latest.current.seriesId
      || candidate.videoId !== latest.current.videoId || !containerRef.current?.contains(candidate.sourceElement)
      || !isFocusTrapInteractionAllowed(candidate.sourceElement)
      || candidate.sourceElement.dataset.readingContentVersion !== candidate.displayedContentVersion) return false;
    const token = revision.current;
    pendingAction.current = token;
    setSaving(kind);
    if (!saveConflictRef.current) setError("");
    try {
      if (kind === "question") {
        const { sourceElement, range, ...publicSelection } = candidate;
        const accepted = await latest.current.onPrepareQuestion?.(publicSelection);
        if (accepted === false || !latest.current.onPrepareQuestion) return false;
      } else {
        let request = requests.current.get(kind);
        if (!request) {
          if (!globalThis.crypto?.randomUUID) throw new Error("浏览器无法建立安全保存标识，请使用本机安全地址打开课程。");
          request = readingSelectionRequest(candidate, kind, globalThis.crypto.randomUUID());
          requests.current.set(kind, request);
        }
        const response = await api.create(candidate.seriesId, candidate.videoId, request);
        if (response.scope.workspace_id !== candidate.scope.workspace_id || response.scope.actor_id !== candidate.scope.actor_id
          || response.mark.series_id !== candidate.seriesId || response.mark.video_id !== candidate.videoId) throw new Error("保存结果所属账号或课节已变化，请重新读取摘录列表。");
      }
      if (token !== revision.current) return false;
      clear();
      setNoticeKind(kind);
      setNotice(kind === "question" ? "已放进问题草稿，尚未发送；你确认发送后才会调用 AI。" : kind === "excerpt" ? "摘录已保存，可从摘录与书签中回看。" : "书签已保存，可从摘录与书签中返回此处。");
      return true;
    } catch (failure) {
      if (token === revision.current) {
        if (kind !== "question" && failure?.code === "reading_mark_conflict") {
          const conflict = { selection: candidate, request: requests.current.get(kind), revision: token,
            sourceIdentity: latest.current.sourceIdentity };
          saveConflictRef.current = conflict;
          setSaveConflict(conflict);
          setError("这次保存存在冲突，尚未确认保存结果。请先查看「摘录与书签」，核对是否已有这段内容；选段仍保留，不会重复提交。核对后若需要另存，请关闭此选段并重新选择。");
          return false;
        }
        if (["reading_source_changed", "reading_scope_changed"].includes(failure?.code)) {
          const unconfirmed = { ...candidate, scope: null };
          candidateRef.current = unconfirmed;
          requests.current.clear();
          setSelection(unconfirmed);
        }
        setError(failure instanceof Error ? `${failure.message}；选段仍保留，可重试。` : "保存未获确认，选段仍保留，可重试。");
      }
      return false;
    } finally {
      if (pendingAction.current === token) pendingAction.current = null;
      if (token === revision.current) setSaving(null);
    }
  };

  const viewSaved = async (onOpen) => {
    const conflict = saveConflictRef.current;
    const candidate = conflict?.selection;
    if (!conflict || conflict !== saveConflict || candidate !== candidateRef.current || conflict.revision !== revision.current
      || conflict.sourceIdentity !== latest.current.sourceIdentity || !latest.current.enabled || loading || pendingAction.current !== null
      || candidate.seriesId !== latest.current.seriesId || candidate.videoId !== latest.current.videoId
      || !containerRef.current?.contains(candidate.sourceElement)
      || !isFocusTrapInteractionAllowed(candidate.sourceElement)
      || candidate.sourceElement.dataset.readingContentVersion !== candidate.displayedContentVersion || typeof onOpen !== "function") return false;
    try {
      if (!selectionActiveRef.current && candidate.range?.toString() === candidate.quote) {
        const browserSelection = window.getSelection?.();
        if (browserSelection) {
          browserSelection.removeAllRanges();
          browserSelection.addRange(candidate.range.cloneRange());
          document.dispatchEvent(new Event("selectionchange"));
        }
      }
      return (await onOpen()) !== false;
    } catch {
      if (conflict === saveConflictRef.current && conflict.revision === revision.current)
        setError("暂时无法打开摘录与书签，选段仍保留，保存请求没有改变。请稍后再查看已保存记录并核对，不会自动重复保存。");
      return false;
    }
  };

  return { selection, selectionActive, loading, saving, error, saveConflict: Boolean(saveConflict), viewSaved, notice, noticeKind, dismissNotice: () => { setNotice(""); setNoticeKind(null); }, clear, retrySource: () => {
    const candidate = candidateRef.current;
    if (!candidate || saveConflictRef.current || !isFocusTrapInteractionAllowed(candidate.sourceElement)) return false;
    return resolve({ ...candidate, displayedContentVersion: candidate.sourceElement.dataset.readingContentVersion || null });
  }, prepareQuestion: () => actOnSelection("question"), saveExcerpt: () => actOnSelection("excerpt"), saveBookmark: () => actOnSelection("bookmark") };
}
