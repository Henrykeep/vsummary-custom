import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceDisclosure } from "@workspace/workspace/ui/shared/WorkspaceDisclosure";

describe("workspace disclosure", () => {
  it("uses a native button and explicit accessible state instead of a browser details marker", () => {
    const { container } = render(<WorkspaceDisclosure label="阅读设置"><input aria-label="字号" defaultValue="16" /></WorkspaceDisclosure>);
    const trigger = screen.getByRole("button", { name: "阅读设置", expanded: false });
    expect(trigger).toHaveAttribute("type", "button");
    expect(container.querySelector("details, summary")).toBeNull();
    expect(document.getElementById(trigger.getAttribute("aria-controls"))).toHaveAttribute("hidden");
    expect(screen.queryByRole("textbox", { name: "字号" })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole("region", { name: "阅读设置" })).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "字号" }), { target: { value: "18" } });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole("textbox", { name: "字号" })).toHaveValue("18");
  });

  it("closes a floating panel after an outside pointer gesture, but not a drag from inside", () => {
    render(<WorkspaceDisclosure label="偏好" variant="popover"><button type="button">选项</button></WorkspaceDisclosure>);
    const trigger = screen.getByRole("button", { name: "偏好" });
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("button", { name: "选项" }));
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("returns keyboard focus on Escape and closes floating preferences when focus leaves", () => {
    render(<><WorkspaceDisclosure label="偏好" variant="popover"><input aria-label="选项" /></WorkspaceDisclosure><button type="button">正文操作</button></>);
    const trigger = screen.getByRole("button", { name: "偏好" });
    fireEvent.click(trigger);
    const input = screen.getByRole("textbox", { name: "选项" });
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    fireEvent.blur(input, { relatedTarget: screen.getByRole("button", { name: "正文操作" }) });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("supports controlled state and prevents disabled activation", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<WorkspaceDisclosure label="偏好" open={false} onOpenChange={onOpenChange}>内容</WorkspaceDisclosure>);
    fireEvent.click(screen.getByRole("button", { name: "偏好" }));
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.getByRole("button", { name: "偏好" })).toHaveAttribute("aria-expanded", "false");
    rerender(<WorkspaceDisclosure label="偏好" open disabled onOpenChange={onOpenChange}>内容</WorkspaceDisclosure>);
    expect(screen.getByRole("region", { name: "偏好" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "偏好" }));
    expect(onOpenChange).toHaveBeenCalledOnce();
  });
});
