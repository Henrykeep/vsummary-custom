import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceMindmapView } from "@workspace/workspace/ui/views/WorkspaceMindmapView";
import { WorkspaceSeriesMindmapView } from "@workspace/workspace/ui/views/WorkspaceSeriesMindmapView";
import { toWorkspaceMindmap } from "@workspace/workspace/model/workspaceViewModel";

const { mapInstance, exportSvg } = vi.hoisted(() => ({
  mapInstance: { ready: true },
  exportSvg: vi.fn(),
}));

vi.mock("@workspace/workspace/ui/MindmapCanvas", () => ({
  MindmapCanvas: ({ root, markmapRef, controls }) => {
    markmapRef.current = mapInstance;
    return <>{controls}<div role="group" aria-label="导图内容">{root.title}</div></>;
  },
}));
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

beforeEach(() => exportSvg.mockClear());

it("keeps visual fallback visible after a saved mindmap is reopened", () => {
  const warning = "精细画面不可用：本次导图使用已保存的视觉证据与原文生成，没有重新读取视频画面。";
  const mindmap = toWorkspaceMindmap({ ...root, generation_warnings: [warning] });
  expect(mindmap.generationWarnings).toEqual([warning]);
  renderMap(variants[0], { mindmap });
  expect(screen.getByRole("status")).toHaveTextContent(warning);
  expect(screen.getByRole("group", { name: "导图内容" })).toBeVisible();
});

describe.each(variants)("$name mindmap controls", (variant) => {
  it("keeps depth, regeneration and export visible without an extra disclosure", () => {
    renderMap(variant);
    expect(screen.getByRole("group", { name: "导图工具" })).toBeVisible();
    expect(screen.getByRole("button", { name: "生成层级" })).toBeVisible();
    expect(screen.getByRole("button", { name: variant.regenerateLabel })).toBeVisible();
    expect(screen.getByRole("button", { name: "导出 SVG" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /展开导图工具|收起导图工具/ })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "导图内容" })).toHaveTextContent("当前课程导图");
  });

  it("closes the depth popup on Escape while keeping the toolbar visible and restoring focus", () => {
    renderMap(variant);
    const depth = screen.getByRole("button", { name: "生成层级" });
    fireEvent.keyDown(depth, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("option", { name: "自动" }), { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "导图工具" })).toBeVisible();
    expect(depth).toHaveFocus();

    fireEvent.keyDown(depth, { key: "Escape" });
    expect(depth).toHaveFocus();
    expect(screen.getByRole("button", { name: variant.regenerateLabel })).toBeVisible();
  });

  it("preserves depth selection, regeneration arguments and SVG export", async () => {
    const { onGenerate } = renderMap(variant);
    const depth = await screen.findByRole("button", { name: "生成层级" });
    fireEvent.click(depth);
    fireEvent.click(screen.getByRole("option", { name: "4 层" }));
    expect(screen.getByRole("status")).toHaveTextContent("重新生成时使用，不改变当前导图。");
    expect(depth).toHaveAccessibleDescription("重新生成时使用，不改变当前导图。");
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "导图内容" })).toHaveTextContent(root.title);
    fireEvent.click(screen.getByRole("button", { name: variant.regenerateLabel }));
    expect(onGenerate).toHaveBeenCalledExactlyOnceWith(4);
    fireEvent.click(screen.getByRole("button", { name: "导出 SVG" }));
    expect(exportSvg).toHaveBeenCalledExactlyOnceWith(mapInstance, variant.exportFilename);
  });

  it("disables depth and regeneration during generation without disabling export", async () => {
    const { onGenerate } = renderMap(variant, { [variant.runningProperty]: true });
    expect(await screen.findByRole("button", { name: "生成层级" })).toBeDisabled();
    const regenerate = screen.getByRole("button", { name: variant.runningLabel });
    expect(regenerate).toBeDisabled();
    fireEvent.click(regenerate);
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "导出 SVG" })).toBeEnabled();
  });

  it("keeps readable labels on its actions", () => {
    renderMap(variant);
    expect(screen.getByRole("button", { name: variant.regenerateLabel })).toHaveTextContent("重新生成");
    expect(screen.getByRole("button", { name: "导出 SVG" })).toHaveTextContent("导出 SVG");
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

  it("keeps a previous map visible after a read failure and offers only GET retry", () => {
    const onRetry = vi.fn();
    const { onGenerate } = renderMap(variant, {
      [variant.errorProperty]: "更新导图时网络中断",
      [variant.retryProperty]: onRetry,
    });
    expect(screen.getByRole("group", { name: "导图内容" })).toHaveTextContent("当前课程导图");
    expect(screen.getByText("更新导图时网络中断")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: variant.retryLabel }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onGenerate).not.toHaveBeenCalled();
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

  it("retains the previous canvas during a read-only retry", () => {
    const { onGenerate } = renderMap(variant, {
      [variant.loadingProperty]: true,
      [variant.retryProperty]: vi.fn(),
    });
    expect(screen.getByRole("group", { name: "导图内容" })).toHaveTextContent("当前课程导图");
    expect(onGenerate).not.toHaveBeenCalled();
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
