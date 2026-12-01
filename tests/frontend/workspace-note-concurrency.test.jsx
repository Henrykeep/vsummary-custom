import { useReducer } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { toWorkspaceNote } from "@workspace/workspace/model/workspaceViewModel";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const payload = { id: "note-1", title: "共同课程笔记", content: "最初的共同底稿", source: "manual",
  created_at: "2026-11-21T01:00:00+00:00", updated_at: "2026-11-21T01:00:00+00:00", version: 1 };
const savedNote = { id: payload.id, title: payload.title, content: payload.content, source: payload.source,
  createdAt: payload.created_at, updatedAt: payload.updated_at, version: 1 };
const notes = { seriesId: "series", videoId: "video", title: "课程视频", notes: [savedNote] };
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const response = (value, status = 200) => ({ status, ok: status >= 200 && status < 300, json: async () => value });
const conflictResponse = (note) => response({ detail: { code: "note_version_conflict", message: "笔记已在另一窗口更新，草稿仍保留。", current_note: note } }, 409);
const defer = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
};

function selectedState(changes = {}) {
  return { ...createInitialWorkspaceState({ storage }), selectedContextType: "video", selectedSeriesId: "series",
    selectedVideoId: "video", notes, ...changes };
}

function Harness({ transport }) {
  const [state, dispatch] = useReducer(workspaceReducer, selectedState());
  const api = createWorkspaceApi(transport);
  const actions = createWorkspaceContentActionFactory(api)({ state, dispatch });
  return <WorkspaceNotesView notes={state.notes} savingNote={state.savingNote} onUpdateNote={actions.onUpdateNote} />;
}

function startEditing() {
  fireEvent.click(screen.getByRole("button", { name: /共同课程笔记/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
}

function changeDraft(content = "我自己的新增推导") {
  fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: content } });
}

async function confirmMerge() {
  fireEvent.click(screen.getByRole("button", { name: "确认合并并保存" }));
  const dialog = await screen.findByRole("dialog", { name: "确认保存合并稿？" });
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "保存合并稿" })));
}

describe("versioned note transport", () => {
  it("keeps the saved version and sends the editor's explicit expected version", async () => {
    expect(toWorkspaceNote(payload)).toEqual(savedNote);
    const fetch = vi.fn().mockResolvedValue(response({ ...payload, content: "第二版", version: 2 }));
    const api = createWorkspaceApi({ fetch });
    const updated = await api.updateVideoNote("series", "video", savedNote.id, { title: savedNote.title, content: "第二版", expectedVersion: 1 });
    expect(updated.version).toBe(2);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ title: savedNote.title, content: "第二版", expected_version: 1 });
  });

  it.each([undefined, null, 0, -1, true, "1", 1.5])("does not send an unprotected update with version %s", async (expectedVersion) => {
    const fetch = vi.fn();
    const api = createWorkspaceApi({ fetch });
    await expect(api.updateVideoNote("series", "video", savedNote.id, { title: "草稿", content: "未保存", expectedVersion })).rejects.toThrow(/版本/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps legacy notes readable without inventing an editable version", () => {
    expect(toWorkspaceNote({ ...payload, version: undefined }).version).toBeNull();
    expect(toWorkspaceNote({ ...payload, version: "1" }).version).toBeNull();
  });

  it("preserves the 409 code and the latest saved note for comparison", async () => {
    const latest = { ...payload, title: "另一窗口补充", content: "A增加的知识点", version: 2 };
    const api = createWorkspaceApi({ fetch: vi.fn().mockResolvedValue(conflictResponse(latest)) });
    await expect(api.updateVideoNote("series", "video", savedNote.id, { title: "草稿", content: "本地推导", expectedVersion: 1 })).rejects.toMatchObject({
      status: 409, code: "note_version_conflict", currentNote: toWorkspaceNote(latest),
    });
  });

  it("does not accept a malformed or unrelated conflict note as a merge base", async () => {
    for (const current of [{ ...payload, version: undefined }, { ...payload, id: "different-note", version: 2 }, null]) {
      const api = createWorkspaceApi({ fetch: vi.fn().mockResolvedValue(conflictResponse(current)) });
      await expect(api.updateVideoNote("series", "video", savedNote.id, { title: "草稿", content: "本地推导", expectedVersion: 1 })).rejects.toMatchObject({
        status: 409, currentNote: null,
      });
    }
  });
});

