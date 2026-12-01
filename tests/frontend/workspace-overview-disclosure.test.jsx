import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";
import { WorkspaceOverviewView } from "@workspace/workspace/ui/views/WorkspaceOverviewView";
import { toWorkspaceSummary } from "@workspace/workspace/model/workspaceViewModel";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }) }));

const summary = {
  core_problem: "从原文理解系统反馈",
  key_takeaways: [],
  generationWarnings: ["某些内容需要人工核验"],
  chapters: [{
    id: "chapter-one", title: "反馈系统", start_seconds: 0, end_seconds: 60, summary: "本章描述反馈系统。", key_points: [],
    transcript_segments: [
      { start_seconds: 0, end_seconds: 20, text: "先观察输出，再比较偏差。" },
      { start_seconds: 20, end_seconds: 40, text: "将偏差信号送回控制端。" },
    ],
  }],
};
afterEach(() => vi.restoreAllMocks());

describe("overview transcript disclosure", () => {
  it("keeps source text collapsed until requested and preserves scoped seek targets", () => {
    const onSeek = vi.fn();
    const onFollowOverviewPlaybackChange = vi.fn();
    const { container } = render(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="video-one"
      onSeek={onSeek} onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange} />);
    expect(container.querySelector("details, summary")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("某些内容需要人工核验");
    expect(screen.queryByText("先观察输出，再比较偏差。")).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: /查看本章原文.*2 段转写/, expanded: false });
    expect(document.getElementById("overview-transcript-video-one-chapter-one")).toContainElement(trigger);
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(trigger.getAttribute("aria-controls"))).toBeVisible();
    expect(onFollowOverviewPlaybackChange).toHaveBeenCalledWith(false);
    const segment = screen.getByRole("button", { name: /先观察输出，再比较偏差/ });
    expect(segment).toHaveAttribute("id", "overview-transcript-segment-video-one-chapter-one-0");
    expect(segment.parentElement.closest("button")).toBeNull();
    fireEvent.click(segment);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith({ seconds: 0, endSeconds: 20, chapterTitle: "反馈系统",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", content: JSON.stringify(summary),
        chapterId: "chapter-one", segmentIndex: 0, expandedChapterIds: ["chapter-one"] }) });
    fireEvent.click(screen.getByRole("button", { name: "收起本章原文" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("先观察输出，再比较偏差。")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("opens the cited chapter automatically and Escape restores focus without seeking", async () => {
    const onSeek = vi.fn();
    render(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="citation"
      citationFocus={{ requestId: "citation-one", chapterId: "chapter-one", seconds: 25, endSeconds: 30 }} onSeek={onSeek} />);
    const trigger = await screen.findByRole("button", { name: /查看本章原文/, expanded: true });
    const segment = screen.getByRole("button", { name: /将偏差信号送回控制端/ });
    expect(segment).toHaveAttribute("aria-current", "time");
    await waitFor(() => expect(document.getElementById(trigger.getAttribute("aria-controls"))).toBeVisible());
    expect(onSeek).not.toHaveBeenCalled();
    segment.focus();
    fireEvent.keyDown(segment, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("positions the actual cited sentence in its own pane after a preceding image changes layout", async () => {
    const calls = [];
    const previous = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (options) { calls.push({ element: this, options }); };
    try {
      render(<><section data-testid="other-pane"><WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}} /></section>
        <section data-testid="source-pane"><WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}}
          citationFocus={{ requestId: "source-jump", seconds: 25, endSeconds: 30 }} /></section></>);
      const targetPane = screen.getByTestId("source-pane");
      const target = within(targetPane).getByRole("button", { name: /将偏差信号送回控制端/ });
      await waitFor(() => expect(calls.some(call => call.element === target && call.options.block === "center")).toBe(true));
      expect(target).toHaveFocus();
      expect(within(screen.getByTestId("other-pane")).queryByText("将偏差信号送回控制端。")).not.toBeInTheDocument();
      const before = calls.filter(call => call.element === target).length;
      const image = document.createElement("img");
      targetPane.querySelector(".workspace-overview-document").prepend(image);
      fireEvent.load(image);
      await waitFor(() => expect(calls.filter(call => call.element === target).length).toBeGreaterThan(before));
      fireEvent.click(within(targetPane).getByRole("button", { name: "收起本章原文" }));
      const afterCollapse = calls.length;
      fireEvent.load(image);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(calls).toHaveLength(afterCollapse);
    } finally {
      if (previous) HTMLElement.prototype.scrollIntoView = previous;
      else delete HTMLElement.prototype.scrollIntoView;
    }
  });

  it("cancels pending citation positioning when a different live control takes focus", async () => {
    render(<><input aria-label="另外的操作" /><WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}}
      citationFocus={{ requestId: "late-jump", seconds: 25 }} /></>);
    const control = screen.getByRole("textbox", { name: "另外的操作" });
    control.focus();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
    expect(control).toHaveFocus();
  });

  it("highlights a newly selected citation after watching another sentence until following playback is enabled", async () => {
    const citationFocus = { requestId: "after-playback", seconds: 25 };
    const { rerender } = render(<WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}}
      citationFocus={citationFocus} playbackTime={5} followOverviewPlayback={false} />);
    expect(screen.getByRole("button", { name: /将偏差信号送回控制端/ })).toHaveAttribute("aria-current", "time");
    expect(screen.getByRole("button", { name: /先观察输出，再比较偏差/ })).not.toHaveAttribute("aria-current");
    rerender(<WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}}
      citationFocus={citationFocus} playbackTime={5} followOverviewPlayback />);
    expect(screen.getByRole("button", { name: /先观察输出，再比较偏差/ })).toHaveAttribute("aria-current", "time");
    expect(screen.getByRole("button", { name: /将偏差信号送回控制端/ })).not.toHaveAttribute("aria-current");
  });

  it("keeps read-only transcripts readable without enabling unavailable seek actions", () => {
    render(<WorkspaceOverviewContent ui={{}} summary={summary} />);
    fireEvent.click(screen.getByRole("button", { name: /查看本章原文/ }));
    expect(screen.getByText("先观察输出，再比较偏差。")).toBeVisible();
    expect(screen.getByRole("button", { name: /先观察输出，再比较偏差/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "收起本章原文" })).toBeEnabled();
  });

  it("explains that the visible guide is not the verbatim source", () => {
    render(<WorkspaceOverviewContent ui={{}} summary={summary} />);
    expect(screen.getByText("AI 整理导读，非逐字稿；原文与时间点见各章下方。")).toBeVisible();
    expect(screen.getByRole("heading", { name: "章节导读" })).toBeVisible();
    expect(screen.getByRole("button", { name: /查看本章原文/, expanded: false })).toBeVisible();
  });

  it("keeps every takeaway visible after the chapters with the original reading fields", () => {
    const takeaways = ["保留的第一条收获，不能截断。", "保留的第二条收获，包括原有文字。"]; 
    const { container } = render(<WorkspaceOverviewContent ui={{ showTakeaways: true }} summary={{ ...summary, key_takeaways: takeaways }} contentScopeId="ordered" />);
    const chapter = container.querySelector('[data-reading-anchor="chapter-one"]');
    const takeawaysSection = container.querySelector("[data-overview-takeaways]");
    expect(chapter.compareDocumentPosition(takeawaysSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chapter).toHaveAttribute("id", "overview-chapter-ordered-chapter-one");
    for (const takeaway of takeaways) {
      const text = screen.getByText(takeaway);
      expect(text).toBeVisible();
      expect(text).toHaveAttribute("data-reading-text");
      expect(text).toHaveAttribute("data-reading-field", "key_takeaways");
      expect(text.closest('[hidden], details')).toBeNull();
    }
  });

  it("jumps directly to the unchanged takeaways and back to chapters without seeking or generating", () => {
    const onSeek = vi.fn(), onFollow = vi.fn();
    render(<WorkspaceOverviewView ui={{ showTakeaways: true }} tools={{ overview: { generated: true } }}
      summary={{ ...summary, key_takeaways: ["完整保留的收获"], chapters: [...summary.chapters, {
        ...summary.chapters[0], id: "chapter-two", title: "后续主题", start_seconds: 60, end_seconds: 120,
      }] }} selectedVideo={{ id: "video-one" }}
      onSeek={onSeek} onFollowOverviewPlaybackChange={onFollow} />);
    fireEvent.click(screen.getByRole("button", { name: "后续主题", exact: true }));
    expect(screen.getByRole("button", { name: "后续主题", exact: true })).toHaveAttribute("aria-current", "location");
    fireEvent.click(screen.getByRole("button", { name: "关键收获 1" }));
    expect(screen.getByRole("heading", { name: "关键收获", exact: true })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "回到章节开头" }));
    expect(screen.getByRole("heading", { name: "章节导读", exact: true })).toHaveFocus();
    expect(screen.getByRole("button", { name: "反馈系统", exact: true })).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("button", { name: "编辑内容" })).toBeVisible();
    expect(onFollow).toHaveBeenCalledWith(false);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("still locates a saved takeaway citation after the reading-order change", async () => {
    const takeaway = "已保存的收获原文仍可精准定位。";
    render(<WorkspaceOverviewContent ui={{ showTakeaways: true }} summary={{ ...summary, key_takeaways: [takeaway] }}
      readingTarget={{ sourceKind: "structured_summary", field: "key_takeaways", matchedText: takeaway, revision: "saved-takeaway" }} />);
    await waitFor(() => expect(screen.getByText(takeaway)).toHaveClass("workspace-reading-target"));
    expect(await screen.findByRole("status")).toHaveTextContent("已在当前正文中找到引用文字");
  });

  it("preserves and opens unmatched source without assigning it to an AI chapter", () => {
    const onSeek = vi.fn();
    const payload = { ...summary, title: "课程", unassigned_transcript_segments: [
      { start_seconds: 90, end_seconds: 96, text: "未分章的完整结尾。" },
    ] };
    const normalized = toWorkspaceSummary(payload);
    expect(normalized.unassigned_transcript_segments).toEqual(payload.unassigned_transcript_segments);
    expect(normalized.chapters).toHaveLength(1);
    render(<WorkspaceOverviewContent ui={{}} summary={normalized} contentScopeId="unassigned" onSeek={onSeek} />);
    const trigger = screen.getByRole("button", { name: /查看未分章原文.*1 段转写/, expanded: false });
    expect(screen.queryByText("未分章的完整结尾。")).not.toBeInTheDocument();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: /未分章的完整结尾/ }));
    expect(onSeek).toHaveBeenCalledExactlyOnceWith({ seconds: 90, endSeconds: 96, chapterTitle: "未分章原文",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", content: JSON.stringify(normalized),
        chapterId: "unassigned-transcript", segmentIndex: 0, expandedChapterIds: ["unassigned-transcript"] }) });
    fireEvent.click(screen.getByRole("button", { name: "收起未分章原文" }));
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a citation into unmatched source even when a chapter uses the reserved-looking id", async () => {
    const payload = { ...summary, chapters: [{ ...summary.chapters[0], id: "unassigned-transcript" }],
      unassigned_transcript_segments: [{ start_seconds: 90, end_seconds: 96, text: "末尾可引用原文" }] };
    render(<WorkspaceOverviewContent ui={{}} summary={payload} contentScopeId="unassigned-citation"
      citationFocus={{ requestId: "tail-citation", seconds: 92, endSeconds: 95 }} />);
    const trigger = await screen.findByRole("button", { name: /查看未分章原文/, expanded: true });
    expect(document.getElementById("overview-transcript-unassigned-citation-unassigned-transcript-source")).toContainElement(trigger);
    expect(screen.getByRole("button", { name: /末尾可引用原文/ })).toHaveAttribute("aria-current", "time");
    expect(screen.getByRole("button", { name: /查看本章原文/, expanded: false })).toBeVisible();
  });
});
