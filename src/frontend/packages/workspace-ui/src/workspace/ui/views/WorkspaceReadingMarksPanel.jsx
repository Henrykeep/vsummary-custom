import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowRight, Bookmark, BookOpen, Copy, ExternalLink, FileDown, RefreshCw, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { useReadingMarks } from "../../model/useReadingMarks";
import { readingMarkReference } from "../../model/readingSelection";
import { formatTimestamp } from "../../../shared/lib/time";
import { WorkspaceConfirmDialog } from "../shared/WorkspaceConfirmDialog";
import { WorkspaceReadingMarksTutorial } from "./WorkspaceReadingMarksTutorial";
import { copyText } from "../shared/clipboard";
import "../workspaceReadingMarks.css";

const SOURCE_LABELS = { transcript: "原文", structured_summary: "整理逐字稿", ai_summary: "AI 概括", manual_note: "手动笔记" };

export function WorkspaceReadingMarksPanel({ seriesId = null, videoId = null, onOpenReference, onStartReading,
  startReadingLabel = "去课程里选一段", enabled = true, scopeKey = "" }) {
  const { api, host } = useWorkspaceRuntime();
  const hostExport = host?.exportStudyPack;
  const exportStudyPack = useCallback((request, options) => hostExport?.(request, options), [hostExport]);
  const marks = useReadingMarks({ api, seriesId, videoId, enabled, scopeKey, exportStudyPack,
    exportAvailable: host?.features?.studyPackExport === true && typeof hostExport === "function" });
  const [pendingDelete, setPendingDelete] = useState(null);
  const [openError, setOpenError] = useState("");
  const [searchText, setSearchText] = useState("");
  const [groupBy, setGroupBy] = useState("none");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [tutorialDismissed, setTutorialDismissed] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [copyState, setCopyState] = useState({ id: null, message: "", error: "" });
  const id = useId();
  const ownerKey = JSON.stringify([marks.identity, marks.scope?.workspace_id, marks.scope?.actor_id]);
  const operationOwner = useRef({ key: ownerKey, api });
  operationOwner.current = { key: ownerKey, api };
  const exportOwner = useRef(marks.exportResult?.id);
  exportOwner.current = marks.exportResult?.id;
  useEffect(() => { setPendingDelete(null); setOpenError(""); }, [ownerKey, api]);
  useEffect(() => { setSearchText(""); setGroupBy("none"); setFiltersOpen(false); setHelpOpen(false); setExportOpen(false); setTutorialDismissed(false); }, [scopeKey, seriesId, videoId, api]);
  useEffect(() => { setSearchText(marks.q); }, [marks.q]);
  const groups = useMemo(() => {
    if (groupBy === "none") return [{ id: "all", label: "", items: marks.items }];
    const grouped = new Map();
    for (const mark of marks.items) {
      const key = groupBy === "course" ? mark.series_id : mark.reference.source_kind;
      if (!grouped.has(key)) grouped.set(key, { id: key, label: groupBy === "course" ? mark.series_title : SOURCE_LABELS[key], items: [] });
      grouped.get(key).items.push(mark);
    }
    return [...grouped.values()];
  }, [groupBy, marks.items]);
  const selectedCourse = marks.facets.series.find((course) => course.series_id === marks.courseId);
  const sourceTotals = new Map(marks.facets.sources.map((source) => [source.source_kind, source.total]));
  const hasFilters = Boolean(marks.q || marks.kind || (!seriesId && marks.courseId) || marks.sourceKind);
  const emptyCollection = !marks.loading && !marks.error && marks.total === 0 && !hasFilters;
  const showCollectionTools = !emptyCollection && (marks.total > 0 || hasFilters || Boolean(searchText));
  const filterCount = [!seriesId && marks.courseId, marks.sourceKind].filter(Boolean).length;
  const resetFilters = () => { setSearchText(""); marks.resetFilters(); setGroupBy("none"); };
  const deleteTarget = pendingDelete?.ownerKey === ownerKey && pendingDelete.api === api ? pendingDelete.mark : null;
  const open = async (mark) => {
    if (mark.source_status === "missing") return;
    const owner = { key: ownerKey, api };
    setOpenError("");
    try { await onOpenReference?.(readingMarkReference(mark)); }
    catch (failure) { if (owner.key === operationOwner.current.key && owner.api === operationOwner.current.api)
      setOpenError(failure instanceof Error ? failure.message : "来源暂时无法打开，请重试。"); }
  };
  const copyPath = async (path) => {
    const owner = marks.exportResult?.id;
    if (!owner) return;
    try {
      await copyText(path);
      if (exportOwner.current === owner) setCopyState({ id: owner, message: "路径已复制。", error: "" });
    } catch {
      if (exportOwner.current === owner) setCopyState({ id: owner, message: "", error: "无法自动复制；可以选中下方完整路径手动复制。" });
    }
  };
  return <section className="workspace-reading-marks" aria-label="摘录与书签列表">
    {(emptyCollection && !tutorialDismissed) || helpOpen ? <div aria-label="摘录与书签使用引导"><WorkspaceReadingMarksTutorial
      key={`${scopeKey}:${seriesId ?? ""}:${videoId ?? ""}`} enabled={enabled} onStartReading={onStartReading} startReadingLabel={startReadingLabel}
      onClose={() => { setTutorialDismissed(true); setHelpOpen(false); }} /></div> : emptyCollection ? <div className="workspace-reading-marks-guide">
      <div className="workspace-reading-marks-guide-intro"><BookOpen size={23} strokeWidth={1.5} aria-hidden="true" /><h4>还没有保存的重点</h4>
        <p>选中文字后，点「保存摘录」留下原文，或点「存为书签」记住位置。保存后点「查看已保存」→「回看来源」。</p></div>
      {onStartReading ? <button type="button" className="workspace-reading-marks-start" disabled={!enabled} onClick={onStartReading}>{startReadingLabel}<ArrowRight size={15} aria-hidden="true" /></button> : null}
      <button type="button" className="workspace-reading-marks-text-action" onClick={() => setTutorialDismissed(false)}>带我练习一次</button>
    </div> : null}
    {showCollectionTools ? <>
    <form className="workspace-reading-mark-search" role="search" aria-label="搜索私有摘录与书签"
      onSubmit={(event) => { event.preventDefault(); marks.setQuery(searchText); }}>
      <label htmlFor={`${id}-query`} className="sr-only">搜索摘录标题和全文</label><Search size={15} aria-hidden="true" />
      <input id={`${id}-query`} value={searchText} maxLength={256} placeholder="找一段保存过的内容…" autoComplete="off" disabled={!enabled}
        onChange={(event) => setSearchText(event.target.value)} />
      {searchText || marks.q ? <button type="button" aria-label="清空摘录搜索" disabled={!enabled}
        onClick={() => { setSearchText(""); marks.setQuery(""); }}><X size={14} aria-hidden="true" /></button> : null}
      <button type="submit" disabled={!enabled || Boolean(marks.removing)}>搜索</button>
    </form>
    <div className="workspace-reading-marks-tools"><span>{marks.loading ? "正在读取…" : `${marks.total} 条保存`}</span><div>
      <button type="button" aria-expanded={helpOpen} onClick={() => setHelpOpen(!helpOpen)}>如何保存</button>
      <button type="button" aria-expanded={filtersOpen} aria-controls={`${id}-filters`} onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal size={13} aria-hidden="true" />筛选与整理{filterCount ? ` · ${filterCount}` : ""}</button>
      <button type="button" disabled={marks.loading || Boolean(marks.removing) || marks.exportPending} onClick={() => void marks.refresh()} aria-label="重新读取摘录与书签"><RefreshCw size={14} aria-hidden="true" /></button>
    </div></div>
    <div role="group" aria-label="摘录类型筛选" className="workspace-reading-mark-kinds">
      {[['', '全部'], ['excerpt', '摘录'], ['bookmark', '书签']].map(([value, label]) => <button key={label} type="button"
        aria-pressed={marks.kind === value} onClick={() => { setPendingDelete(null); marks.setKind(value); }}>{label}</button>)}
    </div>
    {filtersOpen ? <div id={`${id}-filters`} className="workspace-reading-mark-filter-panel">
    <div className="workspace-reading-mark-filters">
      <label htmlFor={`${id}-course`}>课程<select id={`${id}-course`} value={marks.courseId} disabled={!enabled || Boolean(seriesId)}
        onChange={(event) => marks.setCourseId(event.target.value)}>
        {!seriesId ? <option value="">全部课程</option> : null}
        {marks.courseId && !selectedCourse ? <option value={marks.courseId}>{seriesId ? "当前课程" : "已选课程（无匹配）"}</option> : null}
        {marks.facets.series.map((course) => <option key={course.series_id} value={course.series_id}>{course.series_title}（{course.total}）</option>)}
      </select></label>
      <label htmlFor={`${id}-source`}>来源<select id={`${id}-source`} value={marks.sourceKind} disabled={!enabled}
        onChange={(event) => marks.setSourceKind(event.target.value)}>
        <option value="">全部来源</option>{Object.entries(SOURCE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}（{sourceTotals.get(value) ?? 0}）</option>)}
      </select></label>
      <label htmlFor={`${id}-group`}>整理方式<select id={`${id}-group`} value={groupBy} onChange={(event) => setGroupBy(event.target.value)}>
        <option value="none">按保存时间</option><option value="course">按课程分组</option><option value="source">按来源分组</option>
      </select></label>
    </div>
    </div> : null}
    {hasFilters ? <div className="workspace-reading-mark-applied"><p>{[marks.q && `搜索：${marks.q}`, marks.kind && (marks.kind === "excerpt" ? "摘录" : "书签"),
      !seriesId && marks.courseId && (selectedCourse?.series_title || "已选课程"), marks.sourceKind && SOURCE_LABELS[marks.sourceKind]].filter(Boolean).join(" · ")}</p>
      <button type="button" onClick={resetFilters}>清空筛选</button></div> : null}
    </> : null}
    {marks.loading && !showCollectionTools ? <p role="status" className="workspace-reading-marks-loading">正在读取保存的内容…</p> : null}
    {marks.error ? <p role="alert" className="text-xs leading-relaxed text-warning">{marks.error}</p> : null}
    {marks.error ? <button type="button" className="workspace-learning-small-action" disabled={marks.loading} onClick={() => void marks.refresh()}>重新读取摘录与书签</button> : null}
    {openError ? <p role="alert" className="text-xs leading-relaxed text-warning">{openError}</p> : null}
    {!marks.loading && !marks.error && marks.items.length === 0 && hasFilters ? <div className="workspace-reading-marks-no-match"><h4>没有找到这段内容</h4><p>试试更短的关键词，或清空筛选查看所有保存。</p></div> : null}
    {groups.map((group) => <div key={group.id} className="workspace-reading-mark-group">
      {group.label ? <h3>{group.label}<span>{group.items.length} 条已加载</span></h3> : null}
      <ol className="workspace-reading-mark-list">{group.items.map((mark) => <li key={mark.id} className="workspace-reading-mark-item">
      <div className="workspace-reading-mark-heading"><strong><Bookmark size={13} aria-hidden="true" />{mark.title}</strong><span>{mark.kind === "excerpt" ? "摘录" : "书签"}</span></div>
      <div className="workspace-reading-mark-location"><p>{mark.series_title} · {mark.video_title}</p><p>{SOURCE_LABELS[mark.reference.source_kind]}
        {mark.reference.start_seconds != null ? ` · ${formatTimestamp(mark.reference.start_seconds)}` : mark.reference.anchor_label && mark.reference.anchor_label !== mark.title ? ` · ${mark.reference.anchor_label}` : ""}</p></div>
      {mark.quote ? <blockquote>{mark.quote}</blockquote> : null}
      {mark.source_status !== "current" ? <p className="text-xs leading-relaxed text-warning">{mark.source_status === "missing" ? "来源已删除或暂不可用；摘录快照仍保留。" : "正文已改版，将按同名小节、原文时间或摘录文字回找；不保证原锚点仍一致。"}</p> : null}
      <div className="workspace-reading-mark-actions"><button type="button" disabled={!onOpenReference || mark.source_status === "missing" || Boolean(marks.removing)} onClick={() => void open(mark)}><ExternalLink size={12} aria-hidden="true" />回看来源</button>
        <button type="button" disabled={Boolean(marks.removing)} onClick={() => setPendingDelete({ mark, ownerKey, api })} aria-label={`删除${mark.kind === "excerpt" ? "摘录" : "书签"}：${mark.title}`}><Trash2 size={12} aria-hidden="true" />删除</button></div>
      </li>)}</ol>
    </div>)}
    {marks.hasMore ? <button type="button" disabled={marks.loading || Boolean(marks.removing) || marks.exportPending} className="workspace-learning-small-action mx-auto" onClick={() => void marks.loadMore()}>{marks.loading ? "正在读取…" : "加载更多"}</button> : null}
    {marks.canExport && (marks.total > 0 || marks.exportResult || marks.exportPending) ? <div className="workspace-reading-mark-export">
      <button type="button" className="workspace-reading-marks-export-toggle" aria-expanded={exportOpen} aria-controls={`${id}-export`} onClick={() => setExportOpen(!exportOpen)}><FileDown size={14} aria-hidden="true" />导出为文件</button>
      {exportOpen ? <div id={`${id}-export`} className="workspace-reading-mark-export-content">
      <p>把当前筛选的全部记录存到本机，方便离线阅读。不调用 AI，也不会改动原记录。</p>
      <div className="workspace-reading-mark-export-actions"><button type="button" disabled={marks.loading || !marks.scope || Boolean(marks.error) || Boolean(marks.removing)
        || marks.exportPending || searchText.trim() !== marks.q} onClick={() => void marks.exportAll()}><FileDown size={14} aria-hidden="true" />{marks.exportPending ? "正在完整导出…" : "导出全部筛选结果（Markdown + JSON）"}</button>
        {marks.exportPending ? <button type="button" onClick={marks.cancelExport}>取消导出</button> : null}</div>
      <p>导出全部匹配记录，不受“已加载”或前 20 条限制；按课程与来源标注，保留完整选段、引用和版本。仅写入本机项目目录，不调用 AI 或使用浏览器下载。</p>
      <p>安全上限：50,000 条、64 MiB、90 秒；超限会明确失败，不会截断或标为完整。</p>
      {marks.exportError ? <p role="alert" className="text-warning">{marks.exportError}</p> : null}
      {marks.exportResult ? <div className="workspace-reading-mark-export-result">
        <p role="status">已完整保存 {marks.exportResult.total} 条私有记录。学习包是衍生导出，不替代完整数据库备份。</p>
        <div className="workspace-reading-mark-export-path"><strong>学习包目录</strong><code>{marks.exportResult.directory}</code><button type="button"
          aria-label="复制学习包目录" onClick={() => void copyPath(marks.exportResult.directory)}><Copy size={12} aria-hidden="true" />复制路径</button></div>
        {[["markdown", "Markdown"], ["json", "JSON"], ["manifest", "校验清单"]].map(([kind, label]) => <div key={kind} className="workspace-reading-mark-export-path">
          <strong>{label}</strong><code>{marks.exportResult.files[kind].path}</code><button type="button" aria-label={`复制${label}文件路径`}
            onClick={() => void copyPath(marks.exportResult.files[kind].path)}><Copy size={12} aria-hidden="true" />复制路径</button></div>)}
        {copyState.id === marks.exportResult.id && copyState.message ? <p role="status">{copyState.message}</p> : null}
        {copyState.id === marks.exportResult.id && copyState.error ? <p role="alert" className="text-warning">{copyState.error}</p> : null}
      </div> : null}
      </div> : null}
    </div> : null}
    <WorkspaceConfirmDialog open={Boolean(deleteTarget)} title="删除这条摘录或书签？" description="只删除这条保存记录，不会修改课程正文或普通笔记。"
      destructive confirmLabel="确认删除" pending={Boolean(marks.removing)} onCancel={() => setPendingDelete(null)}
      onConfirm={async () => { if (deleteTarget && await marks.remove(deleteTarget)) setPendingDelete(null); }} />
  </section>;
}
