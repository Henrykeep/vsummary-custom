import { webcrypto } from "node:crypto";
import { createRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";
import { WorkspaceReadingMarksPanel } from "@workspace/workspace/ui/views/WorkspaceReadingMarksPanel";
import { WorkspaceReadingMarksDialog } from "@workspace/workspace/ui/views/WorkspaceReadingMarksDialog";
import { WorkspaceReadingSelectionToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingSelectionToolbar";
import { learningContentVersion } from "@workspace/workspace/model/learningReadingPosition";
import { readingSourceText } from "@workspace/workspace/model/readingSelection";

const transport = vi.hoisted(() => ({ fetchJson: vi.fn(), resourceUrl: (path) => path }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: transport, host: { features: {} } }) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content, headingIds }) =>
  <div>{content.split("\n").map((line, index) => line.startsWith("## ") ? <h2 key={index} id={headingIds?.[index + 1]}>{line.slice(3)}</h2>
    : line.trim() ? <p key={index}>{line}</p> : null)}</div> }));

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const sourceHash = `sha256:${"a".repeat(64)}`;
const mark = { id: "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5", series_id: "series-a", video_id: "video-a", series_title: "机器人", video_title: "DDS",
  kind: "excerpt", title: "DDS", quote: "发现节点", version: 1, source_status: "changed",
  reference: { source_kind: "ai_summary", source_version: 3, content_version: sourceHash, anchor: "ai-summary-outline-1", anchor_label: "DDS", ordinal: 0, start_seconds: null, end_seconds: null } };
const page = { scope, items: [mark], total: 1, page: 1, page_size: 20, has_more: false };
const note = (id, title, content) => ({ id, title, content, source: "manual", version: 1, createdAt: "2026-11-22T01:00:00Z", updatedAt: "2026-11-22T01:00:00Z" });
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  transport.fetchJson.mockReset();
  transport.fetchJson.mockResolvedValue(page);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scrollDescriptor);
  else delete HTMLElement.prototype.scrollIntoView;
});

describe("explicit source navigation wins over resume", () => {
  it("locates the requested AI text without restoring over it or writing learning completion", async () => {
    const summary = { title: "DDS", content: "## 节点发现\n初始段落。\n\n## 可靠性\n重试需要明确的边界。" };
    const contentVersion = await learningContentVersion(readingSourceText("ai_summary", summary));
    const learning = { enabled: true, ready: true, progress: { series_id: "series-a", video_id: "video-a", current_source_version: 42,
      completed: false, reading: { "ai-summary": { anchor_id: "ai-summary-outline-1", anchor_label: "节点发现", ordinal: 0, offset_ratio: 0,
        source_version: 42, content_version: await learningContentVersion(JSON.stringify(summary)) } } }, trackReading: vi.fn() };
    const onGenerate = vi.fn();
    const { container } = render(<WorkspaceAiSummaryView aiSummary={summary} learning={learning} onGenerate={onGenerate}
      readingTarget={{ seriesId: "series-a", videoId: "video-a", sourceKind: "ai_summary", sourceVersion: 42, contentVersion,
        anchor: "ai-summary-outline-4", matchedText: "重试需要明确的边界。", revision: "explicit-1" }} />);
    const target = screen.getByText("重试需要明确的边界。");
    await waitFor(() => expect(target).toHaveClass("workspace-reading-target"));
    expect(container.querySelector("#ai-summary-outline-1")).not.toHaveClass("workspace-reading-target");
    expect(learning.trackReading).not.toHaveBeenCalled();
    expect(learning.progress.completed).toBe(false);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(transport.fetchJson).not.toHaveBeenCalled();
  });

  it("opens the matching current transcript instead of trusting stale time after a source change", async () => {
    const summary = { title: "反馈", core_problem: "控制", key_takeaways: [], chapters: [
      { id: "early", title: "前半节", start_seconds: 0, end_seconds: 60, summary: "前半节概括", key_points: [], transcript_segments: [{ start_seconds: 0, end_seconds: 20, text: "前半节原文。" }] },
      { id: "late", title: "后半节", start_seconds: 60, end_seconds: 120, summary: "后半节概括", key_points: [], transcript_segments: [{ start_seconds: 60, end_seconds: 80, text: "尾部的原文细节。" }] },
    ] };
    const onSeek = vi.fn();
    render(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="source-target" onSeek={onSeek}
      readingTarget={{ sourceKind: "transcript", sourceVersion: 7, sourceStatus: "changed", startSeconds: 2, endSeconds: 5,
        matchedText: "尾部的原文细节。", revision: "transcript-ref-1" }} />);
    const target = await screen.findByText("尾部的原文细节。");
    await waitFor(() => expect(target).toHaveClass("workspace-reading-target"));
    expect(target).toHaveAttribute("data-reading-start-seconds", "60");
    expect(screen.queryByText("前半节原文。")).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByText(/正文已改版，已在当前正文中找到保存的文字/)).toBeVisible();
  });

  it("offers saved-source preview when a search field is not rendered rather than claiming an exact match", async () => {
    const summary = { title: "DDS", core_problem: "节点发现", key_takeaways: [], chapters: [] };
    const result = { id: "structured_summary:video-a" };
    const onOpenSearchSourcePreview = vi.fn();
    render(<WorkspaceOverviewContent ui={{}} summary={summary} onOpenSearchSourcePreview={onOpenSearchSourcePreview}
      readingTarget={{ sourceKind: "structured_summary", field: "markdown", matchedText: "只有原稿中有的字段", revision: "raw-1", searchResult: result, searchQuery: "原稿" }} />);
    expect(await screen.findByText(/未能核对完整引用文字/, {}, { timeout: 2000 })).toBeVisible();
    expect(onOpenSearchSourcePreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看保存的命中原文" }));
    expect(onOpenSearchSourcePreview).toHaveBeenCalledExactlyOnceWith(result, "原稿");
  });
});

