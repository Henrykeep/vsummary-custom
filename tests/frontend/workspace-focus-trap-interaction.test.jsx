import { StrictMode, useEffect, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFocusTrapInteractionAllowed, useFocusTrapInteraction } from "@workspace/shared/lib/useFocusTrap";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.closest("[hidden],[inert]") ? null : this.parentElement;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function InteractionProbe({ label, onSnapshot }) {
  const [element, setElement] = useState(null);
  const interaction = useFocusTrapInteraction(element);
  useEffect(() => { onSnapshot?.({ allowed: interaction.allowed, layer: interaction.layer }); }, [interaction.allowed, interaction.layer, onSnapshot]);
  return <div ref={setElement} data-testid={label} data-allowed={String(interaction.allowed)} data-layer={interaction.layer}>
    <button type="button">{label}操作</button>
  </div>;
}

function NestedInteractionFixture({ onSnapshot }) {
  const [parentOpen, setParentOpen] = useState(false);
  const [childOpen, setChildOpen] = useState(false);
  const [probeMounted, setProbeMounted] = useState(true);
  const parentTrigger = useRef(null);
  return <>
    <button ref={parentTrigger} type="button" onClick={() => setParentOpen(true)}>打开父弹窗</button>
    <button type="button" onClick={() => setProbeMounted(false)}>卸载订阅者</button>
    {probeMounted ? <InteractionProbe label="背景" onSnapshot={onSnapshot} /> : null}
    <WorkspaceDialog open={parentOpen} title="父弹窗" onClose={() => setParentOpen(false)} returnFocusRef={parentTrigger}>
      <InteractionProbe label="父内容" />
      <button type="button" onClick={() => setChildOpen(true)}>打开子弹窗</button>
      <WorkspaceDialog open={childOpen} title="子弹窗" onClose={() => setChildOpen(false)}>
        <InteractionProbe label="子内容" />
      </WorkspaceDialog>
    </WorkspaceDialog>
  </>;
}

function permission(label) {
  return screen.getByTestId(label).getAttribute("data-allowed");
}

describe("read-only focus trap interaction subscription", () => {
  it("follows the actual topmost trap without changing nested ordering or return focus", async () => {
    const onSnapshot = vi.fn();
    render(<StrictMode><NestedInteractionFixture onSnapshot={onSnapshot} /></StrictMode>);
    expect(permission("背景")).toBe("true");
    const detached = document.createElement("div");
    const parentTrigger = screen.getByRole("button", { name: "打开父弹窗" });
    parentTrigger.focus();
    fireEvent.click(parentTrigger);
    const parent = await screen.findByRole("dialog", { name: "父弹窗" });
    expect(permission("背景")).toBe("false");
    expect(permission("父内容")).toBe("true");
    expect(isFocusTrapInteractionAllowed(detached)).toBe(false);
    expect(isFocusTrapInteractionAllowed(document.body)).toBe(false);
    expect(isFocusTrapInteractionAllowed(screen.getByTestId("父内容"))).toBe(true);
    const childTrigger = within(parent).getByRole("button", { name: "打开子弹窗" });
    childTrigger.focus();
    fireEvent.click(childTrigger);
    const child = await screen.findByRole("dialog", { name: "子弹窗" });
    expect(permission("背景")).toBe("false");
    expect(permission("父内容")).toBe("false");
    expect(permission("子内容")).toBe("true");
    expect(Number(screen.getByTestId("子内容").getAttribute("data-layer")))
      .toBeGreaterThan(Number(screen.getByTestId("父内容").getAttribute("data-layer")));
    expect(isFocusTrapInteractionAllowed(screen.getByTestId("父内容"))).toBe(false);
    expect(isFocusTrapInteractionAllowed(screen.getByTestId("子内容"))).toBe(true);
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    await waitFor(() => expect(child).not.toBeInTheDocument());
    expect(childTrigger).toHaveFocus();
    expect(permission("父内容")).toBe("true");
    expect(permission("背景")).toBe("false");
    fireEvent.keyDown(childTrigger, { key: "Escape" });
    await waitFor(() => expect(parent).not.toBeInTheDocument());
    expect(parentTrigger).toHaveFocus();
    expect(permission("背景")).toBe("true");
    expect(onSnapshot.mock.calls.length).toBeLessThan(12);
  });

  it("removes StrictMode subscriptions on unmount and does not retain a stale modal after the tree disappears", async () => {
    const onSnapshot = vi.fn();
    const fixture = render(<StrictMode><NestedInteractionFixture onSnapshot={onSnapshot} /></StrictMode>);
    fireEvent.click(screen.getByRole("button", { name: "打开父弹窗" }));
    const parent = await screen.findByRole("dialog", { name: "父弹窗" });
    expect(permission("背景")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "卸载订阅者" }));
    expect(screen.queryByTestId("背景")).not.toBeInTheDocument();
    const count = onSnapshot.mock.calls.length;
    fireEvent.click(within(parent).getByRole("button", { name: "打开子弹窗" }));
    await screen.findByRole("dialog", { name: "子弹窗" });
    await act(async () => { await Promise.resolve(); });
    expect(onSnapshot).toHaveBeenCalledTimes(count);
    fixture.unmount();
    expect(document.body.style.overflow).toBe("");
    expect(isFocusTrapInteractionAllowed(document.body)).toBe(true);
    expect(onSnapshot).toHaveBeenCalledTimes(count);
    render(<StrictMode><InteractionProbe label="新背景" /></StrictMode>);
    expect(permission("新背景")).toBe("true");
  });
});
