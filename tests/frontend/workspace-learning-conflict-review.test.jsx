import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";
import { WorkspaceLearningProgress } from "@workspace/workspace/ui/shared/WorkspaceLearningProgress";

const confirmationCallbacks = vi.hoisted(() => []);
vi.mock("@workspace/workspace/ui/shared/WorkspaceConfirmDialog", () => ({ WorkspaceConfirmDialog: ({ open, title, pending, onConfirm, onCancel }) => {
  if (!open) return null;
  confirmationCallbacks.push(onConfirm);
  return <section role="dialog" aria-label={title}><button type="button" disabled={pending} onClick={onConfirm}>确认保留我的记录</button>
    <button type="button" disabled={pending} onClick={onCancel}>取消</button></section>;
} }));

const owner = { workspace_id: "review-workspace", actor_id: "review-learner" };
const resource = "course/lesson";
const pendingKey = `vsummary.learning.pending.v1:${owner.workspace_id}:${owner.actor_id}`;
const controllers = [];
let forbiddenFetch;

function progress(changes = {}) {
  return { series_id: "course", video_id: "lesson", version: 0, current_source_version: 1, source_version: 1,
    position_seconds: 0, reading: {}, last_tool: "preview", completed: false, last_studied_at: null, updated_at: null, ...changes };
}

function envelope(value, scope = owner) {
  return { scope: { ...scope }, progress: structuredClone(value) };
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  let server = progress();
  let mutation = 0;
  const values = new Map();
  const storage = { getItem: vi.fn(key => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)) };
  const api = { resume: vi.fn(async () => envelope(null)), get: vi.fn(async () => envelope(server)),
    update: vi.fn(async (_series, _video, request) => {
      server = { ...server, version: server.version + 1, last_studied_at: "2026-11-26T01:00:00Z" };
      for (const name of ["position_seconds", "last_tool", "completed"]) if (request[name] !== undefined) server[name] = request[name];
      return envelope(server);
    }) };
  const create = () => {
    const controller = createLearningProgressController({ api, storage, workspaceId: owner.workspace_id, debounceMs: 60000,
      newMutationId: () => `00000000-0000-4000-8000-${String(++mutation).padStart(12, "0")}` });
    controllers.push(controller);
    return controller;
  };
  const entry = controller => controller.getSnapshot().entries[resource];
  const ready = async controller => { await controller.refreshResume(); await controller.load("course", "lesson"); };
  const createConflict = async controller => {
    controller.change("course", "lesson", { position_seconds: 8 });
    server = progress({ version: 1, position_seconds: 90 });
    api.update.mockRejectedValueOnce(Object.assign(new Error("另一窗口更新了相同学习位置"), {
      status: 409, code: "learning_progress_conflict", detail: { conflict_fields: ["position_seconds"], current: envelope(server) },
    }));
    await controller.flush("course", "lesson");
  };
  return { api, create, ready, entry, values, storage, createConflict };
}

function learningState(changes = {}) {
  const current = progress({ position_seconds: 8 });
  return { enabled: true, ready: true, loading: false, saving: false, pending: true, scope: owner, progress: current,
    error: "另一窗口更新了相同学习位置", conflict: { code: "learning_progress_conflict", fields: ["position_seconds"],
      current: envelope(progress({ version: 1, position_seconds: 90 })) }, pendingFields: { position_seconds: 8 },
    setCompleted: vi.fn(), save: vi.fn(), retry: vi.fn(), resolveConflict: vi.fn(async () => true), ...changes };
}

beforeEach(() => {
  confirmationCallbacks.length = 0;
  forbiddenFetch = vi.fn(() => { throw new Error("Review tests cannot access real data"); });
  vi.stubGlobal("fetch", forbiddenFetch);
});

