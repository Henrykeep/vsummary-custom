import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits, useWorkspaceNavigationGuard } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const summary = { title: "课程概括", content: "原始概括内容" };
const savedNote = { id: "note-1", title: "课程笔记", content: "原始笔记内容", source: "manual", createdAt: "2026-11-20T01:00:00Z", version: 1 };
const notes = { notes: [savedNote] };
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};
const unloadPrevented = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
function Guard({ dirty = false, pending = false }) {
  const guardProps = useWorkspaceNavigationGuard(dirty, { pending });
  return <div data-testid="guard" {...guardProps} />;
}
function createDraft() {
  fireEvent.click(screen.getByRole("button", { name: "记笔记" }));
  fireEvent.change(screen.getByRole("textbox", { name: "新笔记标题" }), { target: { value: "新课程笔记" } });
  fireEvent.change(screen.getByRole("textbox", { name: "新笔记正文" }), { target: { value: "尚未保存的推导" } });
}
function editNote() {
  fireEvent.click(screen.getByRole("button", { name: /课程笔记/ }));
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
}

describe("workspace navigation guard lifecycle", () => {
  it("scopes marker detection to a root and includes the root itself", () => {
    const mounted = render(<><section data-testid="scope"><Guard dirty pending /></section><aside data-testid="other" /></>);
    const root = screen.getByTestId("guard");
    expect(hasUnsavedWorkspaceEdits(root)).toBe(true);
    expect(hasPendingWorkspaceEdits(root)).toBe(true);
    expect(hasUnsavedWorkspaceEdits(screen.getByTestId("scope"))).toBe(true);
    expect(hasPendingWorkspaceEdits(screen.getByTestId("other"))).toBe(false);
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    mounted.unmount();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it("protects only dirty or pending changes and removes listeners when cleared", () => {
    const mounted = render(<Guard />);
    expect(unloadPrevented()).toBe(false);
    mounted.rerender(<Guard dirty />);
    expect(unloadPrevented()).toBe(true);
    expect(hasPendingWorkspaceEdits()).toBe(false);
    mounted.rerender(<Guard pending />);
    expect(unloadPrevented()).toBe(true);
    expect(hasPendingWorkspaceEdits()).toBe(true);
    mounted.rerender(<Guard />);
    expect(unloadPrevented()).toBe(false);
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it("remains effective in StrictMode and cleans up after unmount", () => {
    const mounted = render(<StrictMode><Guard dirty /></StrictMode>);
    expect(unloadPrevented()).toBe(true);
    mounted.unmount();
    expect(unloadPrevented()).toBe(false);
  });

  it("does not remove another editor's unload protection", () => {
    const first = render(<Guard dirty />);
    const second = render(<Guard dirty />);
    first.unmount();
    expect(unloadPrevented()).toBe(true);
    second.unmount();
    expect(unloadPrevented()).toBe(false);
  });
});

describe("AI summary unsaved changes", () => {
  it("distinguishes entering edit mode from changing and reverting text", () => {
    render(<WorkspaceAiSummaryView aiSummary={summary} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括标题" }), { target: { value: "新的标题" } });
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括标题" }), { target: { value: summary.title } });
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("preserves the draft when discard is cancelled and discards only after confirmation", async () => {
    render(<WorkspaceAiSummaryView aiSummary={summary} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括正文" }), { target: { value: "我的补充内容" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "放弃未保存的概括修改？" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toHaveValue("我的补充内容");
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    expect(screen.getByText(summary.content)).toBeVisible();
  });

  it("blocks navigation while even an unchanged document is being saved", async () => {
    const pending = deferred();
    const onUpdate = vi.fn(() => pending.promise);
    render(<WorkspaceAiSummaryView aiSummary={summary} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(hasPendingWorkspaceEdits()).toBe(true);
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    expect(unloadPrevented()).toBe(true);
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "正在保存" }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(true));
    expect(hasPendingWorkspaceEdits()).toBe(false);
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    expect(unloadPrevented()).toBe(false);
  });

  it.each(["false", "throw"])("retains changed text and protection after %s save failure", async (failure) => {
    const onUpdate = failure === "throw" ? vi.fn().mockRejectedValue(new Error("网络中断")) : vi.fn().mockResolvedValue(false);
    render(<WorkspaceAiSummaryView aiSummary={summary} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括正文" }), { target: { value: "必须保留的内容" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("仍保留");
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toHaveValue("必须保留的内容");
    expect(hasPendingWorkspaceEdits()).toBe(false);
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    expect(unloadPrevented()).toBe(true);
  });

  it("keeps an active editor visible when source data is temporarily cleared", () => {
    const mounted = render(<WorkspaceAiSummaryView aiSummary={summary} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括正文" }), { target: { value: "本地修改" } });
    mounted.rerender(<WorkspaceAiSummaryView aiSummary={null} loading />);
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toHaveValue("本地修改");
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
  });
});

describe("note draft navigation and save results", () => {
  it("allows a pristine draft to leave without a warning", () => {
    render(<WorkspaceNotesView notes={notes} />);
    fireEvent.click(screen.getByRole("button", { name: "记笔记" }));
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("heading", { name: "全部笔记" })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("preserves a new draft until the user explicitly confirms discarding", async () => {
    render(<WorkspaceNotesView notes={notes} />);
    createDraft();
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "放弃未保存的笔记修改？" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toHaveValue("尚未保存的推导");
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.getByRole("heading", { name: "全部笔记" })).toBeVisible();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "记笔记" }));
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toHaveValue("");
  });

  it("awaits creation, blocks leaving and duplicate save, then clears only on success", async () => {
    const pending = deferred();
    const onCreateNote = vi.fn(() => pending.promise);
    render(<WorkspaceNotesView notes={notes} onCreateNote={onCreateNote} />);
    createDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(hasPendingWorkspaceEdits()).toBe(true);
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toHaveValue("尚未保存的推导");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onCreateNote).toHaveBeenCalledExactlyOnceWith({ title: "新课程笔记", content: "尚未保存的推导", source: "manual" });
    await act(async () => pending.resolve(true));
    expect(screen.getByRole("heading", { name: "全部笔记" })).toBeVisible();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it.each(["false", "throw"])("retains the draft and permits retry after %s creation failure", async (failure) => {
    const onCreateNote = failure === "throw" ? vi.fn().mockRejectedValueOnce(new Error("保存离线")) : vi.fn().mockResolvedValueOnce(false);
    onCreateNote.mockResolvedValueOnce(true);
    render(<WorkspaceNotesView notes={notes} onCreateNote={onCreateNote} />);
    createDraft();
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("仍保留");
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toHaveValue("尚未保存的推导");
    expect(hasPendingWorkspaceEdits()).toBe(false);
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "全部笔记" })).toBeVisible());
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    expect(onCreateNote).toHaveBeenCalledTimes(2);
  });

  it("tracks edits against saved fields and confirms cancelling a changed note", async () => {
    render(<WorkspaceNotesView notes={notes} />);
    editNote();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: "我的修改" } });
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: savedNote.title } });
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "新增推导" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("新增推导");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(screen.getByText(savedNote.content)).toBeVisible();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it.each(["false", "throw"])("retains existing-note edits after %s update failure", async (failure) => {
    const onUpdateNote = failure === "throw" ? vi.fn().mockRejectedValue(new Error("更新失败")) : vi.fn().mockResolvedValue(false);
    render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    editNote();
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "未保存编辑" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("仍保留");
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("未保存编辑");
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
    expect(hasPendingWorkspaceEdits()).toBe(false);
    expect(onUpdateNote).toHaveBeenCalledExactlyOnceWith(savedNote.id, { title: savedNote.title, content: "未保存编辑", expectedVersion: 1 });
  });

  it("keeps unchanged-note saves guarded until the response arrives", async () => {
    const pending = deferred();
    const onUpdateNote = vi.fn(() => pending.promise);
    render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote} />);
    editNote();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(hasPendingWorkspaceEdits()).toBe(true);
    expect(unloadPrevented()).toBe(true);
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toBeDisabled();
    await act(async () => pending.resolve(true));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(hasUnsavedWorkspaceEdits()).toBe(false);
  });

  it("retains the edit and marker when a background notes refresh clears data", () => {
    const mounted = render(<WorkspaceNotesView notes={notes} />);
    editNote();
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "本地笔记编辑" } });
    mounted.rerender(<WorkspaceNotesView notes={null} notesLoading />);
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("本地笔记编辑");
    expect(hasUnsavedWorkspaceEdits()).toBe(true);
  });

  it("guards externally pending saves even on the loading screen", () => {
    const mounted = render(<WorkspaceNotesView notes={notes} savingNote notesLoading />);
    expect(hasPendingWorkspaceEdits()).toBe(true);
    expect(unloadPrevented()).toBe(true);
    mounted.rerender(<WorkspaceNotesView notes={notes} />);
    expect(hasPendingWorkspaceEdits()).toBe(false);
    expect(unloadPrevented()).toBe(false);
  });
});

