import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceExportMenu } from "@workspace/workspace/ui/shared/WorkspaceToolHeader";

const originalWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
const originalHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
const exportActions = [
  { href: "/api/export/transcript.md", label: "逐字稿", enabled: false, disabledReason: "逐字稿尚未生成" },
  { href: "/api/export/summary.md", label: "AI 概括", enabled: true },
  { href: "/api/export/notes.md", label: "笔记", enabled: false, disabledReason: "笔记尚未生成" },
  { href: "/api/export/practice.md", label: "练习", enabled: true },
];

function setViewport(width, height) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function rectangle(left, top, width, height) {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height };
}

function mockMenuGeometry(triggerBounds, menuBounds) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function getBounds() {
    if (this.getAttribute("role") === "menu") {
      return menuBounds;
    }
    if (this.getAttribute("aria-haspopup") === "menu") {
      return triggerBounds;
    }
    return rectangle(0, 0, 0, 0);
  });
}

function getVisibleMenuBounds(menu, measuredWidth, measuredHeight) {
  const height = Math.min(measuredHeight, Number.parseFloat(menu.style.maxHeight));
  const width = Math.min(measuredWidth, window.innerWidth - 32);
  const left = Number.parseFloat(menu.style.left);
  const top = menu.style.top
    ? Number.parseFloat(menu.style.top)
    : window.innerHeight - Number.parseFloat(menu.style.bottom) - height;
  return { left, top, right: left + width, bottom: top + height };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, "innerWidth", originalWidth);
  Object.defineProperty(window, "innerHeight", originalHeight);
});

