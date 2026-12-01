import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SUBTITLE_STYLE, WorkspaceNativeSubtitleSettings } from "@workspace/workspace/ui/WorkspaceNativeSubtitleSettings";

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
