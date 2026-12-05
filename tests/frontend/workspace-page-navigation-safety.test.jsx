import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";

const runtime = vi.hoisted(() => ({ host: { features: { mediaPreview: true } }, api: { resourceUrl: (value) => value } }));
const calls = vi.hoisted(() => ({ seek: vi.fn(), citation: vi.fn(), node: vi.fn(), select: vi.fn(), events: [] }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: ({ activeSeries, onSelectVideo }) => <div>来源
    {activeSeries.videos.map((video) => <button key={video.id} onClick={() => onSelectVideo(activeSeries.id, video.id)}>选择{video.title}</button>)}
  </div>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({
  WorkspaceVideoScopePane: ({ page, sourcePanelId, panelToolId, onOpenSeekReference, onOpenCitationSeek, readingReturn, onReadingReturnConsumed }) => {
    const [dirty, setDirty] = useState(false);
    return <div data-testid={`tool-${sourcePanelId}`} data-workspace-unsaved-edits={dirty ? "true" : undefined}>
      <p>内容：{panelToolId}</p>
      {panelToolId === "notes" ? <input aria-label={`笔记-${sourcePanelId}`} onChange={(event) => setDirty(Boolean(event.target.value))} /> : null}
      <button onClick={() => page.actions.focusNode({ id: "node", start_seconds: 42 }, sourcePanelId)}>定位导图节点-{sourcePanelId}</button>
      <button onClick={() => page.chat.openCitationReference({ seconds: 42, sourcePanelId })}>引用-{sourcePanelId}</button>
      {onOpenSeekReference ? <button onClick={() => onOpenSeekReference({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段",
        ...(page.shell.testSourceReturn ? { readingReturn: page.shell.testSourceReturn } : {}) })}>回听-{sourcePanelId}</button> : null}
      {onOpenCitationSeek ? <button onClick={() => onOpenCitationSeek(page.shell.testCitationSeekReference
        ?? { videoId: page.shell.selectedVideo?.id, seconds: 7.94, endSeconds: 11.8, chapterTitle: "脚标片段" })}>脚标-{sourcePanelId}</button> : null}
      <button onClick={() => page.actions.selectVideo("series", "second")}>切到第二个视频</button>
      <button onClick={() => page.actions.selectVideo("series", "third")}>切到第三个视频</button>
      {page.shell.loadCitationTools ? <button onClick={page.shell.loadCitationTools}>加载视频工具</button> : null}
      {readingReturn ? <button data-testid={`return-${sourcePanelId}`} onClick={() => onReadingReturnConsumed(readingReturn)}>{readingReturn.chapterId}:{readingReturn.segmentIndex}</button> : null}
    </div>;
  },
}));
vi.mock("@workspace/workspace/ui/WorkspaceVideoPlayer", () => ({
  WorkspaceVideoPlayer: ({ onPlaybackStateChange, onTimeUpdate, onPlaybackEnded, onSeekApplied, playerSeekRequest, resumeSeconds }) => <div>
    <p>媒体播放器</p><p>恢复时间：{resumeSeconds ?? "无"}</p><p>定位时间：{playerSeekRequest?.seconds ?? "无"}</p>
    <button onClick={() => onPlaybackStateChange(true)}>开始播放</button>
    <button onClick={() => onTimeUpdate(84)}>播放到84秒</button>
    <button onClick={() => { onSeekApplied(playerSeekRequest, playerSeekRequest.seconds); onTimeUpdate(playerSeekRequest.seconds); }}>完成显式定位</button>
    <button onClick={onPlaybackEnded}>播放结束</button>
  </div>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({
  WorkspaceChatPanel: ({ onOpenSeekReference, onOpenCitationSeek }) => {
    const citationSeek = onOpenCitationSeek ?? onOpenSeekReference;
    return <>
      <button onClick={() => onOpenSeekReference({ seconds: 42 })}>对话定位视频</button>
      {citationSeek ? <button onClick={() => citationSeek({ seconds: 43 })}>对话脚标定位</button> : null}
    </>;
  },
  WorkspaceChatSessionManager: () => null,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: ({ isOpen, onOpenSeekReference }) => isOpen ? <div aria-label="测试分析助手"><button onClick={() => onOpenSeekReference({ seconds: 42 })}>助手定位视频</button></div> : null,
}));

const layoutKey = "video-include.workspace-layout:video";
const presentationKey = "video-include.workspace-presentation";
function memoryStorage(layout, mode = "focus", tool = "ai-chat") {
  const values = new Map([[presentationKey, JSON.stringify({ mode, tools: { video: tool, series: "series-overview" } })]]);
  if (layout) values.set(layoutKey, JSON.stringify({ version: 2, studioLayout: layout, panelTools: {}, sidebarWidth: 300, chatDrawerWidth: 420 }));
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function PageHarness({ storage, drawer = false, previewUrl = "/media/video.mp4", toolsPreviewUrl = previewUrl, previewAvailable = true, sourceSummary, sourceReturn,
  citationSeekReference = null, extraSeries = [], deferCitationTools = false }) {
  const [drawerOpen, setDrawerOpen] = useState(drawer);
  const [citationFocus, setCitationFocus] = useState(null);
  const [playerSeekRequest, setPlayerSeekRequest] = useState(null);
  const [selectedSeriesId, setSelectedSeriesId] = useState("series");
  const [selectedVideoId, setSelectedVideoId] = useState("video");
  const [toolsReady, setToolsReady] = useState(!deferCitationTools);
  const videos = [
    { id: "video", title: "第一课", processed: true },
    { id: "second", title: "第二课", processed: true },
    { id: "third", title: "第三课", processed: true },
  ];
  const series = { id: "series", title: "课程", videos };
  const seriesList = [series, ...extraSeries];
  const activeSeries = seriesList.find((candidate) => candidate.id === selectedSeriesId) ?? series;
  const video = activeSeries.videos.find((candidate) => candidate.id === selectedVideoId) ?? activeSeries.videos[0];
  const page = {
    shell: { state: { preferenceStorage: storage }, ui: {}, tools: toolsReady ? { overview: { generated: true }, preview: { previewUrl: toolsPreviewUrl, available: previewAvailable } } : null,
      library: { series: seriesList }, activeSeries, selectedVideo: video, selectedContextType: "video", previewUrl, citationFocus, playerSeekRequest,
      summary: sourceSummary, testSourceReturn: sourceReturn, testCitationSeekReference: citationSeekReference,
      loadCitationTools: deferCitationTools && !toolsReady ? () => setToolsReady(true) : null },
    generation: {},
    chat: { drawerOpen, messages: [], sessions: [], openDrawer: () => setDrawerOpen(true), closeDrawer: () => setDrawerOpen(false),
      openSeekReference: (reference) => {
        calls.seek(reference);
        calls.events.push(["seek", reference]);
        setPlayerSeekRequest({ ...reference });
      },
      openCitationReference: (reference) => { calls.citation(reference); setCitationFocus({ ...reference }); } },
    actions: { selectVideo: (seriesId, videoId) => {
      calls.select(seriesId, videoId);
      calls.events.push(["select", seriesId, videoId]);
      setSelectedSeriesId(seriesId);
      setSelectedVideoId(videoId);
    },
      focusNode: (node, sourcePanelId) => { calls.node(node, sourcePanelId); setCitationFocus({ seconds: node.start_seconds, sourcePanelId }); } },
  };
  return <WorkspacePage page={page} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.events.length = 0;
  runtime.host.features.mediaPreview = true;
});
afterEach(() => vi.unstubAllGlobals());

describe("shared workspace navigation", () => {
  it("restores the close control after cancelling and the remaining pane after confirming dirty tab removal", async () => {
    const layout = { type: "tabs", tabs: ["notes::first", "overview::second"], activeTabIndex: 0 };
    render(<PageHarness storage={memoryStorage(layout, "split", "notes")} />);
    fireEvent.change(await screen.findByLabelText("笔记-notes::first", {}, { timeout: 4000 }), { target: { value: "关闭前保留草稿" } });
    const close = screen.getByRole("button", { name: "关闭笔记标签" });
    close.getClientRects = () => [{ width: 40, height: 40 }];
    close.focus();
    fireEvent.click(close);
    await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(close).toHaveFocus();
    fireEvent.click(close);
    await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "AI 整理逐字稿" })).toHaveFocus());
  });

  it.each(["overview", "practice", "notes", "mindmap"])("keeps the directory and all direct tools available while %s is active", (tool) => {
    const { container } = render(<PageHarness storage={memoryStorage(null, "focus", tool)} />);
    const sidebar = container.querySelector(".workspace-sidebar-surface");
    expect(sidebar).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "收起视频列表" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("separator", { name: "调整来源列表宽度" })).toBeInTheDocument();
    const navigation = screen.getByRole("tablist", { name: "本课学习功能" });
    expect(navigation).toHaveAttribute("aria-orientation", "vertical");
    expect(container.querySelector(".workspace-learning-header")).not.toContainElement(navigation);
    expect(container.querySelector(".workspace-learning-dock")).toContainElement(navigation);
    expect(within(navigation).getAllByRole("tab").map((tab) => tab.getAttribute("aria-label")))
      .toEqual(["AI 概括", "AI 整理逐字稿", "思维导图", "学习检验", "笔记", "知识卡片", "AI 对话", "视频预览", "视频工具"]);
    expect(screen.queryByRole("button", { name: "更多学习工具" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "专注学习" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "自由分屏" })).toBeVisible();
    expect(container.querySelector(".workspace-learning-header")).toContainElement(screen.getByRole("heading", { name: "第一课" }));
  });

  it("keeps a manually collapsed directory collapsed across tool changes", () => {
    const storage = memoryStorage(null, "focus", "overview");
    const { container } = render(<PageHarness storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "收起视频列表" }));
    for (const tool of ["学习检验", "笔记", "AI 整理逐字稿"]) {
      fireEvent.click(screen.getByRole("tab", { name: tool }));
      expect(screen.getByRole("button", { name: "展开视频列表" })).toHaveAttribute("aria-expanded", "false");
      expect(container.querySelector(".workspace-sidebar-surface")).toHaveAttribute("inert");
    }
    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    expect(container.querySelector(".workspace-sidebar-surface")).not.toHaveAttribute("inert");
  });

  it("keeps all mobile tools direct and closes the directory after changing lessons", () => {
    vi.stubGlobal("matchMedia", vi.fn((query) => ({ matches: query === "(max-width: 1023px)", addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const { container } = render(<PageHarness storage={memoryStorage(null, "focus", "practice")} />);
    expect(screen.getAllByRole("tab")).toHaveLength(9);
    expect(screen.getByRole("button", { name: "专注学习" })).toBeVisible();
    expect(screen.getByRole("button", { name: "自由分屏" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    fireEvent.click(within(container.querySelector(".workspace-sidebar-surface")).getByRole("button", { name: "选择第二课" }));
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("series", "second");
    expect(screen.getByRole("heading", { name: "第二课" })).toBeVisible();
    expect(screen.getByRole("button", { name: "展开视频列表" })).toHaveAttribute("aria-expanded", "false");
  });

  it("preserves split panels and saved layouts with the same direct course navigation", async () => {
    const layout = { type: "split", direction: "row", children: ["practice::one", "notes::two"] };
    const storage = memoryStorage(layout, "split", "practice");
    const { container } = render(<PageHarness storage={storage} />);
    expect(screen.getByRole("tablist", { name: "本课学习功能" })).toHaveAttribute("aria-orientation", "vertical");
    expect(screen.getAllByRole("tab")).toHaveLength(9);
    expect(container.querySelector(".workspace-learning-dock")).toBeInTheDocument();
    expect(container.querySelector(".workspace-learning-header")).not.toBeInTheDocument();
    expect(await screen.findByTestId("tool-practice::one")).toBeVisible();
    expect(screen.getByLabelText("笔记-notes::two")).toBeVisible();
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual(layout);
    fireEvent.click(screen.getByRole("tab", { name: "AI 整理逐字稿" }));
    expect(screen.getByTestId("tool-practice::one")).toHaveTextContent("内容：overview");
    expect(screen.getByLabelText("笔记-notes::two")).toBeVisible();
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual(layout);
  });

  it("returns from a citation with the same visible course tools and directory", () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "practice")} />);
    fireEvent.click(screen.getByRole("button", { name: "引用-focus::video" }));
    expect(screen.getByText("内容：overview")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "返回学习检验" }));
    expect(screen.getByText("内容：practice")).toBeVisible();
    expect(screen.getByRole("button", { name: "收起视频列表" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("tab")).toHaveLength(9);
    expect(screen.getByRole("tab", { name: "学习检验" })).toHaveAttribute("aria-selected", "true");
  });

  it("seeks a citation within the current video and opens preview without requesting the transcript", async () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "ai-chat")} />);

    fireEvent.click(await screen.findByRole("button", { name: "对话脚标定位" }));

    await waitFor(() => expect(calls.seek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId: "series",
      videoId: "video",
      seconds: 43,
    })));
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.citation).not.toHaveBeenCalled();
    expect(await screen.findByText("媒体播放器")).toBeVisible();
    expect(screen.getByRole("tab", { name: "视频预览" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("定位时间：43")).toBeVisible();
    expect(screen.queryByText("内容：overview")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /返回(?:AI 概括|AI 对话|学习检验|逐字稿)/ })).not.toBeInTheDocument();
  });

  it.each([
    ["another video", null, { videoId: "second", seconds: 33 }, "series", "second"],
    ["another course", [{ id: "series-b", title: "第二课程", videos: [{ id: "video-b", title: "外部课节", processed: true }] }],
      { seriesId: "series-b", videoId: "video-b", seconds: 34 }, "series-b", "video-b"],
  ])("locates %s before dispatching the citation seek", async (_label, extraSeries, reference, seriesId, videoId) => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")}
      extraSeries={extraSeries ?? []} citationSeekReference={reference} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));

    await waitFor(() => expect(calls.seek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId, videoId, seconds: reference.seconds,
    })));
    expect(calls.select).toHaveBeenCalledExactlyOnceWith(seriesId, videoId);
    expect(calls.citation).not.toHaveBeenCalled();
    expect(calls.events.findIndex((event) => event[0] === "select")).toBeLessThan(
      calls.events.findIndex((event) => event[0] === "seek"),
    );
    expect(await screen.findByText("媒体播放器")).toBeVisible();
    expect(screen.getByRole("tab", { name: "视频预览" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(`定位时间：${reference.seconds}`)).toBeVisible();
  });

  it("uses the shell preview URL while the current video tools are still loading", async () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")} deferCitationTools
      citationSeekReference={{ videoId: "video", seconds: 44 }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));

    await waitFor(() => expect(calls.seek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId: "series", videoId: "video", seconds: 44,
    })));
    expect(calls.citation).not.toHaveBeenCalled();
    expect(await screen.findByText("媒体播放器")).toBeVisible();
    expect(screen.getByRole("tab", { name: "视频预览" })).toHaveAttribute("aria-selected", "true");
  });

  it("waits for the target video tools before applying a pending citation seek", async () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")} deferCitationTools
      previewUrl={null} toolsPreviewUrl="/media/video.mp4"
      citationSeekReference={{ videoId: "second", seconds: 33 }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("series", "second");
    expect(calls.seek).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "加载视频工具", exact: true }));
    await waitFor(() => expect(calls.seek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId: "series", videoId: "second", seconds: 33,
    })));
    expect(await screen.findByText("媒体播放器")).toBeVisible();
  });

  it("drops a pending cross-video citation seek after the learner visits a third video", async () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")} deferCitationTools
      previewUrl={null} toolsPreviewUrl="/media/video.mp4"
      citationSeekReference={{ videoId: "second", seconds: 33 }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("series", "second");
    expect(calls.seek).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "切到第三个视频", exact: true }));
    await waitFor(() => expect(calls.select).toHaveBeenLastCalledWith("series", "third"));
    fireEvent.click(screen.getByRole("button", { name: "加载视频工具", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "切到第二个视频", exact: true }));
    await waitFor(() => expect(calls.select).toHaveBeenLastCalledWith("series", "second"));

    expect(calls.select).toHaveBeenCalledTimes(3);
    expect(calls.seek).not.toHaveBeenCalled();
    expect(calls.citation).not.toHaveBeenCalled();
  });

  it.each([
    ["unavailable", "/media/video.mp4", false],
    ["missing", null, true],
  ])("does not navigate a citation when the video preview is %s", async (_label, previewUrl, previewAvailable) => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")}
      previewUrl={previewUrl} previewAvailable={previewAvailable} citationSeekReference={{ videoId: "video", seconds: 43 }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));

    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.seek).not.toHaveBeenCalled();
    expect(calls.citation).not.toHaveBeenCalled();
    expect(screen.getByText("内容：overview")).toBeVisible();
  });

  it.each([
    ["missing", undefined],
    ["non-finite", Number.POSITIVE_INFINITY],
    ["negative", -1],
  ])("does not navigate a %s citation timestamp", async (_label, seconds) => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")}
      citationSeekReference={{ videoId: "video", seconds }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标-focus::video" }));

    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.seek).not.toHaveBeenCalled();
    expect(calls.citation).not.toHaveBeenCalled();
    expect(screen.getByText("内容：overview")).toBeVisible();
  });

  it.each([false, true])("keeps the current tool when switching layouts, including on narrow=%s", async (narrow) => {
    vi.stubGlobal("matchMedia", vi.fn((query) => ({ matches: narrow && query === "(max-width: 1023px)", addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const original = { type: "split", direction: "row", children: ["overview::one", "notes::two"], splitPercentages: [40, 60] };
    const storage = memoryStorage(original, "focus", "ai-chat");
    render(<PageHarness storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(screen.getByRole("tab", { name: "AI 对话" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("button", { name: "对话定位视频" })).toBeVisible();
    const saved = JSON.parse(storage.getItem(layoutKey));
    expect(saved.studioLayout.splitPercentages).toEqual([50, 50]);
    expect(saved.studioLayout.children[1]).toBe("notes::two");
    expect(saved.studioLayout.children[0].tabs[0]).toBe("overview::one");
    expect(saved.studioLayout.children[0].tabs).toHaveLength(2);
    fireEvent.click(screen.getByRole("tab", { name: "知识卡片" }));
    fireEvent.click(screen.getByRole("button", { name: "专注学习" }));
    expect(screen.getByRole("tab", { name: "知识卡片" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("内容：knowledge-cards")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(screen.getByRole("tab", { name: "知识卡片" })).toHaveAttribute("aria-selected", "true");
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout.children[0].tabs).toHaveLength(2);
  });

  it("activates an existing tool pane without duplicating it when entering split mode", () => {
    const original = { type: "split", direction: "row", children: ["overview::one", "practice::two"], splitPercentages: [35, 65] };
    const storage = memoryStorage(original, "focus", "practice");
    render(<PageHarness storage={storage} />);
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(screen.getByRole("tab", { name: "学习检验" })).toHaveAttribute("aria-selected", "true");
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual({ ...original, splitPercentages: [50, 50] });
  });

  it("keeps the same player while every paired study tool opens in the reading pane", async () => {
    const original = { type: "split", direction: "row", children: ["preview::video", "ai-summary::reading"], splitPercentages: [30, 70] };
    const storage = memoryStorage(original, "split", "preview");
    const { container } = render(<PageHarness storage={storage} />);
    const player = await screen.findByText("媒体播放器");
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout.splitPercentages).toEqual([50, 50]);
    expect(screen.getByRole("button", { name: "展开视频列表" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".workspace-learning-header")).not.toBeInTheDocument();
    for (const [label, tool] of [["思维导图", "mindmap"], ["学习检验", "practice"], ["知识卡片", "knowledge-cards"], ["笔记", "notes"], ["AI 概括", "ai-summary"]]) {
      fireEvent.click(screen.getByRole("tab", { name: label, exact: true }));
      expect(screen.getByTestId("tool-ai-summary::reading")).toHaveTextContent(`内容：${tool}`);
      expect(screen.getByText("媒体播放器")).toBe(player);
      expect(screen.getByRole("tab", { name: label, exact: true })).toHaveAttribute("aria-selected", "true");
    }
    fireEvent.click(screen.getByRole("button", { name: "折叠学习导航" }));
    fireEvent.click(screen.getByRole("button", { name: "左右等分" }));
    expect(screen.getByText("媒体播放器")).toBe(player);
  });

  it("guards a dirty paired editor when tools switch from a focused player", async () => {
    const original = { type: "split", direction: "row", children: ["preview::video", "notes::reading"] };
    render(<PageHarness storage={memoryStorage(original, "split", "preview")} />);
    const input = await screen.findByLabelText("笔记-notes::reading");
    const player = screen.getByText("媒体播放器");
    fireEvent.change(input, { target: { value: "保留右侧草稿" } });
    fireEvent.click(screen.getByRole("tab", { name: "思维导图" }));
    fireEvent.click(await screen.findByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(input).toHaveValue("保留右侧草稿");
    expect(screen.getByText("媒体播放器")).toBe(player);
    fireEvent.click(screen.getByRole("tab", { name: "思维导图" }));
    fireEvent.click(await screen.findByRole("button", { name: "放弃修改并离开" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("tool-notes::reading")).toHaveTextContent("内容：mindmap");
    expect(screen.getByText("媒体播放器")).toBe(player);
  });

  it("opens a focused diagram beside the saved video when entering split mode", async () => {
    const layout = { type: "split", direction: "row", children: ["preview::video", "ai-summary::reading"], splitPercentages: [30, 70] };
    const storage = memoryStorage(layout, "focus", "mindmap");
    render(<PageHarness storage={storage} />);
    expect(screen.getByText("内容：mindmap")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(await screen.findByText("媒体播放器")).toBeVisible();
    expect(screen.getByText("内容：mindmap")).toBeVisible();
    const saved = JSON.parse(storage.getItem(layoutKey)).studioLayout;
    expect(saved.children[0]).toBe("preview::video");
    expect(saved.children[1].tabs[0]).toBe("ai-summary::reading");
    expect(saved.splitPercentages).toEqual([50, 50]);
  });

  it("equalizes widths without disturbing a dirty editor but guards a vertical layout change", async () => {
    const layout = { type: "split", direction: "column", children: ["preview::video", "notes::reading"], splitPercentages: [30, 70] };
    const storage = memoryStorage(layout, "split", "preview");
    render(<PageHarness storage={storage} />);
    const input = await screen.findByLabelText("笔记-notes::reading");
    fireEvent.change(input, { target: { value: "保持草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "左右等分" }));
    fireEvent.click(await screen.findByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(input).toHaveValue("保持草稿");
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual(layout);
    fireEvent.click(screen.getByRole("button", { name: "左右等分" }));
    fireEvent.click(await screen.findByRole("button", { name: "放弃修改并离开" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual({ ...layout, direction: "row", splitPercentages: [50, 50] });
    fireEvent.change(screen.getByLabelText("笔记-notes::reading"), { target: { value: "横向保持草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "左右等分" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("笔记-notes::reading")).toHaveValue("横向保持草稿");
  });

  it("keeps dirty note edits and layout mode when a mode change is cancelled", async () => {
    const storage = memoryStorage(null, "focus", "notes");
    render(<PageHarness storage={storage} />);
    fireEvent.change(screen.getByLabelText("笔记-focus::video"), { target: { value: "未保存笔记" } });
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    const dialog = await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "留在当前页面" }));
    expect(screen.getByRole("button", { name: "专注学习" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("笔记-focus::video")).toHaveValue("未保存笔记");
  });
});

describe("focused reference navigation", () => {
  it("opens a playable video from chat and returns without changing saved split layouts", async () => {
    const saved = { type: "split", direction: "row", children: ["preview::old", "notes::old"], splitPercentages: [30, 70] };
    const storage = memoryStorage(saved);
    render(<PageHarness storage={storage} />);
    const before = storage.getItem(layoutKey);
    fireEvent.click(await screen.findByRole("button", { name: "对话定位视频" }));
    expect(screen.getByText("媒体播放器")).toBeVisible();
    expect(calls.seek).toHaveBeenCalledExactlyOnceWith({ seconds: 42 });
    expect(calls.citation).not.toHaveBeenCalled();
    expect(storage.getItem(layoutKey)).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "返回AI 对话" }));
    expect(await screen.findByRole("button", { name: "对话定位视频" })).toBeVisible();
    expect(storage.getItem(layoutKey)).toBe(before);
  });

  it.each(["host-disabled", "missing-video", "unavailable-with-fallback-url"])("opens transcript rather than a nonexistent player for %s", async (scenario) => {
    if (scenario === "host-disabled") runtime.host.features.mediaPreview = false;
    render(<PageHarness storage={memoryStorage()} previewUrl={scenario === "missing-video" ? null : "/media/video.mp4"} previewAvailable={scenario !== "unavailable-with-fallback-url"} />);
    fireEvent.click(await screen.findByRole("button", { name: "对话定位视频" }));
    expect(screen.getByText("内容：overview")).toBeVisible();
    expect(screen.queryByText("媒体播放器")).not.toBeInTheDocument();
    expect(calls.seek).not.toHaveBeenCalled();
    expect(calls.citation).toHaveBeenCalledWith({ seconds: 42, sourcePanelId: "focus::video" });
    fireEvent.click(screen.getByRole("button", { name: "返回AI 对话" }));
    expect(await screen.findByRole("button", { name: "对话定位视频" })).toBeVisible();
  });

  it("preserves assistant return and asks before leaving a dirty underlying note", async () => {
    const storage = memoryStorage(null, "focus", "notes");
    render(<PageHarness storage={storage} drawer />);
    fireEvent.change(screen.getByLabelText("笔记-focus::video"), { target: { value: "草稿" } });
    fireEvent.click(await screen.findByRole("button", { name: "助手定位视频" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "离开未保存的编辑？" })).toBeVisible());
    expect(calls.seek).not.toHaveBeenCalled();
    expect(screen.getByLabelText("笔记-focus::video")).toHaveValue("草稿");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(screen.getByText("媒体播放器")).toBeVisible();
    expect(screen.queryByRole("button", { name: "助手定位视频" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回分析助手" }));
    expect(await screen.findByRole("button", { name: "助手定位视频" })).toBeVisible();
    expect(screen.getByText("内容：notes")).toBeInTheDocument();
  });

  it("resumes the current course after switching tools without replaying an old explicit seek", async () => {
    render(<PageHarness storage={memoryStorage()} />);
    fireEvent.click(await screen.findByRole("button", { name: "对话定位视频" }));
    expect(screen.getByText("定位时间：42")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "完成显式定位" }));
    fireEvent.click(screen.getByRole("button", { name: "播放到84秒" }));
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    expect(screen.getByText("恢复时间：84")).toBeVisible();
    expect(screen.getByText("定位时间：无")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "播放结束" }));
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    expect(screen.getByText("恢复时间：无")).toBeVisible();
  });

  it("does not consume an explicit seek until the player actually applies it", async () => {
    render(<PageHarness storage={memoryStorage()} />);
    fireEvent.click(await screen.findByRole("button", { name: "对话定位视频" }));
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    expect(screen.getByText("定位时间：42")).toBeVisible();
  });
});

describe("split source identity and editor protection", () => {
  const sourceSummary = { title: "原文版本1", chapters: [] };
  const sourceReturn = { kind: "overview-reading-return", content: JSON.stringify(sourceSummary), chapterId: "chapter-8", segmentIndex: 35,
    expandedChapterIds: ["chapter-8"], transcriptScrollPositions: [["chapter-8", 2200]], scrollTop: 5400, targetOffset: 240 };

  it.each(["focus", "split"])('returns an exact source intent only to its originating pane in %s, then consumes it', async mode => {
    const layout = mode === "split" ? { type: "split", direction: "row", children: ["overview::source", "preview::existing"] } : null;
    const sourceId = mode === "focus" ? "focus::video" : "overview::source";
    render(<PageHarness storage={memoryStorage(layout, mode, "overview")} sourceSummary={sourceSummary} sourceReturn={sourceReturn} />);
    fireEvent.click(await screen.findByRole("button", { name: `回听-${sourceId}` }));
    expect(calls.seek).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段" });
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    const target = screen.getByTestId(`return-${sourceId}`);
    expect(target).toHaveTextContent("chapter-8:35");
    expect(screen.queryByTestId("return-preview::existing")).not.toBeInTheDocument();
    fireEvent.click(target);
    expect(screen.queryByTestId(`return-${sourceId}`)).not.toBeInTheDocument();
  });

  it('preserves the parent citation return through overview to video and back', () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "ai-summary")} sourceSummary={sourceSummary} sourceReturn={sourceReturn} />);
    fireEvent.click(screen.getByRole("button", { name: "引用-focus::video" }));
    expect(screen.getByRole("button", { name: "返回AI 概括" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "回听-focus::video" }));
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    expect(screen.getByTestId("return-focus::video")).toHaveTextContent("chapter-8:35");
    fireEvent.click(screen.getByRole("button", { name: "返回AI 概括" }));
    expect(screen.getByText("内容：ai-summary")).toBeVisible();
    expect(screen.queryByTestId("return-focus::video")).not.toBeInTheDocument();
  });

  it('discards a captured source return when its lesson or content changes', () => {
    const storage = memoryStorage(null, "focus", "overview");
    const { rerender } = render(<PageHarness storage={storage} sourceSummary={sourceSummary} sourceReturn={sourceReturn} />);
    fireEvent.click(screen.getByRole("button", { name: "回听-focus::video" }));
    rerender(<PageHarness storage={storage} sourceSummary={{ ...sourceSummary, title: "更新的正文" }} sourceReturn={sourceReturn} />);
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    expect(screen.getByText("内容：overview")).toBeVisible();
    expect(screen.queryByTestId("return-focus::video")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回听-focus::video" }));
    fireEvent.click(screen.getByRole("button", { name: "选择第二课" }));
    expect(screen.queryByRole("button", { name: "返回逐字稿阅览" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "AI 整理逐字稿" }));
    expect(screen.queryByTestId("return-focus::video")).not.toBeInTheDocument();
  });

  it('does not recreate a source pane closed while its player was open', async () => {
    const layout = { type: "split", direction: "row", children: ["overview::source", "preview::existing"] };
    render(<PageHarness storage={memoryStorage(layout, "split", "overview")} sourceSummary={sourceSummary} sourceReturn={sourceReturn} />);
    fireEvent.click(await screen.findByRole("button", { name: "回听-overview::source" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭AI 整理逐字稿" }));
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    expect(screen.queryByTestId("tool-overview::source")).not.toBeInTheDocument();
    expect(screen.queryByTestId("return-overview::source")).not.toBeInTheDocument();
    expect(screen.getByText("媒体播放器")).toBeVisible();
  });

  it('keeps the return intent and note draft when a guarded return is cancelled', async () => {
    const layout = { type: "split", direction: "row", children: ["overview::source", "notes::draft"] };
    render(<PageHarness storage={memoryStorage(layout, "split", "overview")} sourceSummary={sourceSummary} sourceReturn={sourceReturn} />);
    fireEvent.click(await screen.findByRole("button", { name: "回听-overview::source" }));
    fireEvent.change(screen.getByLabelText("笔记-notes::draft"), { target: { value: "回听时写的未保存笔记" } });
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("笔记-notes::draft")).toHaveValue("回听时写的未保存笔记");
    expect(screen.queryByTestId("return-overview::source")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回逐字稿阅览" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(screen.getByTestId("return-overview::source")).toHaveTextContent("chapter-8:35");
    expect(screen.getByLabelText("笔记-notes::draft")).toHaveValue("回听时写的未保存笔记");
  });

  it("opens the player directly from a transcript timestamp in focus mode", () => {
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")} />);
    fireEvent.click(screen.getByRole("button", { name: "回听-focus::video" }));
    expect(screen.getByText("媒体播放器")).toBeVisible();
    expect(screen.getByText("定位时间：7.94")).toBeVisible();
    expect(calls.seek).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段" });
    expect(calls.citation).not.toHaveBeenCalled();
  });

  it("reuses an existing split player and keeps the source transcript in place", async () => {
    const layout = { type: "split", direction: "row", children: ["overview::source", "preview::player"] };
    const storage = memoryStorage(layout, "split", "overview");
    render(<PageHarness storage={storage} />);
    fireEvent.click(await screen.findByRole("button", { name: "回听-overview::source" }));
    expect(screen.getAllByText("媒体播放器")).toHaveLength(1);
    expect(screen.getByTestId("tool-overview::source")).toHaveTextContent("内容：overview");
    expect(screen.getByText("定位时间：7.94")).toBeVisible();
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toEqual(layout);
  });

  it("asks before transcript playback navigation and preserves the dirty pane on cancellation", async () => {
    const layout = { type: "split", direction: "row", children: ["notes::first", "overview::source"] };
    render(<PageHarness storage={memoryStorage(layout, "split", "notes")} />);
    fireEvent.change(await screen.findByLabelText("笔记-notes::first"), { target: { value: "听课前的笔记草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "回听-overview::source" }));
    expect(calls.seek).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("笔记-notes::first")).toHaveValue("听课前的笔记草稿");
    expect(screen.queryByText("媒体播放器")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回听-overview::source" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(screen.getByText("媒体播放器")).toBeVisible();
    expect(calls.seek).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("笔记-notes::first")).toHaveValue("听课前的笔记草稿");
  });

  it.each([{ mediaPreview: false }, { previewUrl: null, previewAvailable: false }])("keeps transcript playback readable when the source cannot play: %j", (unavailable) => {
    if (unavailable.mediaPreview === false) runtime.host.features.mediaPreview = false;
    render(<PageHarness storage={memoryStorage(null, "focus", "overview")} {...unavailable} />);
    fireEvent.click(screen.getByRole("button", { name: "回听-focus::video" }));
    expect(screen.getByText("内容：overview")).toBeVisible();
    expect(screen.queryByText("媒体播放器")).not.toBeInTheDocument();
    expect(calls.seek).not.toHaveBeenCalled();
    expect(calls.citation).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段", sourcePanelId: "focus::video" });
  });

  it("guards mindmap jumps and replaces their source rather than the dirty focused note", async () => {
    const layout = { type: "split", direction: "row", children: ["notes::first", "mindmap::second"] };
    render(<PageHarness storage={memoryStorage(layout, "split", "notes")} />);
    fireEvent.change(await screen.findByLabelText("笔记-notes::first"), { target: { value: "保留我的笔记" } });
    fireEvent.click(screen.getByRole("button", { name: "定位导图节点-mindmap::second" }));
    expect(calls.node).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "定位导图节点-mindmap::second" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(calls.node).toHaveBeenCalledExactlyOnceWith({ id: "node", start_seconds: 42 }, "mindmap::second");
    expect(screen.getByTestId("tool-mindmap::second")).toHaveTextContent("内容：overview");
    expect(screen.getByLabelText("笔记-notes::first")).toHaveValue("保留我的笔记");
  });

  it("guards playback-to-transcript jumps and records the preview as their source", async () => {
    const layout = { type: "split", direction: "row", children: ["notes::first", "preview::second"] };
    render(<PageHarness storage={memoryStorage(layout, "split", "notes")} />);
    fireEvent.change(await screen.findByLabelText("笔记-notes::first"), { target: { value: "不要覆盖笔记" } });
    fireEvent.click(screen.getByRole("button", { name: "开始播放" }));
    fireEvent.click(screen.getByRole("button", { name: "查看当前逐字稿" }));
    expect(calls.citation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(calls.citation).toHaveBeenCalledWith({ seconds: 0, sourcePanelId: "preview::second" });
    expect(screen.getByTestId("tool-preview::second")).toHaveTextContent("内容：overview");
    expect(screen.getByLabelText("笔记-notes::first")).toHaveValue("不要覆盖笔记");
  });

  it("asks before a toolbar split can remount an edited pane", async () => {
    const storage = memoryStorage("notes::first", "split", "notes");
    render(<PageHarness storage={storage} />);
    fireEvent.change(await screen.findByLabelText("笔记-notes::first"), { target: { value: "拆分前内容" } });
    fireEvent.click(screen.getByRole("button", { name: "在右侧拆分面板" }));
    expect(screen.getByLabelText("笔记-notes::first")).toHaveValue("拆分前内容");
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toBe("notes::first");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout.type).toBe("split");
  });

  it("targets the actual native active tab and follows subsequent native tab changes", async () => {
    const layout = { type: "tabs", tabs: ["notes::first", "overview::second"], activeTabIndex: 1 };
    const storage = memoryStorage(layout, "split", "notes");
    render(<PageHarness storage={storage} />);
    expect(await screen.findByTestId("tool-overview::second")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "AI 整理逐字稿" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "学习检验" }));
    expect(screen.getByTestId("tool-overview::second")).toHaveTextContent("内容：practice");
    expect(JSON.parse(storage.getItem(layoutKey)).panelTools["notes::first"]).toBeUndefined();
    fireEvent.click(screen.getByRole("tab", { name: "切换到笔记面板" }));
    expect(screen.getByRole("tab", { name: "笔记" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("笔记-notes::first")).toBeVisible();
  });

  it.each(["笔记", "视频工具"])("creates a pane for %s after the last split pane is closed", async (target) => {
    const storage = memoryStorage("overview::last", "split", "overview");
    render(<PageHarness storage={storage} />);
    fireEvent.click(await screen.findByRole("button", { name: "关闭AI 整理逐字稿" }));
    expect(screen.getByText("暂无打开的面板")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: target }));
    expect(screen.queryByText("暂无打开的面板")).not.toBeInTheDocument();
    if (target === "笔记") expect(screen.getByRole("textbox")).toBeVisible();
    else expect(screen.getByText("内容：studio")).toBeVisible();
    expect(JSON.parse(storage.getItem(layoutKey)).studioLayout).toMatch(target === "笔记" ? /^notes::/ : /^studio::/);
  });
});
