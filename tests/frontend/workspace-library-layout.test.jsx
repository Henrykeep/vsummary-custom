import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLibraryHomePane } from "@workspace/workspace/ui/WorkspaceLibraryHomePane";
import { WorkspaceLibraryPanel } from "@workspace/workspace/ui/WorkspaceLibraryPanel";
import { WorkspaceToolGrid } from "@workspace/workspace/ui/shared/WorkspaceToolGrid";
import { WorkspaceCover } from "@workspace/workspace/ui/shared/WorkspaceCover";

const runtime = vi.hoisted(() => ({
  api: { fetchJson: vi.fn(), resourceUrl: (path) => path },
  activeJobs: { jobs: [], syncing: false, notice: "" },
}));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: runtime.api }) }));
vi.mock("@workspace/workspace/model/useActiveVideoJobs", () => ({ useActiveVideoJobs: () => runtime.activeJobs }));

function libraryFixture() {
  return { series: [
    { id: "series-beta", title: "Beta 控制课程", videos: [
      { id: "beta-1", title: "闭环基础", processed: true, durationSeconds: 120, updatedAt: "2026-11-20", coverUrl: "/beta.webp" },
      { id: "beta-2", title: "参数的边界", processed: false, hasTranscript: true, updatedAt: "2026-11-19" },
    ] },
    { id: "series-alpha", title: "Alpha 信号课程", videos: [
      { id: "alpha-1", title: "信号与系统", processed: false, status: "linked", updatedAt: "2026-11-18" },
    ] },
  ] };
}

beforeEach(() => {
  runtime.activeJobs = { jobs: [], syncing: false, notice: "" };
  runtime.api.fetchJson.mockReset().mockResolvedValue({});
});

