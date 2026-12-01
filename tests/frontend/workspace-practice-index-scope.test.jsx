import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPracticeApi } from "@workspace/workspace/model/practiceApi";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

const OWNER = { workspace_id: "workspace", actor_id: "student" };
const OTHER_OWNER = { workspace_id: "workspace", actor_id: "another-student" };
const QUESTION = { id: "question-1", type: "short_answer", prompt: "解释原理", max_score: 5 };
const DETAIL = { id: "set-1", scope: OWNER, source_version: 3, stale: false, questions: [QUESTION], attempts: [] };

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  const values = new Map();
  const storage = { values, getItem: vi.fn((key) => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn((key) => values.delete(key)) };
  const index = { scope: OWNER, sets: [{ id: DETAIL.id, source_version: 3, stale: false }], active_job_id: null,
    supported_question_types: ["short_answer"], supports_request_lookup: true };
  const api = { resourceUrl: (path) => `http://practice-index.test${path}`, loadVideoPractice: vi.fn().mockResolvedValue(index),
    loadPracticeSet: vi.fn().mockResolvedValue(DETAIL), loadPracticeAttempt: vi.fn(), loadJob: vi.fn().mockResolvedValue({ status: "running" }),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()), generateVideoPractice: vi.fn(), generatePracticeVariants: vi.fn(),
    submitPracticeAttempt: vi.fn(), cancelDurableJob: vi.fn(), lookupPracticeRequest: vi.fn(), deletePracticeSet: vi.fn() };
  const keys = getVideoPracticeStorageKeys(api, OWNER, "series", "video");
  const props = { api, storage, owner: OWNER, seriesId: "series", videoId: "video" };
  return { api, storage, index, keys, props };
}

afterEach(() => vi.restoreAllMocks());

