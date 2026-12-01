import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLibraryPanel } from "@workspace/workspace/ui/WorkspaceLibraryPanel";
import { WorkspaceToolbar } from "@workspace/workspace/ui/WorkspaceToolbar";

const runtime = vi.hoisted(() => ({ api: { fetchJson: vi.fn(), resourceUrl: (path) => path } }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

function courseFixture() {
  return {
    id: "course-one",
    title: "理解信号与控制",
    coverUrl: "/course.webp",
    videos: [
      { id: "lesson-one", title: "反馈如何改变系统", processed: true, hasTranscript: true, durationSeconds: 180, coverUrl: "/lesson-one.webp" },
      { id: "lesson-two", title: "增益与边界", processed: false, hasTranscript: true, durationSeconds: 125, coverUrl: "/lesson-two.webp" },
      { id: "lesson-three", title: "从波形到频域", processed: false, durationSeconds: 3665, coverUrl: "/lesson-three.webp" },
    ],
  };
}

beforeEach(() => {
  runtime.api.fetchJson.mockReset().mockResolvedValue({});
});

describe("course table of contents", () => {
  it("shows matching lesson numbers once while preserving source names, search and semantic numbers", () => {
    const titles = ["1.ROS和ROS2是什么", "02、ROS2对比ROS1", "3.14 与圆周率", "2024.年度回顾", "8.另一套课程的原始编号"];
    const videos = titles.map((title, index) => ({ id: `numbered-${index}`, title, processed: true }));
    const activeSeries = { id: "numbered", title: "课程", videos };
    const onSelectVideo = vi.fn();
    const { container } = render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedVideo={videos[0]} selectedContextType="video" onSelectVideo={onSelectVideo} />);
    expect([...container.querySelectorAll(".workspace-course-lesson-title")].map(element => element.textContent)).toEqual([
      "ROS和ROS2是什么", "ROS2对比ROS1", "3.14 与圆周率", "2024.年度回顾", "8.另一套课程的原始编号",
    ]);
    const second = screen.getByRole("button", { name: "打开 02、ROS2对比ROS1" });
    expect(second.querySelector(".workspace-course-lesson-title")).toHaveAttribute("title", titles[1]);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索视频" }), { target: { value: "02、" } });
    expect(container.querySelectorAll(".workspace-course-lesson")).toHaveLength(1);
    expect(within(second).getByText("02")).toBeVisible();
    fireEvent.click(second);
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("numbered", "numbered-1");
  });

  it("uses stable lesson numbers instead of repeated covers and retains exact lesson states", () => {
    const activeSeries = courseFixture();
    const onSelectVideo = vi.fn();
    const onEnterLibraryHome = vi.fn();
    const { container } = render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedVideo={activeSeries.videos[1]}
      selectedContextType="video" onSelectVideo={onSelectVideo} onEnterLibraryHome={onEnterLibraryHome} />);

    expect(screen.getByRole("heading", { name: activeSeries.title })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "首页" })).toHaveTextContent("课程库");
    expect(container.querySelectorAll("img")).toHaveLength(0);
    const firstLesson = screen.getByRole("button", { name: "打开 反馈如何改变系统" });
    const selectedLesson = screen.getByRole("button", { name: "打开 增益与边界" });
    expect(within(firstLesson).getByText("01")).toBeInTheDocument();
    expect(within(firstLesson).getByText("已生成")).toBeInTheDocument();
    expect(within(firstLesson).getByText("3:00")).toBeInTheDocument();
    expect(selectedLesson).toHaveAttribute("aria-current", "true");
    expect(within(selectedLesson).getByText("已有字幕")).toBeInTheDocument();
    expect(within(selectedLesson).getByText("2:05")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "打开 从波形到频域" })).getByText("1:01:05")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "搜索视频" }), { target: { value: "增益" } });
    expect(screen.queryByRole("button", { name: "打开 反馈如何改变系统" })).not.toBeInTheDocument();
    expect(within(selectedLesson).getByText("02")).toBeInTheDocument();
    fireEvent.click(selectedLesson);
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("course-one", "lesson-two");
    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(onEnterLibraryHome).toHaveBeenCalledOnce();
  });

  it("only marks jobs from this course active and keeps terminal jobs out of the running state", () => {
    const activeSeries = courseFixture();
    const properties = { activeSeries, selectedContextType: "video" };
    const queue = { seriesId: "another-course", status: "running", activeJobs: [
      { videoId: "lesson-two", status: "queued" },
      { videoId: "lesson-three", status: "running" },
    ] };
    const { rerender } = render(<WorkspaceLibraryPanel {...properties} seriesGenerationQueue={queue} />);
    expect(screen.queryByText("排队中")).not.toBeInTheDocument();
    expect(screen.queryByText("处理中")).not.toBeInTheDocument();

    rerender(<WorkspaceLibraryPanel {...properties} seriesGenerationQueue={{ ...queue, seriesId: activeSeries.id }} />);
    expect(within(screen.getByRole("button", { name: "打开 增益与边界" })).getByText("排队中")).toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "打开 从波形到频域" })).getByText("处理中")).toBeInTheDocument();

    rerender(<WorkspaceLibraryPanel {...properties} seriesGenerationQueue={{ ...queue, seriesId: activeSeries.id, status: "cancelling" }} />);
    expect(screen.getAllByText("正在取消")).toHaveLength(2);

    rerender(<WorkspaceLibraryPanel {...properties} seriesGenerationQueue={{ ...queue, seriesId: activeSeries.id,
      activeJobs: [{ videoId: "lesson-two", status: "succeeded" }], activeVideos: [{ id: "lesson-two" }] }} />);
    expect(screen.queryByText("处理中")).not.toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "打开 增益与边界" })).getByText("已有字幕")).toBeInTheDocument();
  });

  it("preserves source relinking instead of taking the linked-download or missing-model action", () => {
    const video = { id: "lesson-one", title: "原文件需要重连", status: "source_missing", isLinked: true };
    const onRelinkVideo = vi.fn();
    const onDownloadVideo = vi.fn();
    const onOpenSettings = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={{ ...courseFixture(), videos: [video] }} selectedContextType="video"
      selectedVideo={video} currentAsrModel={{ label: "语音模型", downloaded: false }}
      onRelinkVideo={onRelinkVideo} onDownloadVideo={onDownloadVideo} onOpenSettings={onOpenSettings} />);
    expect(screen.getByText("链接丢失")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下载视频", exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "链接媒体" }));
    expect(onRelinkVideo).toHaveBeenCalledOnce();
    expect(onDownloadVideo).not.toHaveBeenCalled();
    expect(onOpenSettings).not.toHaveBeenCalled();
  });

  it("never displays another video's download percentage or error", () => {
    const video = { id: "lesson-one", title: "下载中的课程", status: "downloading" };
    const properties = { activeSeries: { ...courseFixture(), videos: [video] }, selectedVideo: video,
      selectedContextType: "video", downloadProgress: 62, downloadError: "连接断开" };
    const { container, rerender } = render(<WorkspaceLibraryPanel {...properties}
      downloadingVideoKey="another-course/lesson-one" downloadErrorKey="another-course/lesson-one" />);
    expect(screen.queryByText("62% 完成")).not.toBeInTheDocument();
    expect(container.querySelector(".workspace-progress-indeterminate")).not.toBeNull();

    rerender(<WorkspaceLibraryPanel {...properties} downloadingVideoKey="course-one/lesson-one" />);
    expect(screen.getByText("62% 完成")).toBeInTheDocument();
    rerender(<WorkspaceLibraryPanel {...properties} selectedVideo={{ ...video, status: "linked", isLinked: true }}
      downloadErrorKey="another-course/lesson-one" />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(<WorkspaceLibraryPanel {...properties} selectedVideo={{ ...video, status: "linked", isLinked: true }}
      downloadErrorKey="course-one/lesson-one" />);
    expect(screen.getByRole("alert")).toHaveTextContent("下载失败连接断开");
  });

  it("keeps explicit series outcome counts and missing-model action in the compact footer", () => {
    const activeSeries = courseFixture();
    const onOpenSettings = vi.fn();
    const properties = { activeSeries, selectedContextType: "series", onOpenSettings,
      ragModels: [{ key: "embedding", downloaded: false }], seriesGenerationQueue: {
        seriesId: activeSeries.id, status: "failed", total: 3, finished: 3, succeeded: 1, failed: 1, cancelled: 1,
      } };
    const { rerender } = render(<WorkspaceLibraryPanel {...properties} />);
    expect(screen.getByText("已结束 3/3")).toBeInTheDocument();
    expect(screen.getByText("成功 1 · 失败 1 · 已取消 1")).toBeInTheDocument();
    expect(screen.getByText("1 / 3 已生成")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下载 RAG 向量模型" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();

    rerender(<WorkspaceLibraryPanel {...properties} seriesGenerationQueue={{ ...properties.seriesGenerationQueue, seriesId: "another-course" }} />);
    expect(screen.queryByText("上次系列处理有失败")).not.toBeInTheDocument();
  });

  it("respects transcript-mode completeness without claiming AI summaries are finished", () => {
    const activeSeries = { ...courseFixture(), videos: courseFixture().videos.slice(0, 2) };
    const { rerender } = render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedContextType="series" processingMode="transcript" />);
    expect(screen.getByRole("button", { name: "全部字幕已获取" })).toBeDisabled();
    expect(screen.getByText("2 / 2 已有字幕")).toBeInTheDocument();
    rerender(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedContextType="series" processingMode="summary" />);
    expect(screen.getByRole("button", { name: "处理全部系列视频" })).toBeEnabled();
    expect(screen.getByText("1 / 2 已生成")).toBeInTheDocument();
  });

  it("retains cancellation callbacks and blocks deletion during linked-video processing", () => {
    const video = { id: "lesson-one", title: "正在处理的链接", status: "linked", isLinked: true };
    const onCancelGeneration = vi.fn();
    const onRequestDeleteCurrentVideo = vi.fn();
    const properties = { activeSeries: { ...courseFixture(), videos: [video] }, selectedVideo: video,
      selectedContextType: "video", isGeneratingSelectedVideo: true, onRequestDeleteCurrentVideo };
    const { container, rerender } = render(<WorkspaceLibraryPanel {...properties} />);
    expect(screen.getByRole("button", { name: "正在处理", exact: true })).toBeDisabled();
    rerender(<WorkspaceLibraryPanel {...properties} onCancelGeneration={onCancelGeneration} />);
    fireEvent.click(screen.getByRole("button", { name: "取消当前处理" }));
    expect(onCancelGeneration).toHaveBeenCalledOnce();
    const deletion = within(screen.getByRole("group", { name: "当前视频操作" })).getByRole("button", { name: "删除当前视频" });
    expect(deletion).toBeDisabled();
    fireEvent.click(deletion);
    expect(onRequestDeleteCurrentVideo).not.toHaveBeenCalled();
  });

  it("preserves accessible multi-selection without immediately deleting content", () => {
    const onRequestBulkDelete = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={courseFixture()} selectedContextType="series" onRequestBulkDelete={onRequestBulkDelete} />);
    const selection = screen.getByRole("button", { name: "选择 增益与边界", pressed: false });
    fireEvent.click(selection);
    expect(screen.getByRole("button", { name: "取消选择 增益与边界", pressed: true })).toBeInTheDocument();
    expect(onRequestBulkDelete).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "批量选择视频" })).getByRole("button", { name: "删除" }));
    expect(onRequestBulkDelete).toHaveBeenCalledExactlyOnceWith(["lesson-two"]);
  });
});

