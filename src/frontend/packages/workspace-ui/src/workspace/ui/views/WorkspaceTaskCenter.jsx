import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, RefreshCw, Square } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { WorkspaceDialog } from "../shared/WorkspaceDialog";
import { WorkspaceConfirmDialog } from "../shared/WorkspaceConfirmDialog";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceFeatureGuide } from "../shared/WorkspaceFeatureGuide";
import { createVisiblePoller } from "../../../shared/lib/visiblePoller";
import { TASK_OPERATION_LABELS, TASK_STATUS_LABELS, TASK_VIEW_CONTENT, TASK_VIEWS, safeTaskDetail, taskRecoveryAdvice, taskResource, validateTaskList } from "../../model/taskCenter";
import "./workspaceTaskCenter.css";

const ACTIVE = new Set(["queued", "running", "retrying", "waiting_children", "cancelling"]);
const PAGE_SIZE = 20;
const EMPTY_RESULT = { items: [], total: 0 };
const VIEW_NOTE = {
  active: "任务在后台继续执行，关闭窗口不会中断。完成后到「最近完成」打开结果。",
  attention: "查看原因后回到原课程处理。打开课程不会重新下载或生成。",
  completed: "结果已保存，打开原页面即可读取；不需要重新生成。",
};
const GUIDE_STEPS = [
  { title: "先添加视频", description: "到课程库添加链接或视频，在课程中开始下载、转写或生成内容。这里负责查看进度。" },
  { title: "让任务在后台继续", description: "在「进行中」看当前步骤。关闭这个窗口不会中断任务，需要停止时再选择取消。" },
  { title: "完成后打开结果", description: "到「最近完成」打开课节继续学习；失败或取消的任务在「需要处理」中查看原因。" },
];

function taskDate(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN") : null;
}