describe("normal practice authenticated index", () => {
  it("forwards the exact expected owner pair and AbortSignal while forcing a read-only GET", async () => {
    const fetchJson = vi.fn().mockResolvedValue({ scope: OWNER, sets: [] });
    const signal = new AbortController().signal;
    await createPracticeApi(fetchJson).loadVideoPractice("系列", "视频", {
      expected_workspace_id: "😀".repeat(26), expected_actor_id: "😀".repeat(128),
    }, { signal, method: "POST", headers: { Accept: "application/json" } });
    const [url, options] = fetchJson.mock.calls[0];
    const parsed = new URL(url, "http://practice-index.test");
    expect(parsed.pathname).toBe(`/api/videos/${encodeURIComponent("系列")}/${encodeURIComponent("视频")}/practice`);
    expect(parsed.searchParams.get("expected_workspace_id")).toBe("😀".repeat(26));
    expect(parsed.searchParams.get("expected_actor_id")).toBe("😀".repeat(128));
    expect(options).toEqual({ signal, method: "GET", headers: { Accept: "application/json" } });
    await createPracticeApi(fetchJson).loadVideoPractice("series", "video");
    expect(fetchJson.mock.calls[1]).toEqual(["/api/videos/series/video/practice", { method: "GET" }]);
  });

  it.each(["unsupported", "unconfirmed-owner"])("does not initialize repeatedly or touch storage with a fresh %s practice API", (mode) => {
    const { api, storage, props } = fixture();
    let renders = 0;
    const mounted = renderHook(() => {
      renders += 1;
      if (renders > 10) throw new Error("inert practice initialization rendered repeatedly");
      return useVideoPractice({ ...props, api: mode === "unsupported" ? {} : { ...api }, owner: mode === "unconfirmed-owner" ? null : OWNER });
    });
    expect(renders).toBe(1);
    mounted.rerender();
    expect(renders).toBe(2);
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(mounted.result.current.loading).toBe(false);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(api.loadVideoPractice).not.toHaveBeenCalled();
  });

  it.each(["missing", "wrong"])("blocks a %s owner index before adopting a known pending job and allows an exact owner retry", async (mode) => {
    const { api, storage, index, keys, props } = fixture();
    const pending = { version: 2, scope: keys.scope, seriesId: "series", videoId: "video", kind: "generate", id: "original-job",
      requestId: "5783c535-0201-4fdb-956a-e486f0adb098", payload: { request_id: "5783c535-0201-4fdb-956a-e486f0adb098", question_count: 5 }, phase: "active" };
    const original = JSON.stringify(pending);
    storage.values.set(keys.pending, original);
    const unverified = deferred();
    api.loadVideoPractice.mockReturnValueOnce(unverified.promise);
    const mounted = renderHook(() => useVideoPractice(props));
    await waitFor(() => expect(api.loadVideoPractice).toHaveBeenCalledTimes(1));
    expect(api.loadJob).not.toHaveBeenCalled();
    expect(api.subscribeDurableJobProgress).not.toHaveBeenCalled();
    await act(async () => { unverified.resolve({ ...index, scope: mode === "missing" ? undefined : OTHER_OWNER,
      active_job_id: "foreign-job", supported_question_types: ["multiple_choice"] }); });
    expect(mounted.result.current.scopeBlocked).toBe(true);
    expect(mounted.result.current.indexReady).toBe(false);
    expect(mounted.result.current.sets).toEqual([]);
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(mounted.result.current.job).toBeNull();
    expect(mounted.result.current.supportedQuestionTypes).toEqual(["short_answer"]);
    await act(async () => {
      await mounted.result.current.generate({ question_count: 5 });
      await mounted.result.current.generateVariant({ focus_points: [{ question_id: QUESTION.id, point_id: "point" }] });
      await mounted.result.current.submit(); await mounted.result.current.cancelJob("original-job");
      await mounted.result.current.checkOriginalRequest(); await mounted.result.current.replayOriginalRequest();
      await mounted.result.current.selectSet(DETAIL.id); await mounted.result.current.deleteSelectedSet();
    });
    for (const method of ["loadJob", "subscribeDurableJobProgress", "generateVideoPractice", "generatePracticeVariants", "submitPracticeAttempt",
      "cancelDurableJob", "lookupPracticeRequest", "deletePracticeSet", "loadPracticeSet"]) expect(api[method]).not.toHaveBeenCalled();
    expect(storage.values.get(keys.pending)).toBe(original);
    await act(async () => { await mounted.result.current.refresh(); });
    await waitFor(() => expect(api.loadJob).toHaveBeenCalledWith("original-job"));
    expect(mounted.result.current.indexReady).toBe(true);
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(mounted.result.current.job.id).toBe("original-job");
    expect(JSON.parse(storage.values.get(keys.pending))).toMatchObject(pending);
    for (const call of api.loadVideoPractice.mock.calls) expect(call).toEqual(["series", "video", {
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id,
    }]);
  });

  it.each(["missing", "wrong"])("validates a %s generation-result index without fallback and preserves the original request", async (mode) => {
    const { api, storage, index, keys, props } = fixture();
    const pending = { scope: keys.scope, kind: "generate", id: "original-job", setId: DETAIL.id, phase: "result" };
    storage.values.set(keys.pending, JSON.stringify(pending));
    api.loadVideoPractice.mockResolvedValueOnce(index).mockResolvedValueOnce({ ...index, scope: mode === "missing" ? undefined : OTHER_OWNER,
      sets: [{ id: "foreign-set" }], active_job_id: "foreign-job" });
    const mounted = renderHook(() => useVideoPractice(props));
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    expect(api.loadVideoPractice).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.scopeBlocked).toBe(true);
    expect(mounted.result.current.sets).toEqual([]);
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(api.loadPracticeSet).not.toHaveBeenCalled();
    expect(api.loadJob).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(JSON.parse(storage.values.get(keys.pending))).toMatchObject(pending);
    await act(async () => { await mounted.result.current.refresh(); });
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(mounted.result.current.selectedSet.id).toBe(DETAIL.id);
    expect(storage.values.get(keys.pending)).toBeUndefined();
    expect(api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith("series", "video", DETAIL.id);
  });

  it("keeps an original draft guarded on scope failure and rejects an owner-only unlock if the original question changed", async () => {
    const { api, storage, index, keys, props } = fixture();
    const write = storage.setItem.getMockImplementation();
    const mounted = renderHook(() => useVideoPractice(props));
    await waitFor(() => expect(mounted.result.current.selectedSet).toBe(DETAIL));
    storage.setItem.mockImplementation(() => {});
    act(() => mounted.result.current.updateAnswer(QUESTION.id, "原账号的未读回草稿。"));
    api.loadVideoPractice.mockResolvedValueOnce({ ...index, scope: OTHER_OWNER });
    await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(mounted.result.current.retainedContext.answers[QUESTION.id]).toBe("原账号的未读回草稿。");
    expect(mounted.result.current.draftDirty).toBe(true);
    api.loadPracticeSet.mockResolvedValueOnce({ ...DETAIL, questions: [{ ...QUESTION, prompt: "新题，不得替换原草稿" }] });
    await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
    expect(mounted.result.current.scopeBlocked).toBe(true);
    expect(mounted.result.current.error).toMatch(/原题目或来源关联已变化/);
    expect(mounted.result.current.retainedContext.selectedSet).toBe(DETAIL);
    storage.setItem.mockImplementation(write);
    act(() => expect(mounted.result.current.saveDraft()).toBe(true));
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(JSON.parse(storage.values.get(keys.draft(DETAIL.id)))[QUESTION.id]).toBe("原账号的未读回草稿。");
    await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(mounted.result.current.selectedSet).toBe(DETAIL);
    expect(mounted.result.current.answers[QUESTION.id]).toBe("原账号的未读回草稿。");
  });
});
