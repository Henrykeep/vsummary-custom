import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";
import { WorkspacePreviewView } from "@workspace/workspace/ui/views/WorkspacePreviewView";
import { getPanelType, getStudioPanelIds } from "@workspace/workspace/ui/workspaceLayout";

const fixture = vi.hoisted(() => ({
  api: { resourceUrl: (path) => path, fetchJson: vi.fn() },
  host: { features: { mediaPreview: true }, storage: null },
  owner: null,
  learningByVideo: null,
  learningEnabled: true,
  learningHook: vi.fn(),
  setReaderOwner: vi.fn(),
  generate: vi.fn(),
}));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: fixture.api, host: fixture.host, setReaderOwner: fixture.setReaderOwner }),
}));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: options => fixture.learningHook(options) }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => <div>课节列表测试替身</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({ WorkspaceVideoScopePane: ({ panelToolId }) => <p>阅读内容：{panelToolId}</p> }));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));
vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({ WorkspaceStudioPanels: ({ layout, panelTools, renderPanel }) =>
  <div>{getStudioPanelIds(layout).map(panelId => <div key={panelId} data-workspace-pane-id={panelId}>
    {renderPanel(panelId, panelTools[panelId] ?? getPanelType(panelId))}</div>)}</div>,
}));

const VIDEOS = [{ id: "video-one", title: "第一课", processed: true, sourceType: "video" },
  { id: "video-two", title: "第二课", processed: true, sourceType: "video" }];
const SERIES = { id: "series-one", title: "反馈系统课程", videos: VIDEOS };
const LIBRARY = { workspace: { id: "workspace-one" }, series: [SERIES] };

function memoryStorage() {
  const values = new Map([["video-include.workspace-presentation",
    JSON.stringify({ mode: "focus", tools: { video: "preview", series: "series-overview" } })]]);
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key), clear: () => values.clear() };
}

function learningState(video, owner = fixture.owner) {
  const progress = { series_id: SERIES.id, video_id: video.id, completed: false, reading: {}, last_tool: "preview", position_seconds: 0 };
  return { enabled: true, ready: true, loading: false, saving: false, pending: false, error: "", storageError: "", scope: owner,
    progress, save: vi.fn(), setCompleted: vi.fn(), retry: vi.fn(), resolveConflict: vi.fn(), markTool: vi.fn(), trackReading: vi.fn(),
    trackPlayback: vi.fn(seconds => { progress.position_seconds = seconds; }) };
}

function resetLearning(owner) {
  fixture.owner = owner;
  fixture.learningByVideo = new Map(VIDEOS.map(video => [video.id, learningState(video, owner)]));
}

function PageHarness({ videoId = VIDEOS[0].id, libraryState = LIBRARY }) {
  const [storage] = useState(memoryStorage);
  const selectedVideo = libraryState.series[0].videos.find(video => video.id === videoId);
  const previewUrl = `/media/${videoId}.mp4`;
  return <WorkspacePage page={{
    shell: { state: { preferenceStorage: storage }, ui: {}, library: libraryState, activeSeries: libraryState.series[0], selectedVideo,
      selectedContextType: "video", previewUrl, tools: { preview: { available: true, previewUrl } },
      summary: { core_problem: "理解反馈" }, notes: { notes: [] } },
    generation: {}, chat: { messages: [], sessions: [] },
    actions: { generateVideo: fixture.generate, generateAiSummary: fixture.generate, refreshLibrary: vi.fn(), selectVideo: vi.fn() },
  }} />;
}

function rateTrigger() {
  return screen.getByRole("button", { name: /^播放倍速：/ });
}

async function chooseRate(rate) {
  fireEvent.click(rateTrigger());
  fireEvent.click(await screen.findByRole("menuitemradio", { name: `${rate}×` }));
  expect(rateTrigger()).toHaveFocus();
  await waitFor(() => expect(screen.queryByRole("menu", { name: "选择播放倍速" })).not.toBeInTheDocument());
}

function expectRate(video, rate) {
  expect(video.playbackRate).toBe(rate);
  expect(rateTrigger()).toHaveAccessibleName(`播放倍速：${rate}×`);
}