describe("note source is opened without losing another draft", () => {
  it("opens only the referenced note and highlights its real text without saving", async () => {
    const notes = { notes: [note("note-1", "第一条", "## 实验\n第一条正文。"), note("note-2", "第二条", "## 观察\n记录发现节点的过程。") ] };
    const onUpdateNote = vi.fn();
    render(<WorkspaceNotesView notes={notes} onUpdateNote={onUpdateNote}
      readingTarget={{ sourceKind: "manual_note", noteId: "note-2", sourceVersion: 1, matchedText: "记录发现节点的过程。", revision: "note-ref-1" }} />);
    const target = await screen.findByText("记录发现节点的过程。");
    await waitFor(() => expect(target).toHaveClass("workspace-reading-target"));
    expect(screen.getByRole("heading", { level: 2, name: "第二条" })).toBeVisible();
    expect(screen.queryByText("第一条正文。")).not.toBeInTheDocument();
    expect(target.closest("[data-reading-source-kind]")).toHaveAttribute("data-reading-note-id", "note-2");
    expect(onUpdateNote).not.toHaveBeenCalled();
  });

  it("asks before switching a note with an unsaved edit and keeps that edit after cancel", async () => {
    const notes = { notes: [note("note-1", "第一条", "第一条正文。"), note("note-2", "第二条", "另一条正文。") ] };
    const mounted = render(<WorkspaceNotesView notes={notes} />);
    fireEvent.click(screen.getByRole("button", { name: /第一条.*手动笔记/ }));
    fireEvent.click(screen.getByTitle("编辑"));
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "我的未保存推导" } });
    mounted.rerender(<WorkspaceNotesView notes={notes} readingTarget={{ sourceKind: "manual_note", noteId: "note-2", matchedText: "另一条正文。", revision: "note-ref-2" }} />);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "放弃未保存的笔记修改？" })).toBeVisible());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我的未保存推导");
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("我的未保存推导");
  });
});

describe("selection actions and saved marks", () => {
  it("exposes keyboard actions but never sends a question on showing the selection", () => {
    const state = { selection: { quote: "发现节点", scope }, loading: false, saving: null, error: "", clear: vi.fn(),
      prepareQuestion: vi.fn(), saveExcerpt: vi.fn(), saveBookmark: vi.fn() };
    render(<WorkspaceReadingSelectionToolbar selectionState={state} />);
    expect(screen.getByText(/不会自动发送/)).toBeVisible();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(screen.getByRole("button", { name: "保存摘录" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "放进问题草稿" }));
    expect(state.prepareQuestion).toHaveBeenCalledTimes(1);
    expect(state.saveExcerpt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭选段操作" }));
    expect(state.clear).toHaveBeenCalledTimes(1);
  });

  it("loads snapshots read-only, warns about changed sources and only deletes after confirmation", async () => {
    const onOpenReference = vi.fn();
    render(<WorkspaceReadingMarksPanel onOpenReference={onOpenReference} />);
    await screen.findByText("发现节点");
    expect(transport.fetchJson.mock.calls[0][1]).toEqual({ signal: expect.any(AbortSignal) });
    expect(screen.getByText(/正文已改版，将按同名小节/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "回看来源" }));
    expect(onOpenReference).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seriesId: "series-a", videoId: "video-a", matchedText: "发现节点", sourceStatus: "changed" }));
    fireEvent.click(screen.getByRole("button", { name: "删除摘录：DDS" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "删除这条摘录或书签？" })).toBeVisible());
    expect(transport.fetchJson).toHaveBeenCalledTimes(1);
    transport.fetchJson.mockResolvedValueOnce({ scope, deleted_id: mark.id });
    transport.fetchJson.mockResolvedValue({ ...page, items: [], total: 0 });
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.queryByText("发现节点")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除这条摘录或书签？" })).not.toBeInTheDocument());
    expect(transport.fetchJson.mock.calls[1][1].method).toBe("DELETE");
    expect(transport.fetchJson.mock.calls[2][1]).toEqual({ signal: expect.any(AbortSignal) });
  });

  it("keeps a missing-source quotation but disables unreliable source navigation", async () => {
    transport.fetchJson.mockResolvedValue({ ...page, items: [{ ...mark, source_status: "missing" }] });
    render(<WorkspaceReadingMarksPanel onOpenReference={vi.fn()} />);
    await screen.findByText("发现节点");
    expect(screen.getByText(/摘录快照仍保留/)).toBeVisible();
    expect(screen.getByRole("button", { name: "回看来源" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除摘录：DDS" })).toBeEnabled();
  });

  it("returns keyboard focus to the menu trigger when the marks dialog closes", async () => {
    const returnFocusRef = createRef();
    const mounted = render(<><button ref={returnFocusRef}>打开摘录</button><WorkspaceReadingMarksDialog open={false} onClose={vi.fn()} returnFocusRef={returnFocusRef} /></>);
    screen.getByRole("button", { name: "打开摘录" }).focus();
    mounted.rerender(<><button ref={returnFocusRef}>打开摘录</button><WorkspaceReadingMarksDialog open onClose={vi.fn()} returnFocusRef={returnFocusRef} /></>);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "摘录与书签" })).toBeVisible());
    mounted.rerender(<><button ref={returnFocusRef}>打开摘录</button><WorkspaceReadingMarksDialog open={false} onClose={vi.fn()} returnFocusRef={returnFocusRef} /></>);
    await waitFor(() => expect(screen.getByRole("button", { name: "打开摘录" })).toHaveFocus());
  });
});
