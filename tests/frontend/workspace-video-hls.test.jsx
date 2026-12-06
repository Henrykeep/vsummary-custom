import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";

vi.mock("@workspace/workspace/ui/useNativeFullscreenSubtitles", () => ({ useNativeFullscreenSubtitles: () => false }));
vi.mock("@workspace/workspace/ui/WorkspaceSubtitleDisplay", () => ({ WorkspaceSubtitleDisplay: () => null }));

const PREVIEW = "/api/videos/course/lesson/preview";
let mediaState;
let support;
const src = container => container.querySelector("source").getAttribute("src");
const absolute = path => new URL(path, window.location.href).href;

beforeEach(() => {
  mediaState = { ready: 0, duration: 300 };
  support = vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => mediaState.ready);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => mediaState.duration);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("native HLS preview selection and one MP4 fallback", () => {
  it("selects native HLS only for the owned same-origin preview route", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource={`${PREVIEW}?reload=7#t=12`} />);
    expect(src(mounted.container)).toBe(absolute(`${PREVIEW}.m3u8?reload=7#t=12`));
    expect(mounted.container.querySelector("source")).toHaveAttribute("type", "application/vnd.apple.mpegurl");
    expect(support).toHaveBeenCalledWith("application/vnd.apple.mpegurl");
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    // The direct player remains the original media endpoint, not its HLS wrapper.
    expect(screen.getByRole("link", { name: "在浏览器中打开视频" })).toHaveAttribute("href", absolute(`${PREVIEW}?reload=7#t=12`));
  });

  it("keeps MP4 when native HLS is unavailable", () => {
    support.mockReturnValue("");
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    expect(src(mounted.container)).toBe(PREVIEW);
    expect(mounted.container.querySelector("source")).not.toHaveAttribute("type");
  });

  it.each(["/course.mp4", "https://other.example/api/videos/course/lesson/preview",
    "blob:http://localhost/video", "data:video/mp4;base64,AAAA", "/api/videos/course/lesson/preview/", "/api/videos/course/lesson/preview.m3u8"])(
    "does not construct a playlist for another source shape: %s", source => {
      const mounted = render(<WorkspaceVideoPlayer videoSource={source} />);
      expect(src(mounted.container)).toBe(source);
    },
  );

  it("falls back once on source failure, retains the bookmark, and retries only MP4", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} resumeSeconds={84} resumeScopeKey="owner" />);
    const hlsVideo = mounted.container.querySelector("video");
    fireEvent.error(hlsVideo.querySelector("source"));
    const mp4Video = mounted.container.querySelector("video");
    expect(mp4Video).not.toBe(hlsVideo);
    expect(src(mounted.container)).toBe(PREVIEW);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    mediaState.ready = 1;
    fireEvent.loadedMetadata(mp4Video);
    expect(mp4Video.currentTime).toBe(84);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    Object.defineProperty(mp4Video, "error", { configurable: true, value: { code: 4 } });
    fireEvent.error(mp4Video);
    expect(screen.getByRole("alert")).toHaveTextContent("媒体错误码：4");
    mediaState.ready = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const retried = mounted.container.querySelector("video");
    expect(src(mounted.container)).toMatch(/^\/api\/videos\/course\/lesson\/preview\?reload=\d+$/);
    mediaState.ready = 1;
    fireEvent.loadedMetadata(retried);
    expect(retried.currentTime).toBe(84);
  });

  it("preserves observed zero after media loses metadata instead of restoring an old bookmark", () => {
    mediaState.ready = 1;
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} resumeSeconds={84} />);
    const initial = mounted.container.querySelector("video");
    expect(initial.currentTime).toBe(84);
    initial.currentTime = 0;
    fireEvent.timeUpdate(initial);
    mediaState.ready = 0;
    fireEvent.error(initial);
    const fallback = mounted.container.querySelector("video");
    mediaState.ready = 1;
    fireEvent.loadedMetadata(fallback);
    expect(fallback.currentTime).toBe(0);
  });

  it("preserves playback after an already consumed seek and gives a fresh seek priority", () => {
    const request = { seconds: 42, requestId: "first" };
    const applied = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} playerSeekRequest={request} onSeekApplied={applied} />);
    const initial = mounted.container.querySelector("video");
    mediaState.ready = 1;
    fireEvent.loadedMetadata(initial);
    expect(initial.currentTime).toBe(42);
    initial.currentTime = 50;
    fireEvent.timeUpdate(initial);
    mediaState.ready = 0;
    fireEvent.error(initial);
    const fallback = mounted.container.querySelector("video");
    mediaState.ready = 1;
    fireEvent.loadedMetadata(fallback);
    expect(fallback.currentTime).toBe(50);
    expect(applied).toHaveBeenCalledTimes(1);

    mounted.rerender(<WorkspaceVideoPlayer videoSource={PREVIEW} playerSeekRequest={{ seconds: 12, requestId: "new" }} onSeekApplied={applied} />);
    expect(fallback.currentTime).toBe(12);
    expect(applied).toHaveBeenCalledTimes(2);
  });

  it("does not treat a user-gesture play rejection as an HLS media error", async () => {
    HTMLMediaElement.prototype.play.mockRejectedValue(Object.assign(new Error("Gesture required"), { name: "NotAllowedError" }));
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "播放视频" })));
    expect(src(mounted.container)).toBe(absolute(PREVIEW + ".m3u8"));
    expect(screen.getByRole("alert")).toHaveTextContent("浏览器拦截了播放");
  });

  it("resets capability choice for a new lesson and ignores errors from detached media", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} resumeScopeKey="first" resumeSeconds={84} />);
    const oldHls = mounted.container.querySelector("video");
    fireEvent.error(oldHls);
    const oldMp4 = mounted.container.querySelector("video");
    const nextSource = "/api/videos/course/next/preview";
    mounted.rerender(<WorkspaceVideoPlayer videoSource={nextSource} resumeScopeKey="second" resumeSeconds={12} />);
    const next = mounted.container.querySelector("video");
    fireEvent.error(oldHls.querySelector("source"));
    fireEvent.error(oldMp4);
    expect(src(mounted.container)).toBe(absolute(nextSource + ".m3u8"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    mediaState.ready = 1;
    fireEvent.loadedMetadata(next);
    expect(next.currentTime).toBe(12);
  });

  it("does not carry pending fallback position into another actor", () => {
    mediaState.ready = 1;
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} resumeScopeKey="first" resumeSeconds={84} />);
    const initial = mounted.container.querySelector("video");
    initial.currentTime = 120;
    fireEvent.timeUpdate(initial);
    mediaState.ready = 0;
    fireEvent.error(initial);
    mounted.rerender(<WorkspaceVideoPlayer videoSource={PREVIEW} resumeScopeKey="second" resumeSeconds={12} />);
    const fallback = mounted.container.querySelector("video");
    mediaState.ready = 1;
    fireEvent.loadedMetadata(fallback);
    expect(fallback.currentTime).toBe(12);
    expect(src(mounted.container)).toBe(PREVIEW);
  });

  it("continues a playing HLS session after MP4 metadata but keeps a paused preload paused", async () => {
    HTMLMediaElement.prototype.pause.mockImplementation(function () { this.dispatchEvent(new window.Event("pause")); });
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    const playing = mounted.container.querySelector("video");
    mediaState.ready = 1;
    playing.currentTime = 34;
    fireEvent.play(playing);
    fireEvent.timeUpdate(playing);
    mediaState.ready = 0;
    fireEvent.error(playing);
    const fallback = mounted.container.querySelector("video");
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    mediaState.ready = 1;
    await act(async () => fireEvent.loadedMetadata(fallback));
    expect(fallback.currentTime).toBe(34);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();

    HTMLMediaElement.prototype.play.mockClear();
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/api/videos/course/paused/preview" />);
    mediaState.ready = 0;
    fireEvent.error(mounted.container.querySelector("video"));
    mediaState.ready = 1;
    fireEvent.loadedMetadata(mounted.container.querySelector("video"));
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("keeps a play request made before metadata and gives a visible action when automatic continuation is blocked", async () => {
    const rejected = Object.assign(new Error("Gesture required"), { name: "NotAllowedError" });
    HTMLMediaElement.prototype.play.mockRejectedValueOnce(rejected).mockResolvedValue(undefined);
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    const initial = mounted.container.querySelector("video");
    fireEvent.play(initial);
    fireEvent.error(initial);
    const fallback = mounted.container.querySelector("video");
    mediaState.ready = 1;
    await act(async () => fireEvent.loadedMetadata(fallback));
    expect(src(mounted.container)).toBe(PREVIEW);
    expect(screen.getByRole("status")).toHaveTextContent("浏览器暂停了自动续播");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "继续播放" })));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "继续播放" })).not.toBeInTheDocument();
  });

  it("drops continuation after the user pauses or opens the direct player", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    const initial = mounted.container.querySelector("video");
    fireEvent.play(initial);
    fireEvent.pause(initial);
    fireEvent.error(initial);
    mediaState.ready = 1;
    fireEvent.loadedMetadata(mounted.container.querySelector("video"));
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    mounted.rerender(<WorkspaceVideoPlayer videoSource="/api/videos/course/next/preview" />);
    const next = mounted.container.querySelector("video");
    fireEvent.play(next);
    mediaState.ready = 0;
    fireEvent.error(next);
    fireEvent.click(screen.getByRole("link", { name: "在浏览器中打开视频" }));
    mediaState.ready = 1;
    fireEvent.loadedMetadata(mounted.container.querySelector("video"));
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("cancels pending automatic playback on a native pause during fallback while retaining the position", () => {
    mediaState.ready = 1;
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    const initial = mounted.container.querySelector("video");
    initial.currentTime = 52;
    fireEvent.timeUpdate(initial);
    fireEvent.play(initial);
    mediaState.ready = 0;
    fireEvent.error(initial);
    const fallback = mounted.container.querySelector("video");
    fireEvent.pause(fallback);
    mediaState.ready = 1;
    fireEvent.loadedMetadata(fallback);
    expect(fallback.currentTime).toBe(52);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("opening the direct player cancels a pending seek's play while a later new seek can play", () => {
    const request = { seconds: 42, requestId: "before-direct" };
    const onSeekApplied = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} playerSeekRequest={request} onSeekApplied={onSeekApplied} />);
    const video = mounted.container.querySelector("video");
    fireEvent.click(screen.getByRole("link", { name: "在浏览器中打开视频" }));
    mediaState.ready = 1;
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(42);
    expect(onSeekApplied).toHaveBeenCalledExactlyOnceWith(request, 42);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    const newer = { seconds: 53, requestId: "after-direct" };
    mounted.rerender(<WorkspaceVideoPlayer videoSource={PREVIEW} playerSeekRequest={newer} onSeekApplied={onSeekApplied} />);
    expect(video.currentTime).toBe(53);
    expect(onSeekApplied).toHaveBeenLastCalledWith(newer, 53);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledOnce();
  });

  it("ignores a rejected continuation from the prior lesson", async () => {
    let reject;
    HTMLMediaElement.prototype.play.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const mounted = render(<WorkspaceVideoPlayer videoSource={PREVIEW} />);
    fireEvent.play(mounted.container.querySelector("video"));
    fireEvent.error(mounted.container.querySelector("video"));
    mediaState.ready = 1;
    fireEvent.loadedMetadata(mounted.container.querySelector("video"));
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/api/videos/course/next/preview" />);
    await act(async () => reject(new Error("Old blocked play")));
    expect(screen.queryByRole("button", { name: "继续播放" })).not.toBeInTheDocument();
    expect(src(mounted.container)).toBe(absolute("/api/videos/course/next/preview.m3u8"));
  });
});

