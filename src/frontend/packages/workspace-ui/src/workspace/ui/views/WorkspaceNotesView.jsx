import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, FileX, LoaderCircle, PencilLine, Trash2, Plus, Search, X } from "lucide-react";

import { buildNotePreview } from "../../model/notePreview";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceBackButton } from "../shared/WorkspaceBackButton";
import { WorkspaceConfirmDialog } from "../shared/WorkspaceConfirmDialog";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { useWorkspaceNavigationGuard } from "../shared/useWorkspaceNavigationGuard";
import { buildMarkdownOutline } from "../../model/markdownOutline";
import { useReadingTarget } from "../../model/useReadingTarget";
import { useReadingSourceVersion } from "../shared/WorkspaceReadingSource";
import { findContentScrollContainer } from "../shared/WorkspaceContentOutline";
import "./workspaceNotes.css";

// 笔记时间戳由后端以 UTC 存储（形如 2026-09-17T11:30:16.056886Z），
// 这里统一转换为浏览器本地时区后再展示，避免直接截断字符串导致显示成 UTC 时间。
function formatNoteTimestamp(value) {
  if (!value) {
    return "";
  }
  const normalized = String(value).replace(/(\.\d{3})\d+/, "$1");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return String(value).replace("T", " ").replace("Z", "").substring(0, 16);
  }
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function readingRequestId(request) {
  return request?.noteId ? request.revision ?? `${request.noteId}:${request.matchedText ?? ""}` : null;
}

function noteSearchPattern(terms, global = false) {
  if (!terms.length) return null;
  return new RegExp(terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length).join("|"), global ? "giu" : "iu");
}

function NoteSearchText({ text, terms }) {
  const pattern = noteSearchPattern(terms, true);
  if (!pattern) return text;
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(offset, match.index));
    parts.push(<mark key={match.index} className="workspace-note-search-match">{match[0]}</mark>);
    offset = match.index + match[0].length;
  }
  parts.push(text.slice(offset));
  return parts;
}

function noteSearchSnippet(preview, terms) {
  const firstMatch = noteSearchPattern(terms)?.exec(preview);
  if (!firstMatch) return preview;
  const start = Math.max(0, firstMatch.index - 28);
  const end = Math.min(preview.length, Math.max(start + 150, firstMatch.index + firstMatch[0].length + 28));
  return `${start ? "…" : ""}${preview.slice(start, end)}${end < preview.length ? "…" : ""}`;
}

