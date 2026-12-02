import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReviewQueue } from "@workspace/workspace/model/useReviewQueue";
import { WorkspaceReviewQueue } from "@workspace/workspace/ui/views/WorkspaceReviewQueue";
import { describeReviewDate, localReviewDateTime } from "@workspace/workspace/model/reviewDates";

const runtime = vi.hoisted(() => ({ api: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const owner = { workspace_id: "freshness-workspace", actor_id: "learner" };
const original = { id: "review", key: "set:question", version: 1, queued: true, due_at: "2026-12-01T01:00:00Z", is_due: false,
  set_id: "set", question_id: "question", series_id: "course", series_title: "合成课程", video_id: "lesson", video_title: "合成课节",
  question: { id: "question", prompt: "解释成立的条件。" }, attempt_id: "attempt-a", assessment_status: "consolidated",
  weak_points: [], citations: [], purpose: "retention", origin_attempt_id: "attempt-a", source_version: 1,
  schedule_source_version: 1, schedule_active: true, retention_eligible: true };
const versionTwo = { ...original, version: 2, due_at: "2026-12-02T01:00:00Z" };
const versionThree = { ...original, version: 3, due_at: "2026-12-03T01:00:00Z" };
const candidate = { ...original, id: null, version: null, due_at: null, queued: false,
  origin_attempt_id: null, schedule_source_version: null, schedule_active: false };
const proposedDate = "2026-12-08T01:00:00Z";
const receipt = item => ({ scope: owner, id: item.id, set_id: item.set_id, question_id: item.question_id, version: item.version,
  due_at: item.due_at, purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
  source_version: item.schedule_source_version, schedule_active: item.schedule_active });
let rows;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T00:00:00Z"));
  rows = [{ ...original }];
  runtime.readerPreferences = { scope: owner };
  runtime.api = {
    loadReviewQueue: vi.fn(async () => ({ scope: owner, items: structuredClone(rows), courses: [], total: rows.length, has_more: false })),
    scheduleReviewItem: vi.fn(async (id, request) => {
      const item = rows.find(entry => entry.id === id);
      if (request.expected_version !== item.version) throw Object.assign(new Error("另一窗口已修改安排"), {
        status: 409, code: "review_version_conflict", detail: { current: receipt(item) },
      });
      const saved = { ...item, due_at: request.due_at, version: item.version + 1,
        ...(request.purpose ? { purpose: request.purpose, origin_attempt_id: request.attempt_id,
          schedule_source_version: item.source_version, schedule_active: true } : {}) };
      rows = [saved];
      return receipt(saved);
    }),
    addReviewItem: vi.fn(), removeReviewItem: vi.fn(), generatePracticeVariants: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

async function queueHook() {
  const mounted = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
  await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
  return mounted;
}

async function staleDateConflict(mounted) {
  rows = [{ ...versionTwo }];
  await act(async () => { expect(await mounted.result.current.schedule(original, proposedDate)).toBe(false); });
  expect(mounted.result.current.conflicts[original.key].current.version).toBe(2);
  expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
}

describe("review conflict snapshot freshness", () => {
  it("keeps a version-three read and the original proposal when adopting an older version-two conflict", async () => {
    const mounted = await queueHook();
    await staleDateConflict(mounted);
    const proposal = structuredClone(mounted.result.current.conflicts[original.key]);
    rows = [{ ...versionThree }];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    expect(mounted.result.current.items[0]).toMatchObject(versionThree);
    expect(mounted.result.current.conflicts[original.key]).toMatchObject({ ...proposal, current: receipt(versionThree) });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    act(() => { expect(mounted.result.current.useCurrent(original)).toBe(true); });
    expect(mounted.result.current.items[0]).toMatchObject(versionThree);
    expect(mounted.result.current.conflicts).toEqual({});
    expect(mounted.result.current.resetDraftRevision[original.key]).toBe(1);
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    rows = [{ ...versionTwo }];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(false); });
    expect(mounted.result.current.items[0]).toMatchObject(versionThree);
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.removeReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it("compares the latest saved date without discarding local input or automatically resubmitting", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    const input = screen.getByLabelText("下次复习时间（本地时区）");
    const draft = "2026-12-08T09:00";
    fireEvent.change(input, { target: { value: draft } });
    rows = [{ ...versionTwo }];
    fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
    await screen.findByRole("alert");
    rows = [{ ...versionThree }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "重新读取", exact: true })).toBeEnabled());
    const conflict = screen.getByRole("alert");
    expect(within(conflict).getByText(`已保存：过几天再练 · ${describeReviewDate(versionThree.due_at)}`)).toBeVisible();
    expect(input).toHaveValue(draft);
    expect(screen.getByRole("button", { name: "保存安排" })).toBeDisabled();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    fireEvent.click(within(conflict).getByRole("button", { name: "保留已保存的安排" }));
    expect(input).toHaveValue(localReviewDateTime(versionThree.due_at));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("uses the latest confirmed version only after an explicit date-conflict retry", async () => {
    const mounted = await queueHook();
    await staleDateConflict(mounted);
    rows = [{ ...versionThree }];
    await act(async () => { await mounted.result.current.refresh(); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    await act(async () => { expect(await mounted.result.current.reapply(mounted.result.current.items[0], proposedDate)).toBe(true); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
    expect(runtime.api.scheduleReviewItem).toHaveBeenLastCalledWith("review", { due_at: proposedDate, expected_version: 3,
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ version: 4, due_at: proposedDate,
      purpose: original.purpose, origin_attempt_id: original.origin_attempt_id, schedule_source_version: 1 });
  });

  it("rejects an older queue read before adoption without downgrading the conflict comparison", async () => {
    const mounted = await queueHook();
    await staleDateConflict(mounted);
    rows = [{ ...versionThree }];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    rows = [{ ...versionTwo }];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(false); });
    expect(mounted.result.current.items[0]).toMatchObject(versionThree);
    expect(mounted.result.current.conflicts[original.key]).toMatchObject({ current: receipt(versionThree), proposedDueAt: proposedDate });
    expect(mounted.result.current.resetDraftRevision[original.key]).toBeUndefined();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("keeps the explicitly proposed attempt when only its schedule version advances", async () => {
    const baseline = { ...original, purpose: "remediation", origin_attempt_id: "older-attempt", schedule_active: false };
    rows = [baseline];
    const mounted = await queueHook();
    rows = [{ ...baseline, version: 2 }];
    await act(async () => { expect(await mounted.result.current.retain(baseline, proposedDate)).toBe(false); });
    const newer = { ...baseline, version: 3, due_at: versionThree.due_at };
    rows = [newer];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    expect(mounted.result.current.conflicts[original.key]).toMatchObject({ current: receipt(newer),
      proposedAttemptId: "attempt-a", proposedSourceVersion: 1, proposedDueAt: proposedDate });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    await act(async () => { expect(await mounted.result.current.reapplyRetention(mounted.result.current.items[0], proposedDate)).toBe(true); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenLastCalledWith("review", { due_at: proposedDate, expected_version: 3,
      purpose: "retention", attempt_id: "attempt-a", expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.undo).toBeNull();
  });

  it("does not silently switch a retention proposal to a newly read answer or source", async () => {
    const baseline = { ...original, purpose: "remediation", origin_attempt_id: "older-attempt", schedule_active: false };
    rows = [baseline];
    const mounted = await queueHook();
    rows = [{ ...baseline, version: 2 }];
    await act(async () => { expect(await mounted.result.current.retain(baseline, proposedDate)).toBe(false); });
    const updated = { ...baseline, version: 3, due_at: versionThree.due_at, attempt_id: "attempt-b", source_version: 2 };
    rows = [updated];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    expect(mounted.result.current.conflicts[original.key]).toMatchObject({ current: receipt(updated),
      proposedAttemptId: "attempt-a", proposedSourceVersion: 1, proposedDueAt: proposedDate });
    await act(async () => { expect(await mounted.result.current.reapplyRetention(mounted.result.current.items[0], proposedDate)).toBe(false); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    act(() => mounted.result.current.useCurrent(baseline));
    expect(mounted.result.current.items[0]).toMatchObject(updated);
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    await act(async () => { expect(await mounted.result.current.retain(mounted.result.current.items[0], proposedDate)).toBe(true); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenLastCalledWith("review", { due_at: proposedDate, expected_version: 3,
      purpose: "retention", attempt_id: "attempt-b", expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ source_version: 2, schedule_source_version: 2,
      purpose: "retention", origin_attempt_id: "attempt-b" });
  });

  it("does not apply a saved conflict to a replacement review row with the same question key", async () => {
    const mounted = await queueHook();
    await staleDateConflict(mounted);
    const replacement = { ...versionThree, id: "replacement-review", version: 1 };
    rows = [replacement];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    act(() => { expect(mounted.result.current.useCurrent(mounted.result.current.items[0])).toBe(false); });
    expect(mounted.result.current.items[0]).toMatchObject(replacement);
    expect(mounted.result.current.conflicts[original.key]).toBeDefined();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
  });

  it("preserves the edited date when the hook refuses an old conflict for a replacement review", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    const input = screen.getByLabelText("下次复习时间（本地时区）");
    const draft = "2026-12-08T09:00";
    fireEvent.change(input, { target: { value: draft } });
    rows = [{ ...versionTwo }];
    fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
    await screen.findByRole("alert");
    rows = [{ ...versionThree, id: "replacement-review", version: 1 }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "重新读取", exact: true })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "保留已保存的安排" }));
    expect(input).toHaveValue(draft);
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByText(/请重新打开复习安排后比较，原输入仍保留/)).toBeVisible();
    expect(screen.getByRole("button", { name: "保存安排" })).toBeDisabled();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("can explicitly adopt the verified row from a first candidate create conflict without sending a second request", async () => {
    rows = [candidate];
    const mounted = await queueHook();
    runtime.api.addReviewItem.mockRejectedValueOnce(Object.assign(new Error("已存在安排"), {
      status: 409, code: "review_version_conflict", detail: { current: receipt(versionTwo) },
    }));
    await act(async () => { expect(await mounted.result.current.retain(mounted.result.current.items[0], proposedDate)).toBe(false); });
    act(() => { expect(mounted.result.current.useCurrent(mounted.result.current.items[0])).toBe(true); });
    expect(mounted.result.current.items[0]).toMatchObject(versionTwo);
    expect(mounted.result.current.conflicts).toEqual({});
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
  });

  it("does not restore an old saved row after a newer read confirms that the candidate is no longer queued", async () => {
    rows = [candidate];
    const mounted = await queueHook();
    runtime.api.addReviewItem.mockRejectedValueOnce(Object.assign(new Error("已存在安排"), {
      status: 409, code: "review_version_conflict", detail: { current: receipt(versionTwo) },
    }));
    await act(async () => { expect(await mounted.result.current.retain(mounted.result.current.items[0], proposedDate)).toBe(false); });
    rows = [{ ...candidate }];
    await act(async () => { expect(await mounted.result.current.refresh()).toBe(true); });
    act(() => { expect(mounted.result.current.useCurrent(mounted.result.current.items[0])).toBe(false); });
    expect(mounted.result.current.items[0]).toMatchObject(candidate);
    expect(mounted.result.current.conflicts[original.key]).toBeDefined();
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
  });

  it("keeps a conflict and local proposal while a fresh read is still in flight", async () => {
    const mounted = await queueHook();
    await staleDateConflict(mounted);
    let resolveRead;
    runtime.api.loadReviewQueue.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
    let refreshing;
    act(() => { refreshing = mounted.result.current.refresh(); });
    act(() => { expect(mounted.result.current.useCurrent(original)).toBe(false); });
    expect(mounted.result.current.conflicts[original.key]).toBeDefined();
    expect(mounted.result.current.resetDraftRevision[original.key]).toBeUndefined();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    await act(async () => {
      resolveRead({ scope: owner, items: [versionThree], courses: [], total: 1, has_more: false });
      await refreshing;
    });
    expect(mounted.result.current.items[0]).toMatchObject(versionThree);
  });
});