export function WorkspaceTaskCenter({ open, onClose, library, onOpenResource, onOpenSettings, returnFocusRef,
  onStartLearning, startLearningLabel = "去课程库添加视频" }) {
  const { api } = useWorkspaceRuntime();
  const [view, setView] = useState("active");
  const [offset, setOffset] = useState(0);
  const [snapshot, setSnapshot] = useState(null);
  const [cancellation, setCancellation] = useState(null);
  const [revision, setRevision] = useState(0);
  const session = useMemo(() => ({ api, open, workspaceId: library?.workspace?.id }), [api, open, library?.workspace?.id]);
  const cancelTarget = cancellation?.session === session ? cancellation.task : null;
  const cancelling = cancellation?.session === session && cancellation.pending;
  const query = useMemo(() => ({ api, open, view, offset, revision, workspaceId: library?.workspace?.id }),
    [api, open, view, offset, revision, library?.workspace?.id]);
  const { result, loading, error } = snapshot?.query === query ? snapshot : { result: EMPTY_RESULT, loading: true, error: null };
  const pollerRef = useRef(null);
  const scrollRef = useRef(null);
  const sessionRef = useRef(null);
  sessionRef.current = open ? session : null;
  const cancellationRef = useRef(null);
  const copy = TASK_VIEW_CONTENT[view];
  const empty = !loading && !error && result.items.length === 0;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [open, view, offset]);

  useEffect(() => {
    sessionRef.current = open ? session : null;
    setCancellation(null);
    return () => { if (sessionRef.current === session) sessionRef.current = null; };
  }, [session]);

  useEffect(() => {
    if (!open) return;
    setSnapshot({ query, result: EMPTY_RESULT, loading: true, error: null });
    const poller = createVisiblePoller({
      read: async () => validateTaskList(await api.loadJobs({ scope: "workspace", view, offset, limit: PAGE_SIZE })),
      onResult(payload) {
        if (offset > 0 && offset >= payload.total) {
          setOffset(Math.max(0, Math.ceil(payload.total / PAGE_SIZE) - 1) * PAGE_SIZE);
          return;
        }
        setSnapshot({ query, result: payload, loading: false, error: null });
      },
      onError(failure) {
        setSnapshot(current => current?.query === query
          ? { ...current, error: failure?.message || "任务列表暂时无法读取，请重试。", loading: false } : current);
      },
      isActive: payload => payload.items.some(task => ACTIVE.has(task.status)), activeInterval: 3000, idleInterval: 30000,
    });
    pollerRef.current = poller;
    return () => { poller.stop(); pollerRef.current = null; };
  }, [api, open, view, offset, revision, query]);

  function changeView(nextView) {
    setView(nextView);
    setOffset(0);
  }

  async function confirmCancellation() {
    if (sessionRef.current !== session || !cancelTarget || cancellationRef.current === session) return;
    cancellationRef.current = session;
    setCancellation(current => current?.session === session ? { ...current, pending: true } : current);
    try {
      await api.cancelDurableJob(cancelTarget.job_id);
      if (sessionRef.current !== session) return;
      setCancellation(null);
      pollerRef.current?.refresh();
    } catch (failure) {
      if (sessionRef.current === session) setSnapshot(current => current?.query === query
        ? { ...current, error: failure?.message || "取消请求未确认，请重新读取任务状态。" } : current);
    } finally {
      if (sessionRef.current === session) {
        cancellationRef.current = null;
        setCancellation(current => current?.session === session ? { ...current, pending: false } : current);
      }
    }
  }

  return <>
    <WorkspaceDialog open={open} onClose={onClose} title="下载与生成任务" description="查看视频下载、转写和生成进度。"
      returnFocusRef={returnFocusRef} className="workspace-task-center" headerClassName="workspace-task-center-header"
      bodyClassName="workspace-task-center-body" backdropClassName="workspace-task-backdrop">
      <div className="workspace-task-toolbar">
        <div className="workspace-task-filters" role="group" aria-label="任务筛选">
          {TASK_VIEWS.map(item => <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => changeView(item.id)}
            className="workspace-task-filter">{item.label}</button>)}
        </div>
        <div className="workspace-task-toolbar-meta">
          <span>{!loading && (!error || result.items.length > 0) ? `共 ${result.total} 项` : ""}</span>
          <button type="button" onClick={() => pollerRef.current?.refresh()} className="workspace-task-refresh"><RefreshCw size={14} aria-hidden="true" />刷新</button>
        </div>
      </div>
      <div ref={scrollRef} className="workspace-task-scroll">
      {error ? <div role="alert" className="workspace-task-read-error"><p>{safeTaskDetail(error)}</p><button type="button" onClick={() => setRevision(value => value + 1)}>重新读取</button></div> : null}
      {loading ? <p role="status" className="py-10 text-center text-sm text-faint">正在读取任务…</p> : null}
      {empty ? <div className="workspace-task-empty">
        <p className="workspace-task-empty-title">{copy.emptyTitle}</p>
        <p className="workspace-task-empty-description">{copy.emptyDescription}</p>
        <div className="workspace-task-actions">
          {onStartLearning ? <button type="button" onClick={onStartLearning} disabled={cancelling} className="workspace-task-action workspace-task-action--primary">{startLearningLabel}<ArrowRight size={14} aria-hidden="true" /></button> : null}
          <button type="button" onClick={() => changeView(copy.nextView)} className="workspace-task-action">{copy.nextLabel}</button>
        </div>
      </div> : null}
      {result.items.length ? <p className="workspace-task-view-note">{VIEW_NOTE[view]}</p> : null}
      <div className="workspace-task-list">
        {result.items.map(task => {
          const resource = taskResource(task, library);
          const stage = task.latest_event;
          const progress = Number.isFinite(stage?.stage_progress) ? Math.max(0, Math.min(100, stage.stage_progress)) : null;
          const showProgress = ACTIVE.has(task.status) && task.status !== "waiting_children" && progress !== null;
          const modelTask = task.resource?.type === "model" || task.operation.startsWith("prepare_");
          const createdAt = taskDate(task.created_at);
          const title = resource?.title ?? (modelTask ? "本地模型" : task.resource?.type === "workspace" ? "工作区检索" : "课程处理");
          const showAdvice = !["queued", "running", "succeeded"].includes(task.status) || Boolean(task.failure_code || task.failure_detail);
          return <article key={task.job_id} className="workspace-task-item" data-status={task.status}>
            <div className="workspace-task-item-heading">
              <div className="workspace-task-item-meta"><p>{TASK_OPERATION_LABELS[task.operation] ?? "后台任务"}{resource?.seriesTitle ? ` · ${resource.seriesTitle}` : ""}</p>
                <span className="workspace-task-status">{TASK_STATUS_LABELS[task.status] ?? "状态待确认"}</span></div>
              <h4>{title}</h4>
            </div>
            {ACTIVE.has(task.status) && (stage?.detail || showProgress) ? <div className="workspace-task-stage">
              <div className="workspace-task-stage-label"><p>{stage?.detail ? safeTaskDetail(stage.detail) : "当前阶段"}</p>{showProgress ? <span>本阶段 {Math.round(progress)}%</span> : null}</div>
              {showProgress ? <progress value={progress} max={100} aria-label={`${title}的本阶段进度`} /> : null}
            </div> : null}
            <div className="workspace-task-item-footer">
              <div className="workspace-task-actions">
                {resource ? <button type="button" onClick={() => onOpenResource?.({ ...resource, task })} disabled={!onOpenResource}
                  className="workspace-task-action">{task.status === "succeeded" ? <Check size={14} aria-hidden="true" /> : null}{task.status === "succeeded" ? "打开结果" : "回到原课程"}<ArrowRight size={14} aria-hidden="true" /></button>
                  : modelTask ? <button type="button" disabled={!onOpenSettings} className="workspace-task-action" onClick={() => onOpenSettings?.("ai")}>检查模型设置</button>
                  : task.operation === "refresh_rag_index" ? <button type="button" disabled={!onOpenSettings} className="workspace-task-action" onClick={() => onOpenSettings?.("network")}>检查检索设置</button>
                  : onStartLearning ? <button type="button" className="workspace-task-action" onClick={onStartLearning}>{startLearningLabel}</button> : null}
                {ACTIVE.has(task.status) && task.status !== "cancelling" ? <button type="button" disabled={cancelling} onClick={() => setCancellation({ session, task, pending: false })} className="workspace-task-action workspace-task-action--quiet"><Square size={12} aria-hidden="true" />取消</button> : null}
              </div>
              {createdAt ? <time dateTime={task.created_at}>{createdAt}</time> : null}
            </div>
            {showAdvice ? <p className="workspace-task-advice">{taskRecoveryAdvice(task)}</p> : null}
            {task.failure_detail ? <div className="workspace-task-failure"><p className="workspace-task-failure-label">{task.status === "failed" ? "失败原因" : "最近的问题"}</p><p>{safeTaskDetail(task.failure_detail)}</p></div> : null}
            <WorkspaceDisclosure label="任务详情" className="workspace-task-details">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                <dt className="text-faint">任务编号</dt><dd className="break-all font-mono text-subtle">{task.job_id}</dd>
                {Number.isSafeInteger(task.attempt_count) && task.attempt_count > 0 ? <><dt className="text-faint">执行记录</dt><dd>第 {task.attempt_count} 次尝试</dd></> : null}
                {stage?.stage ? <><dt className="text-faint">最近步骤</dt><dd className="break-words">{safeTaskDetail(stage.detail || stage.stage)}</dd></> : null}
                {task.failure_code ? <><dt className="text-faint">问题代码</dt><dd className="break-all font-mono">{safeTaskDetail(task.failure_code)}</dd></> : null}
              </dl>
            </WorkspaceDisclosure>
          </article>;
        })}
      </div>
      {result.total > PAGE_SIZE ? <div className="workspace-task-pagination"><span>{offset + 1}–{Math.min(offset + result.items.length, result.total)} / {result.total}</span><div className="workspace-task-actions"><button type="button" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))} className="workspace-task-action">上一页</button><button type="button" disabled={offset + PAGE_SIZE >= result.total} onClick={() => setOffset(value => value + PAGE_SIZE)} className="workspace-task-action">下一页</button></div></div> : null}
      {result.items.length && onStartLearning ? <button type="button" onClick={onStartLearning} disabled={cancelling} className="workspace-task-action workspace-task-start">{startLearningLabel}<ArrowRight size={14} aria-hidden="true" /></button> : null}
      <WorkspaceFeatureGuide title="从添加视频到开始学习" steps={GUIDE_STEPS}
        description="任务记录保留在这里，关闭窗口后也能回来查看。这里不会重复提交下载或生成。" />
      </div>
    </WorkspaceDialog>
    <WorkspaceConfirmDialog open={open && Boolean(cancelTarget)} title="取消这项任务？" description="请求取消后，需要等后台实际停止。已有成功结果不会删除；整套课程任务会取消它所属的子任务。"
      confirmLabel="请求取消" cancelLabel="继续执行" pending={cancelling} onCancel={() => { if (sessionRef.current === session && !cancelling) setCancellation(null); }} onConfirm={confirmCancellation} />
  </>;
}
