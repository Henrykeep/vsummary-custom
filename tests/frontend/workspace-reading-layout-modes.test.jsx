import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_READING_LAYOUT,
  loadReadingLayoutMode,
  normalizeReadingLayoutMode,
  persistReadingLayoutMode,
  READING_LAYOUT_STORAGE_KEY,
  resetReadingLayoutMemoryForTest,
} from "@workspace/workspace/model/readingLayoutMode";
import {
  ReadingLayoutOutlineContext,
  WorkspaceReadingLayoutSwitcher,
  WorkspaceStudyCompanionRail,
} from "@workspace/workspace/ui/shared/WorkspaceReadingLayoutSwitcher";
import { WorkspaceContentOutline } from "@workspace/workspace/ui/shared/WorkspaceContentOutline";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (url) => url } }),
}));

let mockStorage;

beforeEach(() => {
  const store = new Map();
  mockStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: mockStorage, configurable: true });
  resetReadingLayoutMemoryForTest();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("reading layout mode persistence and synchronization", () => {
  it("normalizes unknown values to compact and handles storage failures safely", () => {
    expect(normalizeReadingLayoutMode("compact")).toBe("compact");
    expect(normalizeReadingLayoutMode("immersive")).toBe("immersive");
    expect(normalizeReadingLayoutMode("studio")).toBe("studio");
    expect(normalizeReadingLayoutMode("invalid")).toBe(DEFAULT_READING_LAYOUT);

    const broken = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("quota"); },
    };
    expect(loadReadingLayoutMode(broken)).toBe("compact");
    expect(persistReadingLayoutMode("immersive", broken)).toBe("immersive");
  });

  it("synchronizes header segmented switcher and settings card switcher in real time", () => {
    render(
      <ReadingLayoutOutlineContext.Provider value={{ layout: "compact", storage: mockStorage, studioOutlineEl: null, hasStudioOutline: false, setHasStudioOutline: null }}>
        <div data-testid="header-bar"><WorkspaceReadingLayoutSwitcher variant="segmented" /></div>
        <div data-testid="settings-dialog"><WorkspaceReadingLayoutSwitcher variant="cards" /></div>
      </ReadingLayoutOutlineContext.Provider>,
    );
    const header = within(screen.getByTestId("header-bar"));
    const dialog = within(screen.getByTestId("settings-dialog"));

    expect(header.getByRole("button", { name: /紧凑文档/ })).toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByRole("button", { name: /紧凑文档/ })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(header.getByRole("button", { name: /沉浸画布/ }));
    expect(dialog.getByRole("button", { name: /沉浸画布/ })).toHaveAttribute("aria-pressed", "true");
    expect(mockStorage.getItem(READING_LAYOUT_STORAGE_KEY)).toBe("immersive");

    fireEvent.click(dialog.getByRole("button", { name: /工作室双栏/ }));
    expect(header.getByRole("button", { name: /工作室双栏/ })).toHaveAttribute("aria-pressed", "true");
    expect(mockStorage.getItem(READING_LAYOUT_STORAGE_KEY)).toBe("studio");
  });
});

