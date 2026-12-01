import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }),
}));

afterEach(cleanup);

describe("Markdown image resources", () => {
  it("omits the two stored placeholder images without requesting fake resources", () => {
    render(<WorkspaceMarkdownMessage content={"DDS 正文。\n\n![ROS 2 架构示意](此处不插入图片标记)\n\n## QoS\n\n![命令行 QoS 演示](此处不插入图片标记)\n\n查询 `ros2 topic info`。"} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "QoS" })).toBeInTheDocument();
    expect(screen.getByText("DDS 正文。")).toBeInTheDocument();
    expect(screen.getByText("ros2 topic info")).toBeInTheDocument();
    expect(screen.queryByText(/此处不插入图片标记/)).not.toBeInTheDocument();
  });

  it("omits encoded and reference placeholders but preserves literal code examples", () => {
    render(<WorkspaceMarkdownMessage content={"![占位](%E6%AD%A4%E5%A4%84%E4%B8%8D%E6%8F%92%E5%85%A5%E5%9B%BE%E7%89%87%E6%A0%87%E8%AE%B0)\n\n![占位][frame]\n\n[frame]: 此处不插入图片标记\n\n`![语法示例](此处不插入图片标记)`"} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByText("![语法示例](此处不插入图片标记)")).toBeInTheDocument();
  });

  it.each([
    "URL（此处不插入图片标记）",
    "%25E6%25AD%25A4%25E5%25A4%2584%25E4%25B8%258D%25E6%258F%2592%25E5%2585%25A5%25E5%259B%25BE%25E7%2589%2587%25E6%25A0%2587%25E8%25AE%25B0",
    "<insert image here>",
  ])("omits wrapped or repeatedly encoded placeholder %s", (url) => {
    render(<WorkspaceMarkdownMessage content={`前文。\n\n![占位图](${url})\n\n后文。`} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByText("后文。")).toBeInTheDocument();
  });

  it("keeps valid images and offers a read-only retry after a resource error", () => {
    const { rerender } = render(<WorkspaceMarkdownMessage content="![课程架构图](https://example.com/architecture.jpg)" />);
    const image = screen.getByRole("img", { name: "课程架构图" });
    expect(image).toHaveAttribute("src", "https://example.com/architecture.jpg");
    fireEvent.error(image);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("插图暂时无法加载：课程架构图")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试加载图片" }));
    fireEvent.error(screen.getByRole("img"));
    rerender(<WorkspaceMarkdownMessage content="![新的架构图](https://example.com/new.jpg)" />);
    expect(screen.getByRole("img", { name: "新的架构图" })).toHaveAttribute("src", "https://example.com/new.jpg");
  });

  it("keeps the first valid reference definition when a later duplicate is a placeholder", () => {
    render(<WorkspaceMarkdownMessage content={"正文[1]。\n\n![架构图][frame]\n\n[frame]: https://example.com/valid.jpg\n[FRAME]: 此处不插入图片标记"} />);
    expect(screen.getByRole("img", { name: "架构图" })).toHaveAttribute("src", "https://example.com/valid.jpg");
    expect(screen.getByText("正文[1]。")).toBeInTheDocument();
  });

  it("omits the first placeholder reference even when a later duplicate points to a valid image", () => {
    render(<WorkspaceMarkdownMessage content={"正文[1]。\n\n![架构图][frame]\n\n[frame]: 此处不插入图片标记\n[FRAME]: https://example.com/valid.jpg"} />);
    expect(screen.queryAllByRole("img")).toHaveLength(0);
    expect(screen.getByText("正文[1]。")).toBeInTheDocument();
  });

  it("still resolves real timestamp markers and seeks only through the explicit source action", () => {
    const onSeek = vi.fn();
    render(<WorkspaceMarkdownMessage content="[[IMG:04:50]]" noteImageContext={{ seriesId: "series-a", videoId: "video-a", durationSeconds: 900 }} onSeek={onSeek} />);
    expect(screen.getByRole("img")).toHaveAttribute("src", "/api/videos/series-a/video-a/frames/290.jpg");
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（04:50）" }));
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    fireEvent.click(screen.getByRole("button", { name: "回看对应片段" }));
    expect(onSeek).toHaveBeenCalledWith({ seconds: 290 });
  });

  it("lets an unavailable frame retry or open the matching source without broken image icons", () => {
    const onOpenTranscriptAtTime = vi.fn();
    render(<WorkspaceMarkdownMessage content="[[IMG:04:50]]" noteImageContext={{ seriesId: "series-a", videoId: "video-a", durationSeconds: 900 }} onOpenTranscriptAtTime={onOpenTranscriptAtTime} />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("04:50 的课程画面暂时无法加载")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回看对应片段" }));
    expect(onOpenTranscriptAtTime).toHaveBeenCalledWith({ seconds: 290 });
    fireEvent.click(screen.getByRole("button", { name: "重试加载图片" }));
    expect(screen.getByRole("img")).toHaveAttribute("src", "/api/videos/series-a/video-a/frames/290.jpg");
  });
});
