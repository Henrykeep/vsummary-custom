import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceLearningActionsMenu } from "@workspace/workspace/ui/shared/WorkspaceLearningActionsMenu";

const exportActions = [
  { href: "/api/export/summary.md", label: "视频导出", enabled: true },
  { href: "/api/export/notes.md", label: "笔记导出", enabled: false, disabledReason: "笔记尚未生成" },
];
const subtitleSettings = {
  subtitlesEnabled: true,
  onSubtitlesEnabledChange: vi.fn(),
  followOverviewPlayback: false,
  onFollowOverviewPlaybackChange: vi.fn(),
  style: { color: "#ffffff", backgroundColor: "#111827", fontScale: 4.2, position: 82 },
  onStyleChange: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("learning header action menu", () => {
  it("collapses exports and subtitle settings behind one accessible menu", () => {
    render(<WorkspaceLearningActionsMenu exportActions={exportActions} subtitleSettings={subtitleSettings} />);
    const trigger = screen.getByRole("button", { name: "更多课程操作" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);

    const menu = screen.getByRole("menu", { name: "更多课程操作" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(menu).getByRole("menuitem", { name: "视频导出" }))
      .toHaveAttribute("href", "/api/export/summary.md");
    expect(within(menu).getByRole("menuitem", { name: "视频导出" })).toHaveAttribute("download");
    expect(within(menu).getByRole("menuitem", { name: "笔记导出" }))
      .toHaveAttribute("title", "笔记尚未生成");
    expect(within(menu).getByRole("menuitem", { name: "字幕设置" })).toBeEnabled();
  });

  it("opens subtitle settings from the menu and restores focus to the trigger on close", async () => {
    render(<WorkspaceLearningActionsMenu exportActions={exportActions} subtitleSettings={subtitleSettings} />);
    const trigger = screen.getByRole("button", { name: "更多课程操作" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "字幕设置" }));

    const dialog = await screen.findByRole("dialog", { name: "字幕设置" });
    expect(dialog).toBeVisible();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "字幕设置" })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("renders no orphan trigger when the current tool has no menu actions", () => {
    const { container } = render(<WorkspaceLearningActionsMenu exportActions={[]} subtitleSettings={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
