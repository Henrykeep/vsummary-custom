import { useEffect, useRef } from "react";
import { buildVideoKey } from "./workspaceControllerUtils";
import { readVideoContent } from "./videoContentReads";

export function useAiSummaryJob({ api, dispatch, job, contentReadScope }) {
  const currentReadScope = useRef(contentReadScope);
  currentReadScope.current = contentReadScope;
  useEffect(() => {
    if (!job?.jobId || (job.phase && job.phase !== "confirmed")) return undefined;
    const { seriesId, videoId, jobId } = job;
    const scope = { seriesId, videoId };
    let stopped = false;
    let polling = false;
    let completed = false;
    let timer;
    let unsubscribe;
    let progressRevision = 0;
    let latestSequence = -1;
    const notice = (message) => {
      if (!stopped) dispatch({ type: "ai_summary_sync_pending", ...scope, message });
    };
    const progressNotice = (snapshot, fallback) => {
      const event = snapshot.latest_event ?? snapshot;
      if (Number.isInteger(event.sequence)) {
        if (event.sequence < latestSequence) return false;
        latestSequence = event.sequence;
      }
      const detail = typeof event.detail === "string" ? event.detail.trim() : "";
      if (detail || fallback) notice(detail || fallback);
      return true;
    };
    const finish = () => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe?.();
      dispatch({ type: "ai_summary_job_finished", ...scope, videoKey: buildVideoKey(seriesId, videoId), jobId,
        ...(job.requestId ? { requestId: job.requestId } : {}) });
    };
    const pause = (phase, message) => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe?.();
      dispatch({ type: "ai_summary_operation_updated", videoKey: buildVideoKey(seriesId, videoId), expected: job, patch: { phase, message } });
      dispatch({ type: "ai_summary_generation_paused", ...scope });
    };
    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      window.clearTimeout(timer);
      const requestRevision = progressRevision;
      try {
        if (!completed) {
          const snapshot = await api.loadJob(jobId);
          if (stopped) return;
          if (snapshot.status === "failed" || snapshot.status === "cancelled") {
            if (Number.isInteger(snapshot.result_content_version)) {
              // The core note can commit before an optional follow-up is
              // cancelled or fails. Re-read the published version instead of
              // leaving the reader on stale content.
              completed = true;
              notice("正文已经保存，正在重新读取；无需再次生成。");
            } else {
              finish();
              const eventDetail = snapshot.status !== "cancelled" || snapshot.latest_event?.stage === "cancelled"
                ? snapshot.latest_event?.detail : null;
              const failureDetail = [snapshot.failure_detail, snapshot.error, eventDetail, snapshot.status === "cancelled" ? null : snapshot.detail]
                .find((message) => typeof message === "string" && message.trim());
              dispatch({ type: "ai_summary_generation_failed", ...scope, message: failureDetail?.trim() || (snapshot.status === "cancelled" ? "AI 概括已取消" : "AI 概括生成失败") });
              return;
            }
          }
          if (snapshot.status !== "failed" && snapshot.status !== "cancelled") {
            completed = snapshot.status === "succeeded" || snapshot.status === "completed";
          }
          if (!completed && requestRevision === progressRevision) progressNotice(snapshot, "正在生成 AI 概括，可切换页面，返回后继续同步。");
        }
        if (completed) {
          const summary = await api.loadVideoAiSummary(seriesId, videoId);
          if (!summary) throw new Error("生成结果暂未读取到");
          if (stopped) return;
          finish();
          dispatch({ type: "ai_summary_loaded", ...scope, summary });
          void readVideoContent({ api, dispatch, ...currentReadScope.current, ...scope, parts: ["tools"] });
        }
      } catch (error) {
        if (stopped) return;
        if (error?.status === 401 || error?.status === 403) {
          pause("forbidden", "当前账号或权限无法读取任务。请恢复登录或权限后重新检查；自动同步已暂停，不会重新生成。");
          return;
        }
        if (error?.status >= 400 && error.status < 500 && ![408, 429].includes(error.status)) {
          pause("invalid", completed
            ? "任务已结束，但概括结果不可读取。自动同步已暂停；可重新检查，或确认后仅清除本地恢复记录。"
            : "任务不存在或已无法访问（可能已清理或切换了账号）。自动同步已暂停；可重新检查，或确认后仅清除本地恢复记录。");
          return;
        }
        if (completed || requestRevision === progressRevision) {
          notice(completed
            ? "任务已完成，正在重新读取概括；不会重复调用 AI，请勿重新生成。"
            : "连接暂时中断，正在同步任务状态；不会重复提交生成请求。");
        }
      } finally {
        polling = false;
        if (!stopped) timer = window.setTimeout(poll, 4000);
      }
    };
    try {
      unsubscribe = api.subscribeDurableJobProgress?.(jobId, (snapshot) => {
        if (stopped) return;
        if (snapshot.connectionLost || ["completed", "succeeded", "failed", "cancelled"].includes(snapshot.status)) void poll();
        else if (typeof snapshot.detail === "string" && snapshot.detail.trim()) {
          if (progressNotice(snapshot)) progressRevision += 1;
        }
      });
    } catch {
      notice("正在通过任务状态接口同步进度，无需重复提交。");
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); unsubscribe?.(); };
  }, [api, dispatch, job?.jobId, job?.requestId, job?.phase, job?.seriesId, job?.videoId]);
}
