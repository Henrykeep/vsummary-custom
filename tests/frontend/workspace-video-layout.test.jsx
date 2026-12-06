import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";

const requireFrontend = createRequire(new NodeURL("../../src/frontend/package.json", import.meta.url));
const postcss = requireFrontend("postcss");

vi.mock("@workspace/workspace/ui/useNativeFullscreenSubtitles", () => ({ useNativeFullscreenSubtitles: () => false }));
vi.mock("@workspace/workspace/ui/WorkspaceSubtitleDisplay", () => ({ WorkspaceSubtitleDisplay: () => null }));

let mediaState;

function expectPlayerLayoutContract(container) {
  const stage = container.querySelector(".workspace-video-stage");
  const frame = container.querySelector(".workspace-video-frame");
  const video = container.querySelector("video");
  const controls = container.querySelector(".workspace-video-controls");
  expect(stage).toHaveClass("flex", "min-h-0", "items-center", "justify-center", "overflow-hidden");
  expect(frame.parentElement).toBe(stage);
  expect(frame).toHaveClass("relative", "overflow-hidden", "bg-black");
  expect(frame).not.toHaveClass("bg-soft");
  expect(video.parentElement).toBe(frame);
  expect(video).toHaveClass("absolute", "inset-0", "block", "h-full", "w-full", "bg-black", "object-contain");
  expect(video).toHaveAttribute("preload", "metadata");
  expect(controls.parentElement).toBe(stage.parentElement);
  expect(stage.parentElement).toHaveClass("workspace-video-player", "flex", "h-full", "min-h-0", "flex-col");
  expect(frame).not.toContainElement(controls);
  expect(within(controls).getByRole("group", { name: "看课播放控制" })).toBeVisible();
  return { stage, frame, video, controls };
}