describe("learning bookshelf layout", () => {
  it("shows source and subtitle separately while keeping full course names in tooltips and navigation", () => {
    const fullTitle = "【古月居】 古月·ROS2入门21讲 | 带你认识一个全新的机器人操作系统 p01 1.ROS和ROS2是什么";
    const library = { series: [{ id: "ros-course", title: fullTitle, videos: [{ id: "ros-first", title: "1.ROS和ROS2是什么", processed: true }] }] };
    const onSelectSeries = vi.fn();
    const { container } = render(<WorkspaceLibraryHomePane library={library} onSelectSeries={onSelectSeries} />);
    expect(screen.getByRole("heading", { name: "古月·ROS2入门21讲" })).toHaveAttribute("title", fullTitle);
    expect(container.querySelector(".collection-book-source")).toHaveTextContent("古月居");
    expect(container.querySelector(".collection-book-subtitle")).toHaveTextContent("带你认识一个全新的机器人操作系统");
    expect(screen.getByRole("button", { name: "进入课节 1.ROS和ROS2是什么" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: `打开 ${fullTitle}` }));
    expect(onSelectSeries).toHaveBeenCalledWith("ros-course");
    expect(library.series[0].title).toBe(fullTitle);
  });

  it("renders peer course cards with their status, thumbnail and real chapter shortcuts", () => {
    const onSelectSeries = vi.fn();
    const { container } = render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} />);
    expect(screen.getByRole("heading", { name: "课程库" })).toBeVisible();
    expect(screen.getByText(/2 个系列 · 3 个视频/)).toBeInTheDocument();
    const beta = screen.getByRole("article", { name: "Beta 控制课程" });
    expect(beta).toHaveTextContent("已生成 1 / 2");
    expect(screen.getByText("仅链接")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "打开 Beta 控制课程" })).toHaveLength(1);
    expect(container.querySelectorAll(".collection-book")).toHaveLength(2);
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(beta).toHaveTextContent("更新于 2026年11月20日");
    expect(beta.querySelector("img")).toHaveAttribute("src", "/beta.webp");
    expect(screen.getByRole("button", { name: "进入课节 信号与系统" })).toBeVisible();
    expect(screen.queryByText(/继续学习|已学完|学习时长/)).not.toBeInTheDocument();
    expect(container.querySelectorAll("[role='progressbar'], .workspace-progress-indeterminate, [style*='width']")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "打开 Beta 控制课程" }));
    expect(onSelectSeries).toHaveBeenCalledWith("series-beta");
    fireEvent.click(screen.getByRole("button", { name: "打开章节 闭环基础" }));
    expect(onSelectSeries).toHaveBeenCalledTimes(2);
    expect(onSelectSeries).toHaveBeenLastCalledWith("series-beta");
  });

  it("opens the specific chapter when a video navigation callback is available", () => {
    const onSelectSeries = vi.fn();
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} onSelectVideo={onSelectVideo} />);
    fireEvent.click(screen.getByRole("button", { name: "打开章节 闭环基础" }));
    fireEvent.click(screen.getByRole("button", { name: "打开章节 参数的边界" }));
    expect(onSelectVideo.mock.calls).toEqual([["series-beta", "beta-1"], ["series-beta", "beta-2"]]);
    expect(onSelectSeries).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开 Beta 控制课程" }));
    expect(onSelectSeries).toHaveBeenCalledExactlyOnceWith("series-beta");
    expect(onSelectVideo).toHaveBeenCalledTimes(2);
  });

  it("distinguishes starting a single lesson from viewing its course overview", () => {
    const onSelectSeries = vi.fn();
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} onSelectVideo={onSelectVideo} />);
    const course = screen.getByRole("article", { name: "Alpha 信号课程" });
    const lesson = within(course).getByRole("button", { name: "进入课节 信号与系统" });
    const overview = within(course).getByRole("button", { name: "打开 Alpha 信号课程" });
    expect(lesson).toHaveTextContent("开始学习");
    expect(overview).toHaveTextContent("课程概览");
    fireEvent.click(lesson);
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("series-alpha", "alpha-1");
    expect(onSelectSeries).not.toHaveBeenCalled();
    fireEvent.click(overview);
    expect(onSelectSeries).toHaveBeenCalledExactlyOnceWith("series-alpha");
    expect(onSelectVideo).toHaveBeenCalledTimes(1);
  });

  it("keeps title and video search, sorting, import and request-only bulk delete", () => {
    const onSelectSeries = vi.fn();
    const onAddSeries = vi.fn();
    const onRequestBulkDelete = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} onAddSeries={onAddSeries} onRequestBulkDelete={onRequestBulkDelete} />);
    fireEvent.click(screen.getByRole("button", { name: /添加系列：/ }));
    expect(onAddSeries).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "名称" }));
    expect(screen.getAllByRole("button", { name: /^打开 / }).map((button) => button.getAttribute("aria-label")))
      .toEqual(["打开 Alpha 信号课程", "打开 Beta 控制课程"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: "参数的边界" } });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开 Beta 控制课程" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开 Alpha 信号课程" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "批量管理", pressed: false }));
    fireEvent.click(screen.getByRole("button", { name: "选择 Beta 控制课程", pressed: false }));
    expect(screen.getByRole("button", { name: "选择 Beta 控制课程", pressed: true })).toBeInTheDocument();
    expect(onSelectSeries).not.toHaveBeenCalled();
    expect(onRequestBulkDelete).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "批量选择系列" })).getByRole("button", { name: "删除" }));
    expect(onRequestBulkDelete).toHaveBeenCalledWith(["series-beta"]);
  });

  it("orders by last update, keeps undated courses usable and switches to selection without opening a course", () => {
    const library = libraryFixture();
    library.series[1].videos[0].coverUrl = "/alpha.webp";
    library.series[1].videos[0].updatedAt = "2026-11-21T10:00:00+08:00";
    const { rerender } = render(<WorkspaceLibraryHomePane library={library} onRequestBulkDelete={vi.fn()} />);
    expect(screen.getAllByRole("article")[0]).toHaveAccessibleName("Alpha 信号课程");
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    expect(screen.queryByRole("button", { name: /^打开章节|^进入课节|^打开 / })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^选择 / })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "完成批量管理" }));
    const undated = structuredClone(library);
    undated.series[0].videos.forEach((video) => { video.updatedAt = ""; });
    undated.series[1].videos[0].updatedAt = "invalid-date";
    rerender(<WorkspaceLibraryHomePane library={undated} onRequestBulkDelete={vi.fn()} />);
    expect(screen.queryByText(/更新于/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开 Alpha 信号课程" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开 Beta 控制课程" })).toBeInTheDocument();
  });

  it("shows two direct lesson shortcuts and one link to the entire course", () => {
    const library = libraryFixture();
    library.series = [library.series[0]];
    library.series[0].videos.push(...Array.from({ length: 4 }, (_, index) => ({ id: `extra-${index}`, title: `扩展章节${index + 1}`, processed: false })));
    const { container } = render(<WorkspaceLibraryHomePane library={library} />);
    expect(container.querySelectorAll(".collection-book")).toHaveLength(1);
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^打开 / })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^打开章节 / })).toHaveLength(2);
    expect(screen.getByText("6 节内容")).toBeVisible();
    expect(screen.queryByText("书架上的其他课程")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开章节 扩展章节4" })).not.toBeInTheDocument();
  });

  it("keeps the title available before loading, when the thumbnail fails and when no image exists", () => {
    const library = { series: [libraryFixture().series[0]] };
    const { container, rerender } = render(<WorkspaceLibraryHomePane library={library} />);
    const book = container.querySelector(".collection-book");
    const image = book.querySelector("img");
    const title = screen.getByRole("heading", { name: "Beta 控制课程" });
    expect(title).toBeVisible();
    expect(image).toHaveAttribute("src", "/beta.webp");
    fireEvent.load(image);
    expect(book.querySelector("img")).toBe(image);
    fireEvent.error(image);
    expect(book.querySelector("img")).toBeNull();
    expect(book.querySelector("svg")).not.toBeNull();
    expect(title).toBeVisible();
    const missing = structuredClone(library);
    missing.series[0].videos[0].coverUrl = "";
    rerender(<WorkspaceLibraryHomePane library={missing} />);
    expect(container.querySelector(".collection-book img")).toBeNull();
    expect(book.querySelector("svg")).not.toBeNull();
    expect(title).toBeVisible();
  });

  it("preserves the legacy cover behavior and resolves API URLs for an optional loading fallback", () => {
    const { container, rerender } = render(<WorkspaceCover url="/legacy.webp" seed="video" />);
    expect(container.querySelector("img")).toHaveAttribute("loading", "lazy");
    expect(container.querySelector("img")).not.toHaveClass("opacity-0");
    fireEvent.error(container.querySelector("img"));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".bg-gradient-to-br")).not.toBeNull();
    rerender(<WorkspaceCover url="/api/media/cover" fallback={<div>课程书封备用内容</div>} loading="eager" />);
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/media/cover");
    expect(screen.getByText("课程书封备用内容")).toBeInTheDocument();
    fireEvent.load(container.querySelector("img"));
    expect(screen.queryByText("课程书封备用内容")).not.toBeInTheDocument();
    rerender(<WorkspaceCover url="/api/media/next-cover" fallback={<div>课程书封备用内容</div>} loading="eager" />);
    expect(screen.getByText("课程书封备用内容")).toBeInTheDocument();
  });

  it("keeps special collections accessible and never treats them as selectable regular courses", () => {
    const library = libraryFixture();
    library.series.push({ id: "inbox", kind: "bilibili_inbox", title: "Inbox", videos: [library.series[0].videos[0]] });
    library.series.push({ id: "playground", kind: "playground", title: "Playground", videos: [library.series[1].videos[0]] });
    const onSelectSeries = vi.fn();
    const { rerender } = render(<WorkspaceLibraryHomePane library={library} onSelectSeries={onSelectSeries} onRequestBulkDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "打开B站导入" }));
    fireEvent.click(screen.getByRole("button", { name: "打开单个视频" }));
    expect(onSelectSeries.mock.calls).toEqual([["inbox"], ["playground"]]);
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    expect(screen.queryByRole("button", { name: "打开B站导入" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开单个视频" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^选择 / })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "完成批量管理" }));
    rerender(<WorkspaceLibraryHomePane library={library} onSelectSeries={onSelectSeries} showPlayground={false} />);
    expect(screen.queryByRole("button", { name: "打开单个视频" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开B站导入" })).toBeInTheDocument();
  });

  it("keeps link and file import semantics for a populated bookshelf", () => {
    const onStart = vi.fn();
    const onUploadFiles = vi.fn();
    const onUpload = vi.fn();
    const { container } = render(<WorkspaceLibraryHomePane library={libraryFixture()} linkStart={{ onStart, onUpload, onUploadFiles }} />);
    fireEvent.click(screen.getByRole("button", { name: "上传本地视频或音频" }));
    expect(onUpload).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByRole("textbox", { name: "视频链接" }), { target: { value: " https://example.test/lesson " } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    expect(onStart).toHaveBeenCalledWith("https://example.test/lesson");
    expect(screen.getByRole("textbox", { name: "视频链接" })).toHaveValue("");
    const files = [new File(["video"], "lesson.mp4", { type: "video/mp4" })];
    fireEvent.drop(container.querySelector(".bookshelf"), { dataTransfer: { files, types: ["Files"] } });
    expect(onUploadFiles).toHaveBeenCalledWith(files);
  });

  it("preserves job verification warnings and expands every active task without invented percentages", () => {
    runtime.activeJobs = { syncing: true, notice: "部分任务暂不可核验，请稍后刷新。", jobs: Array.from({ length: 5 }, (_, index) => ({
      job_id: `job-${index}`, resource: { id: index === 0 ? "beta-1" : `other-${index}` },
      status: index === 1 ? "queued" : index === 2 ? "cancelling" : "running", verificationPending: index === 0,
    })) };
    const { container } = render(<WorkspaceLibraryHomePane library={libraryFixture()} />);
    expect(screen.getByText("待核验")).toBeInTheDocument();
    expect(screen.getByText("正在取消")).toBeInTheDocument();
    expect(screen.getByText("排队中")).toBeInTheDocument();
    expect(screen.getByText("正在同步全部分页…")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("暂不可核验");
    fireEvent.click(screen.getByRole("button", { name: "显示其余 1 项任务" }));
    expect(screen.getByText("视频 other-4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起任务" })).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector(".workspace-progress-indeterminate")).toBeNull();
  });

  it("keeps empty-state link submission and does not fabricate a course", () => {
    const onStart = vi.fn();
    render(<WorkspaceLibraryHomePane library={{ series: [] }} linkStart={{ onStart, hint: "仅导入你选择的内容" }} />);
    expect(screen.queryByRole("button", { name: /^打开 / })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "开始" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "视频链接" }), { target: { value: "  https://example.test/course  " } });
    fireEvent.click(screen.getByRole("button", { name: "开始" }));
    expect(onStart).toHaveBeenCalledWith("https://example.test/course");
    expect(screen.getByText("仅导入你选择的内容")).toBeInTheDocument();
  });

  it("promotes resume learning into a cover hero card and demotes import button to secondary", () => {
    const onResumeLearning = vi.fn();
    const resume = {
      series_id: "series-beta",
      video_id: "beta-1",
      series_title: "Beta 控制课程",
      video_title: "闭环基础",
      last_tool: "preview",
      position_seconds: 65,
    };
    const { container, rerender } = render(
      <WorkspaceLibraryHomePane library={libraryFixture()} onAddSeries={vi.fn()} learningResume={resume} onResumeLearning={onResumeLearning} />
    );
    const resumeSection = screen.getByRole("region", { name: "继续学习" });
    expect(resumeSection).toHaveClass("has-cover");
    expect(resumeSection.querySelector(".bookshelf-resume-thumb img")).toHaveAttribute("src", "/beta.webp");
    expect(resumeSection).toHaveTextContent("上次学习 · Beta 控制课程");
    expect(resumeSection).toHaveTextContent("上次看到 01:05 · 已生成 1 / 2 节");
    expect(screen.getByRole("button", { name: /添加系列：/ })).toHaveClass("is-secondary");
    expect(container.querySelectorAll(".collection-book")).toHaveLength(2);
    expect(container.querySelectorAll("[role='progressbar'], .workspace-progress-indeterminate, [style*='width']")).toHaveLength(0);
    fireEvent.click(within(resumeSection).getByRole("button", { name: "继续学习" }));
    expect(onResumeLearning).toHaveBeenCalledExactlyOnceWith(resume);

    rerender(<WorkspaceLibraryHomePane library={libraryFixture()} onAddSeries={vi.fn()} learningResume={null} />);
    expect(screen.getByRole("button", { name: /添加系列：/ })).not.toHaveClass("is-secondary");
  });
});

