import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeReadingTargetText } from "@workspace/workspace/model/readingTarget";
import { WorkspaceErrorBoundary } from "@workspace/workspace/ui/WorkspaceErrorBoundary";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";

const requireFrontend = createRequire(new NodeURL("../../src/frontend/package.json", import.meta.url));
const postcss = requireFrontend("postcss");

const runtime = vi.hoisted(() => ({
  host: { features: { mediaPreview: true } },
  api: { resourceUrl: (value) => value, searchWorkspace: vi.fn() },
}));
const chatPropsSpy = vi.hoisted(() => vi.fn());

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: ({ activeSeries }) => <div>课程目录：{activeSeries.title}</div>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({
  WorkspaceVideoScopePane: ({ panelToolId }) => <div>内容：{panelToolId}</div>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({
  WorkspaceChatPanel: () => <div>对话面板</div>,
  WorkspaceChatSessionManager: () => null,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: (props) => {
    chatPropsSpy(props);
    return props.isOpen ? (
      <div data-testid="mock-chat-drawer" data-full-width={String(props.fullWidth)}>
        分析助手
        <button type="button" onClick={() => props.onOpenCitationReference?.({ seconds: 42 })}>引用跳转</button>
      </div>
    ) : null;
  },
}));
vi.mock("@workspace/workspace/ui/WorkspaceSearchDialog", () => ({
  WorkspaceSearchDialog: ({ open, initialQuery, initialPage, onSelect }) => (
    open ? (
      <div role="dialog" aria-label="全文搜索">
        <span>检索条件：{initialQuery}/{initialPage}</span>
        <button
          type="button"
          onClick={() => onSelect?.(
            { source_kind: "ai_summary", series_id: "s1", video_id: "v1", anchor: "topic-1", excerpt: "重点段落" },
            { query: "重点", page: 2 },
          )}
        >
          打开全文命中
        </button>
      </div>
    ) : null
  ),
}));

function stubMatchMedia(width) {
  vi.stubGlobal("matchMedia", (query) => {
    const match = /\(max-width:\s*(\d+)px\)/.exec(query);
    const maxWidth = match ? Number(match[1]) : -1;
    const matches = maxWidth >= 0 ? width <= maxWidth : false;
    return {
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
  });
}

function createMemoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

function createPage({ drawerOpen = false, settingsPanelOpen = false } = {}) {
  const video = { id: "v1", title: "第一课", processed: true };
  const series = { id: "s1", title: "测试课程", videos: [video] };
  return {
    shell: {
      state: { preferenceStorage: createMemoryStorage(), settingsPanelOpen, usagePageOpen: false },
      ui: {},
      tools: { overview: { generated: true }, preview: { available: false } },
      library: { series: [series] },
      activeSeries: series,
      selectedVideo: video,
      selectedContextType: "video",
    },
    generation: {},
    chat: {
      drawerOpen,
      messages: [],
      sessions: [],
      openDrawer: vi.fn(),
      closeDrawer: vi.fn(),
      toggleDrawer: vi.fn(),
    },
    actions: {
      selectVideo: vi.fn(),
      enterLibraryHome: vi.fn(),
      closeSettingsPanel: vi.fn(),
      closeUsagePage: vi.fn(),
    },
  };
}

describe("readingTarget lookbehind-free normalization", () => {
  it("strips italic/bold markdown emphasis while preserving snake_case identifiers", () => {
    expect(normalizeReadingTargetText("*重点* 与 **加粗** 和 (_括号斜体_) 以及 foo_bar_baz")).toBe(
      "重点 与 加粗 和 (括号斜体) 以及 foo_bar_baz",
    );
    expect(normalizeReadingTargetText("a *hello* b _world_ c")).toBe("a hello b world c");
  });
});

describe("WorkspaceErrorBoundary", () => {
  let consoleErrorSpy;
  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("renders a recovery panel instead of a blank screen and resets via onReset", () => {
    let shouldThrow = true;
    const onReset = vi.fn(() => {
      shouldThrow = false;
    });
    function ExplodingChild() {
      if (shouldThrow) throw new Error("chunk failed to load");
      return <div>恢复成功</div>;
    }

    render(
      <WorkspaceErrorBoundary title="课程页面加载遇到问题" onReset={onReset}>
        <ExplodingChild />
      </WorkspaceErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("课程页面加载遇到问题");
    expect(screen.getByRole("alert")).toHaveTextContent("chunk failed to load");
    fireEvent.click(screen.getByRole("button", { name: "返回课程库" }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText("恢复成功")).toBeInTheDocument();
  });
});

describe("tablet shell drawer, chat width, and full-viewport settings overlay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("dismisses tablet sidebar drawer via backdrop click and Escape key", () => {
    stubMatchMedia(768);
    const { container } = render(<WorkspacePage page={createPage()} />);
    const toggle = screen.getByRole("button", { name: "展开视频列表" });

    fireEvent.click(toggle);
    const backdrop = container.querySelector("[data-workspace-sidebar-backdrop]");
    expect(backdrop).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起视频列表" })).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(backdrop);
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).not.toBeInTheDocument();
  });

  it("keeps ChatDrawer as a tablet sheet on 768px and fullWidth on 390px phone", async () => {
    stubMatchMedia(768);
    const { unmount } = render(<WorkspacePage page={createPage({ drawerOpen: true })} />);
    expect(await screen.findByTestId("mock-chat-drawer")).toHaveAttribute("data-full-width", "false");
    unmount();

    stubMatchMedia(390);
    render(<WorkspacePage page={createPage({ drawerOpen: true })} />);
    expect(await screen.findByTestId("mock-chat-drawer")).toHaveAttribute("data-full-width", "true");
  });

  it("renders Settings overlay at fixed full-viewport level outside main on 1024px landscape", async () => {
    stubMatchMedia(1024);
    const Settings = () => <div>设置面板内容</div>;
    const { container } = render(<WorkspacePage page={createPage({ settingsPanelOpen: true })} panels={{ Settings }} />);
    const dialog = await screen.findByRole("dialog", { name: "界面设置" });
    expect(dialog.className).toContain("fixed");
    expect(container.querySelector("main")).not.toContainElement(dialog);
  });

  it("auto-collapses sidebar in split mode and uses an overlay drawer at <=1280px while keeping desktop inline at 1440px", () => {
    stubMatchMedia(1024);
    const { container, unmount } = render(<WorkspacePage page={createPage()} />);
    expect(screen.getByRole("button", { name: "收起视频列表" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(container.querySelector(".workspace-app-shell")).toHaveAttribute("data-workspace-mode", "split");
    expect(screen.getByRole("button", { name: "展开视频列表" })).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起列表" })).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).not.toBeInTheDocument();
    unmount();

    stubMatchMedia(1440);
    const desktop = render(<WorkspacePage page={createPage()} />);
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(screen.getByRole("button", { name: "展开视频列表" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    expect(screen.getByRole("button", { name: "收起视频列表" })).toHaveAttribute("aria-expanded", "true");
    expect(desktop.container.querySelector("[data-workspace-sidebar-backdrop]")).not.toBeInTheDocument();
  });

  it("keeps the <=1280px overlay sidebar open when a background library reload populates selectedVideo in series context", () => {
    stubMatchMedia(1280);
    const storage = createMemoryStorage();
    storage.setItem("video-include.workspace-presentation", JSON.stringify({ mode: "split" }));
    const base = createPage();
    const makeSeriesPage = (selectedContextType, selectedVideo) => ({
      ...base,
      shell: {
        ...base.shell,
        state: { ...base.shell.state, preferenceStorage: storage },
        selectedContextType,
        selectedVideo,
      },
    });
    const { container, rerender } = render(<WorkspacePage page={makeSeriesPage("series", null)} />);
    fireEvent.click(screen.getByRole("button", { name: "展开视频列表" }));
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).toBeInTheDocument();
    expect(container.querySelector("aside")).not.toHaveAttribute("inert");

    rerender(<WorkspacePage page={makeSeriesPage("series", base.shell.selectedVideo)} />);
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).toBeInTheDocument();
    expect(container.querySelector("aside")).not.toHaveAttribute("inert");

    rerender(<WorkspacePage page={makeSeriesPage("video", base.shell.selectedVideo)} />);
    expect(container.querySelector("[data-workspace-sidebar-backdrop]")).not.toBeInTheDocument();
  });

  it("preserves search return action in 1024px split mode and restores search dialog on click", async () => {
    stubMatchMedia(1024);
    const { container } = render(<WorkspacePage page={createPage()} />);

    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(await screen.findAllByRole("button", { name: "返回视频工具" })).not.toHaveLength(0);
    expect(container.querySelector(".workspace-pane-leading-actions")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "查找课程内容" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开全文命中" }));
    const searchReturnButtons = await screen.findAllByRole("button", { name: "返回搜索结果" });
    expect(searchReturnButtons[0]).toBeVisible();
    expect(searchReturnButtons[0].closest(".workspace-pane-leading-actions")).toBeInTheDocument();
    expect(searchReturnButtons[0].className).toContain("workspace-back-button--context-return");

    fireEvent.click(searchReturnButtons[0]);
    expect(await screen.findByText("检索条件：重点/2")).toBeVisible();
  });

  it("preserves assistant citation return action in 1024px split mode and reopens assistant on click", async () => {
    stubMatchMedia(1024);
    const openDrawerSpy = vi.fn();
    function CitationReturnHarness() {
      const [drawerOpen, setDrawerOpen] = useState(true);
      const [citationFocus, setCitationFocus] = useState(null);
      const [storage] = useState(() => createMemoryStorage());
      const base = createPage({ drawerOpen });
      const page = {
        ...base,
        shell: { ...base.shell, state: { ...base.shell.state, preferenceStorage: storage }, citationFocus },
        chat: {
          ...base.chat,
          drawerOpen,
          openDrawer: () => {
            openDrawerSpy();
            setDrawerOpen(true);
          },
          closeDrawer: () => setDrawerOpen(false),
          openCitationReference: (reference) => setCitationFocus({ ...reference }),
        },
      };
      return <WorkspacePage page={page} />;
    }

    render(<CitationReturnHarness />);
    fireEvent.click(screen.getByRole("button", { name: "自由分屏" }));
    expect(await screen.findAllByRole("button", { name: "返回视频工具" })).not.toHaveLength(0);

    fireEvent.click(await screen.findByRole("button", { name: "引用跳转" }));
    const citationReturnButton = await screen.findByRole("button", { name: "返回分析助手" });
    expect(citationReturnButton).toBeVisible();
    expect(citationReturnButton.closest(".workspace-pane-leading-actions")).toBeInTheDocument();
    expect(citationReturnButton.className).toContain("workspace-back-button--context-return");

    fireEvent.click(citationReturnButton);
    expect(openDrawerSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("mock-chat-drawer")).toBeVisible();
  });

  it("never hides the split-pane leadingActions container or contextual return button in <=1280px CSS", () => {
    const css = readFileSync(
      new NodeURL("../../src/frontend/packages/workspace-ui/src/workspace/ui/workspaceStudioPanels.css", import.meta.url),
      "utf8",
    );
    const root = postcss.parse(css);
    const hiddenSelectors = [];
    root.walkAtRules("media", (atRule) => {
      if (!atRule.params.includes("max-width: 1280px")) return;
      atRule.walkRules((rule) => {
        let setsDisplayNone = false;
        rule.walkDecls("display", (decl) => {
          if (decl.value.trim() === "none") setsDisplayNone = true;
        });
        if (setsDisplayNone) {
          hiddenSelectors.push(...rule.selector.split(",").map((part) => part.trim()));
        }
      });
    });

    expect(hiddenSelectors.some((sel) => sel.includes("workspace-pane-breadcrumb > :not"))).toBe(false);
    expect(hiddenSelectors.some((sel) => sel.endsWith(".workspace-pane-leading-actions"))).toBe(false);
    expect(hiddenSelectors.some((sel) => sel.endsWith(".workspace-back-button--context-return"))).toBe(false);
    expect(hiddenSelectors.some((sel) => sel.includes(".workspace-pane-breadcrumb-separator"))).toBe(true);
    expect(hiddenSelectors.some((sel) => sel.includes(":not(.workspace-back-button--context-return) > span"))).toBe(true);
  });
});

describe("Safari compatibility polyfills", () => {
  it("installs crypto.randomUUID and AbortSignal.any when missing on older iPadOS Safari", async () => {
    const origAny = AbortSignal.any;
    const origCrypto = globalThis.crypto;
    try {
      Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        writable: true,
        value: { getRandomValues: origCrypto.getRandomValues.bind(origCrypto) },
      });

      vi.resetModules();
      await import("@src/polyfills");

      expect(typeof globalThis.crypto.randomUUID).toBe("function");
      expect(globalThis.crypto.randomUUID()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );

      expect(typeof AbortSignal.any).toBe("function");
      const a = new AbortController();
      const b = new AbortController();
      const combined = AbortSignal.any([a.signal, b.signal]);
      expect(combined.aborted).toBe(false);
      b.abort("reason-b");
      expect(combined.aborted).toBe(true);
      expect(combined.reason).toBe("reason-b");

      const preAborted = AbortSignal.any([a.signal, b.signal]);
      expect(preAborted.aborted).toBe(true);
      expect(preAborted.reason).toBe("reason-b");
    } finally {
      Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: origAny });
      Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value: origCrypto });
    }
  });
});
