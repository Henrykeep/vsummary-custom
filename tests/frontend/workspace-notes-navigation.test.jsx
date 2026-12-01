import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content }) => <p>{content}</p>,
}));

const notes = Array.from({ length: 4 }, (_, index) => ({
  id: `note-${index}`, title: `第${index + 1}条实验笔记`, content: `第${index + 1}条完整实验记录。`,
  source: "manual", version: 1, createdAt: "2026-11-29T01:00:00Z",
}));

function renderNotes(props = {}) {
  return render(<div data-testid="reader" style={{ overflowY: "auto", height: 400 }}>
    <WorkspaceNotesView notes={{ notes }} {...props} />
  </div>);
}

function openNote(index = 2) {
  const row = screen.getByRole("button", { name: new RegExp(notes[index].title) });
  row.focus();
  fireEvent.click(row);
}

function clickButton(name, root = screen) {
  const button = root.getByRole("button", { name, exact: true });
  button.focus();
  fireEvent.click(button);
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () { return this.parentElement; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("note navigation keeps a useful reading position and keyboard focus", () => {
  it("opens a lower list item at its title and restores the originating row and list scroll", () => {
    renderNotes();
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 845;
    openNote();
    expect(reader.scrollTop).toBe(0);
    expect(screen.getByRole("heading", { name: notes[2].title })).toHaveFocus();
    reader.scrollTop = 500;
    clickButton("返回列表");
    expect(reader.scrollTop).toBe(845);
    expect(screen.getByRole("button", { name: new RegExp(notes[2].title) })).toHaveFocus();
  });

  it("focuses a new note title and returns to the new-note action after successful creation", async () => {
    const onCreateNote = vi.fn().mockResolvedValue(true);
    renderNotes({ onCreateNote });
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 180;
    clickButton("记笔记");
    expect(reader.scrollTop).toBe(0);
    expect(screen.getByRole("textbox", { name: "新笔记标题" })).toHaveFocus();
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记标题" }), { target: { value: "观察结果" } });
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记正文" }), { target: { value: "保留两次测量记录。" } });
    clickButton("保存笔记");
    await waitFor(() => expect(screen.getByRole("button", { name: "记笔记" })).toHaveFocus());
    expect(reader.scrollTop).toBe(180);
    expect(onCreateNote).toHaveBeenCalledExactlyOnceWith({ title: "观察结果", content: "保留两次测量记录。", source: "manual" });
  });

  it("keeps a failed creation draft and its scroll position instead of navigating", async () => {
    renderNotes({ onCreateNote: vi.fn().mockResolvedValue(false) });
    clickButton("记笔记");
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记标题" }), { target: { value: "待保存" } });
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记正文" }), { target: { value: "这段草稿不能丢。" } });
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 220;
    clickButton("保存笔记");
    await screen.findByRole("alert");
    expect(screen.getByRole("textbox", { name: "新笔记正文" })).toHaveValue("这段草稿不能丢。");
    expect(reader.scrollTop).toBe(220);
    expect(screen.queryByRole("heading", { name: "全部笔记" })).not.toBeInTheDocument();
  });

  it("focuses the edit title and returns to the saved heading after cancel or save", async () => {
    const onUpdateNote = vi.fn().mockResolvedValue(true);
    renderNotes({ onUpdateNote });
    openNote();
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 500;
    clickButton("编辑");
    expect(reader.scrollTop).toBe(0);
    expect(screen.getByRole("textbox", { name: "笔记标题" })).toHaveFocus();
    clickButton("取消");
    expect(screen.getByRole("heading", { name: notes[2].title })).toHaveFocus();
    clickButton("编辑");
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "补充一条结论。" } });
    reader.scrollTop = 300;
    clickButton("保存修改");
    await waitFor(() => expect(screen.getByRole("heading", { name: notes[2].title })).toHaveFocus());
    expect(reader.scrollTop).toBe(0);
    expect(onUpdateNote).toHaveBeenCalledExactlyOnceWith(notes[2].id, { title: notes[2].title, content: "补充一条结论。", expectedVersion: 1 });
  });

  it.each(["create", "edit"])("completes a pending %s without taking focus or scroll from another pane", async (mode) => {
    let resolveSave;
    const save = vi.fn(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<><button>另一分屏操作</button><div data-testid="reader" style={{ overflowY: "auto", height: 400 }}>
      <WorkspaceNotesView notes={{ notes }} onCreateNote={save} onUpdateNote={save} />
    </div></>);
    if (mode === "create") {
      clickButton("记笔记");
      fireEvent.change(screen.getByRole("textbox", { name: "新笔记标题" }), { target: { value: "异步保存" } });
      fireEvent.change(screen.getByRole("textbox", { name: "新笔记正文" }), { target: { value: "保存时继续使用另一分屏。" } });
    } else {
      openNote();
      clickButton("编辑");
      fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "保存时继续使用另一分屏。" } });
    }
    clickButton(mode === "create" ? "保存笔记" : "保存修改");
    expect(save).toHaveBeenCalledTimes(1);
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 260;
    const otherPane = screen.getByRole("button", { name: "另一分屏操作" });
    otherPane.focus();
    await act(async () => resolveSave(true));
    expect(screen.getByRole("heading", { name: mode === "create" ? "全部笔记" : notes[2].title })).toBeVisible();
    expect(otherPane).toHaveFocus();
    expect(reader.scrollTop).toBe(260);
  });

  it("preserves a dirty editor when cancelling the warning and restores the list only after confirmation", async () => {
    renderNotes();
    const reader = screen.getByTestId("reader");
    reader.scrollTop = 410;
    openNote();
    clickButton("编辑");
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "尚未保存的结论。" } });
    clickButton("返回列表");
    let dialog = await screen.findByRole("dialog", { name: "放弃未保存的笔记修改？" });
    clickButton("继续编辑", within(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "返回列表" })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("尚未保存的结论。");
    clickButton("返回列表");
    dialog = await screen.findByRole("dialog", { name: "放弃未保存的笔记修改？" });
    clickButton("放弃修改", within(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(notes[2].title) })).toHaveFocus());
    expect(reader.scrollTop).toBe(410);
  });

  it("places focus on the next remaining note after confirmed deletion", async () => {
    const onDeleteNote = vi.fn();
    function Harness() {
      const [entries, setEntries] = useState(notes);
      return <WorkspaceNotesView notes={{ notes: entries }} onDeleteNote={(id) => {
        onDeleteNote(id);
        setEntries((current) => current.filter((entry) => entry.id !== id));
      }} />;
    }
    render(<Harness />);
    openNote();
    clickButton("删除笔记");
    clickButton("确认删除", within(await screen.findByRole("dialog", { name: "删除这条笔记？" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onDeleteNote).toHaveBeenCalledExactlyOnceWith(notes[2].id);
    await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(notes[3].title) })).toHaveFocus());
  });

  it("leaves exact citation positioning to the reading target and ignores that old target on a later manual open", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scrollIntoView = vi.fn(function () { screen.getByTestId("reader").scrollTop = 625; });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      renderNotes({ readingTarget: { noteId: notes[2].id, matchedText: notes[2].content, revision: "note-reference" } });
      await waitFor(() => expect(screen.getByText(notes[2].content).closest("[data-reading-text]")).toHaveClass("workspace-reading-target"));
      expect(screen.getByTestId("reader").scrollTop).toBe(625);
      expect(screen.getByRole("heading", { name: notes[2].title })).not.toHaveFocus();
      clickButton("返回列表");
      const previousScrollCalls = scrollIntoView.mock.calls.length;
      openNote();
      expect(screen.getByTestId("reader").scrollTop).toBe(0);
      expect(screen.getByRole("heading", { name: notes[2].title })).toHaveFocus();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(scrollIntoView).toHaveBeenCalledTimes(previousScrollCalls);
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      else delete HTMLElement.prototype.scrollIntoView;
    }
  });

  it("does not replay a cancelled parent citation when a remote note refresh arrives", async () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      const target = { noteId: notes[2].id, matchedText: notes[2].content, revision: "cancelled-reference" };
      const view = render(<WorkspaceNotesView notes={{ notes }} readingTarget={target} />);
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      view.rerender(<WorkspaceNotesView notes={{ notes }} readingTarget={null} />);
      scroll.mockClear();
      const updatedNotes = notes.map((note, index) => index === 2 ? { ...note, content: `${note.content}远端新增内容。`, version: 2 } : note);
      view.rerender(<WorkspaceNotesView notes={{ notes: updatedNotes }} readingTarget={null} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      expect(scroll).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: notes[2].title })).toBeVisible();
      expect(screen.queryByText("已在当前正文中找到引用文字。")).not.toBeInTheDocument();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      else delete HTMLElement.prototype.scrollIntoView;
    }
  });
});
