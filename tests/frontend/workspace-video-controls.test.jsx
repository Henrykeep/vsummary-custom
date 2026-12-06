import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceVideoControls } from "@workspace/workspace/ui/shared/WorkspaceVideoControls";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";
import { WorkspacePreviewView } from "@workspace/workspace/ui/views/WorkspacePreviewView";

vi.mock("@workspace/workspace/ui/useNativeFullscreenSubtitles", () => ({ useNativeFullscreenSubtitles: () => false }));
vi.mock("@workspace/workspace/ui/WorkspaceSubtitleDisplay", () => ({ WorkspaceSubtitleDisplay: () => null }));

function ControlsHarness({ mediaSource = "/course-one.mp4", playbackRate, onPlaybackRateChange, onSeek }) {
  const videoRef = useRef(null);
  return <>
    <video key={mediaSource} ref={videoRef} data-testid="controls-video"><source src={mediaSource} /></video>
    <WorkspaceVideoControls videoRef={videoRef} mediaSource={mediaSource} playbackRate={playbackRate}
      onPlaybackRateChange={onPlaybackRateChange} onSeek={onSeek} />
  </>;
}

function ControlledHarness({ onPlaybackRateChange }) {
  const [playbackRate, setPlaybackRate] = useState(1);
  return <ControlsHarness playbackRate={playbackRate} onPlaybackRateChange={(nextRate) => {
    onPlaybackRateChange(nextRate);
    setPlaybackRate(nextRate);
  }} />;
}

function openRateMenu() {
  const trigger = screen.getByRole("button", { name: /^播放倍速：/ });
  fireEvent.click(trigger);
  return { trigger, menu: screen.getByRole("menu", { name: "选择播放倍速", exact: true }) };
}

function selectRate(rate) {
  const { menu } = openRateMenu();
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: rate === 1 ? "1× · 正常" : `${rate}×`, exact: true }));
}

