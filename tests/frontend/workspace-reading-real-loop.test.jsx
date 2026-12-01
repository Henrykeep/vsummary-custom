import { webcrypto } from "node:crypto";
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureReadingSelection, readingSelectionRequest, readingSourceText } from "@workspace/workspace/model/readingSelection";
import { learningContentVersion } from "@workspace/workspace/model/learningReadingPosition";
import { useReadingSelection } from "@workspace/workspace/model/useReadingSelection";
import { WorkspaceReadingGuide } from "@workspace/workspace/ui/shared/WorkspaceReadingGuide";
import { WorkspaceReadingSelectionToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingSelectionToolbar";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";

const runtime = vi.hoisted(() => ({ api: { resourceUrl: value => value } }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

const scope = { workspace_id: "workspace", actor_id: "student" };
const original = "    if ready:\r\n        run()\r\n    else:\r\n\tstop()  \r\n\r\n";
const transcript = "这是已经保存、尚未展开的完整原文。";
const summary = { title: "只有逐字稿的课程", core_problem: "", key_takeaways: [], chapters: [
  { id: "chapter-first", title: "第一部分", summary: "", key_points: [], start_seconds: 0, end_seconds: 15,
    transcript_segments: [{ start_seconds: 0, end_seconds: 15, text: transcript }] },
  { id: "chapter-second", title: "第二部分", summary: "", key_points: [], start_seconds: 15, end_seconds: 30,
    transcript_segments: [{ start_seconds: 15, end_seconds: 30, text: "无需自动展开的下一章原文。" }] },
] };
let forbiddenFetch;

function selectText(element) {
  const range = document.createRange();
  range.selectNodeContents(element);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  return window.getSelection();
}

function OverviewHarness({ payload = summary, hidden = false }) {
  const containerRef = useRef(null);
  return <div ref={containerRef}><WorkspaceReadingGuide containerRef={containerRef} selectionState={{}} toolId="overview" />
    <div hidden={hidden}><WorkspaceOverviewContent ui={{}} summary={payload} contentScopeId="real-guide" /></div></div>;
}

function SelectionHarness({ api, contentVersion, onOpenReadingMarks }) {
  const containerRef = useRef(null);
  const selectionState = useReadingSelection({ api, containerRef, seriesId: "course", videoId: "lesson",
    sourceIdentity: contentVersion });
  return <><div ref={containerRef}><article data-reading-source-kind="ai_summary" data-reading-content-version={contentVersion}
    data-reading-title="代码课程"><pre data-reading-text aria-label="真实代码正文">{original}</pre></article></div>
    <WorkspaceReadingSelectionToolbar selectionState={selectionState} canPrepareQuestion={false}
      onOpenReadingMarks={onOpenReadingMarks} /></>;
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  forbiddenFetch = vi.fn(() => { throw new Error("Real network must not be used by reading-loop tests."); });
  vi.stubGlobal("fetch", forbiddenFetch);
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function () {
    return this.closest("[hidden],[inert]") ? [] : [{ width: 320, height: 28 }];
  });
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  window.getSelection().removeAllRanges();
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real reading-source onboarding", () => {
  it("offers an explicit transcript expansion instead of claiming an existing source is missing", async () => {
    render(<OverviewHarness />);
    expect(screen.queryByText(transcript)).not.toBeInTheDocument();
    const open = await screen.findByRole("button", { name: "展开一段原文" });
    expect(screen.getByRole("status")).toHaveTextContent("原文已准备好");
    expect(screen.getByRole("status")).not.toHaveTextContent("没有可摘录的正文");
    fireEvent.click(open);
    const paragraph = await screen.findByText(transcript);
    await waitFor(() => expect(paragraph).toHaveAttribute("data-reading-content-version"));
    expect(screen.getByRole("button", { name: /查看本章原文/, expanded: true })).toHaveFocus();
    expect(screen.queryByText("无需自动展开的下一章原文。")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "指出可以选的正文" }));
    expect(paragraph).toHaveAttribute("data-reading-guide-target", "true");
    const captured = captureReadingSelection(selectText(paragraph), paragraph.closest("[data-learning-document]"),
      { seriesId: "course", videoId: "lesson" });
    expect(captured).toMatchObject({ sourceKind: "transcript", quote: transcript, startSeconds: 0, endSeconds: 15 });
  });

  it("does not point at a missing-core placeholder as if it were course evidence", async () => {
    const { container } = render(<OverviewHarness payload={{ ...summary, core_problem: null }} />);
    expect(container.querySelector('[data-reading-field="core_problem"][data-reading-text]')).toBeNull();
    expect(await screen.findByRole("button", { name: "展开一段原文" })).toBeInTheDocument();
  });

  it("leaves readable overview text alone and never expands a transcript automatically", async () => {
    render(<OverviewHarness payload={{ ...summary, core_problem: "本课已有可选择的核心问题。" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "指出可以选的正文" }));
    expect(screen.getByText("本课已有可选择的核心问题。")).toHaveAttribute("data-reading-guide-target", "true");
    expect(screen.queryByRole("button", { name: "展开一段原文" })).not.toBeInTheDocument();
    expect(screen.queryByText(transcript)).not.toBeInTheDocument();
  });

  it("does not open a hidden lesson's transcript to satisfy another pane's guide", () => {
    render(<OverviewHarness hidden />);
    expect(screen.queryByRole("button", { name: "展开一段原文" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "指出可以选的正文" })).not.toBeInTheDocument();
  });
});

