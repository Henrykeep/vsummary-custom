import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MindmapCanvas } from "@workspace/workspace/ui/MindmapCanvas";
import { WorkspaceMindmapView } from "@workspace/workspace/ui/views/WorkspaceMindmapView";
import { WorkspaceSeriesMindmapView } from "@workspace/workspace/ui/views/WorkspaceSeriesMindmapView";
import { toWorkspaceMindmap } from "@workspace/workspace/model/workspaceViewModel";

const { maps, resizeObservers, viewport, exportSvg } = vi.hoisted(() => ({
  maps: [],
  resizeObservers: [],
  viewport: { width: 500, height: 600 },
  exportSvg: vi.fn(),
}));

// Keep the real canvas, D3 camera and controls together; only replace Markmap's
// SVG text measurement, which requires a browser layout engine.
vi.mock("markmap-view", async () => {
  const d3 = await import("d3");
  return { Markmap: { create(element, options) {
    Object.defineProperties(element, {
      clientWidth: { configurable: true, get: () => viewport.width },
      clientHeight: { configurable: true, get: () => viewport.height },
    });
    element.getBoundingClientRect = () => ({ width: viewport.width, height: viewport.height, top: 0, left: 0, right: viewport.width, bottom: viewport.height });
    const svg = d3.select(element);
    const zoom = d3.zoom();
    svg.call(zoom);
    const map = {
      svg, zoom, options,
      state: { rect: { x1: 0, x2: 1400, y1: -900, y2: 900 } },
      setOptions: (next) => Object.assign(options, next),
      renderData: vi.fn().mockResolvedValue(),
      destroy: vi.fn(() => svg.selectAll("*").remove()),
      setData: vi.fn(async (data) => {
        const flatten = (node) => [node, ...(node.children || []).flatMap(flatten)];
        svg.append("g").selectAll("g.markmap-node").data(flatten(data)).join("g").attr("class", "markmap-node").text((node) => node.content);
      }),
      fit: vi.fn(async () => {
        const { x1, x2, y1, y2 } = map.state.rect;
        const k = Math.min(viewport.width / (x2 - x1) * options.fitRatio, viewport.height / (y2 - y1) * options.fitRatio, options.maxInitialScale);
        svg.call(zoom.transform, d3.zoomIdentity.translate((viewport.width - (x2 - x1) * k) / 2 - x1 * k, (viewport.height - (y2 - y1) * k) / 2 - y1 * k).scale(k));
      }),
    };
    maps.push(map);
    return map;
  } } };
});
vi.mock("@workspace/workspace/ui/mindmapSVGExport", () => ({ exportMindmapAsSVG: exportSvg }));

const root = { id: "root", title: "当前课程导图", children: [] };
const variants = [
  {
    name: "video",
    View: WorkspaceMindmapView,
    properties: { tools: { mindmap: { available: true, generated: true } }, mindmap: root, seriesId: "series", videoId: "video" },
    generateProperty: "onGenerateMindmap",
    runningProperty: "isGeneratingMindmapSelectedVideo",
    loadingProperty: "mindmapLoading",
    errorProperty: "mindmapError",
    retryProperty: "onRetryMindmap",
    retryLabel: "重新读取导图",
    emptyProperties: { mindmap: null },
    regenerateLabel: "重新生成思维导图",
    runningLabel: "正在重新生成思维导图",
    exportFilename: "mindmap-video.svg",
  },
  {
    name: "series",
    View: WorkspaceSeriesMindmapView,
    properties: { seriesMindmapAvailable: true, seriesMindmap: root, seriesId: "series" },
    generateProperty: "onGenerateSeriesMindmap",
    runningProperty: "generatingSeriesMindmap",
    loadingProperty: "seriesMindmapLoading",
    errorProperty: "seriesMindmapError",
    retryProperty: "onRetrySeriesMindmap",
    retryLabel: "重新读取系列导图",
    emptyProperties: { seriesMindmap: null },
    regenerateLabel: "重新生成全局思维导图",
    runningLabel: "正在重新生成全局思维导图",
    exportFilename: "series-mindmap-series.svg",
  },
];

function renderMap(variant, properties = {}) {
  const onGenerate = vi.fn();
  const View = variant.View;
  render(<View {...variant.properties} {...{ [variant.generateProperty]: onGenerate }} {...properties} />);
  return { onGenerate };
}

