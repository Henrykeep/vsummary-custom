import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";
import { WorkspaceVideoScopePane } from "@workspace/workspace/ui/WorkspaceVideoScopePane";
import { getPanelType, getStudioPanelIds } from "@workspace/workspace/ui/workspaceLayout";

const fixture = vi.hoisted(() => ({
  api: { resourceUrl: (path) => path, fetchJson: vi.fn() },
  host: { features: { mediaPreview: true } },
  learning: null,
  selection: null,
  learningHook: vi.fn(),
  selectionHook: vi.fn(),
  aiLearning: vi.fn(),
  overviewLearning: vi.fn(),
  retryContent: vi.fn(),
  generate: vi.fn(),
}));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: fixture.api, host: fixture.host }) }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: (options) => fixture.learningHook(options) }));
vi.mock("@workspace/workspace/model/useReadingSelection", () => ({ useReadingSelection: (options) => {
  fixture.selectionHook(options);
  return fixture.selection;
} }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => <div>课节列表</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));
vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({ WorkspaceStudioPanels: ({ layout, panelTools, renderPanel }) =>
  <div>{getStudioPanelIds(layout).map((panelId) => <div key={panelId} data-workspace-pane-id={panelId}>
    {renderPanel(panelId, panelTools[panelId] ?? getPanelType(panelId))}</div>)}</div> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceAiSummaryView", () => ({ WorkspaceAiSummaryView: ({ learning }) => {
  fixture.aiLearning(learning);
  return <p data-testid="ai-body">概括正文测试替身</p>;
} }));
vi.mock("@workspace/workspace/ui/views/WorkspaceOverviewView", () => ({ WorkspaceOverviewView: ({ learning }) => {
  fixture.overviewLearning(learning);
  return <p data-testid="overview-body">原文正文测试替身</p>;
} }));
vi.mock("@workspace/workspace/ui/views/WorkspaceNotesView", () => ({ WorkspaceNotesView: () => <p data-testid="notes-body">笔记正文测试替身</p> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceMindmapView", () => ({ WorkspaceMindmapView: () => <p data-testid="mindmap-body">导图正文测试替身</p> }));
vi.mock("@workspace/workspace/ui/views/WorkspacePracticeView", () => ({ WorkspacePracticeView: () => <p data-testid="practice-body">检验正文测试替身</p> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceSeriesOverviewView", () => ({ WorkspaceSeriesOverviewView: () => <p data-testid="series-body">系列正文测试替身</p> }));

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const video = { id: "video-1", title: "第一课", processed: true };
const series = { id: "series-1", title: "机器人课程", videos: [video] };
const library = { workspace: { id: scope.workspace_id }, series: [series] };
const bodyIds = { "ai-summary": "ai-body", overview: "overview-body", notes: "notes-body", mindmap: "mindmap-body", practice: "practice-body" };

function learningState(changes = {}) {
  return {
    enabled: true, ready: true, loading: false, saving: false, pending: false, error: "", storageError: "", scope,
    progress: { series_id: series.id, video_id: video.id, completed: false, reading: {}, last_tool: "ai-summary",
      position_seconds: 0, last_studied_at: "2026-11-23T13:00:00Z" },
    save: vi.fn(), setCompleted: vi.fn(), retry: vi.fn(), resolveConflict: vi.fn().mockResolvedValue(true),
    trackReading: vi.fn(), trackPlayback: vi.fn(), markTool: vi.fn(), ...changes,
  };
}

function memoryStorage(tool = "ai-summary", mode = "focus") {
  const values = new Map([
    ["video-include.workspace-presentation", JSON.stringify({ mode, tools: { video: tool, series: "series-overview" } })],
    ["video-include.workspace-layout:video", JSON.stringify({ version: 2, sidebarWidth: 300, chatDrawerWidth: 420,
      studioLayout: { type: "split", direction: "row", children: ["ai-summary::one", "overview::two"] }, panelTools: {} })],
  ]);
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function pageState(storage, contextType = "video") {
  return {
    shell: { state: { preferenceStorage: storage }, ui: {}, library, activeSeries: series,
      selectedVideo: contextType === "video" ? video : null, selectedContextType: contextType, tools: {},
      summary: { core_problem: "本课内容" }, aiSummary: { content: "概括内容" }, notes: { notes: [] },
      player: { seekToTime: vi.fn() } },
    generation: {}, chat: { messages: [], sessions: [] },
    actions: { retryVideoContent: fixture.retryContent, generateVideo: fixture.generate, generateAiSummary: fixture.generate,
      selectVideo: vi.fn(), selectSeries: vi.fn(), refreshLibrary: vi.fn() },
  };
}

function PageHarness({ tool = "ai-summary", mode = "focus", contextType = "video" }) {
  const [storage] = useState(() => memoryStorage(tool, mode));
  return <WorkspacePage page={pageState(storage, contextType)} />;
}

function paneProps(changes = {}) {
  return { ui: {}, tools: {}, learning: fixture.learning, showLearningProgress: true, activeSeries: series,
    selectedVideo: video, selectedContextType: "video", toolId: "ai-summary", embeddedInStudioPanel: true,
    aiSummary: { content: "概括内容" }, summary: { core_problem: "本课内容" }, notes: { notes: [] }, ...changes };
}

let forbiddenFetch;
let storageSpies;

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
  fixture.learning = learningState();
  fixture.selection = { selection: null, loading: false, saving: null, error: "", notice: "", noticeKind: null,
    clear: vi.fn(), dismissNotice: vi.fn(), saveExcerpt: vi.fn(), saveBookmark: vi.fn(), prepareQuestion: vi.fn() };
  fixture.host = { features: { mediaPreview: true }, storage: memoryStorage() };
  fixture.learningHook.mockImplementation((options) => ({ enabled: Boolean(fixture.learning?.enabled),
    current: options.seriesId && options.videoId ? fixture.learning : null, owner: fixture.learning?.scope ?? null,
    resume: null, resumeLoading: false, resumeError: "" }));
  fixture.api.fetchJson.mockImplementation(() => { throw new Error("Layout integration must not access application APIs."); });
  forbiddenFetch = vi.fn(() => { throw new Error("Layout integration must not make real network requests."); });
  vi.stubGlobal("fetch", forbiddenFetch);
  storageSpies = ["getItem", "setItem", "removeItem", "clear"].map((method) =>
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error("Layout integration must not access persistent browser storage."); }));
  storageSpies.push(vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Unexpected localStorage access."); }));
  storageSpies.push(vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("Unexpected sessionStorage access."); }));
});

afterEach(() => {
  try {
    cleanup();
    expect(forbiddenFetch).not.toHaveBeenCalled();
    expect(fixture.api.fetchJson).not.toHaveBeenCalled();
    expect(fixture.generate).not.toHaveBeenCalled();
    storageSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("real reading pane progress integration", () => {
  it.each(["ai-summary", "overview"])("renders a single merged progress row in a focused %s page", async (tool) => {
    const { container } = render(<PageHarness tool={tool} />);
    await screen.findByTestId(bodyIds[tool]);
    expect(container.querySelectorAll(".workspace-reading-pane")).toHaveLength(1);
    const progress = screen.getByRole("region", { name: "本课学习记录" });
    expect(screen.getAllByRole("button", { name: "标记已学完" })).toHaveLength(1);
    const toolbar = progress.closest(".workspace-reading-toolbar");
    expect(toolbar).toHaveAttribute("data-reading-ui");
    expect(toolbar).toHaveClass("workspace-reading-toolbar--footer");
    const readingBody = container.querySelector(".workspace-reading-body");
    expect(readingBody.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const row = within(progress).getByRole("status").closest(".workspace-learning-progress-row");
    expect(within(row).getByRole("status")).toHaveTextContent("学习位置已保存");
    expect(within(row).getByRole("group", { name: "阅读操作" })).toBeVisible();
    const completion = within(row).getByRole("button", { name: "标记已学完" });
    expect(completion).toHaveAccessibleDescription("学完由你确认；资料生成或视频播完不会自动标记。");
    expect(completion).toHaveAttribute("title", "学完由你确认，生成资料或播完视频不会自动标记");
    expect(within(progress).getByText("学完由你确认；资料生成或视频播完不会自动标记。")).toHaveClass("sr-only");
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.setCompleted).not.toHaveBeenCalled();
    if (tool === "ai-summary") expect(fixture.aiLearning).toHaveBeenLastCalledWith(fixture.learning);
    if (tool === "overview") expect(fixture.overviewLearning).toHaveBeenLastCalledWith(fixture.learning);
  });

  it.each(["mindmap", "practice", "notes"])("retains only the outer progress when the focused %s view has no document", async (tool) => {
    const { container } = render(<PageHarness tool={tool} />);
    await screen.findByTestId(bodyIds[tool]);
    expect(container.querySelectorAll(".workspace-reading-pane")).toHaveLength(1);
    const progress = screen.getByRole("region", { name: "本课学习记录" });
    expect(progress.closest(".workspace-reading-toolbar")).toBeNull();
    expect(screen.getAllByRole("button", { name: "标记已学完" })).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "阅读操作" })).not.toBeInTheDocument();
    expect(fixture.learning.save).not.toHaveBeenCalled();
  });

  it("keeps one outer progress with two real reading panes in split mode", async () => {
    const { container } = render(<PageHarness mode="split" />);
    await screen.findByTestId("ai-body");
    await screen.findByTestId("overview-body");
    expect(container.querySelectorAll(".workspace-reading-pane")).toHaveLength(2);
    expect(container.querySelectorAll(".workspace-reading-toolbar--footer")).toHaveLength(2);
    const progress = screen.getByRole("region", { name: "本课学习记录" });
    expect(progress.closest(".workspace-reading-toolbar")).toBeNull();
    expect(screen.getAllByRole("button", { name: "标记已学完" })).toHaveLength(1);
    expect(screen.getAllByRole("region", { name: "阅读工具" })).toHaveLength(2);
    expect(screen.getAllByRole("group", { name: "阅读操作" })).toHaveLength(2);
    expect(fixture.aiLearning).toHaveBeenLastCalledWith(fixture.learning);
    expect(fixture.overviewLearning).toHaveBeenLastCalledWith(fixture.learning);
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.setCompleted).not.toHaveBeenCalled();
  });

  it("moves the same pending state between focus and split without losing warnings or writing completion", async () => {
    fixture.learning = learningState({ pending: true, storageError: "本机队列暂存失败", error: "等待重新连接" });
    render(<PageHarness />);
    await screen.findByTestId("ai-body");
    const initialArguments = fixture.learningHook.mock.calls[0][0];
    const initialProgress = fixture.learning.progress;
    const assertState = (merged) => {
      const progress = screen.getByRole("region", { name: "本课学习记录" });
      expect(Boolean(progress.closest(".workspace-reading-toolbar"))).toBe(merged);
      expect(within(progress).getByRole("status")).toHaveTextContent("有待同步的学习记录");
      expect(within(progress).getAllByRole("alert").map((element) => element.textContent)).toEqual(["本机队列暂存失败", "等待重新连接"]);
      expect(screen.getAllByRole("button", { name: "标记已学完" })).toHaveLength(1);
    };
    assertState(true);
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    await screen.findByTestId("overview-body");
    assertState(false);
    fireEvent.click(screen.getByRole("button", { name: "专注学习" }));
    await waitFor(() => expect(screen.getByRole("region", { name: "本课学习记录" }).closest(".workspace-reading-toolbar")).not.toBeNull());
    assertState(true);
    const finalArguments = fixture.learningHook.mock.lastCall[0];
    expect(finalArguments.api).toBe(initialArguments.api);
    expect(finalArguments.storage).toBe(initialArguments.storage);
    expect(finalArguments.seriesId).toBe(series.id);
    expect(finalArguments.videoId).toBe(video.id);
    expect(fixture.learning.progress).toBe(initialProgress);
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.setCompleted).not.toHaveBeenCalled();
    expect(fixture.learning.retry).not.toHaveBeenCalled();
  });

  it.each([null, { enabled: false }])("preserves reading actions when learning is %j", async (learning) => {
    fixture.learning = learning;
    render(<PageHarness />);
    await screen.findByTestId("ai-body");
    expect(screen.queryByRole("region", { name: "本课学习记录" })).not.toBeInTheDocument();
    const tools = screen.getByRole("region", { name: "阅读工具" });
    expect(within(tools).getByRole("button", { name: "摘录与书签" })).toBeVisible();
    expect(within(tools).getByRole("button", { name: "阅读设置" })).toBeVisible();
    expect(within(tools).getByRole("button", { name: "第一次摘录？带我保存一次" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "标记已学完" })).not.toBeInTheDocument();
  });

  it("does not attach per-video progress or reading controls to a series scope", async () => {
    render(<PageHarness contextType="series" />);
    await screen.findByTestId("series-body");
    expect(screen.queryByRole("region", { name: "本课学习记录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "阅读操作" })).not.toBeInTheDocument();
    expect(fixture.learningHook.mock.lastCall[0]).toMatchObject({ seriesId: null, videoId: null });
    expect(fixture.learning.save).not.toHaveBeenCalled();
  });

  it("keeps the ScopePane flag off by default without suppressing the learning object sent to the actual reader", async () => {
    render(<WorkspaceVideoScopePane page={pageState(memoryStorage())} learning={fixture.learning} panelToolId="ai-summary" embeddedInStudioPanel />);
    await screen.findByTestId("ai-body");
    expect(screen.getByRole("region", { name: "阅读工具" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "标记已学完" })).not.toBeInTheDocument();
    expect(fixture.aiLearning).toHaveBeenLastCalledWith(fixture.learning);
    expect(fixture.selectionHook.mock.lastCall[0]).toMatchObject({ seriesId: series.id, videoId: video.id, enabled: true });
  });

  it("uses the actual reading pane completion button only on an explicit user click", async () => {
    const properties = paneProps();
    const mounted = render(<WorkspaceReadingPane {...properties} />);
    await screen.findByTestId("ai-body");
    expect(fixture.learning.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "标记已学完" }));
    expect(fixture.learning.setCompleted).toHaveBeenCalledExactlyOnceWith(true);
    expect(fixture.learning.save).toHaveBeenCalledTimes(1);
    const completed = { ...fixture.learning, progress: { ...fixture.learning.progress, completed: true } };
    mounted.rerender(<WorkspaceReadingPane {...properties} learning={completed} />);
    expect(screen.getByRole("button", { name: "已标记学完", pressed: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "已标记学完" }));
    expect(fixture.learning.setCompleted.mock.calls).toEqual([[true], [false]]);
    expect(fixture.learning.save).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ loading: true }, "正在读取学习记录…"],
    [{ saving: true }, "正在保存学习位置…"],
  ])("retains a busy state %j while disabling completion only", async (changes, message) => {
    fixture.learning = learningState(changes);
    render(<WorkspaceReadingPane {...paneProps()} />);
    await screen.findByTestId("ai-body");
    const progress = screen.getByRole("region", { name: "本课学习记录" });
    expect(within(progress).getByRole("status")).toHaveTextContent(message);
    expect(within(progress).getByRole("button", { name: "标记已学完" })).toBeDisabled();
    expect(within(progress).getByRole("button", { name: "阅读设置" })).toBeEnabled();
    expect(fixture.learning.save).not.toHaveBeenCalled();
  });

  it("forwards content-conflict retry through the actual ScopePane, reader, toolbar and progress", async () => {
    fixture.learning = learningState({ error: "课程正文已改版", conflict: { code: "learning_content_changed",
      current: { scope, progress: { series_id: series.id, video_id: video.id, reading: {}, completed: false } } } });
    render(<WorkspaceVideoScopePane page={pageState(memoryStorage())} learning={fixture.learning} showLearningProgress
      panelToolId="ai-summary" embeddedInStudioPanel />);
    await screen.findByTestId("ai-body");
    const progress = screen.getByRole("region", { name: "本课学习记录" });
    expect(within(progress).getByRole("alert")).toHaveTextContent("课程正文已改版");
    expect(fixture.retryContent).not.toHaveBeenCalled();
    expect(fixture.learning.retry).not.toHaveBeenCalled();
    fireEvent.click(within(progress).getByRole("button", { name: "重新读取课程" }));
    expect(fixture.retryContent).toHaveBeenCalledExactlyOnceWith();
    expect(fixture.learning.retry).toHaveBeenCalledExactlyOnceWith();
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("keeps reader help and the excerpt callback separate from completion and retains lesson scope", async () => {
    const onOpenReadingMarks = vi.fn();
    render(<WorkspaceReadingPane {...paneProps({ onOpenReadingMarks })} />);
    await screen.findByTestId("ai-body");
    fireEvent.click(screen.getByRole("button", { name: "摘录与书签" }));
    expect(fixture.selection.clear).toHaveBeenCalledTimes(1);
    expect(onOpenReadingMarks).toHaveBeenCalledExactlyOnceWith({ seriesId: series.id, videoId: video.id });
    const help = screen.getByRole("button", { name: "第一次摘录？带我保存一次" });
    expect(help).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(help);
    expect(help).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "本课摘录引导" })).toBeVisible();
    fireEvent.click(help);
    expect(help).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "本课摘录引导" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("region", { name: "本课学习记录" })).toHaveLength(1);
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.setCompleted).not.toHaveBeenCalled();
  });

  it("opens reading preferences from the actual reader without changing learning completion", async () => {
    render(<WorkspaceReadingPane {...paneProps()} />);
    await screen.findByTestId("ai-body");
    fireEvent.click(screen.getByRole("button", { name: "阅读设置" }));
    const dialog = await screen.findByRole("dialog", { name: "阅读设置" });
    expect(await within(dialog).findByText("当前连接暂不支持工作区阅读设置。")).toBeVisible();
    expect(fixture.selection.clear).toHaveBeenCalledTimes(1);
    expect(fixture.learning.save).not.toHaveBeenCalled();
    expect(fixture.learning.setCompleted).not.toHaveBeenCalled();
  });

  it("retains selection errors and prepared-question status without introducing a second progress control", async () => {
    fixture.selection = { ...fixture.selection, error: "选段出处已变化" };
    const properties = paneProps();
    const mounted = render(<WorkspaceReadingPane {...properties} />);
    await screen.findByTestId("ai-body");
    expect(screen.getByRole("alert")).toHaveTextContent("选段出处已变化");
    fixture.selection = { ...fixture.selection, error: "", noticeKind: "question", notice: "问题已放入草稿，没有发送" };
    mounted.rerender(<WorkspaceReadingPane {...properties} />);
    expect(screen.getByText("问题已放入草稿，没有发送")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "标记已学完" })).toHaveLength(1);
    expect(fixture.learning.save).not.toHaveBeenCalled();
  });
});