describe("selected source snapshot fidelity", () => {
  it.each(["ai_summary", "manual_note", "transcript"])("preserves every selected code character for %s", sourceKind => {
    const { container } = render(<article data-reading-source-kind={sourceKind} data-reading-content-version={`sha256:${"a".repeat(64)}`}>
      <pre data-reading-text>{original}</pre></article>);
    const selected = captureReadingSelection(selectText(container.querySelector("pre")), container, { seriesId: "course", videoId: "lesson" });
    expect(selected.quote).toBe(original);
    expect(selected.matchedText).toBe("if ready: run() else: stop()");
    const request = readingSelectionRequest({ ...selected, scope, sourceVersion: 1, contentVersion: `sha256:${"a".repeat(64)}` },
      "excerpt", "10000000-0000-4000-8000-000000000001");
    expect(request.quote).toBe(original);
  });

  it("rejects only blank selections and applies the existing limit to the full snapshot", () => {
    const { container, rerender } = render(<article data-reading-source-kind="ai_summary"><pre data-reading-text>{" \t\r\n "}</pre></article>);
    const resource = { seriesId: "course", videoId: "lesson" };
    expect(captureReadingSelection(selectText(container.querySelector("pre")), container, resource)).toBeNull();
    rerender(<article data-reading-source-kind="ai_summary"><pre data-reading-text>{"x" + " ".repeat(4000)}</pre></article>);
    expect(() => captureReadingSelection(selectText(container.querySelector("pre")), container, resource)).toThrow("4000");
  });

  it.each([["excerpt", "保存摘录", "摘录已保存"], ["bookmark", "存为书签", "书签已保存"]])(
    "keeps %s source text through an acknowledged save and exposes the saved-list return", async (kind, action, notice) => {
      const contentVersion = await learningContentVersion(readingSourceText("ai_summary", { title: "代码课程", content: original }));
      let stored;
      const api = { fetchJson: vi.fn(async (path, options = {}) => {
        if (path.includes("/reading-source?")) return { scope, source: { series_id: "course", video_id: "lesson", source_kind: "ai_summary",
          note_id: null, source_version: 1, content_version: contentVersion, title: "代码课程" } };
        if (options.method !== "POST" || path !== "/api/videos/course/lesson/reading-marks") throw new Error("Unexpected mock request.");
        stored = JSON.parse(options.body);
        return { scope, mark: { id: stored.mutation_id, series_id: "course", video_id: "lesson", series_title: "课程", video_title: "课节",
          kind: stored.kind, title: stored.title, quote: stored.quote, reference: stored.reference, version: 1, source_status: "current" } };
      }) };
      const onOpenReadingMarks = vi.fn();
      render(<SelectionHarness api={api} contentVersion={contentVersion} onOpenReadingMarks={onOpenReadingMarks} />);
      selectText(screen.getByLabelText("真实代码正文"));
      fireEvent(document, new Event("selectionchange"));
      const save = await screen.findByRole("button", { name: action });
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      expect(await screen.findByText(notice)).toBeVisible();
      expect(stored).toMatchObject({ kind, quote: original });
      expect(api.fetchJson).toHaveBeenCalledTimes(2);
      fireEvent.click(within(screen.getByLabelText("保存成功")).getByRole("button", { name: "查看已保存" }));
      expect(onOpenReadingMarks).toHaveBeenCalledExactlyOnceWith();
      expect(screen.queryByLabelText("保存成功")).not.toBeInTheDocument();
    });
});