function renderSubtitlePlayer(kind, source) {
  return kind === "course"
    ? <WorkspaceVideoPlayer videoSource={source} subtitleSource="/shared-subtitles.vtt" subtitlesEnabled />
    : <WorkspacePreviewView previewSource={source} previewSubtitleSource="/shared-subtitles.vtt" />;
}

function updateCue(track, text) {
  track.activeCues = text ? [{ text }] : [];
  act(() => track.dispatchEvent(new window.Event("cuechange")));
}

let readyStateSpy;
let storageSpies;
let forbiddenFetch;
let trackObjects;
let fullscreenTarget;
let originalTrackDescriptor;
let originalFullscreenDescriptor;

beforeEach(() => {
  vi.clearAllMocks();
  fixture.host.storage = memoryStorage();
  fixture.learningEnabled = true;
  resetLearning({ workspace_id: LIBRARY.workspace.id, actor_id: "student-one" });
  fixture.learningHook.mockImplementation(options => ({ enabled: fixture.learningEnabled,
    current: fixture.learningEnabled ? fixture.learningByVideo.get(options.videoId) ?? null : null,
    owner: fixture.owner, resume: null, resumeLoading: false, resumeError: "" }));
  fixture.api.fetchJson.mockImplementation(() => { throw new Error("Video integration must not access application APIs"); });
  forbiddenFetch = vi.fn(() => { throw new Error("Video integration must not make network requests"); });
  vi.stubGlobal("fetch", forbiddenFetch);
  storageSpies = ["getItem", "setItem", "removeItem", "clear"].map(method =>
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error("Unexpected persistent browser storage access"); }));
  storageSpies.push(vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Unexpected localStorage access"); }));
  storageSpies.push(vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("Unexpected sessionStorage access"); }));
  readyStateSpy = vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(300);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
  trackObjects = new WeakMap();
  originalTrackDescriptor = Object.getOwnPropertyDescriptor(HTMLTrackElement.prototype, "track");
  Object.defineProperty(HTMLTrackElement.prototype, "track", { configurable: true, get() {
    if (!trackObjects.has(this)) trackObjects.set(this, Object.assign(new window.EventTarget(), { mode: "disabled", activeCues: [] }));
    return trackObjects.get(this);
  } });
  fullscreenTarget = null;
  originalFullscreenDescriptor = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreenTarget });
});

afterEach(() => {
  try {
    cleanup();
    expect(forbiddenFetch).not.toHaveBeenCalled();
    expect(fixture.api.fetchJson).not.toHaveBeenCalled();
    expect(fixture.generate).not.toHaveBeenCalled();
    storageSpies.forEach(spy => expect(spy).not.toHaveBeenCalled());
    fixture.learningByVideo.forEach(learning => expect(learning.setCompleted).not.toHaveBeenCalled());
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalTrackDescriptor) Object.defineProperty(HTMLTrackElement.prototype, "track", originalTrackDescriptor);
    else Reflect.deleteProperty(HTMLTrackElement.prototype, "track");
    if (originalFullscreenDescriptor) Object.defineProperty(document, "fullscreenElement", originalFullscreenDescriptor);
    else Reflect.deleteProperty(document, "fullscreenElement");
  }
});

