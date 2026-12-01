import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyToClipboardButton } from "@workspace/workspace/ui/shared/CopyToClipboardButton";
import { copyText } from "@workspace/workspace/ui/shared/clipboard";

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");

function clipboard(value) { Object.defineProperty(navigator, "clipboard", { configurable: true, value }); }
function execCommand(value) { Object.defineProperty(document, "execCommand", { configurable: true, value }); }

afterEach(() => {
  cleanup();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else delete navigator.clipboard;
  if (originalExecCommand) Object.defineProperty(document, "execCommand", originalExecCommand);
  else delete document.execCommand;
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

describe("clipboard feedback and retries", () => {
  it("shows a generic, announced failure and supports retrying the same complete text", async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error("private-browser-error://internal")) .mockResolvedValueOnce();
    clipboard({ writeText });
    render(<CopyToClipboardButton text={"完整正文\n\n标签：采样"} />);
    const button = screen.getByRole("button", { name: "复制" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button.querySelector('[aria-live="polite"]')).toHaveTextContent("复制失败，重试"));
    expect(screen.getByRole("button", { name: "复制失败，重试" })).toHaveFocus();
    expect(document.body).not.toHaveTextContent("private-browser-error");
    fireEvent.click(button);
    await waitFor(() => expect(button.querySelector('[aria-live="polite"]')).toHaveTextContent("已复制"));
    expect(writeText.mock.calls).toEqual([["完整正文\n\n标签：采样"], ["完整正文\n\n标签：采样"]]);
  });

  it("does not issue duplicate writes while a request is pending", async () => {
    let resolve;
    const writeText = vi.fn(() => new Promise((done) => { resolve = done; }));
    clipboard({ writeText });
    render(<CopyToClipboardButton text="一次复制" />);
    const button = screen.getByRole("button", { name: "复制" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(writeText).toHaveBeenCalledTimes(1);
    await act(async () => resolve());
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(button).toHaveAccessibleName("已复制");
  });

  it("does not display an older copy result when streamed content changes", async () => {
    let resolve;
    clipboard({ writeText: vi.fn(() => new Promise((done) => { resolve = done; })) });
    const view = render(<CopyToClipboardButton text="前一段" />);
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    view.rerender(<CopyToClipboardButton text="前一段。后来补充的正文。" />);
    await act(async () => resolve());
    expect(screen.getByRole("button", { name: "复制" })).toHaveAttribute("aria-busy", "false");
    expect(screen.queryByRole("button", { name: "已复制" })).not.toBeInTheDocument();
  });

  it("ignores a pending request after unmount", async () => {
    let reject;
    clipboard({ writeText: vi.fn(() => new Promise((_, fail) => { reject = fail; })) });
    const view = render(<CopyToClipboardButton text="正文" />);
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    view.unmount();
    await act(async () => reject(new Error("not available")));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("legacy clipboard fallback reports the actual result", () => {
  it.each([false, undefined])("rejects an unavailable or unsuccessful fallback (%s) and cleans up", async (result) => {
    clipboard(undefined);
    execCommand(result === undefined ? undefined : vi.fn(() => result));
    await expect(copyText("不可丢失的正文")).rejects.toThrow("Clipboard copy failed");
    expect(document.querySelector("textarea[readonly]")).toBeNull();
  });

  it("cleans up and restores focus even when the fallback throws", async () => {
    clipboard(undefined);
    execCommand(vi.fn(() => { throw new Error("not supported"); }));
    render(<button>复制来源</button>);
    const button = screen.getByRole("button");
    button.focus();
    await expect(copyText("正文")).rejects.toThrow("not supported");
    expect(document.querySelector("textarea[readonly]")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("copies the complete text and restores the original selection and focus", async () => {
    clipboard(undefined);
    const command = vi.fn(() => {
      expect(document.querySelector("textarea[readonly]")).toHaveValue("完整内容\n第二段");
      return true;
    });
    execCommand(command);
    render(<><p>原有选中的文字</p><button>复制来源</button></>);
    const button = screen.getByRole("button");
    button.focus();
    const range = document.createRange();
    range.selectNodeContents(screen.getByText("原有选中的文字"));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    expect(window.getSelection().toString()).toBe("原有选中的文字");
    await expect(copyText("完整内容\n第二段")).resolves.toBeUndefined();
    expect(command).toHaveBeenCalledExactlyOnceWith("copy");
    expect(button).toHaveFocus();
    expect(window.getSelection().toString()).toBe("原有选中的文字");
    expect(document.querySelector("textarea[readonly]")).toBeNull();
  });

  it("exposes a false fallback result in the same retryable button", async () => {
    clipboard(undefined);
    execCommand(vi.fn(() => false));
    render(<CopyToClipboardButton text="正文" />);
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await screen.findByRole("button", { name: "复制失败，重试" });
    expect(screen.queryByRole("button", { name: "已复制" })).not.toBeInTheDocument();
  });
});