afterEach(() => {
  cleanup();
  controllers.splice(0).forEach(controller => controller.dispose());
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("independent learning conflict review", () => {
  it("does not create a conflict merely by loading a clean lesson", async () => {
    const fake = fixture();
    const controller = fake.create();
    await fake.ready(controller);
    expect(fake.entry(controller).conflict).toBeNull();
    expect(fake.entry(controller).error).toBe("");
    expect(fake.api.update).not.toHaveBeenCalled();
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });

  it("restores a saved unresolved conflict before reading its comparison without issuing a new write", async () => {
    const fake = fixture();
    const first = fake.create();
    await fake.ready(first);
    await fake.createConflict(first);
    first.dispose();
    fake.api.update.mockClear();
    const reopened = fake.create();
    await reopened.refreshResume();
    expect(fake.entry(reopened).error).toContain("另一窗口更新了学习记录");
    expect(fake.entry(reopened).conflict.current).toBeUndefined();
    await reopened.load("course", "lesson");
    expect(fake.entry(reopened).conflict.current.progress.position_seconds).toBe(90);
    expect(fake.entry(reopened).pendingFields.position_seconds).toBe(8);
    expect(fake.api.update).not.toHaveBeenCalled();
  });

  it.each(["lesson", "actor"])("invalidates a held confirmation when its %s changes", async change => {
    const first = learningState();
    const next = learningState(change === "lesson"
      ? { progress: progress({ video_id: "different-lesson", position_seconds: 12 }) }
      : { scope: { ...owner, actor_id: "another-learner" } });
    next.conflict = { ...next.conflict, current: envelope({ ...next.progress, version: 1 }, next.scope) };
    const mounted = render(<WorkspaceLearningProgress learning={first} />);
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    await screen.findByRole("dialog", { name: "保留我的学习记录？" });
    const oldCallback = confirmationCallbacks.at(-1);
    mounted.rerender(<WorkspaceLearningProgress learning={next} />);
    const remainingConfirm = screen.queryByRole("button", { name: "确认保留我的记录" });
    if (remainingConfirm) await act(async () => { fireEvent.click(remainingConfirm); });
    await act(async () => { oldCallback(); });
    expect(first.resolveConflict).not.toHaveBeenCalled();
    expect(next.resolveConflict).not.toHaveBeenCalled();
  });

  it("preserves another open controller's durable pending record when a clean save finishes", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second);
    fake.api.update.mockRejectedValueOnce(new TypeError("offline"));
    first.change("course", "lesson", { position_seconds: 8 });
    await first.flush("course", "lesson");
    expect(JSON.parse(fake.values.get(pendingKey)).entries[resource].pending.position_seconds).toBe(8);
    second.change("course", "lesson", { completed: true });
    await second.flush("course", "lesson");
    expect(fake.entry(first).pendingFields.position_seconds).toBe(8);
    expect(fake.values.has(pendingKey)).toBe(true);
    expect(JSON.parse(fake.values.get(pendingKey)).entries[resource].pending.position_seconds).toBe(8);
  });

  it.each(["server", "mine"])("does not discard new local activity added while %s adoption is reading", async choice => {
    const fake = fixture();
    const controller = fake.create();
    await fake.ready(controller);
    await fake.createConflict(controller);
    const comparison = deferred();
    fake.api.get.mockImplementationOnce(() => comparison.promise);
    const adopting = controller.resolveConflict("course", "lesson", choice);
    await Promise.resolve();
    controller.change("course", "lesson", { position_seconds: 12 });
    comparison.resolve(envelope(progress({ version: 1, position_seconds: 90 })));
    expect(await adopting).toBe(false);
    expect(fake.entry(controller).pendingFields.position_seconds).toBe(12);
    expect(fake.entry(controller).pending).toBe(true);
    expect(fake.api.update).toHaveBeenCalledTimes(1);
    expect(fake.entry(controller).error).toContain("比较期间又出现了新的学习位置");
  });

  it("shows the conflicting playback fields even when the last tool was a reader", () => {
    const reading = { "ai-summary": { anchor_id: "topic", anchor_label: "同一个小节", ordinal: 1, offset_ratio: 0,
      content_version: "body-version", source_version: 1 } };
    const current = progress({ last_tool: "ai-summary", reading, position_seconds: 8 });
    const learning = learningState({ progress: current, conflict: { code: "learning_progress_conflict", fields: ["position_seconds"],
      current: envelope({ ...current, version: 1, position_seconds: 90 }) } });
    render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByText(/服务器记录：/).closest("p")).toHaveTextContent("01:30");
    expect(screen.getByText(/我的待保存记录：/).closest("p")).toHaveTextContent("00:08");
  });

  it("does not clear a different conflict's confirmation when an earlier adoption finishes", async () => {
    const pending = deferred();
    const first = learningState({ resolveConflict: vi.fn(() => pending.promise) });
    const next = learningState({ progress: progress({ video_id: "different-lesson", position_seconds: 12 }) });
    next.conflict = { ...next.conflict, current: envelope({ ...next.progress, version: 1 }) };
    const mounted = render(<WorkspaceLearningProgress learning={first} />);
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认保留我的记录" }));
    mounted.rerender(<WorkspaceLearningProgress learning={next} />);
    const oldCancel = screen.queryByRole("button", { name: "取消", exact: true });
    if (oldCancel) fireEvent.click(oldCancel);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    await screen.findByRole("dialog", { name: "保留我的学习记录？" });
    await act(async () => { pending.resolve(true); });
    expect(screen.getByRole("dialog", { name: "保留我的学习记录？" })).toBeVisible();
  });

  it("keeps an inline conflict to one explicit status until comparison is requested", async () => {
    const learning = learningState();
    render(<WorkspaceLearningProgress learning={learning} variant="inline" />);
    expect(screen.getByText("学习位置需要确认")).toBeVisible();
    const trigger = screen.getByRole("button", { name: "比较并处理" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/服务器记录：/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "采用服务器记录" })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "比较学习位置" });
    expect(within(dialog).getByText(/服务器记录：/).closest("p")).toHaveTextContent("01:30");
    expect(within(dialog).getByText(/我的待保存记录：/).closest("p")).toHaveTextContent("00:08");
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭", exact: true }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "比较学习位置" })).not.toBeInTheDocument());
    expect(screen.getByText("学习位置需要确认")).toBeVisible();
    expect(learning.resolveConflict).not.toHaveBeenCalled();
    expect(learning.pendingFields.position_seconds).toBe(8);
  });

  it("does not present missing comparison records as a ready conflict during restoration", async () => {
    const learning = learningState({ loading: true, ready: false, progress: null,
      conflict: { code: "learning_progress_conflict", fields: ["position_seconds"] } });
    render(<WorkspaceLearningProgress learning={learning} variant="inline" />);
    expect(screen.getByText("正在读取双方学习位置…")).toBeVisible();
    expect(screen.queryByText("学习位置需要确认")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看同步状态" }));
    await waitFor(() => expect(screen.getByText("正在读取双方记录，待保存位置仍保留。")).toBeVisible());
    expect(screen.queryByText(/服务器记录：|尚未读到，请重新读取后比较/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "采用服务器记录" })).not.toBeInTheDocument();
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("invalidates confirmation after a new pending position arrives in the same lesson", () => {
    const learning = learningState();
    const mounted = render(<WorkspaceLearningProgress learning={learning} />);
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    expect(screen.getByRole("dialog", { name: "保留我的学习记录？" })).toBeVisible();
    mounted.rerender(<WorkspaceLearningProgress learning={{ ...learning, progress: { ...learning.progress, position_seconds: 12 },
      pendingFields: { position_seconds: 12 } }} />);
    expect(screen.queryByRole("button", { name: "确认保留我的记录" })).not.toBeInTheDocument();
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it.each([
    { position_seconds: 180 }, { completed: true }, { last_tool: "overview" },
    { reading: { overview: { anchor_id: "new-topic", anchor_label: "新小节", ordinal: 2, offset_ratio: 0.4,
      content_version: "body-version", source_version: 1 } } },
  ])("invalidates a confirmation if the server fields change without a version increment (%j)", async changes => {
    const learning = learningState();
    const mounted = render(<WorkspaceLearningProgress learning={learning} />);
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    const held = confirmationCallbacks.at(-1);
    mounted.rerender(<WorkspaceLearningProgress learning={{ ...learning, conflict: { ...learning.conflict,
      current: envelope({ ...learning.conflict.current.progress, ...changes }) } }} />);
    expect(screen.queryByRole("button", { name: "确认保留我的记录" })).not.toBeInTheDocument();
    await act(async () => { held(); });
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("does not accept a confirmation callback retained after the user cancelled", async () => {
    const learning = learningState();
    render(<WorkspaceLearningProgress learning={learning} />);
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    const held = confirmationCallbacks.at(-1);
    fireEvent.click(screen.getByRole("button", { name: "取消", exact: true }));
    await act(async () => { held(); });
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("does not transfer expanded comparison or confirmation across an ABA resource switch", async () => {
    const first = learningState();
    const next = learningState({ progress: progress({ video_id: "different-lesson" }) });
    next.conflict = { ...next.conflict, current: envelope({ ...next.progress, version: 1 }) };
    const mounted = render(<WorkspaceLearningProgress learning={first} variant="inline" />);
    fireEvent.click(screen.getByRole("button", { name: "比较并处理" }));
    const dialog = await screen.findByRole("dialog", { name: "比较学习位置" });
    fireEvent.click(within(dialog).getByRole("button", { name: "保留我的记录" }));
    expect(screen.getByRole("dialog", { name: "保留我的学习记录？" })).toBeInTheDocument();
    const held = confirmationCallbacks.at(-1);
    mounted.rerender(<WorkspaceLearningProgress learning={next} variant="inline" />);
    mounted.rerender(<WorkspaceLearningProgress learning={first} variant="inline" />);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "比较并处理" })).toHaveAttribute("aria-expanded", "false");
    await act(async () => { held(); });
    expect(first.resolveConflict).not.toHaveBeenCalled();
    expect(next.resolveConflict).not.toHaveBeenCalled();
  });

  it("recovers from an adoption rejection without hiding the original pending positions", async () => {
    const learning = learningState({ resolveConflict: vi.fn(async () => { throw new TypeError("offline"); }) });
    render(<WorkspaceLearningProgress learning={learning} />);
    fireEvent.click(screen.getByRole("button", { name: "采用服务器记录" }));
    expect(await screen.findByText(/暂时无法处理学习位置/)).toBeVisible();
    expect(screen.getByRole("button", { name: "采用服务器记录" })).toBeEnabled();
    expect(screen.getByText(/我的待保存记录：/).closest("p")).toHaveTextContent("00:08");
  });

  it("shows section offsets when the same reading section has conflicting positions", () => {
    const reading = { anchor_id: "topic", anchor_label: "同一个小节", ordinal: 1, offset_ratio: 0.2,
      content_version: "body-version", source_version: 1 };
    const mine = progress({ last_tool: "ai-summary", reading: { "ai-summary": reading } });
    const learning = learningState({ progress: mine, pendingFields: { "reading.ai-summary": reading },
      conflict: { code: "learning_progress_conflict", fields: ["reading.ai-summary"], current: envelope({ ...mine, version: 1,
        reading: { "ai-summary": { ...reading, offset_ratio: 0.8 } } }) } });
    render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByText(/服务器记录：/).closest("p")).toHaveTextContent("节内 80%");
    expect(screen.getByText(/我的待保存记录：/).closest("p")).toHaveTextContent("节内 20%");
  });
});