function NoteListItem({ note, preview, terms, onOpen }) {
  const pending = note.pending === true;
  return (
    <article className="workspace-note-row border-b border-line-soft">
      <button
        type="button"
        disabled={pending}
        data-note-open={note.id}
        onClick={() => onOpen(note)}
        className="block w-full rounded-md px-2 py-5 text-left transition-colors hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/45 disabled:cursor-default"
      >
        <span className="flex items-center justify-between gap-4">
          <span className="line-clamp-2 text-base font-semibold text-strong [overflow-wrap:anywhere]"><NoteSearchText text={note.title} terms={terms} /></span>
          {pending ? null : <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-faint" />}
        </span>
        <span className="workspace-note-preview mt-1.5 line-clamp-2 text-sm leading-relaxed text-subtle [overflow-wrap:anywhere]">
          <NoteSearchText text={noteSearchSnippet(preview, terms)} terms={terms} />
        </span>
        <span className="mt-2.5 flex flex-wrap items-center gap-x-3 text-xs text-subtle">
          <span>{note.source === "agent" ? "AI 笔记" : "手动笔记"}</span>
          {pending ? (
            <>
              <LoaderCircle size={12} className="mr-1.5 animate-spin" />
              正在生成
            </>
          ) : (
            <>
              <time dateTime={note.createdAt}>{formatNoteTimestamp(note.createdAt)}</time>
            </>
          )}
        </span>
      </button>
    </article>
  );
}

export function WorkspaceNotesView({
  notes,
  readingTarget = null,
  onOpenSearchSourcePreview = null,
  onSelectedNoteChange = null,
  onDismissMissingNote = null,
  notesLoading,
  savingNote,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onReadingModeChange,
  noteImageContext = null,
  onSeek,
}) {
  const [viewState, setViewState] = useState("list"); // "list" | "create" | "detail"
  const [selectedNoteId, setSelectedNoteId] = useState(null);
  const searchScope = JSON.stringify([noteImageContext?.seriesId ?? notes?.seriesId ?? null, noteImageContext?.videoId ?? notes?.videoId ?? null]);
  const [searchState, setSearchState] = useState({ scope: searchScope, value: "" });
  const searchText = searchState.scope === searchScope ? searchState.value : "";
  const searchTerms = useMemo(() => [...new Set(searchText.trim().split(/\s+/u).filter(Boolean))], [searchText]);
  const noteEntries = useMemo(() => (notes?.notes ?? []).map((note) => ({ note, preview: buildNotePreview(note.content) })), [notes?.notes]);
  const visibleEntries = useMemo(() => {
    const patterns = searchTerms.map((term) => noteSearchPattern([term]));
    return noteEntries.filter(({ note, preview }) => patterns.every((pattern) => pattern.test(`${note.title}\n${preview}`)));
  }, [noteEntries, searchTerms]);
  const searchInputRef = useRef(null);
  const [listNotice, setListNotice] = useState("");

  // 新建笔记状态
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");

  // 编辑笔记状态 (在详情页内编辑)
  const [isEditing, setIsEditing] = useState(false);
  const [editingTitle, setEditingTitle] = useState("");
  const [editingContent, setEditingContent] = useState("");
  const [editingBase, setEditingBase] = useState(null);
  const [noteConflict, setNoteConflict] = useState(null);
  const [confirmingMerge, setConfirmingMerge] = useState(false);
  const [pendingDeleteNoteId, setPendingDeleteNoteId] = useState(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [pendingNavigation, setPendingNavigation] = useState(null);
  const savePending = useRef(false);
  const mounted = useRef(true);
  const surfaceRef = useRef(null);
  const detailRef = useRef(null);
  const detailTitleRef = useRef(null);
  const titleFieldRef = useRef(null);
  const newNoteButtonRef = useRef(null);
  const listPosition = useRef({ noteId: null, index: 0, scrollTop: 0 });
  const pendingViewFocus = useRef(null);
  const handledReadingRequest = useRef(null);
  const handledClearRevision = useRef(null);
  const [activeReadingTarget, setActiveReadingTarget] = useState(null);
  const [readingNotice, setReadingNotice] = useState("");
  const [missingNoteId, setMissingNoteId] = useState(null);

  const selectedNote = notes?.notes?.find((n) => n.id === selectedNoteId);
  useEffect(() => {
    onReadingModeChange?.(viewState === "detail" && !isEditing && Boolean(selectedNote));
    return () => onReadingModeChange?.(false);
  }, [viewState, isEditing, selectedNote?.id, onReadingModeChange]);
  const busySaving = Boolean(savingNote || savingDraft);
  const dirty = viewState === "create" ? Boolean(draftTitle || draftContent)
    : isEditing && (Boolean(noteConflict) || editingTitle !== (editingBase?.title ?? "") || editingContent !== (editingBase?.content ?? ""));
  const navigationGuardProps = useWorkspaceNavigationGuard(dirty, { pending: busySaving });
  const noteOutline = useMemo(() => buildMarkdownOutline(selectedNote?.content, "note-outline"), [selectedNote?.content]);
  const sourceVersion = useReadingSourceVersion("manual_note", selectedNote);
  const elementForReading = useCallback((id) => [...(detailRef.current?.querySelectorAll("[id]") ?? [])].find((element) => element.id === id), []);
  const acceptedReadingTarget = activeReadingTarget && readingTarget?.noteId === activeReadingTarget.noteId
    && readingRequestId(readingTarget) === readingRequestId(activeReadingTarget) ? activeReadingTarget : null;
  const targetNotice = useReadingTarget({ containerRef: detailRef, request: acceptedReadingTarget, content: selectedNote?.content,
    contentVersion: sourceVersion, items: noteOutline.items, getElement: elementForReading,
    active: viewState === "detail" && !isEditing && selectedNote?.id === acceptedReadingTarget?.noteId });

  useEffect(() => {
    if (activeReadingTarget && !acceptedReadingTarget) setActiveReadingTarget(null);
  }, [activeReadingTarget, acceptedReadingTarget]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Only explicit note navigation moves the view. Citation requests retain the
  // exact source position selected by useReadingTarget.
  useLayoutEffect(() => {
    const intent = pendingViewFocus.current;
    if (!intent || (viewState === "list" && notesLoading)) return;
    pendingViewFocus.current = null;
    const activeAtCommit = document.activeElement;
    if (intent.preserveExternalFocus && activeAtCommit && activeAtCommit !== document.body
      && activeAtCommit.isConnected && activeAtCommit !== intent.source && !surfaceRef.current?.contains(activeAtCommit)) return;
    const leavingDialog = activeAtCommit?.closest('[role="dialog"]');
    function restoreView() {
      if (leavingDialog?.isConnected) return false;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected && active !== activeAtCommit && active !== intent.source) return true;
      const surface = surfaceRef.current;
      if (!surface) return true;
      const scroller = findContentScrollContainer(surface) ?? document.scrollingElement;
      let target;
      if (intent.view === "list") {
        const position = listPosition.current;
        const rows = [...surface.querySelectorAll("[data-note-open]:not(:disabled)")]
          .filter((row) => row.dataset.noteOpen !== intent.deletedId);
        target = position.noteId
          ? rows.find((row) => row.dataset.noteOpen === position.noteId) ?? rows[Math.min(position.index, rows.length - 1)]
          : newNoteButtonRef.current;
        target ??= searchTerms.length ? searchInputRef.current : newNoteButtonRef.current;
        if (scroller) scroller.scrollTop = position.scrollTop;
      } else {
        target = intent.view === "editor" ? titleFieldRef.current : detailTitleRef.current;
        if (scroller) scroller.scrollTop = 0;
      }
      target?.focus({ preventScroll: true });
      return true;
    }
    if (restoreView()) return;
    // A confirmed dirty-navigation dialog may still be animating out. Wait for
    // its removal, without taking focus back from a later user action.
    const observer = new MutationObserver(() => { if (restoreView()) observer.disconnect(); });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [viewState, isEditing, selectedNoteId, notesLoading, activeReadingTarget]);

  useEffect(() => {
    if (!readingTarget || busySaving) return;
    if (readingTarget.seriesId && noteImageContext?.seriesId && readingTarget.seriesId !== noteImageContext.seriesId) return;
    if (readingTarget.videoId && noteImageContext?.videoId && readingTarget.videoId !== noteImageContext.videoId) return;
    if (readingTarget.clearNote === true) {
      const clearId = readingTarget.revision ?? "clear";
      if (handledClearRevision.current === clearId) return;
      handledClearRevision.current = clearId;
      handledReadingRequest.current = null;
      setMissingNoteId(null);
      setReadingNotice("");
      if (viewState !== "list" || selectedNoteId !== null) {
        returnToList({ preserveExternalFocus: true, notify: false });
        setSelectedNoteId(null);
      }
      return;
    }
    if (!readingTarget.noteId || notesLoading) return;
    const requestId = readingRequestId(readingTarget);
    if (handledReadingRequest.current === requestId) return;
    const note = notes?.notes?.find((entry) => entry.id === readingTarget.noteId && !entry.pending);
    if (!note) {
      setReadingNotice("来源笔记已删除或不属于当前课节，请重新读取后再定位。");
      setMissingNoteId(readingTarget.noteId);
      if (viewState === "detail" && !dirty) {
        setViewState("list");
        setSelectedNoteId(null);
        setActiveReadingTarget(null);
      }
      return;
    }
    handledReadingRequest.current = requestId;
    setReadingNotice("");
    setMissingNoteId(null);
    const hasTextLocator = Boolean(readingTarget.matchedText || readingTarget.headingText || readingTarget.headingIndex != null);
    const applyOpen = () => {
      openDetail(note, { sourceTarget: hasTextLocator ? readingTarget : null, notify: !readingTarget.fromLocation });
      setDraftTitle("");
      setDraftContent("");
      setSaveError("");
    };
    if (readingTarget.fromLocation === true) applyOpen();
    else requestNavigation(applyOpen);
  }, [readingTarget, notes, notesLoading, busySaving, dirty, noteImageContext?.seriesId, noteImageContext?.videoId, viewState, selectedNoteId]);

  function requestNavigation(action) {
    if (busySaving || savePending.current) return;
    if (dirty) setPendingNavigation({ action });
    else action();
  }

  function confirmNavigation() {
    if (busySaving || savePending.current || !pendingNavigation) return;
    const action = pendingNavigation.action;
    setPendingNavigation(null);
    action();
  }

  function queueViewFocus(view, extra = {}) {
    pendingViewFocus.current = { view, source: document.activeElement, ...extra };
  }

  function rememberListPosition(noteId = null) {
    const scroller = findContentScrollContainer(surfaceRef.current) ?? document.scrollingElement;
    listPosition.current = { noteId, index: Math.max(0, visibleEntries.filter(({ note }) => !note.pending).findIndex(({ note }) => note.id === noteId)), scrollTop: scroller?.scrollTop ?? 0 };
  }

  function changeSearch(value) {
    setSearchState({ scope: searchScope, value });
    setListNotice("");
    const scroller = findContentScrollContainer(surfaceRef.current) ?? document.scrollingElement;
    if (scroller) scroller.scrollTop = 0;
  }

  function clearSearch() {
    changeSearch("");
    searchInputRef.current?.focus({ preventScroll: true });
  }

  function returnToList(options = {}) {
    queueViewFocus("list", options);
    setActiveReadingTarget(null);
    setMissingNoteId(null);
    setReadingNotice("");
    setViewState("list");
    setIsEditing(false);
    setDraftTitle("");
    setDraftContent("");
    setEditingTitle("");
    setEditingContent("");
    setEditingBase(null);
    setNoteConflict(null);
    setConfirmingMerge(false);
    setSaveError("");
    if (options.notify !== false) onSelectedNoteChange?.(null);
  }

  const navigationDialog = <WorkspaceConfirmDialog open={Boolean(pendingNavigation)}
    title="放弃未保存的笔记修改？" description="尚未保存的内容会丢失，已有笔记不会改变。可以返回继续编辑并保存。"
    confirmLabel="放弃修改" cancelLabel="继续编辑" destructive pending={busySaving}
    onConfirm={confirmNavigation} onCancel={() => setPendingNavigation(null)} />;

  async function handleCreateNote() {
    if (!draftTitle.trim() || !draftContent.trim() || busySaving || savePending.current || !onCreateNote) {
      return;
    }
    const saveFocusSource = document.activeElement;
    savePending.current = true;
    setSavingDraft(true);
    setSaveError("");
    try {
      const saved = await onCreateNote({ title: draftTitle, content: draftContent, source: "manual" });
      if (mounted.current) {
        if (saved === false) setSaveError("笔记尚未保存成功，内容仍保留，请重试。");
        else {
          setListNotice(searchTerms.length ? "笔记已保存。当前保留搜索条件，可清空搜索查看全部笔记。" : "");
          returnToList({ source: saveFocusSource, preserveExternalFocus: true });
        }
      }
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? `${error.message}；内容仍保留，可重试。` : "笔记保存失败，内容仍保留，可重试。");
    } finally {
      savePending.current = false;
      if (mounted.current) setSavingDraft(false);
    }
  }

  function openDetail(note, { sourceTarget = null, notify = true } = {}) {
    setActiveReadingTarget(sourceTarget);
    setMissingNoteId(null);
    setReadingNotice("");
    if (sourceTarget) pendingViewFocus.current = null;
    else queueViewFocus("detail");
    setSelectedNoteId(note.id);
    setViewState("detail");
    setIsEditing(false);
    if (notify !== false) onSelectedNoteChange?.(note.id);
  }

  function openFromList(note) {
    setListNotice("");
    rememberListPosition(note.id);
    openDetail(note);
  }

  function startNewNote() {
    setListNotice("");
    setMissingNoteId(null);
    setReadingNotice("");
    rememberListPosition();
    queueViewFocus("editor");
    setViewState("create");
    onSelectedNoteChange?.(null);
  }

  function handleStartEdit() {
    if (!selectedNote) return;
    queueViewFocus("editor");
    setActiveReadingTarget(null);
    setSaveError("");
    setIsEditing(true);
    setEditingTitle(selectedNote.title);
    setEditingContent(selectedNote.content);
    // 保存校验的是打开编辑器时的版本，后台刷新不能替换这个底稿。
    setEditingBase({ ...selectedNote });
    setNoteConflict(null);
  }

  function handleCancelEdit() {
    queueViewFocus("detail");
    setIsEditing(false);
    setEditingTitle("");
    setEditingContent("");
    setSaveError("");
    setEditingBase(null);
    setNoteConflict(null);
    setConfirmingMerge(false);
  }

  function handleSaveEdit() {
    if (noteConflict) return;
    return saveEdit(editingBase?.version);
  }

  function receiveConflict(result) {
    const currentNote = result.currentNote?.id === selectedNoteId && Number.isSafeInteger(result.currentNote?.version)
      && result.currentNote.version > 0 ? result.currentNote : null;
    setNoteConflict({ currentNote, message: result.message || "笔记已在另一窗口更新。请对比已保存版本与草稿后合并。" });
  }

  function loadSavedVersion() {
    const currentNote = noteConflict?.currentNote;
    if (!currentNote) return;
    requestNavigation(() => {
      setEditingBase({ ...currentNote });
      setEditingTitle(currentNote.title);
      setEditingContent(currentNote.content);
      setNoteConflict(null);
      setSaveError("");
    });
  }

  function saveMergedDraft() {
    const currentNote = noteConflict?.currentNote;
    if (!currentNote || busySaving || savePending.current) return;
    setConfirmingMerge(false);
    return saveEdit(currentNote.version);
  }

  async function saveEdit(expectedVersion) {
    if (!selectedNoteId || !editingTitle.trim() || !editingContent.trim() || busySaving || savePending.current || !onUpdateNote) {
      return;
    }
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      setSaveError("无法核对笔记版本，请重新读取笔记后再编辑；当前草稿仍保留，不会覆盖已保存内容。");
      return;
    }
    const saveFocusSource = document.activeElement;
    savePending.current = true;
    setSavingDraft(true);
    setSaveError("");
    try {
      const saved = await onUpdateNote(selectedNoteId, { title: editingTitle, content: editingContent, expectedVersion });
      if (mounted.current) {
        if (saved === false) setSaveError("笔记修改尚未保存成功，编辑仍保留，请重试。");
        else if (saved?.status === "conflict") receiveConflict(saved);
        else {
          queueViewFocus("detail", { source: saveFocusSource, preserveExternalFocus: true });
          setIsEditing(false);
          setEditingBase(null);
          setNoteConflict(null);
        }
      }
    } catch (error) {
      if (mounted.current) {
        if (error?.status === 409 && error?.code === "note_version_conflict") receiveConflict({ ...error, message: error.message });
        else setSaveError(error instanceof Error ? `${error.message}；编辑仍保留，可重试。` : "笔记更新失败，编辑仍保留，可重试。");
      }
    } finally {
      savePending.current = false;
      if (mounted.current) setSavingDraft(false);
    }
  }

  function handleDeleteNote(id) {
    setPendingDeleteNoteId(id);
  }

  function confirmDeleteNote() {
    if (!pendingDeleteNoteId || savingNote) {
      return;
    }
    const deletedNoteId = pendingDeleteNoteId;
    setPendingDeleteNoteId(null);
    onDeleteNote(deletedNoteId);
    if (viewState === "detail" && selectedNoteId === deletedNoteId) {
      returnToList({ deletedId: deletedNoteId });
      setSelectedNoteId(null);
    }
  }

  const editFields = <div className="flex min-w-0 flex-col gap-4">
    {noteConflict ? <h3 className="text-sm font-semibold text-strong">我的草稿 · 尚未保存</h3> : null}
    <label className="workspace-note-field">
      <span>标题</span>
      <input ref={titleFieldRef} aria-label="笔记标题" value={editingTitle} disabled={busySaving}
        onChange={(event) => setEditingTitle(event.target.value)} placeholder="笔记标题"
        className="w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-base font-semibold text-strong outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--surface))]" />
    </label>
    <label className="workspace-note-field">
      <span>正文 <span className="font-normal text-faint">支持 Markdown</span></span>
      <textarea aria-label="笔记正文" value={editingContent} disabled={busySaving}
        onChange={(event) => setEditingContent(event.target.value)} placeholder="笔记内容"
        className="workspace-note-editor min-h-[240px] w-full rounded-lg border border-line bg-surface px-3 py-3 text-sm leading-relaxed text-strong outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--surface))]" />
    </label>
  </div>;

  if (notesLoading && viewState === "list") {
    return (
      <div ref={surfaceRef} {...navigationGuardProps}>
      <WorkspaceStateBlock
        title="载入笔记"
        description="正在读取当前视频的笔记。"
        loading
      />
      </div>
    );
  }

  // ========== 新建视图 ==========
  if (viewState === "create") {
    return (
      <div ref={surfaceRef} {...navigationGuardProps} className="workspace-notes-detail workspace-notes-detail--create mx-auto flex min-h-full w-full flex-col gap-5">
        <div className="workspace-notes-controls">
          <div className="workspace-notes-toolbar" role="group" aria-label="笔记操作">
            <WorkspaceBackButton
              onClick={() => requestNavigation(returnToList)}
              label="返回列表"
              variant="chevron"
              className="text-sm"
            />
            <button
              type="button"
              onClick={handleCreateNote}
              aria-label="保存笔记"
              aria-busy={busySaving}
              disabled={busySaving || !draftTitle.trim() || !draftContent.trim()}
              className="workspace-note-action workspace-note-action--primary"
            >
              {busySaving ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : null}
              {busySaving ? "正在保存" : "保存笔记"}
            </button>
          </div>
          {saveError ? <p role="alert" className="pt-3 text-sm text-danger">{saveError}</p> : null}
        </div>
        <section className="workspace-document flex w-full min-w-0 flex-col gap-5">
          <h2 className="text-[22px] font-semibold tracking-tight text-strong">新建笔记</h2>
          <label className="workspace-note-field">
            <span>标题</span>
            <input
              ref={titleFieldRef}
              aria-label="新笔记标题"
              value={draftTitle}
              disabled={busySaving}
              onChange={(event) => setDraftTitle(event.target.value)}
              placeholder="为这条笔记起个标题"
              className="w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-base font-semibold text-strong placeholder:text-ghost outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--surface))]"
            />
          </label>
          <label className="workspace-note-field">
            <span>正文 <span className="font-normal text-faint">支持 Markdown</span></span>
            <textarea
              aria-label="新笔记正文"
              value={draftContent}
              disabled={busySaving}
              onChange={(event) => setDraftContent(event.target.value)}
              placeholder="记录课堂要点、自己的理解和待解答的问题…"
              className="workspace-note-editor min-h-[240px] w-full rounded-lg border border-line bg-surface px-3 py-3 text-sm leading-relaxed text-body placeholder:text-ghost outline-none focus:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-[rgb(var(--surface))]"
            />
          </label>
        </section>
        {navigationDialog}
      </div>
    );
  }

  // ========== 详情/编辑视图 ==========
  if (viewState === "detail" && (selectedNote || isEditing)) {
    return (
      <div ref={surfaceRef} {...navigationGuardProps} className={`workspace-notes-detail mx-auto flex min-h-full w-full flex-col gap-5 ${noteConflict ? "workspace-notes-detail--conflict" : ""}`}>
        <div className="workspace-notes-controls">
          <div className="workspace-notes-toolbar" role="group" aria-label="笔记操作">
            <WorkspaceBackButton
              onClick={() => requestNavigation(returnToList)}
              label="返回列表"
              variant="chevron"
              className="text-sm"
            />
            <div className="flex shrink-0 items-center gap-1.5">
              {isEditing ? (
                <>
                  <button
                    type="button"
                    onClick={() => requestNavigation(handleCancelEdit)}
                    disabled={busySaving}
                    className="workspace-note-action"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    aria-label="保存修改"
                    aria-busy={busySaving}
                    disabled={busySaving || Boolean(noteConflict) || !editingTitle.trim() || !editingContent.trim()}
                    className="workspace-note-action workspace-note-action--primary"
                  >
                    {busySaving ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : null}
                    {busySaving ? "正在保存" : "保存修改"}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleStartEdit}
                    disabled={busySaving}
                    className="workspace-note-action"
                    title="编辑"
                  >
                    <PencilLine size={15} aria-hidden="true" />编辑
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteNote(selectedNote.id)}
                    disabled={busySaving}
                    aria-label="删除笔记"
                    className="workspace-note-action workspace-note-action--delete"
                    title="删除"
                  >
                    <Trash2 size={15} aria-hidden="true" />删除
                  </button>
                </>
              )}
            </div>
          </div>
          {saveError ? <p role="alert" className="pt-3 text-sm text-danger">{saveError}</p> : null}
        </div>

        <article ref={detailRef} data-learning-document data-reading-source-kind={!isEditing && selectedNote?.source === "manual" ? "manual_note" : undefined}
          data-reading-content-version={!isEditing ? sourceVersion ?? undefined : undefined} data-reading-note-id={selectedNoteId}
          data-reading-title={selectedNote?.title} data-note-conflict={noteConflict ? "true" : undefined} className="workspace-document w-full min-w-0">
          {isEditing ? (
            noteConflict ? <section role="region" aria-label="笔记版本冲突" className="@container space-y-5">
              <div className="rounded-xl border border-line-strong bg-sunken px-4 py-3" role="alert">
                <h2 className="text-sm font-semibold text-strong">笔记在另一窗口更新了</h2>
                <p className="mt-1 text-sm leading-relaxed text-subtle">{noteConflict.message}</p>
                <p className="mt-1 text-xs leading-relaxed text-faint">先将需要保留的内容合并到草稿。普通保存已暂停；只有你确认后才会提交合并稿。</p>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-6 @[760px]:grid-cols-2">
                {noteConflict.currentNote ? <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
                  <h3 className="text-sm font-semibold text-strong">已保存版本 · v{noteConflict.currentNote.version}</h3>
                  <p className="text-xs text-faint">{formatNoteTimestamp(noteConflict.currentNote.updatedAt)}</p>
                  <h4 style={{ fontFamily: "var(--font-editorial)" }} className="text-lg font-semibold text-strong">{noteConflict.currentNote.title}</h4>
                  <div className="whitespace-pre-wrap text-sm leading-relaxed text-body">{noteConflict.currentNote.content}</div>
                </div> : <p className="text-sm leading-relaxed text-subtle">最新保存版暂未读取成功。草稿仍保留，重新检查只使用原底稿版本，不会强制覆盖。</p>}
                {editFields}
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
                {noteConflict.currentNote ? <>
                  <button type="button" onClick={loadSavedVersion} disabled={busySaving}
                    className="rounded-full border border-line px-4 py-2 text-xs font-medium text-subtle transition hover:border-line-strong hover:text-strong disabled:opacity-50">载入已保存版本</button>
                  <button type="button" onClick={() => setConfirmingMerge(true)} disabled={busySaving || !editingTitle.trim() || !editingContent.trim()}
                    className="rounded-lg bg-inverse px-4 py-2 text-xs font-semibold text-on-inverse transition-colors hover:bg-accent hover:text-on-accent disabled:opacity-50">确认合并并保存</button>
                </> : <button type="button" onClick={() => saveEdit(editingBase?.version)} disabled={busySaving}
                  className="rounded-full border border-line px-4 py-2 text-xs font-medium text-subtle transition hover:border-line-strong hover:text-strong disabled:opacity-50">重新检查冲突</button>}
              </div>
            </section> : <div className="flex flex-col gap-5"><h2 className="text-[22px] font-semibold tracking-tight text-strong">编辑笔记</h2>{editFields}</div>
          ) : (
            <>
              <h2 ref={detailTitleRef} tabIndex={-1} data-reading-field="title" className="workspace-note-title text-[26px] font-semibold leading-snug tracking-[-0.02em] text-strong [overflow-wrap:anywhere]">{selectedNote.title}</h2>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle">
                <span>
                  {selectedNote.source === "agent" ? "AI 笔记" : "手动笔记"}
                </span>
                <time dateTime={selectedNote.createdAt}>
                  {formatNoteTimestamp(selectedNote.createdAt)}
                  {selectedNote.updatedAt !== selectedNote.createdAt && " (已编辑)"}
                </time>
              </div>
              {acceptedReadingTarget && targetNotice ? <div data-reading-ui className="mt-3 space-y-1 text-xs leading-relaxed text-subtle"><p role="status">{targetNotice}</p>
                {readingTarget?.searchResult && onOpenSearchSourcePreview ? <button type="button" className="workspace-learning-small-action"
                  onClick={() => onOpenSearchSourcePreview(readingTarget.searchResult, readingTarget.searchQuery)}>查看保存的命中原文</button> : null}</div> : null}
              <div className="my-5 h-px w-full bg-soft" />
              <div data-reading-text data-reading-field="content" className="markdown-body mt-2 text-[15px] text-body">
                <WorkspaceMarkdownMessage content={selectedNote.content} headingIds={noteOutline.headingIds} noteImageContext={noteImageContext} onSeek={onSeek} />
              </div>
            </>
          )}
        </article>
        {navigationDialog}
        <WorkspaceConfirmDialog open={confirmingMerge} title="确认保存合并稿？"
          description={`将用当前草稿更新已对比的 v${noteConflict?.currentNote?.version ?? ""}。请确认已保留另一窗口需要的修改；如果保存版再次变化，会继续提示冲突，不会强制覆盖。`}
          confirmLabel="保存合并稿" cancelLabel="继续核对" pending={busySaving}
          onConfirm={saveMergedDraft} onCancel={() => setConfirmingMerge(false)} />
        <WorkspaceConfirmDialog
          open={pendingDeleteNoteId != null}
          title="删除这条笔记？"
          description="删除后无法恢复。"
          confirmLabel="确认删除"
          destructive
          pending={savingNote}
          onCancel={() => setPendingDeleteNoteId(null)}
          onConfirm={confirmDeleteNote}
        />
      </div>
    );
  }

  // ========== 列表视图 (默认) ==========
  return (
    <div ref={surfaceRef} {...navigationGuardProps} className="workspace-notes-view mx-auto flex min-h-full w-full max-w-3xl flex-col gap-3 @[480px]:gap-5">
      {missingNoteId ? (
        <section role="status" aria-label="未找到链接指向的笔记" className="flex flex-col items-center gap-3 rounded-[10px] border border-line bg-surface px-6 py-10 text-center">
          <FileX size={20} strokeWidth={1.6} aria-hidden="true" className="text-faint" />
          <div className="space-y-1">
            <h3 className="text-[15px] font-medium text-strong">这条笔记已删除或不在当前课节</h3>
            <p className="text-[13px] leading-relaxed text-subtle">{readingNotice || "来源笔记已删除或不属于当前课节，请重新读取后再定位。"}没有自动打开其他笔记或写入内容。</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setMissingNoteId(null);
              setReadingNotice("");
              onDismissMissingNote?.();
            }}
            className="mt-1 inline-flex min-h-9 items-center justify-center rounded-lg border border-line px-3.5 py-1.5 text-[13px] font-medium text-strong transition-colors duration-150 hover:border-line-strong hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            返回笔记列表
          </button>
        </section>
      ) : readingNotice ? <p role="status" className="text-xs leading-relaxed text-warning">{readingNotice}</p> : null}
      <div className="workspace-notes-list-controls">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-[22px] font-semibold tracking-[-0.015em] text-strong">全部笔记</h2>
          <p className="text-xs text-subtle" role="status" aria-live="polite" aria-atomic="true">{searchTerms.length ? `找到 ${visibleEntries.length} 条 · 共 ${noteEntries.length} 条` : `共 ${noteEntries.length} 条记录`}</p>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
          <button
            ref={newNoteButtonRef}
            type="button"
            onClick={startNewNote}
            disabled={busySaving}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-inverse px-4 py-2 text-sm font-semibold text-on-inverse transition-colors hover:bg-accent hover:text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-2"
          >
            <Plus size={16} /> 记笔记
          </button>
        </div>
      </div>
      {noteEntries.length || searchText ? <form className="workspace-notes-search" role="search" aria-label="搜索当前课节笔记" onSubmit={(event) => event.preventDefault()}>
        <Search size={16} aria-hidden="true" />
        <input ref={searchInputRef} type="search" aria-label="搜索笔记标题或正文" value={searchText} maxLength={256}
          placeholder="搜索标题或正文" autoComplete="off" onChange={(event) => changeSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && searchText && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.stopPropagation(); clearSearch();
            }
          }} />
        {searchText ? <button type="button" onClick={clearSearch} aria-label="清空笔记搜索"><X size={16} aria-hidden="true" /></button> : null}
      </form> : null}
      </div>
      {listNotice ? <p role="status" className="text-xs leading-relaxed text-subtle">{listNotice}</p> : null}

      <div className="flex shrink-0 flex-col">
        {visibleEntries.length ? (
          <>
            {visibleEntries.map(({ note, preview }) => (
              <NoteListItem key={note.id} note={note} preview={preview} terms={searchTerms} onOpen={openFromList} />
            ))}
          </>
        ) : searchTerms.length ? (
          <div className="workspace-notes-no-results">
            <h3>没有找到匹配的笔记</h3>
            <p>试试更短的关键词，或清空搜索查看本课全部笔记。</p>
            <button type="button" className="workspace-note-action" onClick={clearSearch}>清空搜索</button>
          </div>
        ) : (
          <div className="mt-4">
            <WorkspaceStateBlock
              title="暂无笔记"
              description="记录课堂要点、自己的理解和待解答的问题。"
              dashed
            />
          </div>
        )}
      </div>
    </div>
  );
}