describe("workspace export menu", () => {
  it("supports an icon-only compact trigger without losing its accessible name", () => {
    render(<WorkspaceExportMenu compact exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    expect(trigger).toHaveClass("w-8");
    expect(trigger).not.toHaveTextContent("导出");
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "导出选项" })).toBeVisible();
  });

  it("escapes clipping ancestors through a portal and links the trigger to its separately named menu", () => {
    const { container } = render(
      <div data-testid="clipping-sheet" style={{ overflow: "hidden" }}>
        <WorkspaceExportMenu exportActions={exportActions} />
      </div>,
    );
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-controls");
    fireEvent.click(trigger);

    const menu = screen.getByRole("menu", { name: "导出选项" });
    expect(menu.parentElement).toBe(document.body);
    expect(container).not.toContainElement(menu);
    expect(menu).toHaveClass("fixed");
    expect(trigger).toHaveAttribute("aria-controls", menu.id);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(4);
    expect(within(menu).getByRole("menuitem", { name: "逐字稿" }))
      .toHaveAttribute("title", "逐字稿尚未生成");
  });

  it("focuses the first enabled export without focusing a disabled placeholder", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    fireEvent.click(screen.getByRole("button", { name: "导出当前内容" }));
    expect(screen.getByRole("menuitem", { name: "AI 概括" })).toHaveFocus();
    expect(screen.getByRole("menuitem", { name: "逐字稿" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "笔记" })).toBeDisabled();
  });

  it.each([["ArrowDown", "AI 概括"], ["ArrowUp", "练习"]])(
    "opens from the trigger with %s and focuses the expected enabled export",
    (key, label) => {
      render(<WorkspaceExportMenu exportActions={exportActions} />);
      const trigger = screen.getByRole("button", { name: "导出当前内容" });
      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("menuitem", { name: label })).toHaveFocus();
      fireEvent.keyDown(screen.getByRole("menuitem", { name: label }), { key: "Escape" });
      fireEvent.click(trigger);
      expect(screen.getByRole("menuitem", { name: "AI 概括" })).toHaveFocus();
    },
  );

  it("moves with arrows, Home and End while skipping disabled exports and wrapping at either end", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    fireEvent.click(screen.getByRole("button", { name: "导出当前内容" }));
    const summary = screen.getByRole("menuitem", { name: "AI 概括" });
    const practice = screen.getByRole("menuitem", { name: "练习" });

    fireEvent.keyDown(summary, { key: "ArrowDown" });
    expect(practice).toHaveFocus();
    fireEvent.keyDown(practice, { key: "ArrowDown" });
    expect(summary).toHaveFocus();
    fireEvent.keyDown(summary, { key: "ArrowUp" });
    expect(practice).toHaveFocus();
    fireEvent.keyDown(practice, { key: "Home" });
    expect(summary).toHaveFocus();
    fireEvent.keyDown(summary, { key: "End" });
    expect(practice).toHaveFocus();
  });

  it("closes on Escape and restores the export trigger focus", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "AI 概括" }), { key: "Escape" });

    expect(screen.queryByRole("menu", { name: "导出选项" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("aria-controls");
  });

  it.each([false, true])("closes for Tab with shift=%s without blocking the browser focus traversal", (shiftKey) => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    fireEvent.click(trigger);
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    fireEvent(screen.getByRole("menuitem", { name: "AI 概括" }), event);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu", { name: "导出选项" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on an outside pointer gesture but not a drag that starts in the portal or trigger", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    fireEvent.click(trigger);
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "AI 概括" }));
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.pointerDown(trigger);
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu", { name: "导出选项" })).not.toBeInTheDocument();
  });

  it("preserves the download URL and native download attribute when closing after selection", () => {
    render(<WorkspaceExportMenu exportActions={[{ href: "/api/export/content.md", enabled: true }]} />);
    const trigger = screen.getByRole("button", { name: "导出当前内容" });
    fireEvent.click(trigger);
    const download = screen.getByRole("menuitem", { name: "导出 MD" });
    expect(download.tagName).toBe("A");
    expect(download).toHaveAttribute("href", "/api/export/content.md");
    expect(download).toHaveAttribute("download");
    download.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(download);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it.each([
    [[{ href: "/api/export/pending.md", enabled: false, disabledReason: "内容正在生成" }], "内容正在生成"],
    [[{ href: "/api/export/pending.md", enabled: false }], "当前内容不可导出"],
    [[], "当前内容不可导出"],
  ])("keeps an unavailable export disabled with an explanation", (actions, reason) => {
    render(<WorkspaceExportMenu exportActions={actions} />);
    const trigger = screen.getByRole("button");
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("title", reason);
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("retains custom accessible labels and distinct menu IDs for repeated export controls", () => {
    render(<>
      <WorkspaceExportMenu exportActions={exportActions} />
      <WorkspaceExportMenu exportActions={exportActions} buttonLabel="下载" />
    </>);
    const exportTrigger = screen.getByRole("button", { name: "导出当前内容" });
    const downloadTrigger = screen.getByRole("button", { name: "下载当前内容" });
    fireEvent.click(exportTrigger);
    fireEvent.click(downloadTrigger);
    const exportMenu = screen.getByRole("menu", { name: "导出选项" });
    const downloadMenu = screen.getByRole("menu", { name: "下载选项" });
    expect(exportMenu.id).not.toBe(downloadMenu.id);
    expect(exportTrigger).toHaveAttribute("aria-controls", exportMenu.id);
    expect(downloadTrigger).toHaveAttribute("aria-controls", downloadMenu.id);
  });

  it("keeps a menu anchored near the left viewport edge entirely onscreen", () => {
    setViewport(320, 640);
    mockMenuGeometry(rectangle(12, 90, 84, 32), rectangle(0, 0, 176, 140));
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    fireEvent.click(screen.getByRole("button", { name: "导出当前内容" }));
    const menu = screen.getByRole("menu", { name: "导出选项" });
    const bounds = getVisibleMenuBounds(menu, 176, 140);
    expect(bounds.left).toBeGreaterThanOrEqual(16);
    expect(bounds.right).toBeLessThanOrEqual(304);
    expect(bounds.top).toBeGreaterThanOrEqual(16);
    expect(bounds.bottom).toBeLessThanOrEqual(624);
  });

  it("limits the menu height in a short viewport instead of imposing a minimum that overflows", () => {
    setViewport(320, 160);
    mockMenuGeometry(rectangle(12, 50, 84, 32), rectangle(0, 0, 176, 200));
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    fireEvent.click(screen.getByRole("button", { name: "导出当前内容" }));
    const menu = screen.getByRole("menu", { name: "导出选项" });
    const bounds = getVisibleMenuBounds(menu, 176, 200);
    expect(bounds.top).toBeGreaterThanOrEqual(16);
    expect(bounds.bottom).toBeLessThanOrEqual(144);
  });

  it("repositions when a nested scroll moves the trigger, choosing the usable side of the viewport", () => {
    setViewport(360, 640);
    const triggerBounds = rectangle(210, 400, 80, 32);
    mockMenuGeometry(triggerBounds, rectangle(0, 0, 176, 140));
    render(<div data-testid="reading-scroll"><WorkspaceExportMenu exportActions={exportActions} /></div>);
    fireEvent.click(screen.getByRole("button", { name: "导出当前内容" }));
    const menu = screen.getByRole("menu", { name: "导出选项" });
    expect(getVisibleMenuBounds(menu, 176, 140).top).toBeGreaterThanOrEqual(triggerBounds.bottom);

    Object.assign(triggerBounds, rectangle(8, 560, 80, 32));
    fireEvent.scroll(screen.getByTestId("reading-scroll"));
    const movedBounds = getVisibleMenuBounds(menu, 176, 140);
    expect(movedBounds.left).toBeGreaterThanOrEqual(16);
    expect(movedBounds.bottom).toBeLessThanOrEqual(triggerBounds.top);
    expect(movedBounds.top).toBeGreaterThanOrEqual(16);

    setViewport(320, 640);
    fireEvent(window, new Event("resize"));
    expect(getVisibleMenuBounds(menu, 176, 140).right).toBeLessThanOrEqual(304);
  });
});
