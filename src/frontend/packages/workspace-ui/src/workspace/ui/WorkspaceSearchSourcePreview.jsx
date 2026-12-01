import { useEffect, useRef, useState } from "react";
import { FileText, RefreshCw } from "lucide-react";
import { normalizeWorkspaceSearchQuery } from "../model/workspaceSearchApi";
import { WorkspaceDialog } from "./shared/WorkspaceDialog";
import "./workspaceSearch.css";

const sourceFieldLabels = {
  title: "标题", content: "正文", markdown: "完整讲义", "segments.text": "逐字稿正文",
  one_sentence_summary: "一句话概括", core_problem: "核心问题", key_takeaways: "核心要点",
  "chapters.title": "章节标题", "chapters.summary": "章节概括", "chapters.body": "章节正文", "chapters.key_points": "章节要点",
};

export function WorkspaceSearchSourceNotice({ onOpen }) {
  return <div role="status" className="workspace-search-source-notice">
    <span>该命中位于已保存原文的其他字段，当前阅读视图未能精确定位。</span>
    <button type="button" disabled={typeof onOpen !== "function"} onClick={onOpen}>查看保存原文片段</button>
  </div>;
}

export function WorkspaceSearchSourcePreview({ api, result, query, open = true, onClose, returnFocusRef, scopeKey = "" }) {
  const normalizedQuery = normalizeWorkspaceSearchQuery(query);
  const requestKey = JSON.stringify([result?.id, result?.source_version, result?.reference, result?.excerpt, normalizedQuery]);
  const [state, setState] = useState({ status: "idle", data: null, error: "", api, scopeKey, requestKey });
  const [retry, setRetry] = useState(0);
  const controller = useRef(null);
  const sequence = useRef(0);
  const owner = useRef({ api, scopeKey, requestKey, open });
  owner.current = { api, scopeKey, requestKey, open };
  const available = typeof api?.loadWorkspaceSearchSourcePreview === "function";
  const visibleState = open && state.api === api && state.scopeKey === scopeKey && state.requestKey === requestKey ? state : null;
  const data = visibleState?.data;
  const status = visibleState?.status ?? "idle";

  useEffect(() => {
    const ticket = ++sequence.current;
    controller.current?.abort();
    if (!open || !available || !result?.id || !normalizedQuery) {
      setState({ api, scopeKey, requestKey, status: "idle", data: null, error: "" });
      return undefined;
    }
    const abortController = new AbortController();
    controller.current = abortController;
    const isCurrent = () => ticket === sequence.current && !abortController.signal.aborted && owner.current.open
      && owner.current.api === api && owner.current.scopeKey === scopeKey && owner.current.requestKey === requestKey;
    setState({ api, scopeKey, requestKey, status: "loading", data: null, error: "" });
    void (async () => {
      try {
        const preview = await api.loadWorkspaceSearchSourcePreview({ result, query: normalizedQuery, signal: abortController.signal });
        if (!isCurrent()) return;
        if (preview?.id !== result.id || preview?.query !== normalizedQuery || typeof preview?.window_text !== "string"
            || typeof preview?.notice !== "string" || typeof preview?.available !== "boolean"
            || Array.from(preview.window_text).length > 2500
            || (preview.available && (!preview.match || typeof preview.match.reference?.field !== "string"))) {
          throw new Error("原文片段响应不一致，请重新检索后再读取。");
        }
        setState({ api, scopeKey, requestKey, status: "success", data: preview, error: "" });
      } catch (failure) {
        if (!isCurrent() || failure?.name === "AbortError") return;
        setState({ api, scopeKey, requestKey, status: "error", data: null,
          error: failure?.message || "保存原文片段暂不可读取，请重新检索或稍后重试。" });
      } finally {
        if (controller.current === abortController) controller.current = null;
      }
    })();
    return () => { sequence.current += 1; abortController.abort(); };
  }, [api, scopeKey, requestKey, open, available, normalizedQuery, retry]);

  function close() {
    sequence.current += 1;
    controller.current?.abort();
    controller.current = null;
    onClose?.();
  }

  const characters = data ? Array.from(data.window_text).length : 0;
  return <WorkspaceDialog open={open} title="保存原文片段" description="查看关键词附近的已保存正文，完整内容请返回课程阅读。"
    onClose={close} returnFocusRef={returnFocusRef} backdropClassName="workspace-search-backdrop"
    className="workspace-search-dialog workspace-search-source-dialog" bodyClassName="workspace-search-source-body"
    footerClassName="workspace-search-footer workspace-search-source-footer"
    footer={data?.available ? <p>显示该字段第 {data.window_offset + 1}–{data.window_offset + characters} 个字符
      {Number.isInteger(data.field_length) ? `，该字段共 ${data.field_length} 个字符` : ""}。</p> : null}>
    {!available ? <p role="status" className="workspace-search-source-notice">当前环境暂不能读取保存原文片段，原内容未改变。</p> : null}
    {status === "loading" ? <p role="status" className="workspace-search-status">正在读取保存原文片段…</p> : null}
    {visibleState?.error ? <div role="alert" className="workspace-search-error"><div><strong>原文暂时无法读取</strong><p>{visibleState.error}</p></div>
      <button type="button" onClick={() => setRetry((value) => value + 1)}><RefreshCw size={13} aria-hidden="true" /> 重新读取片段</button></div> : null}
    {data ? <>
      {data.available ? <>
        <div className="workspace-search-source-heading"><h4>{data.title}</h4><span>{data.series_title}{data.video_title && data.video_title !== data.title ? ` / ${data.video_title}` : ""}</span></div>
        <p className="workspace-search-source-meta"><FileText size={13} aria-hidden="true" /><span title={data.match.reference.field}>{sourceFieldLabels[data.match.reference.field.replace(/^payload\./, "")] ?? data.match.reference.field}</span>
          {data.match.source_version !== null && data.match.source_version !== undefined ? <span>源版本 {data.match.source_version}</span> : null}</p>
      </> : null}
      <p role="status" className={`workspace-search-source-notice${data.changed ? " workspace-search-source-notice--changed" : ""}`}>{data.notice}</p>
      {data.available ? <>
        <div role="region" aria-label="当前保存原文窗口" tabIndex={0} className="workspace-search-source-window">
          {data.has_before ? <span className="workspace-search-source-boundary">此前还有保存正文</span> : null}
          <div className="workspace-search-source-text">{data.window_text}</div>
          {data.has_after ? <span className="workspace-search-source-boundary">此后还有保存正文</span> : null}
        </div>
      </> : null}
    </> : null}
  </WorkspaceDialog>;
}
