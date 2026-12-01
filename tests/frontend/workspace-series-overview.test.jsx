import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { loadSeriesOverview } from "@workspace/workspace/model/seriesOverviewLoader";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { WorkspaceSeriesOverviewView } from "@workspace/workspace/ui/views/WorkspaceSeriesOverviewView";

vi.mock("@workspace/workspace/ui/views/WorkspaceOverviewContent", () => ({ WorkspaceOverviewContent: ({ summary }) => <p>详细内容：{summary.title}</p> }));

describe("progressive series overview", () => {
  it("limits concurrent reads, publishes each result early and isolates a failure", async () => {
    const pending = [];
    const loadSummary = vi.fn(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
    const onResult = vi.fn();
    const completion = loadSeriesOverview({ seriesId: "series", videoIds: ["one", "two", "three", "four"], loadSummary, onResult, concurrency: 2 });
    expect(loadSummary).toHaveBeenCalledTimes(2);
    pending[0].resolve({ title: "one" });
    await act(async () => {});
    expect(onResult).toHaveBeenCalledWith({ videoId: "one", summary: { title: "one" }, error: null });
    expect(loadSummary).toHaveBeenCalledTimes(3);
    pending[1].reject(new Error("网络中断"));
    await act(async () => {});
    expect(loadSummary).toHaveBeenCalledTimes(4);
    pending[2].resolve({ title: "three" });
    pending[3].resolve({ title: "four" });
    await completion;
    expect(onResult).toHaveBeenCalledTimes(4);
    expect(onResult).toHaveBeenCalledWith({ videoId: "two", summary: null, error: "网络中断" });
  });

  it("does not publish stale results or start more reads after cancellation", async () => {
    let cancelled = false;
    let resolve;
    const loadSummary = vi.fn(() => new Promise((complete) => { resolve = complete; }));
    const onResult = vi.fn();
    const completion = loadSeriesOverview({ seriesId: "series", videoIds: ["one", "two"], loadSummary, onResult, concurrency: 1, isCancelled: () => cancelled });
    cancelled = true;
    resolve({ title: "stale" });
    await completion;
    expect(loadSummary).toHaveBeenCalledTimes(1);
    expect(onResult).not.toHaveBeenCalled();
  });

  it("merges completed items and rejects results for another series", () => {
    let state = { selectedSeriesId: "series", seriesOverviewSummariesByVideoId: {} };
    state = workspaceReducer(state, { type: "series_overview_loading_started", seriesId: "series", videoIds: ["one", "two"] });
    state = workspaceReducer(state, { type: "series_overview_item_loaded", seriesId: "series", videoId: "one", summary: { title: "one" }, error: null });
    state = workspaceReducer(state, { type: "series_overview_item_loaded", seriesId: "series", videoId: "two", summary: null, error: "失败" });
    expect(state.seriesOverviewSummariesByVideoId.one.title).toBe("one");
    expect(state.seriesOverviewStatusByVideoId.two.status).toBe("failed");
    expect(workspaceReducer(state, { type: "series_overview_item_loaded", seriesId: "old", videoId: "one", summary: null })).toBe(state);
  });

  it("shows ready summaries during loading, mounts details on demand and retries one failure", () => {
    const onRetry = vi.fn();
    render(<WorkspaceSeriesOverviewView activeSeries={{ id: "series", videos: [{ id: "one", title: "第一集" }, { id: "two", title: "第二集" }] }} ui={{}} loading summariesByVideoId={{ one: { title: "第一集", core_problem: "核心问题" } }} statusByVideoId={{ one: { status: "ready" }, two: { status: "failed", error: "网络中断" } }} onRetry={onRetry} />);
    expect(screen.getByText("核心问题")).toBeInTheDocument();
    expect(screen.queryByText("详细内容：第一集")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "展开概括" }));
    expect(screen.getByText("详细内容：第一集")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试此视频" }));
    expect(onRetry).toHaveBeenCalledWith("two");
  });

  it("retains source lesson names after placeholder summaries finish loading", () => {
    const activeSeries = { id: "series", videos: [{ id: "one", title: "第一节：认识 ROS2" }, { id: "two", title: "第二节：节点通信" }] };
    const { rerender } = render(<WorkspaceSeriesOverviewView activeSeries={activeSeries} ui={{}} loading summariesByVideoId={{}} />);
    expect(screen.getByRole("heading", { name: "第一节：认识 ROS2" })).toBeInTheDocument();
    rerender(<WorkspaceSeriesOverviewView activeSeries={activeSeries} ui={{}} loading={false} summariesByVideoId={{
      one: { title: "source", one_sentence_summary: "认识操作系统" },
      two: { title: "  ", one_sentence_summary: "认识节点通信" },
    }} />);
    expect(screen.getByRole("heading", { name: "第一节：认识 ROS2" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "第二节：节点通信" })).toBeInTheDocument();
    expect(screen.queryByText("source", { exact: true })).not.toBeInTheDocument();
  });

  it("shows meaningful generated themes without replacing source identities or seek targets", () => {
    const onOpenVideoSummary = vi.fn();
    render(<WorkspaceSeriesOverviewView activeSeries={{ id: "series", videos: [{ id: "one", title: "第十四节：DDS" }] }}
      ui={{}} summariesByVideoId={{ one: { title: "发布订阅的发现机制", one_sentence_summary: "发现并连接节点" } }}
      onOpenVideoSummary={onOpenVideoSummary} />);
    expect(screen.getByRole("heading", { name: "第十四节：DDS" })).toBeInTheDocument();
    expect(screen.getByText("发布订阅的发现机制")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "发布订阅的发现机制" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "进入视频概括" }));
    expect(onOpenVideoSummary).toHaveBeenCalledExactlyOnceWith("one");
  });
});
