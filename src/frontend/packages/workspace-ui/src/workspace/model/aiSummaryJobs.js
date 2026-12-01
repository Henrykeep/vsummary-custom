import { buildVideoKey } from "./workspaceControllerUtils";

const STORAGE_KEY = "vsummary.ai-summary.pending";
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHASES = new Set(["uncertain", "confirmed", "invalid", "forbidden", "rejected"]);

export function loadAiSummaryJobs(storage) {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY));
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([key, job]) => job
      && [job.seriesId, job.videoId].every((item) => typeof item === "string" && item.length > 0)
      && key === buildVideoKey(job.seriesId, job.videoId)
      && ((typeof job.jobId === "string" && job.jobId.length > 0)
        || (REQUEST_ID_PATTERN.test(job.requestId ?? "") && typeof job.template === "string" && job.template.length > 0))
      && (job.phase == null || PHASES.has(job.phase))));
  } catch {
    return {};
  }
}

export function persistAiSummaryJobs(storage, jobs) {
  try {
    if (Object.keys(jobs).length) {
      const serialized = JSON.stringify(jobs);
      storage.setItem(STORAGE_KEY, serialized);
      return storage.getItem(STORAGE_KEY) === serialized;
    }
    storage.removeItem(STORAGE_KEY);
    return storage.getItem(STORAGE_KEY) == null;
  } catch {
    return false;
  }
}

export function matchesAiSummaryOperation(current, expected) {
  if (!current || !expected) return false;
  return expected.requestId ? current.requestId === expected.requestId : Boolean(expected.jobId && current.jobId === expected.jobId);
}

export function persistAiSummaryJobChange(storage, videoKey, operation, expected) {
  const jobs = loadAiSummaryJobs(storage);
  if (expected && jobs[videoKey] && !matchesAiSummaryOperation(jobs[videoKey], expected)) return { jobs, saved: false, matched: false };
  if (operation) jobs[videoKey] = operation;
  else delete jobs[videoKey];
  return { jobs, saved: persistAiSummaryJobs(storage, jobs), matched: true };
}