describe("course toolbar identity", () => {
  it("makes the default brand a home action and supplies course context when the sidebar is closed", () => {
    const onEnterLibraryHome = vi.fn();
    const onToggleSidebar = vi.fn();
    const { rerender } = render(<WorkspaceToolbar activeSeries={courseFixture()} onEnterLibraryHome={onEnterLibraryHome}
      isSidebarOpen onToggleSidebar={onToggleSidebar} />);
    expect(screen.getByRole("button", { name: "回到首页" })).toHaveTextContent("VSummary");
    expect(screen.queryByLabelText("当前课程")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回到首页" }));
    expect(onEnterLibraryHome).toHaveBeenCalledOnce();
    const toggle = screen.getByRole("button", { name: "收起视频列表", expanded: true });
    fireEvent.click(toggle);
    expect(onToggleSidebar).toHaveBeenCalledOnce();
    rerender(<WorkspaceToolbar activeSeries={courseFixture()} onToggleSidebar={onToggleSidebar} isSidebarOpen={false} />);
    expect(screen.getByLabelText("当前课程")).toHaveTextContent("理解信号与控制");
  });

  it("preserves host branding, extension order and control accessibility", () => {
    const onEnterLibraryHome = vi.fn();
    const onToggleSettingsPanel = vi.fn();
    render(<WorkspaceToolbar activeSeries={courseFixture()} onEnterLibraryHome={onEnterLibraryHome}
      brand={<span>私有品牌</span>} toolbarExtras={<button>导出入口</button>} toolbarTrailing={<button>账户入口</button>}
      onToggleChatDrawer={vi.fn()} chatDrawerOpen onToggleSettingsPanel={onToggleSettingsPanel} settingsOpen />);
    fireEvent.click(screen.getByRole("button", { name: "回到首页" }));
    expect(onEnterLibraryHome).toHaveBeenCalledOnce();
    const controls = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);
    expect(controls).toEqual(["回到首页", "导出入口", "打开分析助手", "账户入口", "设置", "更多应用操作"]);
    expect(screen.getByRole("button", { name: "打开分析助手", expanded: true })).toHaveAttribute("aria-controls", "workspace-chat-drawer");
    fireEvent.click(screen.getByRole("button", { name: "设置", expanded: true }));
    expect(onToggleSettingsPanel).toHaveBeenCalledOnce();
    const more = screen.getByRole("button", { name: "更多应用操作" });
    expect(more).toHaveClass("bg-surface");
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitem", { name: "设置" }));
    expect(onToggleSettingsPanel).toHaveBeenCalledTimes(2);
  });
});
