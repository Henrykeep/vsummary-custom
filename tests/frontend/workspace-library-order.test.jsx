import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toWorkspaceLibrary } from "@workspace/workspace/model/workspaceViewModel";
import { WorkspaceLibraryPanel } from "@workspace/workspace/ui/WorkspaceLibraryPanel";
import { WorkspaceSeriesOverviewView } from "@workspace/workspace/ui/views/WorkspaceSeriesOverviewView";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { fetchJson: vi.fn(), resourceUrl: (path) => path } }),
}));
vi.mock("@workspace/workspace/model/useActiveVideoJobs", () => ({
  useActiveVideoJobs: () => ({ jobs: [], syncing: false, notice: "" }),
}));
vi.mock("@workspace/workspace/ui/views/WorkspaceOverviewContent", () => ({
  WorkspaceOverviewContent: ({ summary }) => <p>{summary.one_sentence_summary}</p>,
}));

function libraryFixture(itemIndexes = [1, 10, 2]) {
  return {
    workspace: { id: "workspace", title: "学习空间" },
    series: [{
      id: "course",
      title: "分 P 课程",
      is_linked: true,
      videos: itemIndexes.map((itemIndex) => ({
        id: `lesson-${itemIndex}`,
        title: `课程内容 ${itemIndex}`,
        source_name: `source-${itemIndex}`,
        status: "ready",
        processed: true,
        is_linked: false,
        source_id: "same-source",
        provider: "bilibili",
        item_index: itemIndex,
      })),
    }],
  };
}

function normalizedVideos(payload) {
  return toWorkspaceLibrary(payload).series[0].videos;
}

describe("source-backed course order", () => {
  it("restores numeric source order for 21 downloaded parts without mutating the payload", () => {
    const sourceOrder = Array.from({ length: 21 }, (_, index) => index + 1);
    const storedOrder = [...sourceOrder].sort((left, right) => String(left).localeCompare(String(right)));
    const payload = libraryFixture(storedOrder);
    payload.series[0].videos.forEach(Object.freeze);
    Object.freeze(payload.series[0].videos);
    Object.freeze(payload.series[0]);
    Object.freeze(payload.series);
    Object.freeze(payload.workspace);
    Object.freeze(payload);

    const videos = normalizedVideos(payload);

    expect(videos.map((video) => video.itemIndex)).toEqual(sourceOrder);
    expect(videos.map((video) => video.id)).toEqual(sourceOrder.map((itemIndex) => `lesson-${itemIndex}`));
    expect(videos.every((video) => !video.isLinked)).toBe(true);
    expect(payload.series[0].videos.map((video) => video.item_index)).toEqual(storedOrder);
  });

  it("uses source metadata instead of misleading titles or contiguous numbering", () => {
    const payload = libraryFixture([10, 3, 2]);
    payload.series[0].videos[0].title = "第一节";
    payload.series[0].videos[1].title = "第二节";
    payload.series[0].videos[2].title = "第十节";

    expect(normalizedVideos(payload).map((video) => video.id)).toEqual(["lesson-2", "lesson-3", "lesson-10"]);
  });

  it.each([
    ["local course", (series) => { series.is_linked = false; }],
    ["missing course origin", (series) => { delete series.is_linked; }],
    ["mixed sources", (series) => { series.videos[1].source_id = "another-source"; }],
    ["mixed providers", (series) => { series.videos[1].provider = "youtube"; }],
    ["missing source", (series) => { delete series.videos[1].source_id; }],
    ["missing provider", (series) => { delete series.videos[1].provider; }],
    ["empty sources", (series) => { series.videos.forEach((video) => { video.source_id = ""; }); }],
    ["blank sources", (series) => { series.videos.forEach((video) => { video.source_id = "  "; }); }],
    ["blank providers", (series) => { series.videos.forEach((video) => { video.provider = "  "; }); }],
    ["duplicate indices", (series) => { series.videos[1].item_index = series.videos[0].item_index; }],
    ["missing index", (series) => { delete series.videos[1].item_index; }],
    ["string index", (series) => { series.videos[1].item_index = "10"; }],
    ["zero index", (series) => { series.videos[1].item_index = 0; }],
    ["negative index", (series) => { series.videos[1].item_index = -10; }],
    ["fractional index", (series) => { series.videos[1].item_index = 1.5; }],
    ["NaN index", (series) => { series.videos[1].item_index = Number.NaN; }],
    ["infinite index", (series) => { series.videos[1].item_index = Number.POSITIVE_INFINITY; }],
    ["unsafe index", (series) => { series.videos[1].item_index = Number.MAX_SAFE_INTEGER + 1; }],
  ])("preserves the original order for %s", (_, changeSeries) => {
    const payload = libraryFixture();
    changeSeries(payload.series[0]);

    expect(normalizedVideos(payload).map((video) => video.id)).toEqual(["lesson-1", "lesson-10", "lesson-2"]);
  });

  it("keeps different-source collections in their original order even with unique indices", () => {
    const payload = libraryFixture([10, 1, 2]);
    payload.series[0].videos.forEach((video) => { video.source_id = video.id; });

    expect(normalizedVideos(payload).map((video) => video.id)).toEqual(["lesson-10", "lesson-1", "lesson-2"]);
  });

  it.each([{ itemIndexes: [] }, { itemIndexes: [10] }])("keeps empty or single-item courses usable: $itemIndexes", ({ itemIndexes }) => {
    expect(normalizedVideos(libraryFixture(itemIndexes)).map((video) => video.itemIndex)).toEqual(itemIndexes);
  });
});

