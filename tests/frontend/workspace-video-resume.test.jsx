import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";

vi.mock("@workspace/workspace/ui/useNativeFullscreenSubtitles", () => ({ useNativeFullscreenSubtitles: () => false }));
vi.mock("@workspace/workspace/ui/WorkspaceSubtitleDisplay", () => ({ WorkspaceSubtitleDisplay: () => null }));

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("video explicit seek and resume priority", () => {
  it("restores a new actor on the same media without autoplay or reusing the old resume marker", () => {
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={84} resumeScopeKey="workspace:first" />);
    const video = mounted.container.querySelector("video");
    expect(video.currentTime).toBe(84);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={12} resumeScopeKey="workspace:second" />);
    expect(video.currentTime).toBe(12);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("prioritizes a fresh seek over an older resume when metadata arrives", () => {
    const request = { seconds: 42, requestId: "new" };
    const onSeekApplied = vi.fn();
    const onTimeUpdate = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={request} resumeSeconds={84} onSeekApplied={onSeekApplied} onTimeUpdate={onTimeUpdate} />);
    const video = mounted.container.querySelector("video");
    expect(onSeekApplied).not.toHaveBeenCalled();
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(42);
    expect(onSeekApplied).toHaveBeenCalledExactlyOnceWith(request, 42);
    expect(onTimeUpdate).toHaveBeenCalledExactlyOnceWith(42);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={null} resumeSeconds={84} />);
    expect(video.currentTime).toBe(42);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it("prioritizes a seek even when media is immediately ready", () => {
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(1);
    const { container } = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={{ seconds: 42 }} resumeSeconds={84} />);
    expect(container.querySelector("video").currentTime).toBe(42);
  });

  it("uses the latest pending resume and restores without autoplay", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={84} />);
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={95} />);
    const video = mounted.container.querySelector("video");
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(95);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    video.currentTime = 103;
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={105} />);
    expect(video.currentTime).toBe(103);
  });

  it("reports the applied clamped position rather than the invalid requested position", () => {
    vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(60);
    const onSeekApplied = vi.fn();
    const request = { seconds: 500 };
    const { container } = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={request} onSeekApplied={onSeekApplied} />);
    fireEvent.loadedMetadata(container.querySelector("video"));
    expect(container.querySelector("video").currentTime).toBe(60);
    expect(onSeekApplied).toHaveBeenCalledExactlyOnceWith(request, 60);
  });

  it("drops pending listeners on unmount without marking the seek as consumed", () => {
    const onSeekApplied = vi.fn();
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" playerSeekRequest={{ seconds: 42 }} onSeekApplied={onSeekApplied} />);
    const video = mounted.container.querySelector("video");
    mounted.unmount();
    fireEvent.loadedMetadata(video);
    expect(onSeekApplied).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  it("lets a new seek to zero override an existing bookmark", () => {
    const mounted = render(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={84} />);
    const video = mounted.container.querySelector("video");
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(84);
    const onSeekApplied = vi.fn();
    mounted.rerender(<WorkspaceVideoPlayer videoSource="/course.mp4" resumeSeconds={84} playerSeekRequest={{ seconds: 0 }} onSeekApplied={onSeekApplied} />);
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(0);
    expect(onSeekApplied).toHaveBeenCalledWith({ seconds: 0 }, 0);
  });
});
