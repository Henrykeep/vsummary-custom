import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: path => path } }),
}));

const citations = [{ id: "11", label: "发现机制", source_type: "transcript", slots: [
  { target_type: "video", series_id: "course", video_id: "lesson", start_seconds: 52, end_seconds: 64, text: "节点通过发现协议识别彼此。" },
] }];

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup() {
  const openCitation = vi.fn();
  render(<><WorkspaceMarkdownMessage content="课程依据[11]。保留未知标记[[citation:8]]。" citations={citations} onOpenCitationReference={openCitation} /><button>下一操作</button></>);
  return { link: screen.getByRole("link", { name: "11", exact: true }), next: screen.getByRole("button", { name: "下一操作" }), openCitation };
}

describe("citation source previews", () => {
  it("dismisses Escape without moving focus or activating a source", () => {
    const { link, openCitation } = setup();
    act(() => link.focus());
    const tooltip = screen.getByRole("tooltip");
    expect(link).toHaveAttribute("aria-describedby", tooltip.id);
    expect(tooltip).toHaveTextContent("节点通过发现协议识别彼此。");
    fireEvent.keyDown(link, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(link).toHaveFocus();
    expect(link).not.toHaveAttribute("aria-describedby");
    expect(openCitation).not.toHaveBeenCalled();
    expect(screen.getByText(/保留未知标记\[\[citation:8\]\]/)).toBeInTheDocument();
  });

  it("lets Tab focus leave, dismisses outside pointer, and preserves citation navigation", () => {
    const { link, next, openCitation } = setup();
    act(() => link.focus());
    act(() => next.focus());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(next).toHaveFocus();
    fireEvent.mouseEnter(link);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.pointerDown(next);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(next).toHaveFocus();
    act(() => link.focus());
    fireEvent.click(link);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(openCitation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ videoId: "lesson", seconds: 52, endSeconds: 64 }));
  });

  it("uses the seek-only citation callback with the complete series and video target", () => {
    const openCitation = vi.fn();
    const openCitationSeek = vi.fn();
    render(<WorkspaceMarkdownMessage content="课程依据[11]。" citations={citations}
      onOpenCitationReference={openCitation} onOpenCitationSeek={openCitationSeek} />);

    fireEvent.click(screen.getByRole("link", { name: "11", exact: true }));

    expect(openCitationSeek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId: "course",
      videoId: "lesson",
      seconds: 52,
      endSeconds: 64,
    }));
    expect(openCitation).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["non-finite", Number.POSITIVE_INFINITY],
    ["negative", -1],
  ])("does not navigate a citation with a %s timestamp", (_label, seconds) => {
    const openCitation = vi.fn();
    const openCitationSeek = vi.fn();
    const invalidCitations = [{ id: "11", label: "无效时间", source_type: "transcript", slots: [
      { target_type: "video", series_id: "course", video_id: "lesson", start_seconds: seconds, end_seconds: 64, text: "原文" },
    ] }];
    render(<WorkspaceMarkdownMessage content="课程依据[11]。" citations={invalidCitations}
      onOpenCitationReference={openCitation} onOpenCitationSeek={openCitationSeek} />);

    fireEvent.click(screen.getByRole("link", { name: "11", exact: true }));

    expect(openCitationSeek).not.toHaveBeenCalled();
    expect(openCitation).not.toHaveBeenCalled();
  });
});
