import { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, BookOpen, FileText, Search, X } from "lucide-react";
import { useWorkspaceSearch } from "../model/useWorkspaceSearch";
import { WorkspaceDialog } from "./shared/WorkspaceDialog";
import "./workspaceSearch.css";

const sourceLabels = {
  series_title: "课程标题", video_title: "视频标题", transcript: "逐字稿",
  structured_summary: "结构化总结", ai_summary: "AI 总结", manual_note: "手写笔记",
};

function searchTime(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours ? `${hours}:` : ""}${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function searchResultContext(result) {
  const titles = new Set([result.title.trim()]);
  return [result.series_title, result.video_title].filter((title) => {
    if (!title?.trim() || titles.has(title.trim())) return false;
    titles.add(title.trim());
    return true;
  });
}

export function WorkspaceSearchDialog({ open, onClose, api, onSelect, returnFocusRef, scopeKey = "", debounceMs = 250, initialQuery = "", initialPage = 1 }) {
  const search = useWorkspaceSearch({ api, open, scopeKey, debounceMs, initialQuery, initialPage });
  const inputRef = useRef(null);
  const resultRefs = useRef([]);
  const id = useId();
  const [selectionPending, setSelectionPending] = useState(false);
  const [selectionError, setSelectionError] = useState("");
  const selectionSequence = useRef(0);
  const selectionOwner = useRef({ api, scopeKey, open });
  selectionOwner.current = { api, scopeKey, open };

  useEffect(() => {
    selectionSequence.current += 1;
    setSelectionPending(false);
    setSelectionError("");
    return () => { selectionSequence.current += 1; };
  }, [api, scopeKey, open]);

  function close() {
    selectionSequence.current += 1;
    search.clear();
    onClose?.();
  }

  async function selectResult(result) {
    if (selectionPending || typeof onSelect !== "function") return;
    const ticket = ++selectionSequence.current;
    const isCurrent = () => ticket === selectionSequence.current && selectionOwner.current.open
      && selectionOwner.current.api === api && selectionOwner.current.scopeKey === scopeKey;
    setSelectionPending(true);
    setSelectionError("");
    try {
      const accepted = await onSelect(result, { query: search.query, page: search.page });
      if (isCurrent() && accepted !== false) close();
    } catch (failure) {
      if (isCurrent()) setSelectionError(failure?.message || "原文暂时无法打开，检索结果仍保留，请重试。");
    } finally {
      if (isCurrent()) setSelectionPending(false);
    }
  }

  function moveResultFocus(event, index) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const nextIndex = index + (event.key === "ArrowDown" ? 1 : -1);
      if (nextIndex < 0) inputRef.current?.focus();
      else resultRefs.current[Math.min(nextIndex, search.results.length - 1)]?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      void selectResult(search.results[index]);
    }
  }

  return <WorkspaceDialog open={open} title="搜索课程全文" description="从课程、字幕、概括和笔记中查找。"
    onClose={close} onSubmit={() => search.run()} returnFocusRef={returnFocusRef}
    className="workspace-search-dialog" bodyClassName="workspace-search-body" backdropClassName="workspace-search-backdrop"
    iconClassName="workspace-search-icon" footerClassName="workspace-search-footer"
    footer={<>
      <span className="workspace-search-keyboard"><ArrowUp size={12} aria-hidden="true" /><ArrowDown size={12} aria-hidden="true" /> 切换 · Enter 打开 · Esc 关闭</span>
      {search.total > 0 || search.page > 1 ? <div className="workspace-search-pagination" aria-label="检索分页">
        <button type="button" disabled={search.page <= 1 || search.loading || selectionPending} onClick={search.previousPage} aria-label="上一页检索结果"><ArrowLeft size={15} aria-hidden="true" />上一页</button>
        <span>第 {search.page} 页</span>
        <button type="button" disabled={!search.has_more || search.loading || selectionPending} onClick={search.nextPage} aria-label="下一页检索结果">下一页<ArrowRight size={15} aria-hidden="true" /></button>
      </div> : null}
    </>}>
    <div className="workspace-search-input-row">
      <label htmlFor={`${id}-query`} className="sr-only">搜索关键词</label>
      <Search size={18} aria-hidden="true" />
      <input id={`${id}-query`} ref={inputRef} autoFocus value={search.query} maxLength={512}
        placeholder="输入关键词…" autoComplete="off" disabled={!search.available || selectionPending}
        aria-controls={`${id}-results`} aria-describedby={`${id}-help`}
        onChange={(event) => { setSelectionError(""); search.setQuery(event.target.value); }}
        onKeyDown={(event) => { if (event.key === "ArrowDown" && search.results.length) { event.preventDefault(); resultRefs.current[0]?.focus(); } }} />
      {search.query ? <button type="button" className="workspace-search-clear" aria-label="清空关键词" disabled={selectionPending}
        onClick={() => { search.clear(); setSelectionError(""); inputRef.current?.focus(); }}><X size={16} aria-hidden="true" /></button> : null}
      <button type="submit" className="workspace-search-submit" disabled={!search.available || !search.query.trim() || selectionPending}>搜索</button>
    </div>
    <p id={`${id}-help`} className="workspace-search-help">多个关键词用空格分隔。只查找已保存的内容。</p>
    <div className="workspace-search-status" role="status" aria-live="polite">
      <span>{!search.available ? "当前环境暂不可检索，已保存内容不受影响。" : selectionPending ? "正在打开原文…" : search.loading ? "正在检索完整正文…" : search.status === "success" ? `找到 ${search.total} 份匹配内容` : search.status === "cancelled" ? "已取消检索，可以重新搜索。" : ""}</span>
      {search.loading ? <button type="button" onClick={search.cancel}>取消检索</button> : null}
    </div>
    {search.error || selectionError ? <div role="alert" className="workspace-search-error"><div><strong>{selectionError ? "原文暂时无法打开" : "搜索暂时不可用"}</strong><p>{selectionError || search.error}</p></div>
      {search.error ? <button type="button" onClick={search.run}>重试检索</button> : null}</div> : null}
    <div className="workspace-search-results-region">
    <ol id={`${id}-results`} className="workspace-search-results" aria-label="全文检索结果" aria-busy={search.loading}>
      {search.results.map((result, index) => <li key={result.id}>
        <button ref={(element) => { resultRefs.current[index] = element; }} type="button" className="workspace-search-result"
          disabled={selectionPending || typeof onSelect !== "function"} onClick={() => { void selectResult(result); }}
          onKeyDown={(event) => moveResultFocus(event, index)}>
          <span className="workspace-search-result-meta">
            <span className="workspace-search-result-kind">{result.source_kind.endsWith("title") ? <BookOpen size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}
              {sourceLabels[result.source_kind]}</span>
            {searchTime(result.start_ms) ? <time>{searchTime(result.start_ms)}</time> : null}
            <span className="workspace-search-result-open">{result.source_kind === "series_title" ? "打开课程" : result.source_kind === "video_title" ? "打开课节" : "打开原文"} <ArrowRight size={13} aria-hidden="true" /></span>
          </span>
          <span className="workspace-search-result-title">{result.title}</span>
          {result.excerpt.trim() && result.excerpt.trim() !== result.title.trim() ? <span className="workspace-search-result-excerpt">{result.excerpt}</span> : null}
          {searchResultContext(result).length ? <span className="workspace-search-result-context">{searchResultContext(result).map((title) => <span key={title}>{title}</span>)}</span> : null}
        </button>
      </li>)}
    </ol>
    {search.status === "idle" && !search.query && search.available ? <div className="workspace-search-empty"><Search size={24} aria-hidden="true" /><strong>从关键词开始查找</strong><p>输入概念、课程名称或笔记中的一句话。</p></div> : null}
    {search.status === "success" && !search.results.length ? <div className="workspace-search-empty"><Search size={24} aria-hidden="true" />
      <strong>{search.total ? "这一页没有结果" : "没有找到匹配内容"}</strong>
      <p>{search.total ? "可返回上一页查看其他匹配内容。" : "没有找到同时包含这些关键词的已保存内容。"}</p>
      {!search.total ? <span>试试减少关键词，或确认原字幕、总结、笔记已保存。</span> : null}</div> : null}
    </div>
  </WorkspaceDialog>;
}