beforeEach(() => {
  exportSvg.mockClear();
  maps.length = 0;
  resizeObservers.length = 0;
  viewport.width = 500;
  viewport.height = 600;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback) { this.callback = callback; resizeObservers.push(this); }
    observe(element) { this.element = element; }
    disconnect() {}
  });
});

function openTools() {
  fireEvent.click(screen.getByRole("button", { name: "展开导图工具" }));
}

it("keeps visual fallback visible after a saved mindmap is reopened", async () => {
  const warning = "精细画面不可用：本次导图使用已保存的视觉证据与原文生成，没有重新读取视频画面。";
  const mindmap = toWorkspaceMindmap({ ...root, generation_warnings: [warning] });
  expect(mindmap.generationWarnings).toEqual([warning]);
  renderMap(variants[0], { mindmap });
  expect(screen.getByRole("status")).toHaveTextContent(warning);
  expect(screen.getByRole("group", { name: "思维导图画布" })).toBeVisible();
  await waitFor(() => expect(maps[0].fit).toHaveBeenCalled());
});

describe.each(variants)("$name mindmap controls", (variant) => {
  it("reveals generation and export only on demand without generating or hiding the canvas", async () => {
    const { onGenerate } = renderMap(variant);
    expect(screen.queryByRole("button", { name: "生成层级" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: variant.regenerateLabel })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看全图" })).toBeVisible();
    openTools();
    expect(screen.getByRole("group", { name: "导图工具" })).toBeVisible();
    expect(screen.getByRole("button", { name: "生成层级" })).toBeVisible();
    expect(screen.getByRole("button", { name: variant.regenerateLabel })).toBeVisible();
    expect(screen.getByRole("button", { name: "导出 SVG" })).toBeVisible();
    expect(screen.getByRole("button", { name: "收起导图工具" })).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByRole("group", { name: "思维导图画布" })).toHaveTextContent(root.title));
    fireEvent.click(screen.getByRole("button", { name: "收起导图工具" }));
    expect(screen.queryByRole("group", { name: "导图工具" })).not.toBeInTheDocument();
    openTools();
    fireEvent.keyDown(screen.getByRole("button", { name: "收起导图工具" }), { key: "Escape" });
    expect(screen.getByRole("button", { name: "展开导图工具" })).toHaveAttribute("aria-expanded", "false");
    expect(onGenerate).not.toHaveBeenCalled();
    expect(exportSvg).not.toHaveBeenCalled();
  });

  it("closes the nested depth popup before the tools disclosure and restores focus on Escape", async () => {
    renderMap(variant);
    openTools();
    const depth = screen.getByRole("button", { name: "生成层级" });
    fireEvent.keyDown(depth, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("option", { name: "自动" }), { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "导图工具" })).toBeVisible();
    expect(depth).toHaveFocus();

    fireEvent.keyDown(depth, { key: "Escape" });
    expect(screen.getByRole("button", { name: "展开导图工具" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: variant.regenerateLabel })).not.toBeInTheDocument();
    await waitFor(() => expect(maps[0].fit).toHaveBeenCalled());
  });

  it("preserves depth selection, regeneration arguments and SVG export", async () => {
    const { onGenerate } = renderMap(variant);
    openTools();
    const depth = await screen.findByRole("button", { name: "生成层级" });
    fireEvent.click(depth);
    fireEvent.click(screen.getByRole("option", { name: "4 层" }));
    expect(screen.getByRole("status")).toHaveTextContent("重新生成时使用，不改变当前导图。");
    expect(depth).toHaveAccessibleDescription("重新生成时使用，不改变当前导图。");
    expect(onGenerate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("group", { name: "思维导图画布" })).toHaveTextContent(root.title));
    fireEvent.click(screen.getByRole("button", { name: "收起导图工具" }));
    openTools();
    expect(screen.getByRole("button", { name: "生成层级" })).toHaveTextContent("4 层");
    fireEvent.click(screen.getByRole("button", { name: variant.regenerateLabel }));
    expect(onGenerate).toHaveBeenCalledExactlyOnceWith(4);
    fireEvent.click(screen.getByRole("button", { name: "导出 SVG" }));
    expect(exportSvg).toHaveBeenCalledExactlyOnceWith(maps[0], variant.exportFilename);
  });

  it("disables depth and regeneration during generation without disabling export", async () => {
    const { onGenerate } = renderMap(variant, { [variant.runningProperty]: true });
    openTools();
    expect(await screen.findByRole("button", { name: "生成层级" })).toBeDisabled();
    const regenerate = screen.getByRole("button", { name: variant.runningLabel });
    expect(regenerate).toBeDisabled();
    fireEvent.click(regenerate);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "导出 SVG" })).toBeEnabled();
  });

  it("keeps readable labels on its actions", async () => {
    renderMap(variant);
    openTools();
    expect(screen.getByRole("button", { name: variant.regenerateLabel })).toHaveTextContent("重新生成");
    expect(screen.getByRole("button", { name: "导出 SVG" })).toHaveTextContent("导出 SVG");
    await waitFor(() => expect(maps[0].fit).toHaveBeenCalled());
  });

  it("shows a failed initial read with a read-only retry, not a new AI generation", () => {
    const onRetry = vi.fn();
    const { onGenerate } = renderMap(variant, {
      ...variant.emptyProperties,
      [variant.errorProperty]: "网络中断，请稍后重试",
      [variant.retryProperty]: onRetry,
    });
    expect(screen.getByText("网络中断，请稍后重试")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: variant.retryLabel }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("keeps a previous map visible after a read failure and offers only GET retry", async () => {
    const onRetry = vi.fn();
    const { onGenerate } = renderMap(variant, {
      [variant.errorProperty]: "更新导图时网络中断",
      [variant.retryProperty]: onRetry,
    });
    expect(screen.getByRole("group", { name: "思维导图画布" })).toHaveTextContent(root.title);
    expect(screen.getByText("更新导图时网络中断")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: variant.retryLabel }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onGenerate).not.toHaveBeenCalled();
    await waitFor(() => expect(maps[0].fit).toHaveBeenCalled());
  });

  it("prioritizes an initial read in progress over an earlier failure", () => {
    renderMap(variant, {
      ...variant.emptyProperties,
      [variant.loadingProperty]: true,
      [variant.errorProperty]: "上一次网络中断",
      [variant.retryProperty]: vi.fn(),
    });
    expect(screen.getByRole("heading", { name: "载入思维导图" })).toBeVisible();
    expect(screen.queryByText("上一次网络中断")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: variant.retryLabel })).not.toBeInTheDocument();
  });

  it("retains the previous canvas during a read-only retry", async () => {
    const { onGenerate } = renderMap(variant, {
      [variant.loadingProperty]: true,
      [variant.retryProperty]: vi.fn(),
    });
    expect(screen.getByRole("group", { name: "思维导图画布" })).toHaveTextContent(root.title);
    expect(onGenerate).not.toHaveBeenCalled();
    await waitFor(() => expect(maps[0].fit).toHaveBeenCalled());
  });
});

