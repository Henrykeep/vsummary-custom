import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceToolbar } from "@workspace/workspace/ui/WorkspaceToolbar";
import { WorkspaceStudioPanels } from "@workspace/workspace/ui/WorkspaceStudioPanels";
import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";
import { LocalProductBrand } from "@src/local-features/workspace/ui/LocalProductBrand";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (url) => url }, host: {} }),
}));
vi.mock("react-mosaic-component", () => ({
  Mosaic: ({ value, renderTile, zeroStateView }) => value ? renderTile(value, []) : zeroStateView,
  MosaicWindow: ({ renderToolbar, children, className }) => <div className={className}>{renderToolbar()}{children}</div>,
}));
vi.mock("@workspace/workspace/ui/views/WorkspaceOverviewView", () => ({
  WorkspaceOverviewView: () => <button type="button">正文焦点</button>,
}));
vi.mock("@workspace/workspace/ui/views/WorkspaceMindmapView", () => ({
  WorkspaceMindmapView: () => <button type="button">思维导图焦点</button>,
}));

describe("workspace shell interactions", () => {
  it("keeps global controls and accessibility state in the compact toolbar", () => {
    const onToggleSidebar = vi.fn();
    const onToggleChatDrawer = vi.fn();
    const onOpenUsagePage = vi.fn();
    const onToggleSettingsPanel = vi.fn();
    render(<WorkspaceToolbar activeSeries={{ title: "当前课程" }} isSidebarOpen settingsOpen chatDrawerOpen
      onToggleSidebar={onToggleSidebar} onToggleChatDrawer={onToggleChatDrawer}
      onOpenUsagePage={onOpenUsagePage} onToggleSettingsPanel={onToggleSettingsPanel} />);

    fireEvent.click(screen.getByRole("button", { name: "收起视频列表" }));
    fireEvent.click(screen.getByRole("button", { name: "打开分析助手" }));
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "用量统计" }));
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "设置" }));

    expect(onToggleSidebar).toHaveBeenCalledOnce();
    expect(onToggleChatDrawer).toHaveBeenCalledOnce();
    expect(onOpenUsagePage).toHaveBeenCalledOnce();
    expect(onToggleSettingsPanel).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "打开分析助手" })).toHaveAttribute("aria-controls", "workspace-chat-drawer");
    expect(screen.getByRole("button", { name: "打开分析助手" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "更多应用操作" })).toHaveClass("bg-surface");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("preserves the host brand home action and toolbar extension slots", () => {
    const onEnterLibraryHome = vi.fn();
    render(<WorkspaceToolbar activeSeries={{ title: "当前课程" }} onEnterLibraryHome={onEnterLibraryHome}
      brand={<span>主机品牌</span>} toolbarExtras={<span>额外操作</span>} toolbarTrailing={<span>尾部操作</span>} />);
    fireEvent.click(screen.getByRole("button", { name: "回到首页" }));
    expect(onEnterLibraryHome).toHaveBeenCalledOnce();
    expect(screen.getByText("额外操作")).toBeVisible();
    expect(screen.getByText("尾部操作")).toBeVisible();
  });

  it("exposes search, conversation and settings directly with their existing actions", () => {
    const onSearch = vi.fn(), onChat = vi.fn();
    const onSettings = vi.fn(() => expect(screen.getByRole("button", { name: "设置", exact: true })).toHaveFocus());
    render(<WorkspaceToolbar onOpenSearch={onSearch} onToggleChatDrawer={onChat} onToggleSettingsPanel={onSettings} />);
    fireEvent.click(screen.getByRole("button", { name: "查找课程内容" }));
    fireEvent.click(screen.getByRole("button", { name: "打开分析助手" }));
    fireEvent.click(screen.getByRole("button", { name: "设置", exact: true }));
    expect(onSearch).toHaveBeenCalledOnce();
    expect(onChat).toHaveBeenCalledOnce();
    expect(onSettings).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("displays cookie through the local brand slot without changing the shared shell", () => {
    const onEnterLibraryHome = vi.fn();
    const { container } = render(<WorkspaceToolbar brand={<LocalProductBrand />} onEnterLibraryHome={onEnterLibraryHome} />);
    expect(container.querySelector(".workspace-product-name")).toHaveTextContent("cookie");
    expect(screen.queryByText("VSummary")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回到首页" }));
    expect(onEnterLibraryHome).toHaveBeenCalledOnce();
  });

  it("keeps one mobile pane visible for non-video splits and stacks a video study pair without mutating the saved split layout", () => {
    const readingLayout = { type: "split", direction: "row", children: ["notes::one", "practice::two"] };
    const originalReadingLayout = JSON.stringify(readingLayout);
    const onFocus = vi.fn();
    const onLayoutChange = vi.fn();
    const onReturn = vi.fn();
    const properties = { layout: readingLayout, panelTools: {}, onFocus, onLayoutChange, narrow: true,
      renderPanel: (_panelId, type) => <div>内容：{type}</div>,
      renderPanelLeadingActions: () => <button type="button" onClick={onReturn}>返回视频工具</button>,
    };
    const { rerender, container } = render(<WorkspaceStudioPanels {...properties} focusedPanel="notes::one" />);
    expect(screen.getByText("内容：notes")).toBeVisible();
    expect(screen.queryByText("内容：practice")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "学习检验", pressed: false }));
    expect(onFocus).toHaveBeenCalledWith("practice::two");
    rerender(<WorkspaceStudioPanels {...properties} focusedPanel="practice::two" />);
    expect(screen.getByText("内容：practice")).toBeVisible();
    expect(screen.queryByText("内容：notes")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回视频工具" }));
    expect(onReturn).toHaveBeenCalledOnce();
    expect(onLayoutChange).not.toHaveBeenCalled();
    expect(JSON.stringify(readingLayout)).toBe(originalReadingLayout);

    const studyPairLayout = { type: "split", direction: "row", children: ["preview::one", "practice::two"] };
    const originalStudyPair = JSON.stringify(studyPairLayout);
    rerender(<WorkspaceStudioPanels {...properties} layout={studyPairLayout} focusedPanel="preview::one" />);
    expect(container.querySelector(".workspace-mobile-study-panes")).toBeInTheDocument();
    expect(screen.getByText("内容：preview")).toBeVisible();
    expect(screen.getByText("内容：practice")).toBeVisible();
    expect(onLayoutChange).not.toHaveBeenCalled();
    expect(JSON.stringify(studyPairLayout)).toBe(originalStudyPair);
  });

  it("preserves desktop pane anchors, split directions and close action", () => {
    const onFocus = vi.fn();
    const onSplit = vi.fn();
    const onClose = vi.fn();
    const { container } = render(<WorkspaceStudioPanels layout="practice::one" panelTools={{}}
      focusedPanel="practice::one" onFocus={onFocus} onSplit={onSplit} onClose={onClose}
      renderPanel={() => <div>练习内容</div>} />);
    fireEvent.click(screen.getByRole("button", { name: "学习检验" }));
    fireEvent.click(screen.getByRole("button", { name: "在右侧拆分面板" }));
    fireEvent.click(screen.getByRole("button", { name: "在下方拆分面板" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭学习检验" }));
    expect(onFocus).toHaveBeenCalledWith("practice::one");
    expect(onSplit.mock.calls).toEqual([["practice::one", "row"], ["practice::one", "column"]]);
    expect(onClose).toHaveBeenCalledWith("practice::one");
    expect(container.querySelector('[data-workspace-panel-header="practice::one"] [data-workspace-pane-title]')).not.toBeNull();
    expect(container.querySelector('[data-workspace-pane-id="practice::one"]')).toHaveTextContent("练习内容");
  });

  it("keeps one reading scroll container and a non-scrolling mindmap surface", async () => {
    const properties = { activeSeries: { id: "series", videos: [] }, selectedVideo: { id: "video" },
      selectedContextType: "video", embeddedInStudioPanel: true, tools: {} };
    const { container, rerender } = render(<WorkspaceReadingPane {...properties} toolId="overview" />);
    await screen.findByRole("button", { name: "正文焦点" });
    expect(container.querySelectorAll(".overflow-y-auto")).toHaveLength(1);
    expect(container.querySelectorAll(".overflow-auto")).toHaveLength(0);
    expect(container.querySelector(".workspace-reading-body")).toHaveClass("overflow-y-auto");
    rerender(<WorkspaceReadingPane {...properties} toolId="mindmap" />);
    await waitFor(() => expect(screen.getByRole("button", { name: "思维导图焦点" })).toBeVisible());
    expect(container.querySelector(".workspace-reading-body")).toHaveClass("overflow-hidden");
    expect(container.querySelectorAll(".overflow-y-auto")).toHaveLength(0);
  });

  it("does not let a retained missing first video disable tools for a processed series", () => {
    const onSelectTool = vi.fn();
    const firstVideo = { id: "first", title: "尚未处理", processed: false, status: "source_missing" };
    const properties = { activeSeries: { id: "series", videos: [firstVideo, { id: "second", processed: true }] },
      selectedVideo: firstVideo, selectedContextType: "series", toolId: "studio", embeddedInStudioPanel: true,
      tools: { aiSummary: { available: false } }, onSelectTool };
    const { rerender } = render(<WorkspaceReadingPane {...properties} />);
    const chat = screen.getByRole("button", { name: "对话聊天", exact: true });
    expect(chat).toBeEnabled();
    expect(chat).toHaveAttribute("data-workspace-tool-status", "ready");
    expect(screen.getByRole("button", { name: "学习检验", exact: true })).toBeEnabled();
    fireEvent.click(chat);
    expect(onSelectTool).toHaveBeenCalledWith("ai-chat");
    rerender(<WorkspaceReadingPane {...properties} activeSeries={{ id: "series", videos: [firstVideo] }} />);
    expect(chat).toBeDisabled();
    expect(chat).toHaveAttribute("data-workspace-tool-status", "blocked");
    expect(screen.getByText("需先处理至少一个视频")).toBeVisible();
  });

  it("keeps the video and series directories in learning-tab order and only navigates on selection", () => {
    const onSelectTool = vi.fn(), onGenerateAiSummary = vi.fn(), onGenerateMindmap = vi.fn();
    const video = { id: "video", title: "当前课节", processed: true };
    const properties = { activeSeries: { id: "series", videos: [video] }, selectedVideo: video,
      selectedContextType: "video", toolId: "studio", embeddedInStudioPanel: true,
      tools: { aiSummary: { available: true, generated: false }, mindmap: { available: true, generated: false } },
      onSelectTool, onGenerateAiSummary, onGenerateMindmap };
    const { container, rerender } = render(<WorkspaceReadingPane {...properties} />);
    const directoryOrder = () => [...container.querySelectorAll("[data-workspace-tool]")].map(button => button.dataset.workspaceTool);
    expect(directoryOrder()).toEqual(["ai-summary", "overview", "mindmap", "practice", "notes", "knowledge-cards", "ai-chat", "preview"]);
    const summary = screen.getByRole("button", { name: "AI 概括", exact: true });
    expect(summary).toHaveAccessibleDescription("生成总结与学习笔记 尚未生成");
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole("button", { name: "思维导图", exact: true }));
    expect(onSelectTool.mock.calls).toEqual([["ai-summary"], ["mindmap"]]);
    expect(onGenerateAiSummary).not.toHaveBeenCalled();
    expect(onGenerateMindmap).not.toHaveBeenCalled();
    rerender(<WorkspaceReadingPane {...properties} selectedContextType="series" />);
    expect(directoryOrder()).toEqual(["series-overview", "series-mindmap", "practice", "ai-chat"]);
  });
});