beforeEach(() => {
  mediaState = { readyState: 0, duration: Number.NaN, videoWidth: 0, videoHeight: 0 };
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(() => mediaState.readyState);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => mediaState.duration);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockImplementation(() => mediaState.videoWidth);
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockImplementation(() => mediaState.videoHeight);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("main video player layout contract, not browser pixel geometry", () => {
  it("isolates a metadata-free video from normal-flow sizing and keeps controls outside its frame", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course-one.mp4" playbackRate={1.5} />);
    const { video } = expectPlayerLayoutContract(mounted.container);
    expect(video).not.toHaveAttribute("controls");
    expect(video.readyState).toBe(0);
    expect(video.videoWidth).toBe(0);
    expect(video.videoHeight).toBe(0);
    expect(video.duration).toBeNaN();
    expect(video.playbackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "播放倍速：1.5×" })).toBeVisible();
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("keeps the same media and frame after metadata while rate and native controls remain functional", () => {
    const onPlaybackRateChange = vi.fn();
    const onUserSeek = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course-one.mp4" playbackRate={1.5}
      onPlaybackRateChange={onPlaybackRateChange} onUserSeek={onUserSeek} />);
    const initial = expectPlayerLayoutContract(mounted.container);
    mediaState.readyState = 1;
    mediaState.duration = 600;
    mediaState.videoWidth = 1920;
    mediaState.videoHeight = 1080;
    fireEvent.loadedMetadata(initial.video);
    const loaded = expectPlayerLayoutContract(mounted.container);
    expect(loaded.video).toBe(initial.video);
    expect(loaded.frame).toBe(initial.frame);
    expect(loaded.controls).toBe(initial.controls);
    expect(loaded.video.playbackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "播放倍速：1.5×" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "2×", exact: true }));
    expect(loaded.video.playbackRate).toBe(2);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "前进 10 秒" }));
    expect(loaded.video.currentTime).toBe(10);
    expect(onUserSeek).toHaveBeenCalledExactlyOnceWith(10);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it("replaces only the source-keyed video and gives the new metadata-free node the same layout contract", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course-one.mp4" playbackRate={1.5} />);
    const initial = expectPlayerLayoutContract(mounted.container);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course-two.mp4" playbackRate={1.5} />);
    const changed = expectPlayerLayoutContract(mounted.container);
    expect(changed.video).not.toBe(initial.video);
    expect(initial.video.isConnected).toBe(false);
    expect(changed.video.isConnected).toBe(true);
    expect(changed.frame).toBe(initial.frame);
    expect(changed.controls).toBe(initial.controls);
    expect(changed.video.querySelector("source")).toHaveAttribute("src", "/course-two.mp4");
    expect(changed.video.readyState).toBe(0);
    expect(changed.video.videoWidth).toBe(0);
    expect(changed.video.videoHeight).toBe(0);
    expect(changed.video.playbackRate).toBe(1.5);
    expect(screen.getByRole("button", { name: "前进 10 秒" })).toBeDisabled();
  });

  it("renders the missing-source placeholder rather than an empty video frame or control strip", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource={null} />);
    expect(mounted.container.querySelector("video")).toBeNull();
    expect(mounted.container.querySelector(".workspace-video-stage")).toBeNull();
    expect(mounted.container.querySelector(".workspace-video-frame")).toBeNull();
    expect(screen.queryByRole("group", { name: "看课播放控制" })).not.toBeInTheDocument();
    expect(screen.getByText("视频尚未下载")).toBeVisible();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("renders the audio fallback without mounting video layout or video controls", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course-audio.mp3" videoSourceType="audio" />);
    expect(mounted.container.querySelector("video")).toBeNull();
    expect(mounted.container.querySelector(".workspace-video-stage")).toBeNull();
    expect(mounted.container.querySelector(".workspace-video-frame")).toBeNull();
    expect(screen.queryByRole("group", { name: "看课播放控制" })).not.toBeInTheDocument();
    expect(screen.getByText("音频文件暂不支持预览")).toBeVisible();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("declares independent paired frame axes and the original aspect ratio in the parsed stylesheet", () => {
    const stylesheet = postcss.parse(readFileSync(new NodeURL("../../src/frontend/packages/workspace-ui/src/styles.css", import.meta.url), "utf8"));
    const frameRule = stylesheet.nodes.find((node) => node.type === "rule" && node.selector === ".workspace-video-frame");
    const stageRule = stylesheet.nodes.find((node) => node.type === "rule" && node.selector === ".workspace-video-stage");
    expect(frameRule).toBeDefined();
    expect(stageRule).toBeDefined();
    const frameDeclarations = new Map(frameRule.nodes.filter((node) => node.type === "decl")
      .map((node) => [node.prop, node.value.replace(/\s+/g, "")]));
    const stageDeclarations = new Map(stageRule.nodes.filter((node) => node.type === "decl")
      .map((node) => [node.prop, node.value.replace(/\s+/g, "")]));
    expect(stageDeclarations.get("container-type")).toBe("size");
    expect(frameDeclarations.get("width")).toBe("min(100cqw,calc(100cqh*16/9))");
    expect(frameDeclarations.get("height")).toBe("min(100cqh,calc(100cqw*9/16))");
    expect(frameDeclarations.get("aspect-ratio")).toBe("16/9");
    expect(frameDeclarations.get("transition")).toContain("width220ms");
    expect(frameDeclarations.get("transition")).toContain("height220ms");
  });

  it("reveals native controls only after the stage has stopped changing size", async () => {
    let resizeCallback;
    vi.stubGlobal("ResizeObserver", class ResizeObserver {
      constructor(callback) { resizeCallback = callback; }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      callback(0);
      return 1;
    });
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course-one.mp4" />);
    const video = mounted.container.querySelector("video");
    expect(video).not.toHaveAttribute("controls");
    await act(async () => resizeCallback());
    expect(video).not.toHaveAttribute("controls");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
    expect(video).toHaveAttribute("controls");
  });

  it("caps Safari < 16 fallback frame height with aspect-ratio so short split panes never clip native controls", () => {
    const css = readFileSync(
      new NodeURL("../../src/frontend/packages/workspace-ui/src/workspace/ui/workspaceVideoPlayer.css", import.meta.url),
      "utf8",
    );
    const root = postcss.parse(css);
    let hasAspectRatioCap = false;
    let hasStageMaxHeight = false;
    root.walkAtRules("supports", (outer) => {
      if (!outer.params.includes("not (width: 1cqw)")) return;
      outer.walkAtRules("supports", (inner) => {
        if (!inner.params.includes("aspect-ratio: 16 / 9")) return;
        inner.walkRules((rule) => {
          const decls = new Map();
          rule.walkDecls((decl) => decls.set(decl.prop, decl.value.replace(/\s+/g, "")));
          if (rule.selector.includes(".workspace-video-stage") && decls.get("max-height") === "calc(100%-var(--player-control-height))") {
            hasStageMaxHeight = true;
          }
          if (rule.selector.includes(".workspace-video-frame")
            && decls.get("max-height") === "100%"
            && decls.get("padding-top") === "0"
            && decls.get("aspect-ratio") === "16/9") {
            hasAspectRatioCap = true;
          }
        });
      });
    });
    expect(hasStageMaxHeight).toBe(true);
    expect(hasAspectRatioCap).toBe(true);
  });

  it("infers source type only from explicit container extensions instead of hardcoding video/mp4", () => {
    const mp4 = render(<WorkspaceVideoPlayer videoSource="/media/lesson.mp4" />);
    expect(mp4.container.querySelector("source")).toHaveAttribute("type", "video/mp4");
    mp4.unmount();

    const webm = render(<WorkspaceVideoPlayer videoSource="/media/lesson.webm?v=1" />);
    expect(webm.container.querySelector("source")).toHaveAttribute("type", "video/webm");
    webm.unmount();

    const preview = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" />);
    expect(preview.container.querySelector("source")).not.toHaveAttribute("type");
  });

  it("shows calm slow-loading guidance without technical jargon and clears it once media is ready", () => {
    vi.useFakeTimers();
    try {
      const mounted = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" />);
      const video = mounted.container.querySelector("video");
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(550); });
      const loadingStatus = screen.getByRole("status");
      expect(loadingStatus).toHaveTextContent("正在加载视频");
      expect(loadingStatus.textContent).not.toMatch(/readyState|networkState/i);

      act(() => { vi.advanceTimersByTime(6000); });
      expect(screen.getByRole("status")).toHaveTextContent("当前网络较慢");
      expect(screen.getByRole("button", { name: "重试加载" })).toBeVisible();

      mediaState.readyState = 3;
      mediaState.duration = 120;
      fireEvent.canPlay(video);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces media error code on failure and refreshes the source URL with a cache-busting parameter on retry", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview?token=abc#t=10" />);
    const initialVideo = mounted.container.querySelector("video");
    expect(initialVideo.querySelector("source")).toHaveAttribute("src", "/api/videos/s1/v1/preview?token=abc#t=10");

    Object.defineProperty(initialVideo, "error", { configurable: true, value: { code: 4 } });
    fireEvent.error(initialVideo);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("当前浏览器暂不支持该视频源或无权访问");
    expect(alert.textContent).not.toMatch(/readyState|networkState/i);
    const details = alert.querySelector("details");
    expect(details).toBeInTheDocument();
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("媒体错误码：4");

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const retriedVideo = mounted.container.querySelector("video");
    expect(retriedVideo).not.toBe(initialVideo);
    const retriedSrc = retriedVideo.querySelector("source")?.getAttribute("src") ?? "";
    expect(retriedSrc).toMatch(/^\/api\/videos\/s1\/v1\/preview\?token=abc&reload=\d+#t=10$/);
  });

  it("restores the prior playback position after error and retry on the remounted video", () => {
    mediaState.readyState = 1;
    mediaState.duration = 3038;
    const mounted = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={1007.45} resumeScopeKey="actor:a" />);
    const initialVideo = mounted.container.querySelector("video");
    expect(initialVideo.currentTime).toBe(1007.45);

    Object.defineProperty(initialVideo, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(initialVideo);

    mediaState.readyState = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const retriedVideo = mounted.container.querySelector("video");
    expect(retriedVideo).not.toBe(initialVideo);
    expect(retriedVideo.currentTime).toBe(0);

    mediaState.readyState = 1;
    fireEvent.loadedMetadata(retriedVideo);
    expect(retriedVideo.currentTime).toBe(1007.45);
  });

  it("lets a newer explicit seek override a pending retry position and never carries retry position across lesson or actor changes", () => {
    mediaState.readyState = 1;
    mediaState.duration = 3038;
    const mounted = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={1007.45} resumeScopeKey="actor:a" />);
    const initialVideo = mounted.container.querySelector("video");
    expect(initialVideo.currentTime).toBe(1007.45);

    Object.defineProperty(initialVideo, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(initialVideo);
    mediaState.readyState = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));

    // 1) Explicit seek takes priority over the saved retry position.
    mounted.rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        resumeSeconds={1007.45}
        resumeScopeKey="actor:a"
        playerSeekRequest={{ seconds: 42, requestId: "seek-after-retry" }}
      />,
    );
    const retriedVideo = mounted.container.querySelector("video");
    mediaState.readyState = 1;
    fireEvent.loadedMetadata(retriedVideo);
    expect(retriedVideo.currentTime).toBe(42);

    // 2) Switching lesson clears pending retry position so the new lesson starts at 0.
    Object.defineProperty(retriedVideo, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(retriedVideo);
    mediaState.readyState = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v2/preview" resumeScopeKey="actor:a" />);
    const nextLessonVideo = mounted.container.querySelector("video");
    mediaState.readyState = 1;
    fireEvent.loadedMetadata(nextLessonVideo);
    expect(nextLessonVideo.currentTime).toBe(0);

    // 3) Switching actor on the same video uses only the new actor's resumeSeconds, never the old actor's retry time.
    nextLessonVideo.currentTime = 500;
    fireEvent.timeUpdate(nextLessonVideo);
    Object.defineProperty(nextLessonVideo, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(nextLessonVideo);
    mediaState.readyState = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v2/preview" resumeSeconds={12} resumeScopeKey="actor:b" />);
    const actorBVideo = mounted.container.querySelector("video");
    mediaState.readyState = 1;
    fireEvent.loadedMetadata(actorBVideo);
    expect(actorBVideo.currentTime).toBe(12);
  });

  it("preserves explicit seek back to 0s across error and retry instead of reverting to an older resumeSeconds bookmark", () => {
    mediaState.readyState = 4;
    mediaState.duration = 3038;
    const mounted = render(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={1008.47} resumeScopeKey="actor:a" />,
    );
    const initialVideo = mounted.container.querySelector("video");
    expect(initialVideo.currentTime).toBe(1008.47);

    // User natively seeks back to 0s while loaded, then an error occurs (even if browser resets readyState to 0).
    initialVideo.currentTime = 0;
    fireEvent.timeUpdate(initialVideo);
    Object.defineProperty(initialVideo, "error", { configurable: true, value: { code: 2 } });
    mediaState.readyState = 0;
    fireEvent.error(initialVideo);

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const retriedVideo = mounted.container.querySelector("video");
    expect(retriedVideo).not.toBe(initialVideo);
    mediaState.readyState = 4;
    fireEvent.loadedMetadata(retriedVideo);
    expect(retriedVideo.currentTime).toBe(0);
  });

  it("switches actors on a retried ready video without remounting or losing the new actor's resume position", () => {
    mediaState.readyState = 1;
    mediaState.duration = 3038;
    const mounted = render(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={1008.47} resumeScopeKey="actor:a" />,
    );
    const initialVideo = mounted.container.querySelector("video");
    Object.defineProperty(initialVideo, "error", { configurable: true, value: { code: 2 } });
    fireEvent.error(initialVideo);

    mediaState.readyState = 0;
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const retriedVideo = mounted.container.querySelector("video");
    expect(retriedVideo).not.toBe(initialVideo);
    mediaState.readyState = 4;
    fireEvent.loadedMetadata(retriedVideo);
    expect(retriedVideo.currentTime).toBe(1008.47);

    // Switch actor while retried video is already ready: must keep the same video node and seek to actor B's position.
    mounted.rerender(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={12} resumeScopeKey="actor:b" />,
    );
    const afterActorSwitch = mounted.container.querySelector("video");
    expect(afterActorSwitch).toBe(retriedVideo);
    expect(afterActorSwitch.currentTime).toBe(12);

    // Switching to another lesson drops the old retry token on the first render without a stale ?reload= mount.
    mounted.rerender(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v2/preview" resumeSeconds={0} resumeScopeKey="actor:b" />,
    );
    const nextLessonVideo = mounted.container.querySelector("video");
    expect(nextLessonVideo).not.toBe(retriedVideo);
    expect(nextLessonVideo.querySelector("source")).toHaveAttribute("src", "/api/videos/s1/v2/preview");
  });
});
