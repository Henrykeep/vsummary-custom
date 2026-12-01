import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceContentOutline } from "@workspace/workspace/ui/shared/WorkspaceContentOutline";

const items = [{ id: "one", label: "第一章" }, { id: "two", label: "第二章" }];

function setup() {
  const onSelect = vi.fn();
  render(<><WorkspaceContentOutline items={items} onSelect={onSelect}><p>正文</p></WorkspaceContentOutline><button>其他操作</button></>);
  const trigger = screen.getByRole("button", { name: "打开正文目录" });
  fireEvent.click(trigger);
  const panel = document.getElementById(trigger.getAttribute("aria-controls"));
  return { trigger, panel, onSelect };
}

describe("mobile reading outline", () => {
  it("closes on Escape from an item and restores its trigger without selecting a chapter", async () => {
    const { trigger, panel, onSelect } = setup();
    const item = within(panel).getByRole("button", { name: "第二章" });
    item.focus();
    fireEvent.keyDown(item, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
    await waitFor(() => expect(panel).not.toBeInTheDocument());
  });

  it("restores focus before a selected item unmounts and only navigates once", async () => {
    const { trigger, panel, onSelect } = setup();
    const item = within(panel).getByRole("button", { name: "第二章" });
    item.focus();
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("two");
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(panel).not.toBeInTheDocument());
  });

  it("dismisses on outside pointer and lets Tab continue to the next control", async () => {
    const { trigger } = setup();
    const outside = screen.getByRole("button", { name: "其他操作" });
    fireEvent.pointerDown(outside);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger);
    trigger.focus();
    outside.focus();
    await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "false"));
    expect(outside).toHaveFocus();
  });

  it("fits the menu within a short reading pane and recomputes its height on resize", () => {
    let paneBottom = 340;
    const bounds = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      const bottom = this.hasAttribute("data-short-pane") ? paneBottom : this.classList.contains("sticky") ? 260 : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 320, bottom, width: 320, height: bottom };
    });
    try {
      render(<div data-short-pane style={{ overflowY: "auto" }}><WorkspaceContentOutline items={items} onSelect={vi.fn()}><p>正文</p></WorkspaceContentOutline></div>);
      const trigger = screen.getByRole("button", { name: "打开正文目录" });
      fireEvent.click(trigger);
      const panel = document.getElementById(trigger.getAttribute("aria-controls"));
      expect(panel).toHaveStyle({ maxHeight: "64px" });
      paneBottom = 420;
      fireEvent.resize(window);
      expect(panel).toHaveStyle({ maxHeight: "144px" });
      expect(within(panel).getByRole("button", { name: "第二章" })).toBeInTheDocument();
    } finally {
      bounds.mockRestore();
    }
  });
});
