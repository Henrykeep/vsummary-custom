import { useEffect, useRef } from "react";
import { buildVideoKey } from "./workspaceControllerUtils";
import { readVideoContent } from "./videoContentReads";
import { normalizeAiSummaryPipeline } from "./aiSummaryPipeline";

export function useAiSummaryJob({ api, dispatch, job, contentReadScope }) {
  const currentReadScope = useRef(contentReadScope);
  currentReadScope.current = contentReadScope;
  useEffect(() => {
    if (!job?.jobId || (job.phase && job.phase !== "confirmed")) return undefined;
    const { seriesId, videoId, jobId } = job;
    const scope = { seriesId, videoId };
    const videoKey = buildVideoKey(seriesId, videoId);
    let stopped = false;
    let polling = false;
    let completed = false;
    let summaryLoaded = false;
    let mindmapLoaded = false;
    let cardsLoaded = false;
    let latestPipeline = null;
    let timer;
    let unsubscribe;
    let progressRevision = 0;
    let latestSequence = -1;
    const notice = (message) => {
      if (!stopped) dispatch({ type: "ai_summary_sync_pending", ...scope, message });
    };
    const updatePipeline = (snapshot) => {
      if (stopped || !snapshot) return null;
      if (!snapshot.pipeline && !latestPipeline) return null;
      latestPipeline = normalizeAiSummaryPipeline(snapshot, latestPipeline);
      if (latestPipeline) {
        dispatch({ type: "ai_summary_pipeline_updated", videoKey, pipeline: latestPipeline });
      }
      return latestPipeline;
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
      dispatch({ type: "ai_summary_job_finished", ...scope, videoKey, jobId,
        ...(job.requestId ? { requestId: job.requestId } : {}) });
    };
    const pause = (phase, message) => {
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe?.();
      dispatch({ type: "ai_summary_operation_updated", videoKey, expected: job, patch: { phase, message } });
      dispatch({ type: "ai_summary_generation_paused", ...scope });
    };
    const syncCompletedChildren = async (pipeline) => {
      if (!pipeline || stopped) return;
      const mindmapStage = pipeline.stages?.find((stage) => stage.id === "mindmap");
      const cardsStage = pipeline.stages?.find((stage) => stage.id === "knowledge_cards");
      if (mindmapStage?.status === "succeeded" && !mindmapLoaded && typeof api.loadVideoMindmap === "function") {
        mindmapLoaded = true;
        try {
          const mindmap = await api.loadVideoMindmap(seriesId, videoId);
          if (!stopped && mindmap) {
            dispatch({ type: "mindmap_generation_succeeded", seriesId, videoId, mindmap });
            void readVideoContent({ api, dispatch, ...currentReadScope.current, ...scope, parts: ["tools"] });
          }
        } catch {
          mindmapLoaded = false;
        }
      }
      if (cardsStage?.status === "succeeded" && !cardsLoaded && typeof api.loadVideoKnowledgeCards === "function") {
        cardsLoaded = true;
        try {
          const cards = await api.loadVideoKnowledgeCards(seriesId, videoId);
          if (!stopped && cards) {
            dispatch({ type: "knowledge_cards_loaded", seriesId, videoId, knowledgeCards: cards });
            void readVideoContent({ api, dispatch, ...currentReadScope.current, ...scope, parts: ["tools"] });
          }
        } catch {
          cardsLoaded = false;
        }
      }
    };
    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      window.clearTimeout(timer);
      const requestRevision = progressRevision;
      try {
        let pipeline = latestPipeline;
        if (!completed || (latestPipeline && !latestPipeline.complete)) {
          const snapshot = await api.loadJob(jobId);
          if (stopped) return;
          pipeline = updatePipeline(snapshot);
          if (!completed) {
            if (snapshot.status === "failed" || snapshot.status === "cancelled") {
              if (Number.isInteger(snapshot.result_content_version)) {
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
        }
        if (completed && !summaryLoaded) {
          const summary = await api.loadVideoAiSummary(seriesId, videoId);
          if (!summary) throw new Error("生成结果暂未读取到");
          if (stopped) return;
          summaryLoaded = true;
          dispatch({ type: "ai_summary_loaded", ...scope, summary });
          void readVideoContent({ api, dispatch, ...currentReadScope.current, ...scope, parts: ["tools"] });
        }
        if (completed) {
          if (pipeline) {
            await syncCompletedChildren(pipeline);
            if (stopped) return;
            if (pipeline.complete) {
              finish();
            }
          } else {
            finish();
          }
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
          updatePipeline(snapshot);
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