describe("Page video control state integration", () => {
  it("retains visible and native rate choices through tool unmount and player remount", async () => {
    const mounted = render(<PageHarness />);
    const previousVideo = mounted.container.querySelector("video");
    await chooseRate(2);
    expectRate(previousVideo, 2);
    previousVideo.playbackRate = 2.5;
    fireEvent.rateChange(previousVideo);
    const expectedRate = 2.5;
    expectRate(previousVideo, expectedRate);
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    expect(mounted.container.querySelector("video")).toBeNull();
    previousVideo.playbackRate = 3;
    fireEvent.rateChange(previousVideo);
    fireEvent.loadedMetadata(previousVideo);
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    const nextVideo = mounted.container.querySelector("video");
    expect(nextVideo).not.toBe(previousVideo);
    fireEvent.loadedMetadata(nextVideo);
    expectRate(nextVideo, expectedRate);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("retains the Page rate across lesson changes and rejects late events from the old video", async () => {
    readyStateSpy.mockReturnValue(0);
    const mounted = render(<PageHarness />);
    const previousVideo = mounted.container.querySelector("video");
    await chooseRate(2);
    mounted.rerender(<PageHarness videoId={VIDEOS[1].id} />);
    const nextVideo = mounted.container.querySelector("video");
    expect(nextVideo).not.toBe(previousVideo);
    expect(nextVideo.querySelector("source")).toHaveAttribute("src", "/media/video-two.mp4");
    previousVideo.playbackRate = 3;
    readyStateSpy.mockReturnValue(1);
    fireEvent.rateChange(previousVideo);
    fireEvent.loadedMetadata(previousVideo);
    fireEvent.loadedMetadata(nextVideo);
    expectRate(nextVideo, 2);
    expect(fixture.learningHook).toHaveBeenLastCalledWith(expect.objectContaining({ videoId: VIDEOS[1].id }));
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("resets actor-owned rate while the player is mounted and while it is hidden", async () => {
    const mounted = render(<PageHarness />);
    await chooseRate(2);
    resetLearning({ workspace_id: LIBRARY.workspace.id, actor_id: "student-two" });
    mounted.rerender(<PageHarness />);
    let currentVideo = mounted.container.querySelector("video");
    fireEvent.loadedMetadata(currentVideo);
    fireEvent.rateChange(currentVideo);
    expectRate(currentVideo, 1);
    expect(fixture.setReaderOwner).toHaveBeenLastCalledWith(fixture.owner);
    await chooseRate(2);
    const oldVideo = currentVideo;
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    resetLearning({ workspace_id: LIBRARY.workspace.id, actor_id: "student-three" });
    mounted.rerender(<PageHarness />);
    oldVideo.playbackRate = 3;
    fireEvent.rateChange(oldVideo);
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    currentVideo = mounted.container.querySelector("video");
    fireEvent.loadedMetadata(currentVideo);
    expectRate(currentVideo, 1);
  });

  it("does not let synchronous native ratechange events feed intermediate rates back into Page state", async () => {
    const mounted = render(<PageHarness />);
    const video = mounted.container.querySelector("video");
    let currentRate = video.playbackRate;
    let defaultRate = video.defaultPlaybackRate;
    let setterCalls = 0;
    Object.defineProperties(video, {
      defaultPlaybackRate: { configurable: true, get: () => defaultRate, set: nextRate => {
        defaultRate = nextRate;
        video.dispatchEvent(new window.Event("ratechange"));
      } },
      playbackRate: { configurable: true, get: () => currentRate, set: nextRate => {
        currentRate = nextRate;
        setterCalls += 1;
        video.dispatchEvent(new window.Event("ratechange"));
      } },
    });
    await chooseRate(2);
    expectRate(video, 2);
    expect(setterCalls).toBeLessThan(8);
    const callsBeforeNativeSync = setterCalls;
    fireEvent.rateChange(video);
    expectRate(video, 2);
    expect(setterCalls).toBe(callsBeforeNativeSync);
    resetLearning({ workspace_id: LIBRARY.workspace.id, actor_id: "student-two" });
    mounted.rerender(<PageHarness />);
    fireEvent.rateChange(video);
    expectRate(video, 1);
    expect(setterCalls).toBeLessThan(12);
  });

  it("records paused user steps once and resumes that position without completing or autoplaying", () => {
    const mounted = render(<PageHarness />);
    const video = mounted.container.querySelector("video");
    const learning = fixture.learningByVideo.get(VIDEOS[0].id);
    video.currentTime = 41;
    fireEvent.timeUpdate(video);
    expect(video.paused).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(51);
    expect(video.paused).toBe(true);
    expect(learning.trackPlayback).toHaveBeenCalledExactlyOnceWith(51);
    fireEvent.timeUpdate(video);
    expect(learning.trackPlayback).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    const restoredVideo = mounted.container.querySelector("video");
    expect(restoredVideo).not.toBe(video);
    expect(restoredVideo.currentTime).toBe(51);
    expect(learning.progress.completed).toBe(false);
    expect(learning.trackPlayback).toHaveBeenCalledOnce();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("keeps rate and local step positions usable without a learning controller", async () => {
    fixture.learningEnabled = false;
    const mounted = render(<PageHarness />);
    await chooseRate(2);
    const video = mounted.container.querySelector("video");
    video.currentTime = 41;
    fireEvent.click(screen.getByRole("button", { name: "后退 10 秒" }));
    expect(video.currentTime).toBe(31);
    fireEvent.click(screen.getByRole("tab", { name: "笔记" }));
    fireEvent.click(screen.getByRole("tab", { name: "视频预览" }));
    const nextVideo = mounted.container.querySelector("video");
    expect(nextVideo.currentTime).toBe(31);
    expectRate(nextVideo, 2);
    fixture.learningByVideo.forEach(learning => expect(learning.trackPlayback).not.toHaveBeenCalled());
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
});

describe("real subtitle lifecycle across same-URL media changes", () => {
  it.each(["course", "preview"])("rebinds the %s player cues and native fullscreen listeners to the new video", (kind) => {
    const mounted = render(renderSubtitlePlayer(kind, "/media/source-one.mp4"));
    const previousVideo = mounted.container.querySelector("video");
    const previousTrack = previousVideo.querySelector("track").track;
    expect(previousTrack.mode).toBe("hidden");
    updateCue(previousTrack, "旧课字幕");
    expect(screen.getByText("旧课字幕")).toBeInTheDocument();
    const removedCue = vi.spyOn(previousTrack, "removeEventListener");
    const removedVideoListener = vi.spyOn(previousVideo, "removeEventListener");
    mounted.rerender(renderSubtitlePlayer(kind, "/media/source-two.mp4"));
    const nextVideo = mounted.container.querySelector("video");
    const nextTrack = nextVideo.querySelector("track").track;
    expect(nextVideo).not.toBe(previousVideo);
    expect(nextTrack).not.toBe(previousTrack);
    expect(nextVideo.querySelector("track")).toHaveAttribute("src", "/shared-subtitles.vtt");
    expect(removedCue).toHaveBeenCalledWith("cuechange", expect.any(Function));
    expect(removedVideoListener).toHaveBeenCalledWith("webkitbeginfullscreen", expect.any(Function));
    expect(removedVideoListener).toHaveBeenCalledWith("timeupdate", expect.any(Function));
    updateCue(previousTrack, "旧节点不能污染新课字幕");
    fireEvent.timeUpdate(previousVideo);
    expect(screen.queryByText("旧节点不能污染新课字幕")).not.toBeInTheDocument();
    const nextText = "<img src=x onerror=alert(1)>新课字幕";
    updateCue(nextTrack, nextText);
    expect(screen.getByText(nextText)).toBeInTheDocument();
    expect(mounted.container.querySelector("img")).toBeNull();
    fullscreenTarget = nextVideo;
    fireEvent(document, new window.Event("fullscreenchange"));
    expect(nextTrack.mode).toBe("showing");
    expect(screen.queryByRole("button", { name: "拖动调整字幕位置" })).not.toBeInTheDocument();
    fireEvent(previousVideo, new window.Event("webkitbeginfullscreen"));
    expect(nextTrack.mode).toBe("showing");
    fullscreenTarget = null;
    fireEvent(document, new window.Event("fullscreenchange"));
    expect(nextTrack.mode).toBe("hidden");
    expect(screen.getByText(nextText)).toBeInTheDocument();
    Object.defineProperty(nextVideo, "webkitDisplayingFullscreen", { configurable: true, writable: true, value: true });
    fireEvent(nextVideo, new window.Event("webkitbeginfullscreen"));
    expect(nextTrack.mode).toBe("showing");
    nextVideo.webkitDisplayingFullscreen = false;
    fireEvent(nextVideo, new window.Event("webkitendfullscreen"));
    expect(nextTrack.mode).toBe("hidden");
    expect(screen.getByText(nextText)).toBeInTheDocument();
  });
});