describe("course order across reading surfaces", () => {
  it("keeps sidebar order, filtered ordinals and navigation bound to the source part", () => {
    const activeSeries = toWorkspaceLibrary(libraryFixture()).series[0];
    const onSelectVideo = vi.fn();
    const { container } = render(<WorkspaceLibraryPanel activeSeries={activeSeries} selectedContextType="video" onSelectVideo={onSelectVideo} />);

    expect(screen.getAllByRole("button", { name: /^打开 课程内容/ }).map((button) => button.getAttribute("aria-label")))
      .toEqual(["打开 课程内容 1", "打开 课程内容 2", "打开 课程内容 10"]);
    expect([...container.querySelectorAll(".workspace-course-ordinal")].map((ordinal) => ordinal.textContent)).toEqual(["01", "02", "03"]);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索视频" }), { target: { value: "课程内容 2" } });
    expect(container.querySelector(".workspace-course-ordinal")).toHaveTextContent("02");
    fireEvent.click(screen.getByRole("button", { name: "打开 课程内容 2" }));
    expect(onSelectVideo).toHaveBeenCalledExactlyOnceWith("course", "lesson-2");
  });

  it("keeps series summaries and the scope picker in the same source order", () => {
    const activeSeries = toWorkspaceLibrary(libraryFixture()).series[0];
    const onOpenVideoSummary = vi.fn();
    const summariesByVideoId = Object.fromEntries(activeSeries.videos.map((video) => [video.id, {
      title: video.title,
      one_sentence_summary: `概括：${video.title}`,
    }]));
    render(<WorkspaceSeriesOverviewView activeSeries={activeSeries} ui={{}} summariesByVideoId={summariesByVideoId} onOpenVideoSummary={onOpenVideoSummary} />);

    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["课程内容 1", "课程内容 2", "课程内容 10"]);
    fireEvent.click(screen.getAllByRole("button", { name: "进入视频概括" })[1]);
    expect(onOpenVideoSummary).toHaveBeenCalledExactlyOnceWith("lesson-2");
    fireEvent.click(screen.getByRole("button", { name: "选择视频概括" }));
    expect(within(screen.getByRole("listbox")).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["全部视频 AI 概括", "课程内容 1", "课程内容 2", "课程内容 10"]);
  });
});