describe("three-mode outline and studio companion rail", () => {
  const items = [
    { id: "sec-1", label: "1. 环境搭建", depth: 2 },
    { id: "sec-2", label: "2. 串口通信", depth: 2 },
  ];

  it("renders the right-edge tick minimap in immersive mode, pins open on hover+click, and closes on Escape or select", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <ReadingLayoutOutlineContext.Provider value={{ layout: "immersive", studioOutlineEl: null, hasStudioOutline: false, setHasStudioOutline: null }}>
        <WorkspaceContentOutline label="概括目录" items={items} activeItemId="sec-2" progress={74} onSelect={onSelect}>
          <p>正文内容</p>
        </WorkspaceContentOutline>
      </ReadingLayoutOutlineContext.Provider>,
    );
    const wrap = container.querySelector(".workspace-outline-minimap-wrap");
    const trigger = screen.getByRole("button", { name: "展开概括目录" });
    expect(trigger).toHaveTextContent("74%");

    fireEvent.mouseEnter(wrap);
    fireEvent.click(trigger);
    fireEvent.mouseLeave(wrap);
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    expect(panel).toBeInTheDocument();

    fireEvent.keyDown(wrap, { key: "Escape" });
    await waitFor(() => expect(document.getElementById(trigger.getAttribute("aria-controls"))).not.toBeInTheDocument());

    fireEvent.click(trigger);
    const reopened = document.getElementById(trigger.getAttribute("aria-controls"));
    expect(reopened).toBeInTheDocument();
    fireEvent.click(within(reopened).getByRole("button", { name: "1. 环境搭建" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("sec-1");
    await waitFor(() => expect(reopened).not.toBeInTheDocument());
  });

  it("anchors the immersive minimap in the visible reading pane instead of the scrolling document or tool dock", () => {
    const content = (layout) => <ReadingLayoutOutlineContext.Provider value={{ layout, studioOutlineEl: null, setHasStudioOutline: null }}>
      <div className="workspace-learning-body">
        <div className="workspace-focus-content" data-testid="reading-pane">
          <div data-testid="scrolling-document" style={{ overflowY: "auto" }}>
            <WorkspaceContentOutline label="概括目录" items={items} activeItemId="sec-1"><p>正文内容</p></WorkspaceContentOutline>
          </div>
        </div>
        <aside className="workspace-learning-dock"><button>笔记</button></aside>
      </div>
    </ReadingLayoutOutlineContext.Provider>;
    const { container, rerender } = render(content("immersive"));
    const minimap = container.querySelector(".workspace-outline-minimap-wrap");
    expect(minimap.parentElement).toBe(screen.getByTestId("reading-pane"));
    expect(screen.getByTestId("scrolling-document")).not.toContainElement(minimap);
    expect(container.querySelector(".workspace-learning-dock")).not.toContainElement(minimap);
    fireEvent.click(screen.getByRole("button", { name: "展开概括目录" }));
    expect(screen.getByTestId("reading-pane")).toContainElement(screen.getByRole("navigation", { name: "概括目录" }));
    rerender(content("compact"));
    expect(container.querySelector(".workspace-outline-minimap-wrap")).not.toBeInTheDocument();
  });

  it("portals the outline into the studio companion rail without duplicating it inside the document", () => {
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    const setHasStudioOutline = vi.fn();
    try {
      const { container } = render(
        <ReadingLayoutOutlineContext.Provider value={{ layout: "studio", studioOutlineEl: slot, hasStudioOutline: true, setHasStudioOutline }}>
          <WorkspaceContentOutline label="概括目录" items={items} activeItemId="sec-1" progress={50} onSelect={vi.fn()}>
            <p>正文内容</p>
          </WorkspaceContentOutline>
        </ReadingLayoutOutlineContext.Provider>,
      );
      expect(setHasStudioOutline).toHaveBeenCalledWith(true);
      expect(within(slot).getByRole("navigation", { name: "概括目录" })).toBeInTheDocument();
      expect(container.querySelector("aside")).toBeNull();
      expect(screen.queryByRole("button", { name: "打开正文目录" })).not.toBeInTheDocument();
    } finally {
      slot.remove();
    }
  });

  it("switches video tools from the studio companion rail", () => {
    const onSelectTool = vi.fn();
    render(<WorkspaceStudyCompanionRail scope="video" toolId="ai-summary" mediaPreviewEnabled onSelectTool={onSelectTool} hasOutline />);
    fireEvent.click(screen.getByRole("button", { name: "思维导图" }));
    expect(onSelectTool).toHaveBeenCalledExactlyOnceWith("mindmap");
    expect(screen.queryByRole("button", { name: "AI 概括" })).not.toBeInTheDocument();
  });
});

describe("markdown code block header and copy action", () => {
  it("shows language label and copies raw code without altering pre/code semantics", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { container } = render(
      <WorkspaceMarkdownMessage content={"```c\nHAL_UART_Receive(&huart4);\n```"} />,
    );
    expect(container.querySelector(".workspace-code-block-lang")).toHaveTextContent("C");
    expect(container.querySelector("pre code")).toHaveTextContent("HAL_UART_Receive(&huart4);");
    const copyBtn = screen.getByRole("button", { name: "复制代码" });
    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("HAL_UART_Receive(&huart4);"));
    expect(screen.getByRole("button", { name: "已复制代码" })).toHaveTextContent("已复制");
  });
});