describe("mindmap canvas framing and details", () => {
  async function resize(width, height) {
    viewport.width = width;
    viewport.height = height;
    await act(async () => {
      await resizeObservers.find((observer) => observer.element?.tagName.toLowerCase() === "svg").callback();
    });
  }

  it("fits every edge of a large map initially and after resizing until the user changes the camera", async () => {
    render(<MindmapCanvas root={root} />);
    const map = maps[0];
    const fitsInside = () => {
      const { x1, x2, y1, y2 } = map.state.rect;
      const transform = map.svg.node().__zoom;
      expect(transform.applyX(x1)).toBeGreaterThanOrEqual(0);
      expect(transform.applyX(x2)).toBeLessThanOrEqual(viewport.width);
      expect(transform.applyY(y1)).toBeGreaterThanOrEqual(0);
      expect(transform.applyY(y2)).toBeLessThanOrEqual(viewport.height);
    };
    await waitFor(() => expect(map.fit).toHaveBeenCalledOnce());
    expect(map.options.maxWidth).toBe(196);
    expect(map.options.spacingHorizontal).toBe(30);
    fitsInside();
    const renderCount = map.renderData.mock.calls.length;
    await resize(720, 500);
    expect(map.renderData).toHaveBeenCalledTimes(renderCount + 1);
    expect(map.options.maxWidth).toBe(240);
    expect(map.options.spacingHorizontal).toBe(48);
    fitsInside();

    fireEvent.click(screen.getByRole("button", { name: "放大导图" }));
    fireEvent.keyDown(screen.getByRole("group", { name: "思维导图画布" }), { key: "ArrowRight" });
    const manual = map.svg.node().__zoom;
    const fitCount = map.fit.mock.calls.length;
    await resize(350, 450);
    expect(map.svg.node().__zoom).toEqual(manual);
    expect(map.fit).toHaveBeenCalledTimes(fitCount);

    fireEvent.click(screen.getByRole("button", { name: "查看全图" }));
    fitsInside();
    await resize(480, 700);
    fitsInside();
    expect(map.fit).toHaveBeenCalledTimes(fitCount + 2);
  });

  it("keeps fitting after a pointer press but preserves a real drag across resize", async () => {
    render(<MindmapCanvas root={root} />);
    const map = maps[0];
    await waitFor(() => expect(map.fit).toHaveBeenCalledOnce());
    const canvas = screen.getByRole("group", { name: "思维导图画布" });
    const view = canvas.ownerDocument.defaultView;
    function mouse(target, type, x, y) {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      // jsdom 29's UIEvent initializer rejects Vitest's proxied Window.
      Object.defineProperty(event, "view", { value: view });
      fireEvent(target, event);
    }
    mouse(canvas, "mousedown", 120, 120);
    mouse(view, "mouseup", 120, 120);
    await resize(500, 500);
    expect(map.fit).toHaveBeenCalledTimes(2);

    mouse(canvas, "mousedown", 120, 120);
    mouse(view, "mousemove", 175, 155);
    mouse(view, "mouseup", 175, 155);
    const manual = map.svg.node().__zoom;
    await resize(450, 550);
    expect(map.fit).toHaveBeenCalledTimes(2);
    expect(map.svg.node().__zoom).toEqual(manual);
  });

  it("starts with compact details, opens the selected node, and only follows citations explicitly", async () => {
    const child = { id: "child", title: "选中的知识点", summary: "完整的原理与例子。", start_seconds: 42, end_seconds: 60, children: [] };
    const map = { ...root, children: [child] };
    const onSelectNode = vi.fn();
    const { rerender } = render(<MindmapCanvas root={map} selectedNodeId="child" onSelectNode={onSelectNode} />);
    expect(screen.getByRole("button", { name: "展开知识点详情" })).toHaveTextContent(child.title);
    expect(screen.queryByRole("region", { name: child.title })).not.toBeInTheDocument();
    const node = await screen.findByRole("button", { name: `查看知识点：${child.title}` });
    fireEvent.keyDown(node, { key: "Enter" });
    expect(screen.getByRole("region", { name: child.title })).toHaveTextContent(child.summary);
    expect(node).toHaveAttribute("aria-pressed", "true");
    expect(onSelectNode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看对应原文" }));
    expect(onSelectNode).toHaveBeenCalledExactlyOnceWith(child);
    fireEvent.click(screen.getByRole("button", { name: "收起知识点详情" }));
    expect(screen.queryByRole("region", { name: child.title })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开知识点详情" })).toHaveTextContent(child.title);
    fireEvent.click(screen.getByRole("button", { name: "展开知识点详情" }));
    expect(screen.getByRole("region", { name: child.title })).toHaveTextContent(child.summary);

    rerender(<MindmapCanvas root={{ id: "next", title: "另一节课", children: [] }} onSelectNode={onSelectNode} />);
    expect(screen.getByRole("button", { name: "展开知识点详情" })).toHaveTextContent("另一节课");
    expect(screen.queryByText(child.summary)).not.toBeInTheDocument();
    await waitFor(() => expect(maps[1].fit).toHaveBeenCalled());
  });
});

describe("missing mindmap read states", () => {
  it("explains a generated video record without loaded content and only reads again", () => {
    const onRetry = vi.fn();
    const { onGenerate } = renderMap(variants[0], { mindmap: null, onRetryMindmap: onRetry });
    fireEvent.click(screen.getByRole("button", { name: "重新读取导图" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "生成思维导图" })).not.toBeInTheDocument();
  });

  it("treats a normally absent series map as ungenerated rather than a failed read", () => {
    renderMap(variants[1], { seriesMindmap: null });
    expect(screen.getByRole("button", { name: "生成系列导图" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "重新读取系列导图" })).not.toBeInTheDocument();
  });
});
