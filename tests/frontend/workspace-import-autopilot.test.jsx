import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceImportModal } from "@src/local-features/workspace/ui/WorkspaceImportModal";

const runtime = vi.hoisted(() => ({ api: { fetchJson: vi.fn() } }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

const linkedVideo = {
  id: "sampling",
  title: "采样与重建",
  series_id: "series",
  is_linked: true,
  status: "linked",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function properties(overrides = {}) {
  return {
    mode: "series-video",
    targetSeriesId: "series",
    targetSeriesTitle: "信号处理",
    onClose: vi.fn(),
    onResolveVideo: vi.fn().mockResolvedValue(linkedVideo),
    onResolveSeries: vi.fn(),
    onDownloadImportedVideo: vi.fn().mockResolvedValue({ status: "completed" }),
    onGenerateImportedSummary: vi.fn().mockResolvedValue({ status: "submitted" }),
    onOpenImportedContent: vi.fn(),
    onSelectLocalMedia: vi.fn().mockResolvedValue({
      sourcePaths: ["D:\\courses\\sampling.mp4"],
      hardlinkAvailable: true,
    }),
    onImportLocalSeries: vi.fn(),
    onImportSeriesVideos: vi.fn().mockResolvedValue({
      id: "sampling",
      title: "采样与重建",
      series_id: "series",
    }),
    onImportLocalPlaygroundVideos: vi.fn(),
    ...overrides,
  };
}

function ClosingHost({ props }) {
  const [open, setOpen] = useState(true);
  return open
    ? <WorkspaceImportModal {...props} onClose={() => { props.onClose(); setOpen(false); }} />
    : <p>导入窗口已关闭</p>;
}

function useExternalVideo(url = "https://www.bilibili.com/video/BVexample") {
  fireEvent.click(screen.getByRole("button", { name: /外部来源/ }));
  fireEvent.change(screen.getByPlaceholderText(/https:\/\/www\.bilibili\.com/), { target: { value: url } });
}

async function submitLinkedVideo(props) {
  render(<WorkspaceImportModal {...props} />);
  useExternalVideo();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "解析" }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  runtime.api.fetchJson.mockReset();
  runtime.api.fetchJson.mockResolvedValue(undefined);
});

describe("single-video import follow-up", () => {
  it("starts the exact linked-video download automatically and keeps displayed progress monotonic", async () => {
    const download = deferred();
    let receiveProgress;
    const onDownloadImportedVideo = vi.fn(({ onProgress }) => {
      receiveProgress = onProgress;
      return download.promise;
    });
    const props = properties({ onDownloadImportedVideo });
    await submitLinkedVideo(props);

    await waitFor(() => expect(onDownloadImportedVideo).toHaveBeenCalledOnce());
    expect(onDownloadImportedVideo).toHaveBeenCalledWith(expect.objectContaining({
      seriesId: "series",
      videoId: "sampling",
      signal: expect.any(AbortSignal),
    }));
    expect(props.onResolveVideo).toHaveBeenCalledExactlyOnceWith(
      "bilibili",
      "https://www.bilibili.com/video/BVexample",
      "series",
    );
    expect(screen.queryByRole("button", { name: /^解析$/ })).not.toBeInTheDocument();

    act(() => receiveProgress({ progress: 18, detail: "正在读取视频流" }));
    const progressbar = screen.getByRole("progressbar", { name: "视频下载进度" });
    expect(progressbar).toHaveAttribute("aria-valuenow", "18");
    expect(screen.getByText("18%")).toBeInTheDocument();

    act(() => receiveProgress({ progress: 42.6, detail: "正在下载 720p 视频" }));
    expect(screen.getByRole("progressbar", { name: "视频下载进度" })).toHaveAttribute("aria-valuenow", "43");

    act(() => receiveProgress({ progress: 21, detail: "迟到的旧进度" }));
    expect(screen.getByRole("progressbar", { name: "视频下载进度" })).toHaveAttribute("aria-valuenow", "43");

    await act(async () => download.resolve({ status: "completed" }));
    expect(await screen.findByRole("radiogroup", { name: "生成模式" })).toBeInTheDocument();
    expect(screen.getByText(/已准备好生成课程讲义/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试下载" })).not.toBeInTheDocument();
  });

  it("submits the selected style against the imported target exactly once", async () => {
    const generation = deferred();
    const onGenerateImportedSummary = vi.fn().mockReturnValue(generation.promise);
    const props = properties({ onGenerateImportedSummary });
    await submitLinkedVideo(props);

    await screen.findByRole("radiogroup", { name: "生成模式" });
    expect(screen.getByRole("radio", { name: /^课程讲义/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: /^快速回顾/ }));
    expect(screen.getByRole("radio", { name: /^快速回顾/ })).toHaveAttribute("aria-checked", "true");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "开始生成概括" }));
      await Promise.resolve();
    });

    await waitFor(() => expect(onGenerateImportedSummary).toHaveBeenCalledExactlyOnceWith({
      seriesId: "series",
      videoId: "sampling",
      template: "minimal",
    }));
    const submitting = screen.getByRole("button", { name: "正在提交" });
    expect(submitting).toBeDisabled();
    fireEvent.click(submitting);
    expect(onGenerateImportedSummary).toHaveBeenCalledOnce();

    await act(async () => generation.resolve({ status: "submitted" }));
    expect(await screen.findByText(/AI 概括任务已提交/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开刚导入的视频" }));
    expect(props.onOpenImportedContent).toHaveBeenCalledExactlyOnceWith({
      seriesId: "series",
      videoId: "sampling",
      title: "采样与重建",
      toolId: "ai-summary",
    });
  });

  it("generates a full lecture after import without requiring a mode selection", async () => {
    const props = properties();
    await submitLinkedVideo(props);
    await screen.findByRole("radiogroup", { name: "生成模式" });
    expect(screen.getByRole("radio", { name: /^课程讲义/ })).toHaveAttribute("aria-checked", "true");
    expect(props.onGenerateImportedSummary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开始生成概括" }));
    await waitFor(() => expect(props.onGenerateImportedSummary).toHaveBeenCalledExactlyOnceWith({
      seriesId: "series", videoId: "sampling", template: "detailed",
    }));
  });

  it("shows a download failure without losing the imported course and retries the same target", async () => {
    const onDownloadImportedVideo = vi.fn()
      .mockRejectedValueOnce(new Error("下载源暂时不可用"))
      .mockResolvedValueOnce({ status: "completed" });
    await submitLinkedVideo(properties({ onDownloadImportedVideo }));

    expect(await screen.findByRole("alert")).toHaveTextContent("下载源暂时不可用");
    expect(screen.getByText(/视频下载没有完成/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试下载" }));
      await Promise.resolve();
    });

    await waitFor(() => expect(onDownloadImportedVideo).toHaveBeenCalledTimes(2));
    expect(onDownloadImportedVideo.mock.calls[1][0]).toEqual(expect.objectContaining({
      seriesId: "series",
      videoId: "sampling",
    }));
    expect(await screen.findByRole("radiogroup", { name: "生成模式" })).toBeInTheDocument();
  });

  it("turns an explicit stop into a recoverable state instead of a false completion", async () => {
    let signal;
    const onDownloadImportedVideo = vi.fn(({ signal: nextSignal }) => {
      signal = nextSignal;
      return new Promise((_resolve, reject) => {
        nextSignal.addEventListener("abort", () => {
          reject(new DOMException("下载已取消", "AbortError"));
        }, { once: true });
      });
    });
    await submitLinkedVideo(properties({ onDownloadImportedVideo }));

    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "停止下载" }));
      await Promise.resolve();
    });
    expect(signal.aborted).toBe(true);
    expect(await screen.findByText(/下载已停止/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试下载" })).toBeEnabled();
    expect(screen.queryByRole("radiogroup", { name: "生成模式" })).not.toBeInTheDocument();
  });

  it("skips download for a local single-video import and opens the style choice immediately", async () => {
    const props = properties();
    render(<WorkspaceImportModal {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /未选择文件/ }));
    await screen.findByRole("button", { name: /sampling\.mp4/ });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "导入" }));
      await Promise.resolve();
    });

    expect(await screen.findByRole("radiogroup", { name: "生成模式" })).toBeInTheDocument();
    expect(props.onDownloadImportedVideo).not.toHaveBeenCalled();
    expect(props.onImportSeriesVideos).toHaveBeenCalledExactlyOnceWith(
      "series",
      ["D:\\courses\\sampling.mp4"],
    );
  });

  it("does not auto-download every item in a multi-video import", async () => {
    const previewItems = [
      { id: "one", title: "第一课" },
      { id: "two", title: "第二课" },
    ];
    runtime.api.fetchJson.mockResolvedValue({ token: "preview-token", items: previewItems });
    const onResolveSeries = vi.fn().mockResolvedValue({
      id: "series",
      title: "信号处理系列",
      videos: [
        { ...linkedVideo, id: "one", title: "第一课" },
        { ...linkedVideo, id: "two", title: "第二课" },
      ],
    });
    const props = properties({ mode: "series", onResolveSeries });
    render(<WorkspaceImportModal {...props} />);
    useExternalVideo();
    fireEvent.click(screen.getByRole("button", { name: "解析" }));

    const selection = await screen.findByRole("dialog", { name: "确认导入" });
    fireEvent.click(within(selection).getByRole("button", { name: "导入所选视频" }));
    expect(await screen.findByText("共 2 个视频 · 已导入")).toBeInTheDocument();
    expect(props.onDownloadImportedVideo).not.toHaveBeenCalled();
    expect(screen.queryByRole("radiogroup", { name: "生成模式" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "继续添加" })).toBeInTheDocument();
  });

  it("lets a late download finish without reviving a closed modal", async () => {
    const download = deferred();
    const props = properties({
      onDownloadImportedVideo: vi.fn().mockReturnValue(download.promise),
    });
    render(<ClosingHost props={props} />);
    useExternalVideo();
    fireEvent.click(screen.getByRole("button", { name: "解析" }));
    await waitFor(() => expect(props.onDownloadImportedVideo).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: "关闭窗口，后台继续" }));
    expect(screen.getByText("导入窗口已关闭")).toBeInTheDocument();
    await act(async () => download.resolve({ status: "completed" }));
    expect(screen.queryByRole("radiogroup", { name: "生成模式" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
