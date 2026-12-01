import { useEffect, useRef, useState } from "react";

const QUERY_STATUSES = ["queued", "running", "retrying", "cancelling"];
const ACTIVE_STATUSES = new Set([...QUERY_STATUSES, "waiting_children"]);
const TERMINAL_STATUSES = new Set(["succeeded", "completed", "failed", "cancelled"]);
const PAGE_SIZE = 50;

export function useActiveVideoJobs(api, enabled, onJobFinished) {
  const [jobs, setJobs] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");
  const finishedRef = useRef(onJobFinished);
  finishedRef.current = onJobFinished;

  useEffect(() => {
    setJobs([]);
    setNotice("");
    setSyncing(false);
    if (!enabled || typeof api.loadJobs !== "function") return undefined;
    let stopped = false;
    let timer;
    const tracked = new Map();
    const terminalIds = new Set();
    const publish = () => {
      if (!stopped) setJobs([...tracked.values()]);
    };
    const remember = (snapshot, fallback) => {
      const jobId = snapshot?.job_id ?? fallback?.job_id;
      if (!jobId || terminalIds.has(jobId)) return;
      const previous = tracked.get(jobId) ?? fallback;
      const next = { ...previous, ...snapshot, job_id: jobId, verificationPending: false };
      if (next.resource?.type !== "video" || !ACTIVE_STATUSES.has(next.status)) return;
      if (previous?.status === "cancelling") next.status = "cancelling";
      tracked.set(jobId, next);
    };
    const tick = async () => {
      if (stopped) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        timer = setTimeout(tick, 20000);
        return;
      }
      setSyncing(true);
      const seen = new Set();
      let incomplete = false;
      let unverified = false;
      let finished = false;
      await Promise.all(QUERY_STATUSES.map(async (status) => {
        let offset = 0;
        const pageIds = new Set();
        try {
          while (!stopped) {
            const response = await api.loadJobs({ status, offset, limit: PAGE_SIZE });
            if (stopped) return;
            const items = response?.items;
            if (!Array.isArray(items)) throw new Error("活动任务列表格式无效");
            let added = 0;
            for (const snapshot of items) {
              if (!snapshot?.job_id) continue;
              if (!pageIds.has(snapshot.job_id)) added += 1;
              pageIds.add(snapshot.job_id);
              if (snapshot.resource?.type === "video" && ACTIVE_STATUSES.has(snapshot.status)) {
                seen.add(snapshot.job_id);
                remember(snapshot);
              }
            }
            publish();
            const total = Number.isInteger(response.total) && response.total >= 0 ? response.total : null;
            offset += items.length;
            const more = total == null ? items.length === PAGE_SIZE : offset < total;
            if (!more) {
              if (total != null && pageIds.size < total) incomplete = true;
              break;
            }
            if (!items.length || !added) throw new Error("活动任务分页尚未完整读取");
          }
        } catch {
          incomplete = true;
        }
      }));
      if (stopped) return;
      if (!incomplete) {
        const missing = [...tracked.values()].filter((job) => !seen.has(job.job_id));
        for (let offset = 0; offset < missing.length && !stopped; offset += 4) {
          await Promise.all(missing.slice(offset, offset + 4).map(async (previous) => {
            try {
              if (typeof api.loadJob !== "function") throw new Error("缺少任务状态接口");
              const snapshot = await api.loadJob(previous.job_id);
              if (stopped) return;
              if (snapshot?.job_id !== previous.job_id) throw new Error("任务编号未确认");
              if (TERMINAL_STATUSES.has(snapshot.status)) {
                tracked.delete(previous.job_id);
                terminalIds.add(previous.job_id);
                finished = true;
              } else if (ACTIVE_STATUSES.has(snapshot.status)) remember(snapshot, previous);
              else throw new Error("任务状态未确认");
            } catch {
              if (!stopped) {
                tracked.set(previous.job_id, { ...previous, verificationPending: true });
                unverified = true;
              }
            }
          }));
          publish();
        }
      }
      if (stopped) return;
      setNotice(incomplete ? "活动任务尚未完整同步，已保留已知任务，稍后自动重试；不要据此判断任务已结束。"
        : unverified ? "部分任务状态暂不可核验，仍保留在列表中；恢复连接后会继续确认。" : "");
      setSyncing(false);
      if (finished) finishedRef.current?.();
      timer = setTimeout(tick, incomplete || unverified ? 10000 : tracked.size ? 5000 : 20000);
    };
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [api, enabled]);

  return { jobs, syncing, notice };
}
