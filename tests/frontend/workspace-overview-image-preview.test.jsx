import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";

const runtime = vi.hoisted(() => ({ api: { resourceUrl: vi.fn() }, fetch: vi.fn() }));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: runtime.api }),
}));

const IMAGE_SOURCE = "/api/series-one/video-one/screenshots/chapter-one.jpg";
const IMAGE_ALT = "反馈系统 视频截图";

function createSummary(chapterOverrides = {}, summaryOverrides = {}) {
  return {
    title: "反馈系统课程",
    core_problem: "如何从原文理解系统反馈？",
    key_takeaways: [],
    chapters: [{
      id: "chapter-one",
      title: "反馈系统",
      start_seconds: 10,
      end_seconds: 90,
      summary: "本章描述反馈系统。",
      key_points: [],
      transcript_segments: [],
      image_url: IMAGE_SOURCE,
      image_timestamp_seconds: 23.75,
      ...chapterOverrides,
    }],
    ...summaryOverrides,
  };
}

function renderOverview({ summary = createSummary(), onSeek, contentScopeId = "video-one", ...props } = {}) {
  return render(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId={contentScopeId} onSeek={onSeek} {...props} />);
}

function openPreview(alt = IMAGE_ALT) {
  const trigger = screen.getByRole("button", { name: `放大图片：${alt}` });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "图片预览" });
  return { trigger, dialog, controls: within(dialog) };
}

beforeEach(() => {
  runtime.api.resourceUrl = vi.fn((path) => path);
  runtime.fetch.mockReset().mockImplementation(() => { throw new Error("Unexpected network request in overview image preview test"); });
  vi.stubGlobal("fetch", runtime.fetch);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(runtime.fetch).not.toHaveBeenCalled();
});

