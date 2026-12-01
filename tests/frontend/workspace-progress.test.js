import { describe, expect, it, vi } from "vitest";

import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";

describe("durable generation progress", () => {
  async function loadSnapshot(snapshot) {
    const transport = {
      fetch: vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ job_id: "job-1", snapshot }),
      }),
    };
    const api = createWorkspaceApi(transport);
    return (await api.loadVideoGenerationStatus("series-1", "video-1")).snapshot;
  }

  it("keeps an explicitly unknown stage separate from overall progress", async () => {
    const snapshot = await loadSnapshot({ status: "running", stage: "summarize", stage_progress: null, progress: 75, job_progress: 75 });

    expect(snapshot.stageProgress).toBeNull();
    expect(snapshot.jobProgress).toBe(75);
    expect(snapshot.progress).toBe(75);
  });

  it("accepts camel-case unknown progress without inventing a percentage", async () => {
    const snapshot = await loadSnapshot({ status: "running", stage: "summarize", stageProgress: null, progress: 60, jobProgress: 60 });

    expect(snapshot.stageProgress).toBeNull();
    expect(snapshot.progress).toBe(60);
  });

  it("preserves the fallback for older payloads with no stage-progress field", async () => {
    const snapshot = await loadSnapshot({ status: "running", stage: "transcribe", progress: 50 });

    expect(snapshot.stageProgress).toBe(50);
    expect(snapshot.progress).toBe(50);
  });

  it("exposes attempts and the committed content version without changing progress", async () => {
    const snapshot = await loadSnapshot({
      status: "retrying",
      stage: "retrying",
      progress: 78,
      attempt_count: 2,
      max_attempts: 3,
      result_content_version: 7,
    });

    expect(snapshot.attemptCount).toBe(2);
    expect(snapshot.maxAttempts).toBe(3);
    expect(snapshot.resultContentVersion).toBe(7);
    expect(snapshot.progress).toBe(78);
  });

  it.each([undefined, null, 5])("restores a batch queue with progress %s without reading an absent queue", (progress) => {
    const initial = createInitialWorkspaceState({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
    const restored = workspaceReducer(initial, {
      type: "generation_status_loaded",
      mode: "series",
      seriesId: "series-1",
      taskKey: "series:series-1",
      jobId: "batch-1",
      snapshot: { status: "running", total: 3, progress },
    });
    expect(restored.seriesGenerationQueue.total).toBe(3);
    expect(restored.seriesGenerationQueue.progress).toBe(progress ?? null);
    expect(restored.seriesGenerationQueue.status).toBe("running");
  });
});