describe("same-origin direct video entry", () => {
  it.each(["/media/course.mp4", absolute("/media/course.mp4")])("opens %s separately, pausing without a synthetic seek or completion", source => {
    const onTimeUpdate = vi.fn();
    const onPlaybackEnded = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource={source} onTimeUpdate={onTimeUpdate} onPlaybackEnded={onPlaybackEnded} />);
    const video = mounted.container.querySelector("video");
    video.currentTime = 34;
    const link = screen.getByRole("link", { name: "在浏览器中打开视频" });
    expect(link).toHaveAttribute("href", absolute(source));
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel").split(" ")).toContain("noopener");
    expect(screen.getByText("新页面播放不会同步课程进度")).toBeVisible();
    fireEvent.click(link);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledOnce();
    expect(video.currentTime).toBe(34);
    expect(onTimeUpdate).not.toHaveBeenCalled();
    expect(onPlaybackEnded).not.toHaveBeenCalled();
  });

  it.each([null, "", "  ", "blob:http://localhost/video", "data:video/mp4;base64,AAAA", "javascript:alert(1)",
    "asset:/course.mp4", "https://other.example/course.mp4", new URL("/course.mp4", window.location.href).href.replace("://", "://user:secret@")])(
    "does not expose a direct player for unsafe or non-http media: %s", source => {
      render(<WorkspaceVideoPlayer videoSource={source} />);
      expect(screen.queryByRole("link", { name: "在浏览器中打开视频" })).not.toBeInTheDocument();
    },
  );

  it("hides the entry for audio and updates it immediately when video changes", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/first.mp4" />);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/second.mp4" />);
    expect(screen.getByRole("link", { name: "在浏览器中打开视频" })).toHaveAttribute("href", absolute("/second.mp4"));
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/audio.mp3" videoSourceType="audio" />);
    expect(screen.queryByRole("link", { name: "在浏览器中打开视频" })).not.toBeInTheDocument();
  });
});