describe("overview chapter image preview integration", () => {
  it.each([
    { seekAvailable: true, timestamp: 23.75 },
    { seekAvailable: true, timestamp: undefined },
    { seekAvailable: false, timestamp: 23.75 },
    { seekAvailable: false, timestamp: undefined },
  ])("opens images without seeking (seek available: $seekAvailable, timestamp: $timestamp)", ({ seekAvailable, timestamp }) => {
    const onSeek = vi.fn();
    const onFollowOverviewPlaybackChange = vi.fn();
    const onAncestorClick = vi.fn();
    const originalLocation = window.location.href;
    render(<div onClick={onAncestorClick}><WorkspaceOverviewContent ui={{}}
      summary={createSummary({ image_timestamp_seconds: timestamp })} contentScopeId="video-one"
      onSeek={seekAvailable ? onSeek : null} onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange} /></div>);
    const sourceAvailable = seekAvailable && Number.isFinite(timestamp);
    expect(Boolean(screen.queryByRole("button", { name: "回看对应片段" }))).toBe(sourceAvailable);
    const { trigger, dialog, controls } = openPreview();
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveClass("workspace-markdown-image-trigger");
    expect(trigger).toHaveAttribute("title", "放大查看章节截图");
    expect(trigger.querySelector("img")).toHaveClass("h-auto", "object-contain");
    expect(trigger.querySelector("img")).not.toHaveClass("aspect-video", "object-cover");
    expect(within(trigger).getByText("放大")).toHaveAttribute("aria-hidden", "true");
    expect(trigger.parentElement.closest("button")).toBeNull();
    expect(trigger.closest("[data-reading-ui]")).not.toBeNull();
    expect(dialog).toHaveAccessibleDescription(IMAGE_ALT);
    expect(controls.getByRole("img", { name: IMAGE_ALT })).toHaveAttribute("src", IMAGE_SOURCE);
    expect(Boolean(controls.queryByRole("button", { name: /^回看 .* 对应片段$/ }))).toBe(sourceAvailable);
    expect(onSeek).not.toHaveBeenCalled();
    expect(onFollowOverviewPlaybackChange).not.toHaveBeenCalled();
    expect(onAncestorClick).not.toHaveBeenCalled();
    expect(window.location.href).toBe(originalLocation);
  });

  it.each([
    { action: "inline", timestamp: 0 },
    { action: "inline", timestamp: 23.75 },
    { action: "inline", timestamp: 290 },
    { action: "footer", timestamp: 0 },
    { action: "footer", timestamp: 23.75 },
    { action: "footer", timestamp: 290 },
  ])("seeks exactly once from the $action action at $timestamp seconds", ({ action, timestamp }) => {
    const onSeek = vi.fn();
    const onAncestorClick = vi.fn();
    render(<div onClick={onAncestorClick}><WorkspaceOverviewContent ui={{}}
      summary={createSummary({ image_timestamp_seconds: timestamp })} onSeek={onSeek} /></div>);
    let trigger;
    if (action === "footer") {
      const preview = openPreview();
      trigger = preview.trigger;
      expect(onSeek).not.toHaveBeenCalled();
      fireEvent.click(preview.controls.getByRole("button", { name: /^回看 .* 对应片段$/ }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: "回看对应片段" }));
    }
    expect(onSeek).toHaveBeenCalledExactlyOnceWith({ seconds: timestamp, endSeconds: timestamp, chapterTitle: "反馈系统",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", chapterId: "chapter-one", segmentIndex: null,
        content: JSON.stringify(createSummary({ image_timestamp_seconds: timestamp })) }) });
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(onAncestorClick).not.toHaveBeenCalled();
    if (trigger) expect(trigger).toHaveFocus();
  });

  it.each([undefined, null, NaN, Infinity, -1, "23.75"])("keeps an invalid screenshot timestamp preview-only: %s", (timestamp) => {
    const onSeek = vi.fn();
    renderOverview({ summary: createSummary({ image_timestamp_seconds: timestamp }), onSeek });
    expect(screen.queryByRole("button", { name: "回看对应片段" })).not.toBeInTheDocument();
    const { controls } = openPreview();
    expect(controls.queryByRole("button", { name: /回看/ })).not.toBeInTheDocument();
    expect(controls.getByRole("img")).toHaveAttribute("src", IMAGE_SOURCE);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each(["Escape", "close button"])("restores the screenshot trigger focus after %s", (method) => {
    const onSeek = vi.fn();
    renderOverview({ onSeek });
    const initialOverflow = document.body.style.overflow;
    const { trigger, controls } = openPreview();
    const close = controls.getByRole("button", { name: "关闭图片预览" });
    expect(close).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");
    if (method === "Escape") fireEvent.keyDown(close, { key: "Escape" });
    else fireEvent.click(close);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(document.body.style.overflow).toBe(initialOverflow);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("keeps Tab navigation inside the shared preview including its source footer", () => {
    renderOverview({ onSeek: vi.fn() });
    const { controls } = openPreview();
    const close = controls.getByRole("button", { name: "关闭图片预览" });
    const source = controls.getByRole("button", { name: /^回看 .* 对应片段$/ });
    source.focus();
    fireEvent.keyDown(source, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(source).toHaveFocus();
  });

  it("resolves the screenshot once and reuses it for zoom, retry, close and reopen", () => {
    const resolvedSource = `https://media.example${IMAGE_SOURCE}?resource=already-resolved`;
    runtime.api.resourceUrl.mockImplementation((path) => `https://media.example${path}?resource=already-resolved`);
    const onSeek = vi.fn();
    renderOverview({ onSeek });
    const thumbnail = screen.getByRole("img", { name: IMAGE_ALT });
    expect(thumbnail).toHaveAttribute("src", resolvedSource);
    const { controls } = openPreview();
    expect(controls.getByRole("img")).toHaveAttribute("src", resolvedSource);
    fireEvent.click(controls.getByRole("button", { name: "放大图片", exact: true }));
    fireEvent.error(controls.getByRole("img"));
    fireEvent.click(controls.getByRole("button", { name: "重试加载图片" }));
    expect(controls.getByRole("img")).toHaveAttribute("src", resolvedSource);
    fireEvent.click(controls.getByRole("button", { name: "关闭图片预览" }));
    expect(openPreview().controls.getByRole("img")).toHaveAttribute("src", resolvedSource);
    expect(runtime.api.resourceUrl).toHaveBeenCalledExactlyOnceWith(IMAGE_SOURCE);
    expect(thumbnail).toHaveAttribute("src", resolvedSource);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("closes an open preview when the raw screenshot changes even with the same summary object", () => {
    const summary = createSummary();
    const onSeek = vi.fn();
    const mounted = renderOverview({ summary, onSeek });
    const { controls } = openPreview();
    fireEvent.click(controls.getByRole("button", { name: "放大图片", exact: true }));
    fireEvent.error(controls.getByRole("img"));
    const nextSource = "/api/series-one/video-one/screenshots/replaced.jpg";
    summary.chapters[0].image_url = nextSource;
    mounted.rerender(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="video-one" onSeek={onSeek} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("src", nextSource);
    const next = openPreview();
    expect(next.controls.getByRole("img")).toHaveAttribute("src", nextSource);
    expect(next.controls.getByRole("status")).toHaveTextContent("适应窗口");
    expect(next.controls.queryByRole("alert")).not.toBeInTheDocument();
    expect(runtime.api.resourceUrl).toHaveBeenCalledTimes(2);
    expect(runtime.api.resourceUrl).toHaveBeenNthCalledWith(1, IMAGE_SOURCE);
    expect(runtime.api.resourceUrl).toHaveBeenNthCalledWith(2, nextSource);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("closes a previous preview when the resource resolver changes its resolved source", () => {
    const summary = createSummary();
    const onSeek = vi.fn();
    const mounted = renderOverview({ summary, onSeek });
    openPreview();
    const nextResolver = vi.fn((path) => `https://next-media.example${path}`);
    runtime.api.resourceUrl = nextResolver;
    mounted.rerender(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="video-one" onSeek={onSeek} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("src", `https://next-media.example${IMAGE_SOURCE}`);
    expect(openPreview().controls.getByRole("img")).toHaveAttribute("src", `https://next-media.example${IMAGE_SOURCE}`);
    expect(nextResolver).toHaveBeenCalledExactlyOnceWith(IMAGE_SOURCE);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it.each(["summary", "content scope"])("does not carry a preview into a different %s with the same image URL", (change) => {
    const summary = createSummary();
    const previousSeek = vi.fn();
    const nextSeek = vi.fn();
    const mounted = renderOverview({ summary, onSeek: previousSeek });
    const previous = openPreview();
    fireEvent.click(previous.controls.getByRole("button", { name: "放大图片", exact: true }));
    const nextSummary = change === "summary" ? createSummary({}, { title: "另一门使用相同截图的课程" }) : summary;
    const nextScope = change === "content scope" ? "video-two" : "video-one";
    mounted.rerender(<WorkspaceOverviewContent ui={{}} summary={nextSummary} contentScopeId={nextScope} onSeek={nextSeek} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("src", IMAGE_SOURCE);
    const next = openPreview();
    expect(next.controls.getByRole("status")).toHaveTextContent("适应窗口");
    fireEvent.click(next.controls.getByRole("button", { name: /^回看 .* 对应片段$/ }));
    expect(previousSeek).not.toHaveBeenCalled();
    expect(nextSeek).toHaveBeenCalledExactlyOnceWith({ seconds: 23.75, endSeconds: 23.75, chapterTitle: "反馈系统",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", chapterId: "chapter-one", segmentIndex: null }) });
  });

  it.each(["summary removed", "image removed"])("unmounts the old preview when its %s", (change) => {
    const summary = createSummary();
    const onSeek = vi.fn();
    const mounted = renderOverview({ summary, onSeek });
    const initialOverflow = document.body.style.overflow;
    openPreview();
    const nextSummary = change === "summary removed" ? null : createSummary({ image_url: null });
    mounted.rerender(<WorkspaceOverviewContent ui={{}} summary={nextSummary} contentScopeId="video-one" onSeek={onSeek} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /放大图片：/ })).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe(initialOverflow);
    mounted.rerender(<WorkspaceOverviewContent ui={{}} summary={summary} contentScopeId="video-one" onSeek={onSeek} />);
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("src", IMAGE_SOURCE);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("contains a failed preview and retries the same source without changing the thumbnail or seeking", () => {
    const onSeek = vi.fn();
    renderOverview({ onSeek });
    const thumbnail = screen.getByRole("img");
    const { trigger, dialog, controls } = openPreview();
    const enlargedImage = controls.getByRole("img");
    fireEvent.error(enlargedImage);
    fireEvent.error(thumbnail);
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBe(dialog);
    expect(controls.getByRole("alert")).toHaveTextContent("图片暂时无法加载，原文和学习位置没有改变。");
    expect(controls.queryByRole("img")).not.toBeInTheDocument();
    expect(controls.getByRole("button", { name: "放大图片", exact: true })).toBeDisabled();
    expect(thumbnail).toBeInTheDocument();
    expect(thumbnail).toHaveAttribute("src", IMAGE_SOURCE);
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(controls.getByRole("button", { name: "重试加载图片" }));
    expect(controls.getByRole("img")).not.toBe(enlargedImage);
    expect(controls.getByRole("img")).toHaveAttribute("src", IMAGE_SOURCE);
    expect(controls.queryByRole("alert")).not.toBeInTheDocument();
    expect(controls.getByRole("button", { name: "放大图片", exact: true })).toBeEnabled();
    fireEvent.click(controls.getByRole("button", { name: "关闭图片预览" }));
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("button", { name: "回看对应片段" })).toBeEnabled();
    expect(runtime.api.resourceUrl).toHaveBeenCalledExactlyOnceWith(IMAGE_SOURCE);
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("keeps the enlarged image stable after a late thumbnail failure", () => {
    const onSeek = vi.fn();
    renderOverview({ onSeek });
    const thumbnail = screen.getByRole("img");
    const { trigger, dialog, controls } = openPreview();
    const enlargedImage = controls.getByRole("img");
    fireEvent.click(controls.getByRole("button", { name: "放大图片", exact: true }));
    fireEvent.error(thumbnail);
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBe(dialog);
    expect(controls.getByRole("img")).toBe(enlargedImage);
    expect(controls.getByRole("status")).toHaveTextContent("150%");
    fireEvent.keyDown(controls.getByRole("button", { name: "关闭图片预览" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("keeps an explicit source action available when the enlarged image fails", () => {
    const onSeek = vi.fn();
    renderOverview({ onSeek });
    const { controls } = openPreview();
    fireEvent.error(controls.getByRole("img"));
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(controls.getByRole("button", { name: /^回看 .* 对应片段$/ }));
    expect(onSeek).toHaveBeenCalledExactlyOnceWith({ seconds: 23.75, endSeconds: 23.75, chapterTitle: "反馈系统",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", chapterId: "chapter-one", segmentIndex: null }) });
    expect(screen.queryByRole("dialog", { name: "图片预览" })).not.toBeInTheDocument();
  });

  it("uses the selected screenshot's exact chapter target instead of another chapter or its range", () => {
    const summary = createSummary();
    summary.chapters.push({ ...summary.chapters[0], id: "chapter-two", title: "控制边界", start_seconds: 300, end_seconds: 400,
      image_url: "/api/series-one/video-one/screenshots/chapter-two.jpg", image_timestamp_seconds: 318.125 });
    const onSeek = vi.fn();
    renderOverview({ summary, onSeek });
    const { controls } = openPreview("控制边界 视频截图");
    expect(controls.getByRole("img")).toHaveAttribute("src", summary.chapters[1].image_url);
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(controls.getByRole("button", { name: /^回看 .* 对应片段$/ }));
    expect(onSeek).toHaveBeenCalledExactlyOnceWith({ seconds: 318.125, endSeconds: 318.125, chapterTitle: "控制边界",
      readingReturn: expect.objectContaining({ kind: "overview-reading-return", chapterId: "chapter-two", segmentIndex: null }) });
    expect(runtime.api.resourceUrl).toHaveBeenCalledTimes(2);
  });
});
