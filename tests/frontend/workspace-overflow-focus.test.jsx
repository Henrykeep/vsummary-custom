import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceOverflowMenu } from "@workspace/workspace/ui/shared/WorkspaceOverflowMenu";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ControlledMenu() {
  const [open, setOpen] = useState(false);
  return <WorkspaceOverflowMenu open={open} onOpenChange={setOpen} label="测试菜单">
    <button>测试操作</button>
  </WorkspaceOverflowMenu>;
}

function simulateUnreadyFirstFocus() {
  let firstAttempt = true;
  let frameCallback;
  const nativeFocus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (...argumentsList) {
    if (firstAttempt && this.getAttribute("role") === "menuitem") {
      firstAttempt = false;
      return;
    }
    nativeFocus.apply(this, argumentsList);
  });
  const requestFrame = vi.fn((callback) => { frameCallback = callback; return 42; });
  const cancelFrame = vi.fn();
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);
  return { requestFrame, cancelFrame, flushFrame: () => frameCallback?.(0) };
}

describe("overflow menu first-focus readiness", () => {
  it("retries one rendering frame when a newly visible portal rejects the first focus attempt", () => {
    const { requestFrame, flushFrame } = simulateUnreadyFirstFocus();
    render(<ControlledMenu />);
    const trigger = screen.getByRole("button", { name: "测试菜单" });
    trigger.focus();
    fireEvent.click(trigger);
    const item = screen.getByRole("menuitem", { name: "测试操作" });
    expect(item).not.toHaveFocus();
    expect(requestFrame).toHaveBeenCalledOnce();
    act(flushFrame);
    expect(item).toHaveFocus();
  });

  it("cancels deferred focus when the menu closes before its first rendering frame", () => {
    const { requestFrame, cancelFrame, flushFrame } = simulateUnreadyFirstFocus();
    render(<ControlledMenu />);
    const trigger = screen.getByRole("button", { name: "测试菜单" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(requestFrame).toHaveBeenCalledOnce();
    fireEvent.click(trigger);
    expect(cancelFrame).toHaveBeenCalledWith(42);
    act(flushFrame);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