describe("scoped note save actions and reducer", () => {
  it("does not silently substitute a loaded version for a missing editor version", async () => {
    const updateVideoNote = vi.fn();
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory({ updateVideoNote })({ state: selectedState(), dispatch });
    expect(await actions.onUpdateNote(savedNote.id, savedNote)).toBe(false);
    expect(updateVideoNote).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("dispatches a scoped success and returns true only after saving", async () => {
    const updated = { ...savedNote, content: "已保存第二版", version: 2 };
    const updateVideoNote = vi.fn().mockResolvedValue(updated);
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory({ updateVideoNote })({ state: selectedState(), dispatch });
    expect(await actions.onUpdateNote(savedNote.id, { title: savedNote.title, content: updated.content, expectedVersion: 1 })).toBe(true);
    expect(dispatch).toHaveBeenLastCalledWith({ type: "note_updated", seriesId: "series", videoId: "video", note: updated });
    expect(updateVideoNote).toHaveBeenCalledWith("series", "video", savedNote.id, { title: savedNote.title, content: updated.content, expectedVersion: 1 });
  });

  it("returns the conflict without claiming success or emitting a global failure", async () => {
    const latest = { ...savedNote, content: "A窗口新知识点", version: 2 };
    const error = Object.assign(new Error("笔记冲突"), { status: 409, code: "note_version_conflict", currentNote: latest });
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory({ updateVideoNote: vi.fn().mockRejectedValue(error) })({ state: selectedState(), dispatch });
    expect(await actions.onUpdateNote(savedNote.id, { ...savedNote, expectedVersion: 1 })).toEqual({ status: "conflict", currentNote: latest, message: "笔记冲突" });
    expect(dispatch).toHaveBeenLastCalledWith({ type: "note_update_conflicted", seriesId: "series", videoId: "video", note: latest });
    expect(dispatch.mock.calls.flat().some((action) => action.type === "load_failed" || action.type === "note_updated")).toBe(false);
  });

  it("a note failure does not clear other jobs or their progress and errors", async () => {
    const state = selectedState({ error: "另一项提示", savingNote: true, knowledgeCardsGenerating: true,
      generationSnapshot: { progress: 60 }, generatingVideoKey: "series/video", downloadingVideoKey: "series/other-video", ragModelsLoading: true });
    for (const action of [
      { type: "note_update_failed", seriesId: "series", videoId: "video" },
      { type: "note_update_conflicted", seriesId: "series", videoId: "video", note: { ...savedNote, version: 2 } },
    ]) {
      const reduced = workspaceReducer(state, action);
      expect(reduced.savingNote).toBe(false);
      for (const field of ["error", "knowledgeCardsGenerating", "generationSnapshot", "generatingVideoKey", "downloadingVideoKey", "ragModelsLoading"]) {
        expect(reduced[field], field).toBe(state[field]);
      }
    }
  });

  it("ignores an old scope's success, conflict or failure after selection changes", () => {
    const state = selectedState({ selectedVideoId: "other-video", savingNote: true });
    for (const type of ["note_updated", "note_update_conflicted", "note_update_failed"]) {
      expect(workspaceReducer(state, { type, seriesId: "series", videoId: "video", note: { ...savedNote, version: 2 } })).toBe(state);
    }
  });

  it("does not regress a note when an older result or conflict arrives late", () => {
    const state = selectedState({ notes: { ...notes, notes: [{ ...savedNote, version: 4 }] } });
    for (const type of ["note_updated", "note_update_conflicted"]) {
      const reduced = workspaceReducer(state, { type, seriesId: "series", videoId: "video", note: { ...savedNote, content: "迟到旧版", version: 2 } });
      expect(reduced.notes).toBe(state.notes);
    }
  });
});

describe("note editor conflict resolution", () => {
  it("submits the version captured when editing began, not a background refresh's version", async () => {
    const onUpdateNote = vi.fn().mockResolvedValue(false);
    const mounted = render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    startEditing();
    changeDraft();
    mounted.rerender(<WorkspaceNotesView notes={{ ...notes, notes: [{ ...savedNote, content: "背景新内容", version: 7 }] }} onUpdateNote={onUpdateNote} />);
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(onUpdateNote).toHaveBeenCalledExactlyOnceWith(savedNote.id, { title: savedNote.title, content: "我自己的新增推导", expectedVersion: 1 }));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
  });

  it("retains the draft, compares both versions and waits for explicit merge confirmation", async () => {
    const latest = { ...payload, title: "共同课程笔记", content: "A的新知识点", version: 2 };
    const transport = { fetch: vi.fn().mockResolvedValueOnce(conflictResponse(latest)).mockResolvedValueOnce(response({ ...latest, content: "A的新知识点\n我的新增推导", version: 3 })) };
    render(<Harness transport={transport} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    const comparison = await screen.findByRole("region", { name: "笔记版本冲突" });
    expect(within(comparison).getByText("A的新知识点")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    expect(hasPendingWorkspaceEdits()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认合并并保存" }));
    const dialog = await screen.findByRole("dialog", { name: "确认保存合并稿？" });
    expect(transport.fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "继续核对" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    changeDraft("A的新知识点\n我的新增推导");
    await confirmMerge();
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "笔记正文" })).not.toBeInTheDocument());
    expect(JSON.parse(transport.fetch.mock.calls[1][1].body)).toEqual({ title: latest.title, content: "A的新知识点\n我的新增推导", expected_version: 2 });
    expect(screen.getByText("A的新知识点 我的新增推导", { exact: false })).toBeInTheDocument();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it("does not discard a draft when the user cancels loading the saved version", async () => {
    const latest = { ...savedNote, title: "共同课程笔记", content: "已保存最新正文", version: 2 };
    const onUpdateNote = vi.fn().mockResolvedValue({ status: "conflict", currentNote: latest, message: "版本变化" });
    render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByRole("region", { name: "笔记版本冲突" });
    fireEvent.click(screen.getByRole("button", { name: "载入已保存版本" }));
    const dialog = await screen.findByRole("dialog", { name: "放弃未保存的笔记修改？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
    fireEvent.click(screen.getByRole("button", { name: "载入已保存版本" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "放弃修改" }));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue(latest.content);
    expect(screen.queryByRole("region", { name: "笔记版本冲突" })).not.toBeInTheDocument();
    changeDraft("从已保存版本开始改");
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(onUpdateNote).toHaveBeenLastCalledWith(savedNote.id, { title: latest.title, content: "从已保存版本开始改", expectedVersion: 2 }));
  });

  it("retains an attempted merge when the latest version changes again", async () => {
    const latest = { ...payload, content: "A第二版", version: 2 };
    const newest = { ...payload, content: "A第三版的补充", version: 3 };
    const transport = { fetch: vi.fn().mockResolvedValueOnce(conflictResponse(latest)).mockResolvedValueOnce(conflictResponse(newest)) };
    render(<Harness transport={transport} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByRole("region", { name: "笔记版本冲突" });
    changeDraft("A第二版\n我的合并推导");
    await confirmMerge();
    await waitFor(() => expect(within(screen.getByRole("region", { name: "笔记版本冲突" })).getByText(newest.content)).toBeVisible());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("A第二版\n我的合并推导");
    expect(JSON.parse(transport.fetch.mock.calls[1][1].body).expected_version).toBe(2);
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    expect(screen.getByRole("button", { name: "保存修改" })).toBeDisabled();
  });

  it("network failure keeps the draft and retries with the same original version", async () => {
    const transport = { fetch: vi.fn().mockRejectedValueOnce(new Error("网络断开")).mockResolvedValueOnce(response({ ...payload, content: "我自己的新增推导", version: 2 })) };
    render(<Harness transport={transport} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("仍保留");
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "笔记正文" })).not.toBeInTheDocument());
    expect(transport.fetch.mock.calls.map((call) => JSON.parse(call[1].body).expected_version)).toEqual([1, 1]);
  });

  it("normal saves advance the version before editing again in the same window", async () => {
    const transport = { fetch: vi.fn().mockResolvedValueOnce(response({ ...payload, content: "第二版", version: 2 }))
      .mockResolvedValueOnce(response({ ...payload, content: "第三版", version: 3 })) };
    render(<Harness transport={transport} />);
    startEditing();
    changeDraft("第二版");
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "笔记正文" })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    changeDraft("第三版");
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(screen.getByText("第三版")).toBeVisible());
    expect(transport.fetch.mock.calls.map((call) => JSON.parse(call[1].body).expected_version)).toEqual([1, 2]);
  });

  it("missing versions keep the edit without issuing an unprotected save", async () => {
    const onUpdateNote = vi.fn();
    render(<WorkspaceNotesView notes={{ ...notes, notes: [{ ...savedNote, version: null }] }} onUpdateNote={onUpdateNote} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/版本/);
    expect(onUpdateNote).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
  });

  it("conflict comparisons never silently change the base version on a background refresh", async () => {
    const latest = { ...savedNote, content: "已核对第二版", version: 2 };
    const onUpdateNote = vi.fn().mockResolvedValueOnce({ status: "conflict", currentNote: latest }).mockResolvedValueOnce(false);
    const mounted = render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByRole("region", { name: "笔记版本冲突" });
    mounted.rerender(<WorkspaceNotesView notes={{ ...notes, notes: [{ ...savedNote, content: "刚刚保存第五版", version: 5 }] }} onUpdateNote={onUpdateNote} />);
    await confirmMerge();
    await waitFor(() => expect(onUpdateNote).toHaveBeenLastCalledWith(savedNote.id, { title: savedNote.title, content: "我自己的新增推导", expectedVersion: 2 }));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
  });

  it("keeps a pending merged save protected from leaving or duplicate submissions", async () => {
    const pending = defer();
    const latest = { ...savedNote, content: "已保存第二版", version: 2 };
    const onUpdateNote = vi.fn().mockResolvedValueOnce({ status: "conflict", currentNote: latest }).mockReturnValueOnce(pending.promise);
    render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    startEditing();
    changeDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByRole("region", { name: "笔记版本冲突" });
    await confirmMerge();
    expect(hasPendingWorkspaceEdits()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toBeDisabled();
    expect(onUpdateNote).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve(false));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我自己的新增推导");
    expect(hasPendingWorkspaceEdits()).toBe(false);
  });
});
