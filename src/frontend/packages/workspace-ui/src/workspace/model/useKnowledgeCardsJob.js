import { useEffect } from "react";

export function useKnowledgeCardsJob({ api, dispatch, job }) {
  useEffect(() => {
    if (!job?.jobId || job.syncPaused) return undefined;
    const scope = { seriesId: job.seriesId, videoId: job.videoId, operationId: job.operationId, jobId: job.jobId };
    let stopped = false;
    let polling = false;
    let completed = job.snapshot?.status === "completed";
    let timer;
    let unsubscribe;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
    const pause = (message) => {
      stop();
      dispatch({ type: "knowledge_cards_sync_paused", ...scope, completed, message });
    };
    const poll = async () => {
      if (stopped || polling) return;
      polling = true;
      window.clearTimeout(timer);
      try {
        if (!completed) {
          let snapshot;
          try {
            snapshot = await api.loadJob(job.jobId);
          } catch (error) {
            if (!completed) throw error;
          }
          if (stopped) return;
          if (!completed) {
            if (["failed", "cancelled"].includes(snapshot.status)) {
              stop();
              dispatch({ type: "knowledge_cards_generation_failed", ...scope, status: snapshot.status,
                message: snapshot.failure_detail || snapshot.error || snapshot.detail || (snapshot.status === "cancelled" ? "知识卡片生成已取消" : "知识卡片生成失败") });
              return;
            }
            completed ||= ["completed", "succeeded"].includes(snapshot.status);
            dispatch({ type: "knowledge_cards_generation_progress_updated", ...scope,
              snapshot: { ...snapshot, status: completed ? "completed" : snapshot.status } });
          }
        }
        if (completed) {
          const cards = await api.loadVideoKnowledgeCards(job.seriesId, job.videoId);
          if (stopped) return;
          if (!cards) throw new Error("暂未读取到已生成的知识卡片");
          stop();
          dispatch({ type: "knowledge_cards_loaded", ...scope, cards, feedbackTone: "success",
            feedbackMessage: cards.cards?.length ? `已生成 ${cards.cards.length} 张知识卡片` : "知识卡片已生成，但这次没有抽取出稳定卡片" });
        }
      } catch (error) {
        if (stopped) return;
        if (completed) {
          pause(`知识卡片已生成，但结果暂时无法读取：${error instanceof Error ? error.message : "连接中断"}。可重新读取结果。`);
          return;
        }
        if ([401, 403, 404].includes(error?.status)) {
          pause(error.status === 404 ? "暂时无法找到原知识卡片任务，可重新检查任务。" : "暂时无法访问原知识卡片任务，请恢复访问权限后重新检查。" );
          return;
        }
        dispatch({ type: "knowledge_cards_generation_progress_updated", ...scope,
          snapshot: { ...job.snapshot, status: "running", connectionLost: true, detail: "连接暂时中断，正在同步原任务状态" } });
      } finally {
        polling = false;
        if (!stopped) timer = window.setTimeout(poll, 4000);
      }
    };
    if (!completed) {
      try {
        unsubscribe = api.subscribeDurableJobProgress?.(job.jobId, (snapshot) => {
          if (stopped) return;
          if (completed) {
            void poll();
            return;
          }
          if (["failed", "cancelled"].includes(snapshot.status)) {
            stop();
            dispatch({ type: "knowledge_cards_generation_failed", ...scope, status: snapshot.status,
              message: snapshot.error || snapshot.detail || (snapshot.status === "cancelled" ? "知识卡片生成已取消" : "知识卡片生成失败") });
            return;
          }
          if (["completed", "succeeded"].includes(snapshot.status)) completed = true;
          dispatch({ type: "knowledge_cards_generation_progress_updated", ...scope,
            snapshot: { ...snapshot, status: completed ? "completed" : snapshot.status } });
          if (snapshot.connectionLost || ["completed", "succeeded", "failed", "cancelled"].includes(snapshot.status)) void poll();
        });
        if (stopped) unsubscribe?.();
      } catch {}
    }
    void poll();
    return stop;
  }, [api, dispatch, job?.jobId, job?.operationId, job?.seriesId, job?.videoId, job?.readRevision, job?.syncPaused]);
}
