import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLibraryHomePane } from "@workspace/workspace/ui/WorkspaceLibraryHomePane";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: {} }) }));
vi.mock("@workspace/workspace/model/useActiveVideoJobs", () => ({ useActiveVideoJobs: () => ({ jobs: [], syncing: false, notice: "" }) }));

function libraryFixture() {
  return { series: [
    { id: "control-course", title: "控制工程课程", videos: Array.from({ length: 15 }, (_, index) => ({
      id: `control-${index + 1}`,
      title: index === 14 ? "稳定性检验" : `控制基础 ${index + 1}`,
      processed: true,
      updatedAt: "2026-11-21",
    })) },
    { id: "inbox", kind: "bilibili_inbox", title: "Inbox", videos: [
      { id: "ros-video", title: "ROS2 节点通信", processed: false, status: "linked" },
    ] },
    { id: "playground", kind: "playground", title: "Playground", videos: [
      { id: "python-video", title: "Python 文件解析", processed: true },
    ] },
  ] };
}

beforeEach(() => vi.clearAllMocks());

describe("library title search across every source", () => {
  it.each([
    ["稳定性", "稳定性检验", "控制工程课程", "control-course", "control-15"],
    ["ros2", "ROS2 节点通信", "B站导入", "inbox", "ros-video"],
    ["  PYTHON  ", "Python 文件解析", "单个视频", "playground", "python-video"],
  ])("opens the exact video matching %s and identifies its collection", (query, videoTitle, collectionTitle, seriesId, videoId) => {
    const onSelectSeries = vi.fn();
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} onSelectVideo={onSelectVideo} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: query } });
    const results = screen.getByRole("list", { name: "标题搜索结果" });
    const video = within(results).getByRole("button", { name: `打开视频 ${videoTitle} · ${collectionTitle}` });
    expect(video).toHaveTextContent(collectionTitle);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
    fireEvent.click(video);
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith(seriesId, videoId);
    expect(onSelectSeries).not.toHaveBeenCalled();
  });

  it.each([
    ["控制工程课程", "控制工程课程", "control-course"],
    ["B站导入", "B站导入", "inbox"],
    ["Inbox", "B站导入", "inbox"],
    ["单个视频", "单个视频", "playground"],
    ["Playground", "单个视频", "playground"],
  ])("finds a collection by its original or visible title %s", (query, collectionTitle, seriesId) => {
    const onSelectSeries = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={onSelectSeries} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: query } });
    const results = screen.getByRole("list", { name: "标题搜索结果" });
    fireEvent.click(within(results).getByRole("button", { name: `打开 ${collectionTitle}` }));
    expect(onSelectSeries).toHaveBeenCalledExactlyOnceWith(seriesId);
    expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开B站导入" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开单个视频" })).not.toBeInTheDocument();
  });

  it("uses the same result set for an empty state and restores the original shelf when cleared", () => {
    const { container } = render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={vi.fn()} />);
    const originalBooks = container.querySelectorAll(".collection-book").length;
    const search = screen.getByRole("searchbox", { name: "搜索系列或视频" });
    fireEvent.change(search, { target: { value: "不存在的课程片段" } });
    expect(screen.getByRole("status")).toHaveTextContent("没有找到「不存在的课程片段」相关的系列或视频。");
    expect(screen.queryByRole("list", { name: "标题搜索结果" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开B站导入" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "打开单个视频" })).not.toBeInTheDocument();
    expect(container.querySelectorAll(".collection-book")).toHaveLength(0);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(container.querySelectorAll(".collection-book")).toHaveLength(originalBooks);
    expect(screen.getByRole("article", { name: "控制工程课程" })).toBeVisible();
    expect(screen.getByRole("button", { name: "打开B站导入" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开单个视频" })).toBeInTheDocument();
  });

  it("finds videos beyond the course card's chapter shortcuts", () => {
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectVideo={onSelectVideo} onSelectSeries={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /稳定性检验/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: "稳定性检验" } });
    const video = screen.getByRole("button", { name: "打开视频 稳定性检验 · 控制工程课程" });
    expect(video).toHaveTextContent("15");
    fireEvent.click(video);
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("control-course", "control-15");
  });

  it("still searches an existing source when its normal shelf shortcut is hidden", () => {
    const onSelectVideo = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectVideo={onSelectVideo} showPlayground={false} />);
    expect(screen.queryByRole("button", { name: "打开单个视频" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: "Python" } });
    fireEvent.click(screen.getByRole("button", { name: "打开视频 Python 文件解析 · 单个视频" }));
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("playground", "python-video");
  });

  it("restores the shelf after the input is cleared and keeps whitespace from becoming a search", () => {
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={vi.fn()} />);
    const search = screen.getByRole("searchbox", { name: "搜索系列或视频" });
    fireEvent.change(search, { target: { value: "ros2" } });
    expect(screen.getByRole("list", { name: "标题搜索结果" })).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByRole("article", { name: "控制工程课程" })).toBeVisible();
    fireEvent.change(search, { target: { value: "   " } });
    expect(screen.queryByRole("list", { name: "标题搜索结果" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开B站导入" })).toBeInTheDocument();
  });

  it("keeps special collection matches out of request-only bulk deletion", () => {
    const onRequestBulkDelete = vi.fn();
    render(<WorkspaceLibraryHomePane library={libraryFixture()} onSelectSeries={vi.fn()} onRequestBulkDelete={onRequestBulkDelete} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索系列或视频" }), { target: { value: "B站导入" } });
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    expect(screen.getByRole("list", { name: "标题搜索结果" })).toHaveTextContent("B站导入");
    expect(screen.queryByRole("button", { name: /^选择 / })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "批量选择系列" })).not.toBeInTheDocument();
    expect(onRequestBulkDelete).not.toHaveBeenCalled();
  });
});
