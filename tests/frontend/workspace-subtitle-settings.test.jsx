import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SUBTITLE_STYLE, WorkspaceNativeSubtitleSettings } from "@workspace/workspace/ui/WorkspaceNativeSubtitleSettings";
import { WorkspaceSubtitleDisplay } from "@workspace/workspace/ui/WorkspaceSubtitleDisplay";

const initialStyle = { color: "#ffffff", backgroundColor: "#111827", fontScale: 4.2, position: 82 };
const makeProps = () => ({ subtitlesEnabled: true, onSubtitlesEnabledChange: vi.fn(), followOverviewPlayback: false,
  onFollowOverviewPlaybackChange: vi.fn(), style: initialStyle, onStyleChange: vi.fn() });

afterEach(cleanup);

async function openSettings(props = makeProps()) {
  render(<WorkspaceNativeSubtitleSettings {...props} />);
  const trigger = screen.getByRole("button", { name: "字幕设置", exact: true });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "字幕设置", exact: true });
  return { trigger, dialog, props };
}

describe("subtitle settings accessibility and callbacks", () => {
  it("names the direct entry, focuses the non-modal panel and restores its trigger on Escape", async () => {
    const { trigger, dialog } = await openSettings();
    expect(trigger).toHaveTextContent("字幕");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-controls", dialog.id);
    expect(dialog).not.toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveFocus();
    expect(screen.getByRole("button", { name: "关闭字幕设置" })).toBeVisible();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("exposes every original control and preserves the exact change callbacks", async () => {
    const { props } = await openSettings();
    fireEvent.click(screen.getByRole("button", { name: "显示或隐藏字幕" }));
    expect(props.onSubtitlesEnabledChange).toHaveBeenCalledExactlyOnceWith(false);
    fireEvent.click(screen.getByRole("button", { name: "原文跟随播放" }));
    expect(props.onFollowOverviewPlaybackChange).toHaveBeenCalledExactlyOnceWith(true);
    fireEvent.change(screen.getByLabelText("字幕文字颜色"), { target: { value: "#ffff00" } });
    expect(props.onStyleChange).toHaveBeenLastCalledWith({ ...initialStyle, color: "#ffff00" });
    fireEvent.change(screen.getByLabelText("字幕背景颜色"), { target: { value: "#000000" } });
    expect(props.onStyleChange).toHaveBeenLastCalledWith({ ...initialStyle, backgroundColor: "#000000" });
    fireEvent.change(screen.getByRole("slider", { name: "字幕字体大小" }), { target: { value: "5.5" } });
    expect(props.onStyleChange).toHaveBeenLastCalledWith({ ...initialStyle, fontScale: 5.5 });
    fireEvent.change(screen.getByRole("slider", { name: "字幕位置" }), { target: { value: "50" } });
    expect(props.onStyleChange).toHaveBeenLastCalledWith({ ...initialStyle, position: 50 });
    fireEvent.click(screen.getByRole("button", { name: "恢复默认字幕样式" }));
    expect(props.onStyleChange).toHaveBeenLastCalledWith(DEFAULT_SUBTITLE_STYLE);
  });

  it("leaves the panel at the end of Tab order and returns its entry without trapping the page", async () => {
    const { trigger, dialog } = await openSettings();
    const reset = screen.getByRole("button", { name: "恢复默认字幕样式" });
    reset.focus();
    fireEvent.keyDown(reset, { key: "Tab" });
    expect(dialog).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("does not dismiss when a slider drag ends outside, but closes on an outside gesture", async () => {
    const { dialog } = await openSettings();
    const slider = screen.getByRole("slider", { name: "字幕位置" });
    fireEvent.pointerDown(slider);
    fireEvent.pointerUp(document.body);
    expect(dialog).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(dialog).not.toBeInTheDocument();
  });

  it("supports the externally anchored entry and explicit close focus", async () => {
    function Controlled() {
      const anchor = useRef(null), [open, setOpen] = useState(false);
      return <><button ref={anchor} onClick={() => setOpen(true)}>外部字幕入口</button>
        <WorkspaceNativeSubtitleSettings {...makeProps()} hideTrigger anchorRef={anchor} open={open} onOpenChange={setOpen} /></>;
    }
    render(<Controlled />);
    const anchor = screen.getByRole("button", { name: "外部字幕入口" });
    fireEvent.click(anchor);
    expect(await screen.findByRole("dialog", { name: "字幕设置" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "字幕设置", exact: true })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭字幕设置" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(anchor).toHaveFocus();
  });
});

describe("subtitle overlay responsive sizing and coarse-pointer drag handle", () => {
  it("handles containerHeight=0, compact (<300), and exact 299/300 boundary while separating transparent drag handle from compact visual pill", () => {
    let resizeCallback;
    const origResizeObserver = globalThis.ResizeObserver;
    let currentHeight = 0;
    vi.stubGlobal("ResizeObserver", class ResizeObserver {
      constructor(cb) { resizeCallback = cb; }
      observe() {}
      disconnect() {}
    });
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
      width: 280,
      height: currentHeight,
      top: 0,
      left: 0,
      bottom: currentHeight,
      right: 280,
    }));

    try {
      const track = Object.assign(new EventTarget(), { activeCues: [{ text: "字幕测试文本" }] });
      const trackEl = Object.assign(new EventTarget(), { track });
      const videoRef = { current: new EventTarget() };
      const subtitleTrackRef = { current: trackEl };
      const onPositionChange = vi.fn();

      render(
        <WorkspaceSubtitleDisplay
          videoRef={videoRef}
          subtitleTrackRef={subtitleTrackRef}
          subtitleSource="/subtitles.vtt"
          mediaSource="/video.mp4"
          enabled
          style={{ ...DEFAULT_SUBTITLE_STYLE, onPositionChange }}
        />,
      );

      const handle = screen.getByRole("button", { name: "拖动调整字幕位置" });
      const pill = handle.querySelector(".workspace-subtitle-pill");
      expect(handle.className).toContain("workspace-subtitle-drag-handle");
      expect(handle.className).toContain("bg-transparent");
      expect(handle.style.backgroundColor).toBe("");
      expect(handle.style.top).toBe("");
      expect(handle.style.getPropertyValue("--subtitle-position")).toBe("82%");
      expect(pill).not.toBeNull();

      // containerHeight = 0 stays on desktop defaults until measured
      expect(pill.style.fontSize).toBe("14px");
      expect(pill.className).toContain("leading-relaxed");
      expect(handle.className).toContain("max-w-[78%]");

      // compact frame (160px) uses 11px floor and tighter visual pill while outer handle stays transparent
      currentHeight = 160;
      act(() => { resizeCallback(); });
      expect(pill.style.fontSize).toBe("11px");
      expect(pill.className).toContain("leading-snug");
      expect(pill.style.backgroundColor).toBe("rgb(17, 24, 39)");
      expect(handle.className).toContain("max-w-[88%]");

      // exact 299 / 300 boundary
      currentHeight = 299;
      act(() => { resizeCallback(); });
      expect(parseFloat(pill.style.fontSize)).toBeCloseTo(299 * 0.042, 2);
      expect(pill.className).toContain("leading-snug");
      expect(handle.className).toContain("max-w-[88%]");

      currentHeight = 300;
      act(() => { resizeCallback(); });
      expect(pill.style.fontSize).toBe("14px");
      expect(pill.className).toContain("leading-relaxed");
      expect(handle.className).toContain("max-w-[78%]");

      currentHeight = 500;
      act(() => { resizeCallback(); });
      expect(parseFloat(pill.style.fontSize)).toBeCloseTo(21, 1);
      expect(pill.className).toContain("leading-relaxed");
      expect(handle.className).toContain("max-w-[78%]");

      // dragging on the outer handle repositions subtitle, clamps to [8, 92], and stops cleanly on pointercancel
      currentHeight = 200;
      act(() => { resizeCallback(); });
      fireEvent.pointerDown(handle, { clientY: 164 });
      fireEvent.pointerMove(window, { clientY: 124 });
      expect(onPositionChange).toHaveBeenLastCalledWith(62);
      fireEvent.pointerMove(window, { clientY: -200 });
      expect(onPositionChange).toHaveBeenLastCalledWith(8);
      fireEvent.pointerCancel(window);
      onPositionChange.mockClear();
      fireEvent.pointerMove(window, { clientY: 180 });
      expect(onPositionChange).not.toHaveBeenCalled();
    } finally {
      rectSpy.mockRestore();
      vi.stubGlobal("ResizeObserver", origResizeObserver);
    }
  });
});
