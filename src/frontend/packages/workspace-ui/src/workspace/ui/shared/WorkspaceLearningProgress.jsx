import { useEffect, useId, useRef, useState } from "react";
import { Check, Plus, RefreshCw } from "lucide-react";
import { WorkspaceConfirmDialog } from "./WorkspaceConfirmDialog";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { formatTimestamp } from "../../../shared/lib/time";
import "./workspaceLearningProgress.css";

const TOOL_LABELS = { "ai-summary": "AI 概括", overview: "整理逐字稿", preview: "看课", mindmap: "思维导图",
  practice: "学习检验", notes: "笔记", "knowledge-cards": "知识卡片", "ai-chat": "AI 对话", studio: "视频工具" };

export function WorkspaceLearningProgress({ learning, onReloadContent, children, className = "", variant = "default" }) {
  const [confirmation, setConfirmation] = useState(null);
  const [expandedContext, setExpandedContext] = useState(null);
  const [resolvingContext, setResolvingContext] = useState(null);
  const [actionError, setActionError] = useState(null);
  const completionDescriptionId = useId();
  const comparisonId = useId();
  const comparisonTrigger = useRef(null);
  const contextRef = useRef(null);
  const requestRef = useRef(null);
  const mountedRef = useRef(true);
  const previousContext = contextRef.current;
  const scopeKey = JSON.stringify([learning?.enabled, learning?.scope?.workspace_id, learning?.scope?.actor_id,
    learning?.seriesId ?? learning?.progress?.series_id, learning?.videoId ?? learning?.progress?.video_id]);
  if (!previousContext || previousContext.scopeKey !== scopeKey || previousContext.binding !== learning?.binding) {
    contextRef.current = { scopeKey, binding: learning?.binding };
  }
  const context = contextRef.current;
  const conflict = learning?.conflict;
  const comparisonVersion = JSON.stringify([conflict?.code, conflict?.fields, conflict?.current?.scope,
    conflict?.current?.progress?.version, conflict?.current?.progress?.current_source_version,
    conflict?.current?.progress?.source_version, conflict?.current?.progress?.position_seconds,
    conflict?.current?.progress?.last_tool, conflict?.current?.progress?.completed, conflict?.current?.progress?.reading,
    learning?.progress?.current_source_version, learning?.pendingFields, learning?.progress?.position_seconds,
    learning?.progress?.last_tool, learning?.progress?.completed, learning?.progress?.reading]);
  const latest = useRef(null);
  latest.current = { learning, context, comparisonVersion, confirmation };
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current = null; };
  }, []);
  const inline = variant === "inline";
  if (!learning?.enabled) return children ? <section className={`workspace-learning-progress ${className}`} aria-label="阅读工具"><div className="workspace-learning-progress-row">{children}</div></section> : null;
  const progress = learning.progress;
  const busy = learning.loading || learning.saving || resolvingContext === context;
  const server = conflict?.current?.progress;
  const comparisonReady = Boolean(conflict && progress && server
    && server.series_id === progress.series_id && server.video_id === progress.video_id
    && (!learning.scope || conflict.current.scope?.workspace_id === learning.scope.workspace_id
      && conflict.current.scope?.actor_id === learning.scope.actor_id));
  const comparisonOpen = !inline || expandedContext === context;
  const confirmMine = Boolean(confirmation && confirmation.context === context
    && confirmation.comparisonVersion === comparisonVersion && comparisonReady);

  async function adopt(choice, authorizedContext = context, authorizedVersion = comparisonVersion, authorization = null) {
    const current = latest.current;
    if (!mountedRef.current || current.context !== authorizedContext || current.comparisonVersion !== authorizedVersion
      || current.learning.loading || current.learning.saving || !current.learning.conflict
      || !current.learning.conflict.current?.progress || requestRef.current?.context === authorizedContext
      || choice === "mine" && (!authorization || current.confirmation !== authorization)) return;
    const request = { context: authorizedContext };
    requestRef.current = request;
    setResolvingContext(authorizedContext);
    setActionError(null);
    try {
      const adopted = await current.learning.resolveConflict(choice);
      if (adopted && mountedRef.current && latest.current.context === authorizedContext && requestRef.current === request) {
        setConfirmation(null);
        setExpandedContext(null);
      }
    } catch {
      if (mountedRef.current && latest.current.context === authorizedContext && requestRef.current === request) {
        setActionError({ context: authorizedContext, message: "暂时无法处理学习位置，待保存记录仍保留。请重新读取后再试。" });
      }
    } finally {
      if (requestRef.current === request) requestRef.current = null;
      if (mountedRef.current && latest.current.context === authorizedContext) setResolvingContext(null);
    }
  }
  const stateText = learning.loading ? "正在读取学习记录…" : learning.saving ? "正在保存学习位置…"
    : learning.pending ? "有待同步的学习记录" : progress?.last_studied_at ? "学习位置已保存" : "阅读和播放后会保存学习位置";
  const completionText = progress?.completed ? "已标记学完" : "标记已学完";
  const compactCompletionText = progress?.completed ? "已学完" : "学完";
  const stateTone = learning.pending || learning.error || learning.storageError || conflict ? "is-attention"
    : learning.loading || learning.saving ? "is-busy" : "is-saved";
  const pendingComparison = !comparisonReady || learning.loading;
  const conflictStatus = pendingComparison ? learning.loading ? "正在读取双方学习位置…" : "学习位置需要重新读取" : "学习位置需要确认";
  const comparisonContent = conflict ? <div id={comparisonId} role="region" aria-label="学习位置冲突比较" className="workspace-learning-conflict-details">
    {actionError?.context === context ? <p role="alert" className="text-xs leading-relaxed text-warning">{actionError.message}</p> : null}
    {pendingComparison ? <>
      <p role="status">{learning.loading ? "正在读取双方记录，待保存位置仍保留。" : "还未读到可比较的服务器记录，待保存位置仍保留。"}</p>
      {!learning.loading ? <button type="button" disabled={busy} onClick={() => void learning.retry()} className="workspace-learning-small-action"><RefreshCw size={12} aria-hidden="true" />重新读取学习记录</button> : null}
    </> : <>
      <p role="alert" className="text-xs leading-relaxed text-warning">{learning.error || "学习位置与服务器记录不同。请比较后明确选择；不会自动覆盖任一方。"}</p>
      <div className="workspace-learning-conflict-values">
        <p><span className="font-medium text-body">服务器记录：</span>{describe(server, conflict.fields, learning.pendingFields)}</p>
        <p><span className="font-medium text-body">我的待保存记录：</span>{describe(progress, conflict.fields, learning.pendingFields)}</p>
      </div>
      <p className="workspace-learning-conflict-help">采用服务器记录会放弃本机待保存的位置和完成状态；保留我的记录需要再次确认。</p>
      <div className="workspace-learning-conflict-actions">
        <button type="button" disabled={busy} onClick={() => void adopt("server")} className="workspace-learning-small-action">采用服务器记录</button>
        {conflict.code === "learning_content_changed" && onReloadContent
          ? <button type="button" disabled={busy} onClick={() => { void onReloadContent(); void learning.retry(); }} className="workspace-learning-small-action">重新读取课程</button>
          : <button type="button" disabled={busy || conflict.code === "learning_content_changed"} onClick={() => setConfirmation({ context, comparisonVersion })} className="workspace-learning-small-action">保留我的记录</button>}
      </div>
    </>}
  </div> : null;

  return <section className={`workspace-learning-progress ${inline ? "workspace-learning-progress--inline" : ""} ${className}`} aria-label="本课学习记录">
    <div className="workspace-learning-progress-row">
      {inline ? <p role="status" className={`sr-only workspace-learning-sync-state ${stateTone}`} title={stateText}>{stateText}</p>
        : <p role="status" className="min-w-0 text-xs text-faint">{stateText}</p>}
      <div className="workspace-learning-progress-actions">
      {children}
      <button type="button" disabled={!learning.ready || busy} aria-pressed={progress?.completed === true}
        aria-label={completionText} aria-describedby={completionDescriptionId} title="学完由你确认，生成资料或播完视频不会自动标记"
        onClick={() => { learning.setCompleted(!progress?.completed); void learning.save(); }}
        className={`workspace-learning-completed ${progress?.completed ? "is-completed" : ""}`}>
        {inline
          ? <span className={`workspace-learning-complete-mark ${stateTone} ${progress?.completed ? "is-completed" : ""}`} aria-hidden="true"><Check size={10} strokeWidth={2.2} /></span>
          : <Check size={13} aria-hidden="true" />}
        <span aria-hidden="true">{inline ? compactCompletionText : completionText}</span>
      </button>
      </div>
    </div>
    <p id={completionDescriptionId} className="sr-only">学完由你确认；资料生成或视频播完不会自动标记。</p>
    {learning.storageError ? <p role="alert" className="workspace-learning-storage-warning">{learning.storageError}</p> : null}
    {conflict ? <div className={`workspace-learning-conflict ${inline ? "workspace-learning-conflict--inline" : ""}`}>
      {inline ? <div className="workspace-learning-conflict-summary">
        <span role="status">{conflictStatus}</span>
        <button ref={comparisonTrigger} type="button" aria-expanded={comparisonOpen} aria-controls={comparisonOpen ? comparisonId : undefined} aria-haspopup="dialog"
          onClick={() => setExpandedContext(context)}>
          {pendingComparison ? "查看同步状态" : "比较并处理"}<Plus size={12} aria-hidden="true" />
        </button>
      </div> : null}
      {inline ? <WorkspaceDialog open={comparisonOpen} title="比较学习位置" description="待保存位置仍在，关闭这里只会收起，不会替你选择。"
        onClose={() => { if (latest.current.context === context) setExpandedContext(null); }} returnFocusRef={comparisonTrigger} className="max-w-lg">
        {comparisonContent}
      </WorkspaceDialog> : comparisonContent}
    </div> : learning.error ? <div className="mt-2 space-y-2">
      <p role="alert" className="text-xs leading-relaxed text-warning">{learning.error}</p>
      <button type="button" disabled={busy} onClick={() => void learning.retry()} className="workspace-learning-small-action"><RefreshCw size={12} aria-hidden="true" />{learning.pending ? "重试同步" : "重新读取"}</button>
    </div> : null}
    <WorkspaceConfirmDialog open={confirmMine} title="保留我的学习记录？"
      description="将重新比较服务器最新版本，再保存你的待保存位置和手动完成状态。若比较期间出现新的学习活动，会保留记录并要求重新比较。"
      confirmLabel="确认保留我的记录" pending={busy} onConfirm={() => { if (confirmMine) void adopt("mine", confirmation.context, confirmation.comparisonVersion, confirmation); }}
      onCancel={() => { if (latest.current.context === context) setConfirmation(null); }} />
  </section>;
}

function describe(progress, fields = [], pendingFields = {}) {
  const names = new Set([...(Array.isArray(fields) ? fields : []), ...Object.keys(pendingFields ?? {})]);
  const details = [];
  if (progress.last_tool === "preview" || names.has("position_seconds")) details.push(`看课 ${formatTimestamp(progress.position_seconds ?? 0)}`);
  const readingTools = new Set([...names].filter(name => name.startsWith("reading.")).map(name => name.slice(8)));
  if (progress.last_tool !== "preview") readingTools.add(progress.last_tool);
  for (const tool of readingTools) {
    if (!["ai-summary", "overview"].includes(tool)) continue;
    const position = progress.reading?.[tool];
    details.push(position ? `${TOOL_LABELS[tool]}：${position.anchor_label || "未命名小节"}（节内 ${Math.round((position.offset_ratio ?? 0) * 100)}%）`
      : `${TOOL_LABELS[tool]}：未记录阅读位置`);
  }
  if (names.has("last_tool") || !details.length) details.push(`最近使用：${TOOL_LABELS[progress.last_tool] ?? "课程"}`);
  details.push(progress.completed ? "已手动标记学完" : "尚未标记学完");
  return details.join(" · ");
}
