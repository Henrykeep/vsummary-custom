import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLearningDock, WorkspaceLearningHeader, WorkspaceLearningNavigation } from "@workspace/workspace/ui/WorkspaceLearningHeader";
import { loadWorkspacePresentation, normalizeWorkspacePresentation, persistWorkspacePresentation, resolveFocusTool, WORKSPACE_PRESENTATION_KEY } from "@workspace/workspace/ui/workspacePresentation";

afterEach(() => vi.unstubAllGlobals());

describe("learning presentation preferences", () => {
  it("opens reading rather than a player by default without touching saved layouts", () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    expect(loadWorkspacePresentation(storage)).toEqual({ mode: "focus", tools: { video: "ai-summary", series: "series-overview" } });
    expect(storage.getItem).toHaveBeenCalledWith(WORKSPACE_PRESENTATION_KEY);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps scope choices separate and rejects unsupported tools", () => {
    expect(normalizeWorkspacePresentation({ mode: "other", tools: { video: "series-overview", series: "preview" } }))
      .toEqual({ mode: "focus", tools: { video: "ai-summary", series: "series-overview" } });
    const value = { mode: "split", tools: { video: "notes", series: "practice" } };
    expect(normalizeWorkspacePresentation(value)).toEqual(value);
  });

  it("handles unavailable or corrupt storage without crashing navigation", () => {
    const storage = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(loadWorkspacePresentation(storage).mode).toBe("focus");
    expect(persistWorkspacePresentation({}, storage)).toBe(false);
    expect(loadWorkspacePresentation({ getItem: () => "{" }).tools.video).toBe("ai-summary");
  });

  it("persists only presentation preferences and respects a media-disabled host", () => {
    const value = { mode: "focus", tools: { video: "preview", series: "ai-chat" } };
    const storage = { setItem: vi.fn() };
    expect(persistWorkspacePresentation(value, storage)).toBe(true);
    expect(storage.setItem).toHaveBeenCalledWith(WORKSPACE_PRESENTATION_KEY, JSON.stringify(value));
    expect(resolveFocusTool(value, "video", false)).toBe("overview");
    expect(resolveFocusTool(value, "video", true)).toBe("preview");
  });
});

