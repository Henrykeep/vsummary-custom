import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceImagePreview } from "@workspace/workspace/ui/shared/WorkspaceImagePreview";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

const runtime = vi.hoisted(() => ({ resourceUrl: vi.fn((path) => path) }));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: runtime.resourceUrl } }),
}));

const IMAGE_SOURCE = "https://example.com/architecture.jpg";
const FRAME_CONTEXT = { seriesId: "series-a", videoId: "video-a", durationSeconds: 900 };

beforeEach(() => {
  runtime.resourceUrl.mockReset().mockImplementation((path) => path);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function PreviewHarness({ onClose = () => {} }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  return <>
    <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>打开示例图片</button>
    {open ? <WorkspaceImagePreview src={IMAGE_SOURCE} alt="课程架构图" returnFocusRef={triggerRef}
      onClose={() => { setOpen(false); onClose(); }} /> : null}
  </>;
}

function openHarness() {
  render(<PreviewHarness />);
  const trigger = screen.getByRole("button", { name: "打开示例图片" });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole("dialog", { name: "图片预览" }) };
}

describe("shared Markdown image preview", () => {
  it("opens a course frame without seeking or opening its transcript", () => {
    const onSeek = vi.fn();
    const onOpenTranscriptAtTime = vi.fn();
    const onAncestorClick = vi.fn();
    const originalLocation = window.location.href;
    render(<div onClick={onAncestorClick}><WorkspaceMarkdownMessage content="[[IMG:04:50]]"
      noteImageContext={FRAME_CONTEXT} onSeek={onSeek} onOpenTranscriptAtTime={onOpenTranscriptAtTime} /></div>);
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（04:50）" }));
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    expect(dialog).toHaveAccessibleDescription("视频画面（04:50）");
    expect(within(dialog).getByRole("img", { name: "视频画面（04:50）" }))
      .toHaveAttribute("src", "/api/videos/series-a/video-a/frames/290.jpg");
    expect(onSeek).not.toHaveBeenCalled();
    expect(onOpenTranscriptAtTime).not.toHaveBeenCalled();
    expect(onAncestorClick).not.toHaveBeenCalled();
    expect(window.location.href).toBe(originalLocation);
  });

  it("opens an ordinary image without invoking source callbacks or changing the page", () => {
    const onSeek = vi.fn();
    const onOpenTranscriptAtTime = vi.fn();
    const originalLocation = window.location.href;
    render(<WorkspaceMarkdownMessage content={`![课程架构图](${IMAGE_SOURCE})`}
      onSeek={onSeek} onOpenTranscriptAtTime={onOpenTranscriptAtTime} />);
    const trigger = screen.getByRole("button", { name: "放大图片：课程架构图" });
    expect(trigger.closest("a")).toBeNull();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    expect(within(dialog).getByRole("img", { name: "课程架构图" })).toHaveAttribute("src", IMAGE_SOURCE);
    expect(within(dialog).queryByRole("button", { name: /回看/ })).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    expect(onOpenTranscriptAtTime).not.toHaveBeenCalled();
    expect(window.location.href).toBe(originalLocation);
  });

  it.each([
    `[![课程架构图](${IMAGE_SOURCE})](https://example.com/details)`,
    `[**![课程架构图](${IMAGE_SOURCE})**](https://example.com/details)`,
  ])("separates a linked image from its explicit external link: %s", (content) => {
    const onAncestorClick = vi.fn();
    const originalLocation = window.location.href;
    render(<div onClick={onAncestorClick}><WorkspaceMarkdownMessage content={content} /></div>);
    const trigger = screen.getByRole("button", { name: "放大图片：课程架构图" });
    const link = screen.getByRole("link", { name: "打开图片附带链接" });
    expect(trigger.closest("a")).toBeNull();
    expect(link).toHaveAttribute("href", "https://example.com/details");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(link).not.toContainElement(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeInTheDocument();
    expect(onAncestorClick).not.toHaveBeenCalled();
    expect(window.location.href).toBe(originalLocation);
  });

  it("separates a citation-linked image from its explicitly invoked source reference", () => {
    const onOpenCitationReference = vi.fn();
    render(<WorkspaceMarkdownMessage content={`[**![课程架构图](${IMAGE_SOURCE})**](#citation-1)`}
      citations={[{ id: "1", label: "课程出处", source_type: "transcript", slots: [
        { target_type: "video", video_id: "video-a", start_seconds: 290, end_seconds: 300 },
      ] }]} onOpenCitationReference={onOpenCitationReference} />);
    const trigger = screen.getByRole("button", { name: "放大图片：课程架构图" });
    const sourceLink = screen.getByRole("link", { name: "查看图片出处" });
    expect(trigger.closest("a")).toBeNull();
    expect(sourceLink).not.toContainElement(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeInTheDocument();
    expect(onOpenCitationReference).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    fireEvent.click(sourceLink);
    expect(onOpenCitationReference).toHaveBeenCalledOnce();
    expect(onOpenCitationReference).toHaveBeenCalledWith(expect.objectContaining({ videoId: "video-a", seconds: 290, endSeconds: 300 }));
  });

  it("routes a citation-linked image to seek-only without opening its transcript", () => {
    const onOpenCitationReference = vi.fn();
    const onOpenCitationSeek = vi.fn();
    render(<WorkspaceMarkdownMessage content={`[**![课程架构图](${IMAGE_SOURCE})**](#citation-1)`}
      citations={[{ id: "1", label: "课程出处", source_type: "transcript", slots: [
        { target_type: "video", series_id: "series-a", video_id: "video-a", start_seconds: 290, end_seconds: 300 },
      ] }]} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} />);

    fireEvent.click(screen.getByRole("link", { name: "查看图片出处" }));

    expect(onOpenCitationSeek).toHaveBeenCalledOnce();
    expect(onOpenCitationSeek).toHaveBeenCalledWith(expect.objectContaining({
      seriesId: "series-a",
      videoId: "video-a",
      seconds: 290,
      endSeconds: 300,
    }));
    expect(onOpenCitationReference).not.toHaveBeenCalled();
  });

  it.each(["javascript:alert", "data:text/plain,external", "file:///D:/private-image.jpg"])
    ("does not restore a rejected image link scheme: %s", (href) => {
      const originalLocation = window.location.href;
      render(<WorkspaceMarkdownMessage content={`[![课程架构图](${IMAGE_SOURCE})](${href})`} />);
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "放大图片：课程架构图" }));
      expect(within(screen.getByRole("dialog", { name: "图片预览" })).getByRole("img"))
        .toHaveAttribute("src", IMAGE_SOURCE);
      expect(window.location.href).toBe(originalLocation);
    });

  it("preserves ordinary text links without adding an image action", () => {
    render(<WorkspaceMarkdownMessage content="[课程参考](https://example.com/reference)" />);
    expect(screen.getByRole("link", { name: "课程参考" })).toHaveAttribute("href", "https://example.com/reference");
    expect(screen.queryByRole("button", { name: /放大图片/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("reuses the transformed frame resource instead of rebuilding its URL for the preview", () => {
    runtime.resourceUrl.mockImplementation((path) => `https://workspace.example${path}?resource=already-resolved`);
    render(<WorkspaceMarkdownMessage content="[[IMG:04:50]]" noteImageContext={FRAME_CONTEXT} />);
    const resolvedSource = "https://workspace.example/api/videos/series-a/video-a/frames/290.jpg?resource=already-resolved";
    expect(screen.getByRole("img")).toHaveAttribute("src", resolvedSource);
    expect(runtime.resourceUrl).toHaveBeenCalledWith("/api/videos/series-a/video-a/frames/290.jpg");
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（04:50）" }));
    expect(within(screen.getByRole("dialog", { name: "图片预览" })).getByRole("img")).toHaveAttribute("src", resolvedSource);
    expect(runtime.resourceUrl).toHaveBeenCalledOnce();
  });

  it("bounds button zoom between the window fit and three times its size", () => {
    const { dialog } = openHarness();
    const controls = within(dialog);
    const shrink = controls.getByRole("button", { name: "缩小图片" });
    const enlarge = controls.getByRole("button", { name: "放大图片", exact: true });
    expect(shrink).toBeDisabled();
    expect(controls.getByRole("status")).toHaveTextContent("适应窗口");
    for (let stepIndex = 0; stepIndex < 6; stepIndex += 1) fireEvent.click(enlarge);
    expect(controls.getByRole("status")).toHaveTextContent("300%");
    expect(enlarge).toBeDisabled();
    expect(controls.getByRole("img").parentElement).toHaveStyle({ width: "300%", height: "300%" });
    for (let stepIndex = 0; stepIndex < 6; stepIndex += 1) fireEvent.click(shrink);
    expect(controls.getByRole("status")).toHaveTextContent("适应窗口");
    expect(shrink).toBeDisabled();
    expect(enlarge).toBeEnabled();
  });

  it("resets both enlargement and the image viewport scroll position", () => {
    const { dialog } = openHarness();
    const controls = within(dialog);
    const viewport = controls.getByLabelText("图片查看区域，可滚动查看放大后的细节");
    viewport.scrollTo = vi.fn();
    const reset = controls.getByRole("button", { name: "适应窗口" });
    expect(reset).toBeDisabled();
    fireEvent.click(controls.getByRole("button", { name: "放大图片", exact: true }));
    expect(controls.getByRole("status")).toHaveTextContent("150%");
    fireEvent.click(reset);
    expect(controls.getByRole("status")).toHaveTextContent("适应窗口");
    expect(controls.getByRole("img").parentElement).toHaveStyle({ width: "100%", height: "100%" });
    expect(viewport.scrollTo).toHaveBeenCalledWith({ top: 0, left: 0 });
    expect(reset).toBeDisabled();
  });

  it.each(["Escape", "close button"])("closes with %s and restores the original image trigger focus", (method) => {
    render(<WorkspaceMarkdownMessage content={`![课程架构图](${IMAGE_SOURCE})`} />);
    const trigger = screen.getByRole("button", { name: "放大图片：课程架构图" });
    trigger.focus();
    const initialOverflow = document.body.style.overflow;
    fireEvent.click(trigger);
    const close = within(screen.getByRole("dialog", { name: "图片预览" })).getByRole("button", { name: "关闭图片预览" });
    expect(close).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    if (method === "Escape") fireEvent.keyDown(close, { key: "Escape" });
    else fireEvent.click(close);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(document.body.style.overflow).toBe(initialOverflow);
  });

  it("keeps forward and reverse Tab inside the preview", () => {
    const { dialog } = openHarness();
    const controls = within(dialog);
    const close = controls.getByRole("button", { name: "关闭图片预览" });
    const viewport = controls.getByLabelText("图片查看区域，可滚动查看放大后的细节");
    viewport.focus();
    fireEvent.keyDown(viewport, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(viewport).toHaveFocus();
  });

  it("retries a failed enlarged image without changing the original Markdown image", () => {
    render(<WorkspaceMarkdownMessage content={`![课程架构图](${IMAGE_SOURCE})`} />);
    const originalImage = screen.getByRole("img", { name: "课程架构图" });
    fireEvent.click(screen.getByRole("button", { name: "放大图片：课程架构图" }));
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    const enlargedImage = within(dialog).getByRole("img", { name: "课程架构图" });
    fireEvent.error(enlargedImage);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("图片暂时无法加载，原文和学习位置没有改变。");
    expect(within(dialog).queryByRole("img")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "放大图片", exact: true })).toBeDisabled();
    expect(originalImage).toBeInTheDocument();
    expect(originalImage).toHaveAttribute("src", IMAGE_SOURCE);
    fireEvent.click(within(dialog).getByRole("button", { name: "重试加载图片" }));
    const retriedImage = within(dialog).getByRole("img", { name: "课程架构图" });
    expect(retriedImage).not.toBe(enlargedImage);
    expect(retriedImage).toHaveAttribute("src", IMAGE_SOURCE);
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "放大图片", exact: true })).toBeEnabled();
  });

  it.each(["ordinary", "frame"])("keeps an open %s preview stable after a late thumbnail error and returns focus to retry", (imageKind) => {
    const onSeek = vi.fn();
    const frame = imageKind === "frame";
    render(<WorkspaceMarkdownMessage content={frame ? "[[IMG:04:50]]" : `![课程架构图](${IMAGE_SOURCE})`}
      noteImageContext={FRAME_CONTEXT} onSeek={onSeek} />);
    const thumbnail = screen.getByRole("img");
    const trigger = screen.getByRole("button", { name: /放大图片：/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    const controls = within(dialog);
    const previewImage = controls.getByRole("img");
    fireEvent.click(controls.getByRole("button", { name: "放大图片", exact: true }));
    fireEvent.error(thumbnail);
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBe(dialog);
    expect(controls.getByRole("img")).toBe(previewImage);
    expect(controls.getByRole("status")).toHaveTextContent("150%");
    expect(thumbnail).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.keyDown(controls.getByRole("button", { name: "关闭图片预览" }), { key: "Escape" });
    const retry = screen.getByRole("button", { name: "重试加载图片" });
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    expect(screen.getByRole("button", { name: /放大图片：/ })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each([
    ["ordinary", true],
    ["ordinary", false],
    ["frame", true],
    ["frame", false],
  ])("keeps preview retry independent when both %s images fail (thumbnail first: %s)", (imageKind, thumbnailFirst) => {
    const onSeek = vi.fn();
    const frame = imageKind === "frame";
    const mounted = render(<WorkspaceMarkdownMessage content={frame ? "[[IMG:04:50]]" : `![课程架构图](${IMAGE_SOURCE})`}
      noteImageContext={FRAME_CONTEXT} onSeek={onSeek} />);
    const thumbnail = screen.getByRole("img");
    const source = thumbnail.getAttribute("src");
    fireEvent.click(screen.getByRole("button", { name: /放大图片：/ }));
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    const previewImage = within(dialog).getByRole("img");
    if (thumbnailFirst) {
      fireEvent.error(thumbnail);
      fireEvent.error(previewImage);
    } else {
      fireEvent.error(previewImage);
      fireEvent.error(thumbnail);
    }
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBe(dialog);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("图片暂时无法加载，原文和学习位置没有改变。");
    const thumbnailRetry = within(mounted.container).getByRole("button", { name: "重试加载图片" });
    fireEvent.click(within(dialog).getByRole("button", { name: "重试加载图片" }));
    expect(within(dialog).getByRole("img")).not.toBe(previewImage);
    expect(within(dialog).getByRole("img")).toHaveAttribute("src", source);
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(thumbnailRetry).toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭图片预览" }));
    expect(thumbnailRetry).toHaveFocus();
    fireEvent.click(thumbnailRetry);
    expect(screen.getByRole("img")).toHaveAttribute("src", source);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each([false, true])("closes the previous preview when its %s frame resource changes", (frame) => {
    const content = frame ? "[[IMG:04:50]]" : `![课程架构图](${IMAGE_SOURCE})`;
    const mounted = render(<WorkspaceMarkdownMessage content={content} noteImageContext={FRAME_CONTEXT} />);
    fireEvent.click(screen.getByRole("button", { name: /放大图片：/ }));
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeInTheDocument();
    const nextSource = frame ? "/api/videos/series-a/video-b/frames/290.jpg" : "https://example.com/new.jpg";
    mounted.rerender(<WorkspaceMarkdownMessage content={frame ? content : `![新的架构图](${nextSource})`}
      noteImageContext={{ ...FRAME_CONTEXT, videoId: "video-b" }} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("src", nextSource);
    fireEvent.click(screen.getByRole("button", { name: /放大图片：/ }));
    expect(within(screen.getByRole("dialog", { name: "图片预览" })).getByRole("img")).toHaveAttribute("src", nextSource);
  });

  it.each([false, true])("uses the source callback priority for inline and preview actions (transcript available: %s)", (transcriptAvailable) => {
    const onSeek = vi.fn();
    const onOpenTranscriptAtTime = vi.fn();
    render(<WorkspaceMarkdownMessage content="[[IMG:04:50]]" noteImageContext={FRAME_CONTEXT} onSeek={onSeek}
      onOpenTranscriptAtTime={transcriptAvailable ? onOpenTranscriptAtTime : null} />);
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（04:50）" }));
    expect(onSeek).not.toHaveBeenCalled();
    expect(onOpenTranscriptAtTime).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog", { name: "图片预览" })).getByRole("button", { name: "回看 04:50 对应片段" }));
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "回看对应片段" }));
    const preferred = transcriptAvailable ? onOpenTranscriptAtTime : onSeek;
    const unused = transcriptAvailable ? onSeek : onOpenTranscriptAtTime;
    expect(preferred).toHaveBeenCalledTimes(2);
    expect(preferred).toHaveBeenNthCalledWith(1, { seconds: 290 });
    expect(preferred).toHaveBeenNthCalledWith(2, { seconds: 290 });
    expect(unused).not.toHaveBeenCalled();
  });

  it("keeps the explicit source action available when only the enlarged frame fails", () => {
    const onSeek = vi.fn();
    render(<WorkspaceMarkdownMessage content="[[IMG:04:50]]" noteImageContext={FRAME_CONTEXT} onSeek={onSeek} />);
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（04:50）" }));
    const dialog = screen.getByRole("dialog", { name: "图片预览" });
    fireEvent.error(within(dialog).getByRole("img"));
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "回看 04:50 对应片段" }));
    expect(onSeek).toHaveBeenCalledOnce();
    expect(onSeek).toHaveBeenCalledWith({ seconds: 290 });
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
  });
});