describe("library sidebar and tool index", () => {
  it("retains sidebar video selection, filters and request-only bulk delete", () => {
    const activeSeries = libraryFixture().series[0];
    const onSelectVideo = vi.fn();
    const onRequestBulkDelete = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedContextType="video" onSelectVideo={onSelectVideo} onRequestBulkDelete={onRequestBulkDelete} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 闭环基础" }));
    expect(onSelectVideo).toHaveBeenCalledWith("series-beta", "beta-1");
    fireEvent.change(screen.getByRole("textbox", { name: "搜索视频" }), { target: { value: "参数" } });
    expect(screen.queryByRole("button", { name: "打开 闭环基础" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开 参数的边界" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    fireEvent.click(within(screen.getByRole("group", { name: "视频状态筛选" })).getByRole("button", { name: /未处理/ }));
    expect(screen.queryByRole("button", { name: "打开 闭环基础" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "选择 参数的边界" }));
    expect(onRequestBulkDelete).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "批量选择视频" })).getByRole("button", { name: "删除" }));
    expect(onRequestBulkDelete).toHaveBeenCalledWith(["beta-2"]);
  });

  it("keeps the index rebuild action separate from navigation and preserves busy deletion protection", async () => {
    const activeSeries = libraryFixture().series[0];
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedContextType="video" onSelectVideo={onSelectVideo}
      seriesHasActiveWork indexSnapshot={{ seriesId: activeSeries.id, videoStates: { "beta-1": "stale" } }} />);
    const rebuild = screen.getByRole("button", { name: "重建检索索引" });
    expect(rebuild.parentElement.closest("button")).toBeNull();
    fireEvent.click(rebuild);
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledWith("/api/workspace/index/refresh", { method: "POST" }));
    expect(onSelectVideo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "选择 闭环基础" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "选择 参数的边界" })).toBeDisabled();
  });

  it("retains tool descriptions, accessible status links and inert blocked tools in a single index", () => {
    const onSelect = vi.fn();
    const Icon = () => null;
    render(<WorkspaceToolGrid title="视频工具" contextTitle="闭环基础" focusTarget onSelect={onSelect} items={[
      { id: "summary", meta: { label: "AI 概括", description: "查看课程概括与出处", icon: Icon }, status: { tone: "ready", label: "已生成" } },
      { id: "mindmap", meta: { label: "思维导图", description: "生成概括后可用", icon: Icon }, disabled: true, status: { tone: "blocked", label: "等待概括" } },
    ]} />);
    const summary = screen.getByRole("button", { name: "AI 概括" });
    const detailIds = summary.getAttribute("aria-describedby").split(" ");
    expect(detailIds.map((id) => document.getElementById(id).textContent)).toEqual(["查看课程概括与出处", "已生成"]);
    expect(screen.getByRole("heading", { name: "视频工具" })).toHaveAttribute("tabindex", "-1");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("summary");
    expect(screen.getByRole("button", { name: "思维导图" })).toBeDisabled();
  });
});
