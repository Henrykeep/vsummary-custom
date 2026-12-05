import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceController } from "@workspace/workspace/model/useWorkspaceController";
import { WorkspaceVideoScopePane } from "@workspace/workspace/ui/WorkspaceVideoScopePane";

const runtime = vi.hoisted(() => ({
  host: { features: { mediaPreview: true }, storage: { getItem: () => null, setItem: () => {} } },
  api: { getVideoPreviewUrl: () => "/media/video.mp4" },
  useDataEffects: () => {},
  createContentActions: () => ({}),
}));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/WorkspaceReadingPane", () => ({
  WorkspaceReadingPane: ({ onFocusNode, onSeek, onOpenCitationReference, onOpenCitationSeek }) => <>
    <button onClick={() => onFocusNode({ id: "node", start_seconds: 42 })}>选中节点</button>
    <button onClick={() => onSeek({ seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段" })}>回听原文</button>
    <button onClick={() => onOpenCitationReference({ videoId: "video", seconds: 7.94, endSeconds: 11.8, matchedText: "原始引用" })}>查看引用原文</button>
    {onOpenCitationSeek ? <button onClick={() => onOpenCitationSeek({ seriesId: "series", videoId: "video", seconds: 7.94, endSeconds: 11.8, matchedText: "脚标引用" })}>脚标定位</button> : null}
  </>,
}));

beforeEach(() => { runtime.host.features.mediaPreview = true; });

describe("citation source panel propagation", () => {
  it("routes explicit transcript playback to the guarded player opener without changing source citations", async () => {
    const openSeek = vi.fn(), openCitation = vi.fn(), externalSeek = vi.fn();
    render(<WorkspaceVideoScopePane sourcePanelId="overview::actual" onOpenSeekReference={openSeek} onExternalSeek={externalSeek}
      page={{ shell: { state: {}, selectedVideo: { id: "video" } }, generation: {}, chat: { openCitationReference: openCitation }, actions: {} }} />);
    fireEvent.click(await screen.findByRole("button", { name: "回听原文" }));
    expect(openSeek).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段" });
    expect(openCitation).not.toHaveBeenCalled();
    expect(externalSeek).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看引用原文" }));
    expect(openCitation).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, matchedText: "原始引用", sourcePanelId: "overview::actual" });
    expect(openSeek).toHaveBeenCalledTimes(1);
  });

  it("retains embedded-host citation and external playback when no workspace player opener is supplied", async () => {
    const openCitation = vi.fn(), externalSeek = vi.fn();
    render(<WorkspaceVideoScopePane sourcePanelId="overview::embed" onExternalSeek={externalSeek}
      page={{ shell: { state: {}, selectedVideo: { id: "video" } }, generation: {}, chat: { openCitationReference: openCitation }, actions: {} }} />);
    fireEvent.click(await screen.findByRole("button", { name: "回听原文" }));
    expect(openCitation).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段", sourcePanelId: "overview::embed" });
    expect(externalSeek).toHaveBeenCalledExactlyOnceWith({ videoId: "video", seconds: 7.94, endSeconds: 11.8, chapterTitle: "原文片段" });
  });

  it("routes Markdown citation markers through the explicit seek callback", async () => {
    const openCitation = vi.fn(), openCitationSeek = vi.fn(), openSeek = vi.fn();
    render(<WorkspaceVideoScopePane sourcePanelId="overview::actual"
      onOpenCitationSeek={openCitationSeek} onOpenSeekReference={openSeek}
      page={{ shell: { state: {}, selectedVideo: { id: "video" } }, generation: {}, chat: { openCitationReference: openCitation }, actions: {} }} />);

    fireEvent.click(await screen.findByRole("button", { name: "脚标定位" }));

    expect(openCitationSeek).toHaveBeenCalledExactlyOnceWith({
      seriesId: "series",
      videoId: "video",
      seconds: 7.94,
      endSeconds: 11.8,
      matchedText: "脚标引用",
    });
    expect(openCitation).not.toHaveBeenCalled();
    expect(openSeek).not.toHaveBeenCalled();
  });

  it("passes the emitting pane identity through the video scope adapter", async () => {
    const focusNode = vi.fn();
    render(<WorkspaceVideoScopePane sourcePanelId="mindmap::actual" page={{ shell: { state: {} }, generation: {}, chat: {}, actions: { focusNode } }} />);
    fireEvent.click(await screen.findByRole("button", { name: "选中节点" }));
    expect(focusNode).toHaveBeenCalledExactlyOnceWith({ id: "node", start_seconds: 42 }, "mindmap::actual");
  });

  it.each([true, false])("keeps the source pane in controller citation requests when mediaPreview=%s", (mediaPreview) => {
    runtime.host.features.mediaPreview = mediaPreview;
    const { result } = renderHook(() => useWorkspaceController());
    act(() => result.current.onSelectVideo("series", "video"));
    act(() => result.current.onFocusNode({ id: "node", start_seconds: 42, end_seconds: 55, title: "原文" }, "mindmap::actual"));
    expect(result.current.citationFocus).toEqual(expect.objectContaining({ seconds: 42, endSeconds: 55, sourcePanelId: "mindmap::actual" }));
    if (mediaPreview) expect(result.current.playerSeekRequest.seconds).toBe(42);
    else expect(result.current.playerSeekRequest).toBeNull();
  });

  it("does not turn a series node into a timestamp in an unrelated selected video", () => {
    runtime.host.features.mediaPreview = false;
    const { result } = renderHook(() => useWorkspaceController());
    act(() => result.current.onSelectSeries("series"));
    act(() => result.current.onFocusNode({ id: "node", start_seconds: 42, end_seconds: 55 }, "series-mindmap::actual"));
    expect(result.current.citationFocus).toBeNull();
    expect(result.current.playerSeekRequest).toBeNull();
  });
});