function setNativeRate(video, rate) {
  act(() => { video.playbackRate = rate; });
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(120);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("video playback-rate controls", () => {
  it.each([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3])("applies the actual %s rate and checks the selected accessible menu item", (rate) => {
    const onPlaybackRateChange = vi.fn();
    render(<ControlsHarness onPlaybackRateChange={onPlaybackRateChange} />);
    const video = screen.getByTestId("controls-video");
    selectRate(rate);
    expect(video.playbackRate).toBe(rate);
    expect(video.defaultPlaybackRate).toBe(rate);
    expect(screen.getByRole("button", { name: `播放倍速：${rate}×`, exact: true })).toBeVisible();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(rate);
    const { menu } = openRateMenu();
    expect(menu.parentElement).toBe(document.body);
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(9);
    expect(within(menu).getByRole("menuitemradio", { name: rate === 1 ? "1× · 正常" : `${rate}×`, checked: true, exact: true })).toBeVisible();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it("applies external controlled values without requiring a menu action", () => {
    const mounted = render(<ControlsHarness playbackRate={1.5} />);
    const video = screen.getByTestId("controls-video");
    expect(video.playbackRate).toBe(1.5);
    expect(video.defaultPlaybackRate).toBe(1.5);
    mounted.rerender(<ControlsHarness playbackRate={2} />);
    expect(video.playbackRate).toBe(2);
    expect(video.defaultPlaybackRate).toBe(2);
    expect(screen.getByRole("button", { name: "播放倍速：2×" })).toBeVisible();
  });

  it.each([0, 5, Number.NaN])("uses a safe normal rate for invalid initial controlled value %s", (rate) => {
    render(<ControlsHarness playbackRate={rate} />);
    const video = screen.getByTestId("controls-video");
    expect(video.playbackRate).toBe(1);
    expect(video.defaultPlaybackRate).toBe(1);
    expect(screen.getByRole("button", { name: "播放倍速：1×" })).toBeVisible();
  });

  it("synchronizes a native ratechange to the actual rate, label, selection and current callback", () => {
    const originalChange = vi.fn();
    const latestChange = vi.fn();
    const mounted = render(<ControlsHarness onPlaybackRateChange={originalChange} />);
    const video = screen.getByTestId("controls-video");
    mounted.rerender(<ControlsHarness onPlaybackRateChange={latestChange} />);
    setNativeRate(video, 1.75);
    latestChange.mockClear();
    fireEvent.rateChange(video);
    expect(latestChange).toHaveBeenCalledExactlyOnceWith(1.75);
    expect(originalChange).not.toHaveBeenCalled();
    expect(video.playbackRate).toBe(1.75);
    expect(screen.getByRole("button", { name: "播放倍速：1.75×" })).toBeVisible();
    const { menu } = openRateMenu();
    expect(within(menu).getByRole("menuitemradio", { name: "1.75×", checked: true })).toBeVisible();
  });

  it("settles controlled feedback without changing the rate again on an unchanged rerender", () => {
    const onPlaybackRateChange = vi.fn();
    const mounted = render(<ControlledHarness onPlaybackRateChange={onPlaybackRateChange} />);
    const video = screen.getByTestId("controls-video");
    selectRate(1.5);
    expect(video.playbackRate).toBe(1.5);
    expect(video.defaultPlaybackRate).toBe(1.5);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(1.5);
    setNativeRate(video, 2);
    expect(video.playbackRate).toBe(2);
    expect(video.defaultPlaybackRate).toBe(2);
    expect(screen.getByRole("button", { name: "播放倍速：2×" })).toBeVisible();
    const callsAfterSync = onPlaybackRateChange.mock.calls.length;
    mounted.rerender(<ControlledHarness onPlaybackRateChange={onPlaybackRateChange} />);
    expect(onPlaybackRateChange).toHaveBeenCalledTimes(callsAfterSync);
    onPlaybackRateChange.mockClear();
    fireEvent.rateChange(video);
    expect(onPlaybackRateChange).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("preserves pitch when the media element supports that option", () => {
    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");
    Object.defineProperty(video, "preservesPitch", { configurable: true, writable: true, value: false });
    selectRate(1.5);
    expect(video.preservesPitch).toBe(true);
    expect(video.playbackRate).toBe(1.5);
  });

  it("keeps the preferred rate when loading temporarily resets native playback to normal", () => {
    const readiness = { value: 1 };
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => readiness.value);
    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");
    selectRate(1.5);
    readiness.value = 0;
    fireEvent.emptied(video);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
    setNativeRate(video, 1);
    readiness.value = 1;
    fireEvent.loadedMetadata(video);
    expect(video.playbackRate).toBe(1.5);
    expect(video.defaultPlaybackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "播放倍速：1.5×" })).toBeVisible();
  });

  it("rebinds a replaced media node, keeps the chosen rate and ignores old media events", () => {
    const onPlaybackRateChange = vi.fn();
    const onSeek = vi.fn();
    const mounted = render(<ControlsHarness onPlaybackRateChange={onPlaybackRateChange} onSeek={onSeek} />);
    const oldVideo = screen.getByTestId("controls-video");
    selectRate(1.5);
    onPlaybackRateChange.mockClear();
    mounted.rerender(<ControlsHarness mediaSource="/course-two.mp4" onPlaybackRateChange={onPlaybackRateChange} onSeek={onSeek} />);
    const newVideo = screen.getByTestId("controls-video");
    expect(newVideo).not.toBe(oldVideo);
    expect(newVideo.playbackRate).toBe(1.5);
    expect(newVideo.defaultPlaybackRate).toBe(1.5);
    setNativeRate(oldVideo, 3);
    fireEvent.loadedMetadata(oldVideo);
    fireEvent.durationChange(oldVideo);
    expect(onPlaybackRateChange).not.toHaveBeenCalled();
    expect(onSeek).not.toHaveBeenCalled();
    expect(newVideo.playbackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "播放倍速：1.5×" })).toBeVisible();
    setNativeRate(newVideo, 2);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(2);
    expect(screen.getByRole("button", { name: "播放倍速：2×" })).toBeVisible();
  });

  it("removes every owned media listener on unmount and leaves no active rate callback", () => {
    const added = vi.spyOn(HTMLMediaElement.prototype, "addEventListener");
    const removed = vi.spyOn(HTMLMediaElement.prototype, "removeEventListener");
    const onPlaybackRateChange = vi.fn();
    const mounted = render(<ControlsHarness onPlaybackRateChange={onPlaybackRateChange} />);
    const video = screen.getByTestId("controls-video");
    const events = ["ratechange", "loadedmetadata", "durationchange", "emptied", "error", "play", "pause", "ended"];
    const listeners = events.map((type) => [type, added.mock.calls.filter(([addedType]) => addedType === type).at(-1)?.[1]]);
    mounted.unmount();
    for (const [type, listener] of listeners) {
      expect(listener).toEqual(expect.any(Function));
      expect(removed).toHaveBeenCalledWith(type, listener);
    }
    setNativeRate(video, 2);
    fireEvent.loadedMetadata(video);
    fireEvent.durationChange(video);
    expect(onPlaybackRateChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "看课播放控制" })).not.toBeInTheDocument();
  });

  it.each(["defaultPlaybackRate", "playbackRate"])("reports a failed %s setter without claiming that the requested rate succeeded", (property) => {
    const onPlaybackRateChange = vi.fn();
    render(<ControlsHarness onPlaybackRateChange={onPlaybackRateChange} />);
    const video = screen.getByTestId("controls-video");
    Object.defineProperty(video, property, { configurable: true, get: () => 1, set: () => {
      throw new DOMException("Unsupported playback rate", "NotSupportedError");
    } });
    selectRate(2);
    expect(video.playbackRate).toBe(1);
    expect(onPlaybackRateChange).not.toHaveBeenCalledWith(2);
    expect(screen.getByRole("button", { name: "播放倍速：1×" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("当前浏览器未能应用这个倍速");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    delete video[property];
    selectRate(1.5);
    expect(video.playbackRate).toBe(1.5);
    expect(video.defaultPlaybackRate).toBe(1.5);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(1.5);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("video relative seeking controls", () => {
  it.each([
    { initial: 30, label: "前进 10 秒", expected: 40 },
    { initial: 30, label: "后退 10 秒", expected: 20 },
    { initial: 5, label: "后退 10 秒", expected: 0 },
    { initial: 115, label: "前进 10 秒", expected: 120 },
    { initial: 0, label: "后退 10 秒", expected: 0 },
    { initial: 120, label: "前进 10 秒", expected: 120 },
    { initial: 19.5, label: "前进 10 秒", expected: 29.5 },
  ])("clamps $label from $initial to the actual $expected seconds without autoplay", ({ initial, label, expected }) => {
    const onSeek = vi.fn();
    render(<ControlsHarness onSeek={onSeek} />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = initial;
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(video.currentTime).toBe(expected);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(expected);
    expect(video.paused).toBe(true);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it("preserves an already playing state rather than pausing or replaying the video", () => {
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockReturnValue(false);
    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = 30;
    fireEvent.click(screen.getByRole("button", { name: "后退 10 秒" }));
    expect(video.currentTime).toBe(20);
    expect(video.paused).toBe(false);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 0, -1])("disables relative seeking for an unknown or invalid duration %s", (duration) => {
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(duration);
    const onSeek = vi.fn();
    render(<ControlsHarness onSeek={onSeek} />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = 30;
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "后退 10 秒" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(30);
    expect(onSeek).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("enables steps after metadata, disables them when emptied and keeps rate selection usable", () => {
    const readiness = { value: 0 };
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => readiness.value);
    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
    selectRate(1.5);
    expect(video.playbackRate).toBe(1.5);
    readiness.value = 1;
    fireEvent.loadedMetadata(video);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeEnabled();
    expect(video.playbackRate).toBe(1.5);
    readiness.value = 0;
    fireEvent.emptied(video);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
  });

  it("rejects a stale ready state at click time if duration becomes unknown before its event", () => {
    const duration = { value: 120 };
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => duration.value);
    const onSeek = vi.fn();
    render(<ControlsHarness onSeek={onSeek} />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = 30;
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeEnabled();
    duration.value = Number.POSITIVE_INFINITY;
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(30);
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.durationChange(video);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
  });

  it("disables relative seeking when the media reports an error", () => {
    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");
    Object.defineProperty(video, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(video);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "后退 10 秒" })).toBeDisabled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("uses the latest relative-seek callback without a source change", () => {
    const originalSeek = vi.fn();
    const latestSeek = vi.fn();
    const mounted = render(<ControlsHarness onSeek={originalSeek} />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = 30;
    mounted.rerender(<ControlsHarness onSeek={latestSeek} />);
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(latestSeek).toHaveBeenCalledExactlyOnceWith(40);
    expect(originalSeek).not.toHaveBeenCalled();
  });

  it("shows failed time assignment without reporting a successful seek and recovers on retry", () => {
    const onSeek = vi.fn();
    render(<ControlsHarness onSeek={onSeek} />);
    const video = screen.getByTestId("controls-video");
    video.currentTime = 30;
    Object.defineProperty(video, "currentTime", { configurable: true, get: () => 30, set: () => {
      throw new DOMException("Media is not seekable", "InvalidStateError");
    } });
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(30);
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("暂时无法跳到这个位置");
    delete video.currentTime;
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(40);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(40);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
});

describe("video controls player and preview wiring", () => {
  it("applies player rate props to the real video and keeps native rate and picture-in-picture controls available", () => {
    const onPlaybackRateChange = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playbackRate={1.5} onPlaybackRateChange={onPlaybackRateChange} />);
    const video = mounted.container.querySelector("video");
    expect(video.playbackRate).toBe(1.5);
    expect(video.defaultPlaybackRate).toBe(1.5);
    expect(video).toHaveAttribute("playsinline");
    expect(video.getAttribute("controlslist")).not.toContain("noplaybackrate");
    expect(video).not.toHaveAttribute("disablepictureinpicture");
    selectRate(2);
    expect(video.playbackRate).toBe(2);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(2);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it.each([
    { videoSource: null, videoSourceType: "video" },
    { videoSource: "", videoSourceType: "video" },
    { videoSource: "/audio.mp3", videoSourceType: "audio" },
  ])("hides player controls for an unavailable or audio source $videoSource", (props) => {
    const onPlaybackRateChange = vi.fn();
    const onUserSeek = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer {...props} onPlaybackRateChange={onPlaybackRateChange} onUserSeek={onUserSeek} />);
    expect(mounted.container.querySelector("video")).toBeNull();
    expect(screen.queryByRole("group", { name: "看课播放控制" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^播放倍速：/ })).not.toBeInTheDocument();
    expect(onPlaybackRateChange).not.toHaveBeenCalled();
    expect(onUserSeek).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("reports a paused player step through user-time callbacks without applying an explicit reference seek", () => {
    const onTimeUpdate = vi.fn();
    const onUserSeek = vi.fn();
    const onSeekApplied = vi.fn();
    const onPlaybackStateChange = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" onTimeUpdate={onTimeUpdate}
      onUserSeek={onUserSeek} onSeekApplied={onSeekApplied} onPlaybackStateChange={onPlaybackStateChange} />);
    const video = mounted.container.querySelector("video");
    onPlaybackStateChange.mockClear();
    video.currentTime = 30;
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(40);
    expect(onTimeUpdate).toHaveBeenCalledExactlyOnceWith(40);
    expect(onUserSeek).toHaveBeenCalledExactlyOnceWith(40);
    expect(onSeekApplied).not.toHaveBeenCalled();
    expect(onPlaybackStateChange).not.toHaveBeenCalled();
    expect(video.paused).toBe(true);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it.each([0, 1])("does not let an old resume overwrite a newer user step (initial readyState %s)", (initialReadiness) => {
    const readiness = { value: initialReadiness };
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => readiness.value);
    const onUserSeek = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={84} onUserSeek={onUserSeek} />);
    const video = mounted.container.querySelector("video");
    readiness.value = 1;
    fireEvent.durationChange(video);
    video.currentTime = 30;
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(video.currentTime).toBe(40);
    expect(onUserSeek).toHaveBeenCalledExactlyOnceWith(40);
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(40);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={95} onUserSeek={onUserSeek} />);
    expect(video.currentTime).toBe(40);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("retains autoplay and consumption callbacks for an explicit source-reference request", () => {
    const onSeekApplied = vi.fn();
    const onUserSeek = vi.fn();
    const request = { seconds: 42, requestId: "reference-one" };
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={request}
      onSeekApplied={onSeekApplied} onUserSeek={onUserSeek} />);
    expect(mounted.container.querySelector("video").currentTime).toBe(42);
    expect(onSeekApplied).toHaveBeenCalledExactlyOnceWith(request, 42);
    expect(onUserSeek).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it("uses the same controls in preview, keeps the selected rate on a new source and never autoplays steps", () => {
    const mounted = render(<WorkspacePreviewView previewSource="/preview-one.mp4" />);
    const oldVideo = mounted.container.querySelector("video");
    selectRate(1.5);
    expect(oldVideo.playbackRate).toBe(1.5);
    oldVideo.currentTime = 30;
    fireEvent.click(screen.getByRole("button", { name: "后退 10 秒" }));
    expect(oldVideo.currentTime).toBe(20);
    mounted.rerender(<WorkspacePreviewView previewSource="/preview-two.mp4" />);
    const newVideo = mounted.container.querySelector("video");
    expect(newVideo).not.toBe(oldVideo);
    expect(newVideo.playbackRate).toBe(1.5);
    expect(newVideo.defaultPlaybackRate).toBe(1.5);
    expect(newVideo).toHaveAttribute("playsinline");
    expect(newVideo.getAttribute("controlslist")).not.toContain("noplaybackrate");
    expect(newVideo).not.toHaveAttribute("disablepictureinpicture");
    setNativeRate(oldVideo, 3);
    expect(screen.getByRole("button", { name: "播放倍速：1.5×" })).toBeVisible();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("does not display preview controls without a media source", () => {
    render(<WorkspacePreviewView previewSource={null} />);
    expect(screen.queryByRole("group", { name: "看课播放控制" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^播放倍速：/ })).not.toBeInTheDocument();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });
});

describe("explicit video play/pause control", () => {
  it("toggles playback even while metadata is still loading and syncs with native play/pause/ended events", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(0);
    let isPaused = true;
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => isPaused);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => { isPaused = false; });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { isPaused = true; });

    render(<ControlsHarness />);
    const video = screen.getByTestId("controls-video");

    const playButton = screen.getByRole("button", { name: "播放视频" });
    expect(playButton).toBeEnabled();
    expect(playButton).toHaveAttribute("aria-pressed", "false");

    await act(async () => { fireEvent.click(playButton); });
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    fireEvent.play(video);
    const pauseButton = screen.getByRole("button", { name: "暂停视频" });
    expect(pauseButton).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(pauseButton);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);
    fireEvent.pause(video);
    expect(screen.getByRole("button", { name: "播放视频" })).toHaveAttribute("aria-pressed", "false");

    isPaused = false;
    fireEvent.play(video);
    expect(screen.getByRole("button", { name: "暂停视频" })).toBeVisible();
    isPaused = true;
    fireEvent.ended(video);
    expect(screen.getByRole("button", { name: "播放视频" })).toBeVisible();
  });

  it("reports a clear message when play() rejects with NotAllowedError or NotSupportedError and ignores AbortError", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play");
    render(<ControlsHarness />);

    playSpy.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "播放视频" })); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    playSpy.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "播放视频" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("浏览器拦截了播放");

    playSpy.mockRejectedValueOnce(new DOMException("unsupported", "NotSupportedError"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "播放视频" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("当前视频暂时无法起播");
  });

  it("ignores stale play() resolves and rejections that settle after switching media sources, retrying, or pausing", async () => {
    let rejectOldPlay;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectOldPlay = reject; }),
    );
    const mounted = render(<ControlsHarness mediaSource="/course-one.mp4" />);
    fireEvent.click(screen.getByRole("button", { name: "播放视频" }));

    // 1) Old play() rejects after switching source / retry (new mediaSource + remounted video).
    mounted.rerender(<ControlsHarness mediaSource="/course-one.mp4?reload=12345" />);
    await act(async () => {
      rejectOldPlay(new DOMException("unsupported", "NotSupportedError"));
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 2) Old play() resolves after switching to a new paused source must not flip the new video button to "暂停视频".
    let resolveOldPlay;
    const oldVideo = screen.getByTestId("controls-video");
    Object.defineProperty(oldVideo, "paused", { configurable: true, get: () => false });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementationOnce(
      () => new Promise((resolve) => { resolveOldPlay = resolve; }),
    );
    // Simulate click while paused=true, then oldVideo reports paused=false before old promise resolves on a newer source.
    Object.defineProperty(oldVideo, "paused", { configurable: true, get: () => true });
    fireEvent.click(screen.getByRole("button", { name: "播放视频" }));
    Object.defineProperty(oldVideo, "paused", { configurable: true, get: () => false });
    mounted.rerender(<ControlsHarness mediaSource="/course-two.mp4" />);
    await act(async () => {
      resolveOldPlay(undefined);
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "播放视频" })).toHaveAttribute("aria-pressed", "false");

    // 3) Old play() rejects after user explicitly paused must not show stale error.
    let rejectPausedPlay;
    let isPaused = true;
    vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => isPaused);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        isPaused = false;
        rejectPausedPlay = reject;
      }),
    );
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => { isPaused = true; });
    fireEvent.click(screen.getByRole("button", { name: "播放视频" }));
    fireEvent.play(screen.getByTestId("controls-video"));
    fireEvent.click(screen.getByRole("button", { name: "暂停视频" }));
    await act(async () => {
      rejectPausedPlay(new DOMException("unsupported", "NotSupportedError"));
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
