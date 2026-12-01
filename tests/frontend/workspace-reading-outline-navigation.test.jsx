import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }) }));

describe("explicit reading-outline navigation", () => {
  it("moves keyboard focus into the requested deep summary heading and retains its content anchor", async () => {
    const source = "## 开始阅读\n\n前面的正文。\n\n### 深层说明\n\n应准确抵达的完整正文。";
    const onGenerate = vi.fn(), onUpdate = vi.fn();
    const { container } = render(<WorkspaceAiSummaryView aiSummary={{ title: "保留的课程概括", content: source }}
      onGenerate={onGenerate} onUpdate={onUpdate} />);
    const target = screen.getByRole("heading", { name: "深层说明" });
    const originalId = target.id;
    const scroll = vi.fn();
    target.scrollIntoView = scroll;
    const trigger = screen.getByRole("button", { name: "打开正文目录" });
    fireEvent.click(trigger);
    const menu = document.getElementById(trigger.getAttribute("aria-controls"));
    const choice = within(menu).getByRole("button", { name: "深层说明", exact: true });
    choice.focus();
    fireEvent.click(choice);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior: "instant", block: "start" });
    expect(target).toHaveFocus();
    expect(target).toHaveAttribute("id", originalId);
    expect(target).toHaveAttribute("tabindex", "-1");
    expect(trigger).toHaveTextContent("深层说明");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    expect(target).toHaveFocus();
    expect(container.querySelector('[data-reading-field="content"]')).toHaveTextContent("应准确抵达的完整正文。");
    expect(onGenerate).not.toHaveBeenCalled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("lands on the requested chapter without seeking or expanding its transcript", async () => {
    const summary = { title: "章节测试", core_problem: "完整的核心问题", key_takeaways: [], chapters: [
      { id: "first", title: "开始章节", summary: "第一章正文", key_points: [], start_seconds: 0, end_seconds: 30, transcript_segments: [] },
      { id: "later", title: "后面的章节", summary: "后续完整正文", key_points: [], start_seconds: 30, end_seconds: 60,
        transcript_segments: [{ start_seconds: 30, end_seconds: 60, text: "保留的逐字原文" }] },
    ] };
    const onSeek = vi.fn(), onFollow = vi.fn();
    const { container } = render(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="saved"
      onSeek={onSeek} onFollowOverviewPlaybackChange={onFollow} />);
    const target = screen.getByRole("heading", { name: "后面的章节" });
    const chapter = container.querySelector('[data-reading-anchor="later"]');
    const scroll = vi.fn();
    chapter.scrollIntoView = scroll;
    const trigger = screen.getByRole("button", { name: "打开正文目录" });
    fireEvent.click(trigger);
    const menu = document.getElementById(trigger.getAttribute("aria-controls"));
    fireEvent.click(within(menu).getByRole("button", { name: "后面的章节", exact: true }));
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ behavior: "instant", block: "start" });
    expect(target).toHaveFocus();
    expect(chapter).toHaveAttribute("id", "overview-chapter-saved-later");
    expect(target).toHaveAttribute("data-reading-field", "chapters.title");
    expect(trigger).toHaveTextContent("后面的章节");
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    expect(target).toHaveFocus();
    expect(within(chapter).getByRole("button", { name: /查看本章原文/, expanded: false })).toBeVisible();
    expect(screen.queryByText("保留的逐字原文")).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    expect(onFollow).toHaveBeenCalledExactlyOnceWith(false);
  });
});