describe("note save action result contract", () => {
  const state = { selectedSeriesId: "series", selectedVideoId: "video" };
  it("returns true only after the create result has been dispatched", async () => {
    const dispatch = vi.fn();
    const createVideoNote = vi.fn().mockResolvedValue(savedNote);
    const actions = createWorkspaceContentActionFactory({ createVideoNote })({ state, dispatch, selectedVideo: { title: "视频" } });
    expect(await actions.onCreateNote(savedNote)).toBe(true);
    expect(createVideoNote).toHaveBeenCalledExactlyOnceWith("series", "video", { title: savedNote.title, content: savedNote.content, source: "manual" });
    expect(dispatch).toHaveBeenLastCalledWith({ type: "note_created", seriesId: "series", videoId: "video", videoTitle: "视频", note: savedNote });
  });

  it("returns true only after the update result has been dispatched", async () => {
    const dispatch = vi.fn();
    const updateVideoNote = vi.fn().mockResolvedValue(savedNote);
    const actions = createWorkspaceContentActionFactory({ updateVideoNote })({ state, dispatch });
    expect(await actions.onUpdateNote(savedNote.id, { ...savedNote, expectedVersion: savedNote.version })).toBe(true);
    expect(updateVideoNote).toHaveBeenCalledExactlyOnceWith("series", "video", savedNote.id, { title: savedNote.title, content: savedNote.content, expectedVersion: 1 });
    expect(dispatch).toHaveBeenLastCalledWith({ type: "note_updated", seriesId: "series", videoId: "video", note: savedNote });
  });

  it.each(["create", "update"])("returns false instead of silently accepting a failed %s", async (operation) => {
    const dispatch = vi.fn();
    const api = { createVideoNote: vi.fn().mockRejectedValue(new Error("保存离线")), updateVideoNote: vi.fn().mockRejectedValue(new Error("保存离线")) };
    const actions = createWorkspaceContentActionFactory(api)({ state, dispatch, selectedVideo: { title: "视频" } });
    const result = operation === "create" ? await actions.onCreateNote(savedNote) : await actions.onUpdateNote(savedNote.id, { ...savedNote, expectedVersion: savedNote.version });
    expect(result).toBe(false);
    expect(dispatch).toHaveBeenLastCalledWith(operation === "create"
      ? { type: "load_failed", message: "保存离线" }
      : { type: "note_update_failed", seriesId: "series", videoId: "video" });
  });

  it("does not report missing-scope operations as saved", async () => {
    const api = { createVideoNote: vi.fn(), updateVideoNote: vi.fn() };
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory(api)({ state: {}, dispatch });
    expect(await actions.onCreateNote(savedNote)).toBe(false);
    expect(await actions.onUpdateNote(savedNote.id, savedNote)).toBe(false);
    const missingVideo = createWorkspaceContentActionFactory(api)({ state, dispatch });
    expect(await missingVideo.onCreateNote(savedNote)).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.createVideoNote).not.toHaveBeenCalled();
    expect(api.updateVideoNote).not.toHaveBeenCalled();
  });
});
