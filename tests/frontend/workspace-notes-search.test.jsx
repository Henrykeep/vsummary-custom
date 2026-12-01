import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content }) => <p>{content}</p>,
}));

const initialNotes = [
  { id: "concept", title: "DDS 通信原理", content: "# 可靠性\n\n这里说明节点之间的通信。", version: 1 },
  { id: "experiment", title: "实验记录", content: `${"重复背景说明。".repeat(60)}\n\n最后验证了 **QoS 可靠性** 和跨机器发现。`, version: 1 },
  { id: "syntax", title: "C++ 与 [数组]", content: "[可见说明](https://hidden-destination.example)\n\n使用 a+b 验证表达式。", version: 1 },
].map((note) => ({ ...note, source: "manual", createdAt: "2026-11-29T01:00:00Z" }));

function renderNotes(props = {}) {
  return render(<WorkspaceNotesView notes={{ notes: initialNotes }} noteImageContext={{ seriesId: "s", videoId: "v" }} {...props} />);
}
function search(value) {
  const input = screen.getByRole("searchbox", { name: "搜索笔记标题或正文" });
  fireEvent.change(input, { target: { value } });
  return input;
}
function noteRows() { return [...document.querySelectorAll("[data-note-open]")]; }

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () { return this.parentElement; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("current lesson note search", () => {
  it("matches all terms across title and full readable content, highlights a late body hit", () => {
    renderNotes();
    search("实验 qos");
    expect(noteRows()).toHaveLength(1);
    expect(noteRows()[0]).toHaveAttribute("data-note-open", "experiment");
    expect(within(noteRows()[0]).getByText("QoS", { selector: "mark" })).toBeVisible();
    expect(noteRows()[0]).toHaveTextContent("最后验证了");
    expect(screen.getByText("找到 1 条 · 共 3 条")).toBeVisible();
    search("DDS 可靠性");
    expect(noteRows().map((node) => node.dataset.noteOpen)).toEqual(["concept"]);
  });

  it("treats regex characters literally and excludes Markdown link destinations", () => {
    renderNotes();
    for (const value of ["C++", "[数组]", "a+b"]) {
      search(value);
      expect(noteRows().map((node) => node.dataset.noteOpen)).toEqual(["syntax"]);
    }
    search("hidden-destination");
    expect(noteRows()).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "没有找到匹配的笔记" })).toBeVisible();
    search("可见说明");
    expect(noteRows()).toHaveLength(1);
  });

  it("clears with Escape while retaining keyboard focus, and does not clear during IME composition", () => {
    renderNotes();
    const input = search("找不到");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(input).toHaveValue("找不到");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(noteRows()).toHaveLength(3);
  });

  it("preserves the filter on detail and back, returning focus to the original filtered row", () => {
    renderNotes();
    search("可靠性");
    const row = noteRows()[1];
    row.focus(); fireEvent.click(row);
    expect(screen.getByRole("heading", { name: "实验记录" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(screen.getByRole("searchbox")).toHaveValue("可靠性");
    expect(noteRows()).toHaveLength(2);
    expect(noteRows()[1]).toHaveFocus();
  });

  it("does not apply a different lesson's query on scope change", () => {
    const view = renderNotes();
    search("找不到");
    view.rerender(<WorkspaceNotesView notes={{ notes: initialNotes }} noteImageContext={{ seriesId: "s", videoId: "other" }} />);
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(noteRows()).toHaveLength(3);
  });

  it("keeps the filter after creation and explains why the new note is not in these results", async () => {
    function Harness() {
      const [notes, setNotes] = useState(initialNotes);
      return <WorkspaceNotesView notes={{ notes }} onCreateNote={async (note) => {
        setNotes((entries) => [{ ...note, id: "created", version: 1 }, ...entries]);
        return true;
      }} />;
    }
    render(<Harness />);
    search("DDS");
    fireEvent.click(screen.getByRole("button", { name: "记笔记" }));
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记标题" }), { target: { value: "第二课" } });
    fireEvent.change(screen.getByRole("textbox", { name: "新笔记正文" }), { target: { value: "复习运动学。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    expect(await screen.findByRole("searchbox")).toHaveValue("DDS");
    expect(screen.getByText("笔记已保存。当前保留搜索条件，可清空搜索查看全部笔记。")).toBeVisible();
    expect(noteRows()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "清空笔记搜索" }));
    expect(noteRows()).toHaveLength(4);
    expect(screen.getByRole("searchbox")).toHaveFocus();
  });

  it("returns to search when editing removes the only matching row", async () => {
    function Harness() {
      const [notes, setNotes] = useState(initialNotes);
      return <WorkspaceNotesView notes={{ notes }} onUpdateNote={async (id, update) => {
        setNotes((entries) => entries.map((note) => note.id === id ? { ...note, ...update, version: 2 } : note));
        return true;
      }} />;
    }
    render(<Harness />);
    search("DDS");
    fireEvent.click(noteRows()[0]);
    fireEvent.click(screen.getByRole("button", { name: "编辑", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: "通信原理" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByRole("heading", { name: "通信原理" });
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveFocus());
    expect(noteRows()).toHaveLength(0);
    expect(screen.getByRole("searchbox")).toHaveValue("DDS");
  });
});