describe("learning navigation", () => {
  const properties = { activeSeries: { title: "机器人入门", videos: [{ id: "first", title: "节点", processed: true }] },
    selectedVideo: { id: "first", title: "节点" }, scope: "video", mode: "focus", toolId: "ai-summary", panelId: "focus::video", mediaPreviewEnabled: true };

  it("exposes direct tabs and mode switching without invoking content generation", () => {
    const onSelectTool = vi.fn();
    const onModeChange = vi.fn();
    render(<WorkspaceLearningHeader {...properties} onSelectTool={onSelectTool} onModeChange={onModeChange} />);
    expect(screen.getByRole("heading", { name: "节点" })).toBeVisible();
    expect(screen.getByRole("tablist", { name: "本课学习功能" })).toHaveAttribute("aria-orientation", "horizontal");
    expect(screen.getByRole("tab", { name: "AI 概括" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "学习检验" }));
    expect(onSelectTool).toHaveBeenCalledWith("practice");
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(onModeChange).toHaveBeenCalledWith("split");
  });

  it("supports manual arrow-key tab navigation without activating content", () => {
    const onSelectTool = vi.fn();
    render(<WorkspaceLearningHeader {...properties} onSelectTool={onSelectTool} />);
    const summary = screen.getByRole("tab", { name: "AI 概括" });
    summary.focus();
    fireEvent.keyDown(summary, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "AI 整理逐字稿" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "End" });
    expect(screen.getByRole("tab", { name: "视频工具" })).toHaveFocus();
    expect(onSelectTool).not.toHaveBeenCalled();
  });

  it("uses vertical dock keys on desktop without activating or intercepting horizontal arrows", () => {
    const onSelectTool = vi.fn();
    render(<WorkspaceLearningNavigation scope="video" toolId="ai-summary" mediaPreviewEnabled rail onSelectTool={onSelectTool} />);
    expect(screen.getByRole("tablist", { name: "本课学习功能" })).toHaveAttribute("aria-orientation", "vertical");
    const summary = screen.getByRole("tab", { name: "AI 概括" });
    const transcript = screen.getByRole("tab", { name: "AI 整理逐字稿" });
    summary.focus();
    fireEvent.keyDown(summary, { key: "ArrowDown" });
    expect(transcript).toHaveFocus();
    expect(fireEvent.keyDown(transcript, { key: "ArrowRight" })).toBe(true);
    expect(transcript).toHaveFocus();
    fireEvent.keyDown(transcript, { key: "Home" });
    expect(summary).toHaveFocus();
    fireEvent.keyDown(summary, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "视频工具" })).toHaveFocus();
    expect(summary).toHaveAttribute("aria-selected", "true");
    expect(summary).toHaveAttribute("tabindex", "0");
    expect(transcript).toHaveAttribute("tabindex", "-1");
    expect(onSelectTool).not.toHaveBeenCalled();
    fireEvent.click(transcript);
    expect(onSelectTool).toHaveBeenCalledExactlyOnceWith("overview");
  });

  it("updates dock orientation on breakpoint changes while preserving the focused and selected tabs", () => {
    const listeners = new Set();
    const mediaQuery = {
      matches: false,
      addEventListener: vi.fn((event, listener) => listeners.add(listener)),
      removeEventListener: vi.fn((event, listener) => listeners.delete(listener)),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => mediaQuery));
    const onSelectTool = vi.fn();
    render(<WorkspaceLearningNavigation scope="video" toolId="ai-summary" mediaPreviewEnabled rail onSelectTool={onSelectTool} />);
    const navigation = screen.getByRole("tablist", { name: "本课学习功能" });
    const summary = screen.getByRole("tab", { name: "AI 概括" });
    summary.focus();
    fireEvent.keyDown(summary, { key: "ArrowDown" });
    const transcript = screen.getByRole("tab", { name: "AI 整理逐字稿" });
    expect(transcript).toHaveFocus();

    act(() => {
      mediaQuery.matches = true;
      listeners.forEach((listener) => listener());
    });
    expect(navigation).toHaveAttribute("aria-orientation", "horizontal");
    expect(transcript).toHaveFocus();
    expect(fireEvent.keyDown(transcript, { key: "ArrowDown" })).toBe(true);
    expect(transcript).toHaveFocus();
    fireEvent.keyDown(transcript, { key: "ArrowRight" });
    const mindmap = screen.getByRole("tab", { name: "思维导图" });
    expect(mindmap).toHaveFocus();

    act(() => {
      mediaQuery.matches = false;
      listeners.forEach((listener) => listener());
    });
    expect(navigation).toHaveAttribute("aria-orientation", "vertical");
    expect(mindmap).toHaveFocus();
    fireEvent.keyDown(mindmap, { key: "ArrowDown" });
    expect(screen.getByRole("tab", { name: "学习检验" })).toHaveFocus();
    expect(summary).toHaveAttribute("aria-selected", "true");
    expect(onSelectTool).not.toHaveBeenCalled();
    expect(window.matchMedia).toHaveBeenCalledWith("(max-width: 639px)");
  });

  it("keeps direct tools and layout switches reachable when the dock collapses", () => {
    const onSelectTool = vi.fn();
    const onModeChange = vi.fn();
    const onEqualize = vi.fn();
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() };
    const { container } = render(<WorkspaceLearningDock scope="video" toolId="ai-summary" mediaPreviewEnabled
      onSelectTool={onSelectTool} mode="split" onModeChange={onModeChange} onEqualize={onEqualize} storage={storage} />);
    const navigation = screen.getByRole("tablist", { name: "本课学习功能" });
    expect(navigation).toHaveAttribute("aria-orientation", "vertical");
    const collapse = screen.getByRole("button", { name: "折叠学习导航" });
    expect(collapse).toHaveAttribute("aria-controls", navigation.id);
    collapse.focus();
    fireEvent.click(collapse);
    expect(screen.getByRole("button", { name: "展开学习导航" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "展开学习导航" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".workspace-learning-dock")).toHaveClass("is-collapsed");
    expect(screen.getAllByRole("tab")).toHaveLength(9);
    fireEvent.click(screen.getByRole("tab", { name: "思维导图" }));
    expect(onSelectTool).toHaveBeenCalledExactlyOnceWith("mindmap");
    fireEvent.click(screen.getByRole("button", { name: "左右等分" }));
    expect(onEqualize).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "专注学习" }));
    expect(onModeChange).toHaveBeenCalledExactlyOnceWith("focus");
    expect(storage.setItem).toHaveBeenCalledWith("video-include.learning-dock-collapsed", "true");
  });

  it("restores a collapsed dock and tolerates unavailable preference storage", () => {
    const storage = { getItem: () => "true", setItem: () => { throw new Error("denied"); } };
    render(<WorkspaceLearningDock scope="video" toolId="ai-summary" mediaPreviewEnabled storage={storage} />);
    expect(screen.getByRole("button", { name: "展开学习导航" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "展开学习导航" }));
    expect(screen.getByRole("button", { name: "折叠学习导航" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("tab")).toHaveLength(9);
  });

  it("keeps full long lesson titles separate from export and layout controls", () => {
    const title = "第三十七课：机器人分布式通信中节点发现、服务质量与复杂网络故障恢复";
    const onExport = vi.fn();
    const onModeChange = vi.fn();
    const { container } = render(<WorkspaceLearningHeader {...properties} selectedVideo={{ id: "first", title }}
      showNavigation={false} actions={<button type="button" onClick={onExport}>导出当前内容</button>}
      trailingActions={<button type="button">阅读设置</button>} onModeChange={onModeChange} />);
    const heading = screen.getByRole("heading", { name: title });
    expect(heading).toHaveAttribute("title", title);
    const titleRow = container.querySelector(".workspace-learning-title-row");
    const utilities = container.querySelector(".workspace-learning-utilities");
    const exportButton = screen.getByRole("button", { name: "导出当前内容" });
    expect(titleRow).toContainElement(heading);
    expect(titleRow).not.toContainElement(exportButton);
    expect(utilities).toContainElement(exportButton);
    expect(within(utilities).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["导出当前内容", "阅读设置", "专注学习", "自由分屏"]);
    fireEvent.click(exportButton);
    expect(onExport).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(onModeChange).toHaveBeenCalledExactlyOnceWith("split");
  });

  it("keeps learning completion with the header actions and exposes one header action menu", () => {
    const { container } = render(<WorkspaceLearningHeader {...properties} showNavigation={false}
      progress={<span data-testid="learning-progress" />}
      menuActions={<button type="button">更多课程操作</button>} />);
    const titleRow = container.querySelector(".workspace-learning-title-row");
    const utilities = container.querySelector(".workspace-learning-utilities");
    const progress = screen.getByTestId("learning-progress");
    expect(titleRow).not.toContainElement(progress);
    expect(utilities).toContainElement(progress);
    expect(within(utilities).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["更多课程操作", "专注学习", "自由分屏"]);
  });

  it("removes playback for hosts without media and isolates series tools", () => {
    const { rerender } = render(<WorkspaceLearningHeader {...properties} mediaPreviewEnabled={false} />);
    expect(screen.queryByRole("tab", { name: "视频预览" })).not.toBeInTheDocument();
    rerender(<WorkspaceLearningHeader {...properties} scope="series" toolId="series-overview" />);
    expect(screen.getByRole("tab", { name: "全局 AI 概括" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "AI 概括", exact: true })).not.toBeInTheDocument();
    expect(screen.getByText("1 节内容 · 1 节已整理")).toBeVisible();
  });
});
