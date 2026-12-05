import { useContext, useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceStudioPanels } from "@workspace/workspace/ui/WorkspaceStudioPanels";
import { activateStudioPanel, canEqualizeStudioPanels, equalizeStudioPanels, getVideoStudyPanelPair, getVisibleStudioPanelIds, hasStudioLayoutStructureChanged } from "@workspace/workspace/ui/workspacePanelNavigation";
import { hasUnsavedWorkspaceEdits, useWorkspaceNavigationGuard } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";
import { MosaicContext } from "../../src/frontend/node_modules/react-mosaic-component/index.mjs";

const tabLayout = { type: "tabs", tabs: ["notes::one", "overview::two"], activeTabIndex: 0 };

function Editor() {
  const [value, setValue] = useState("");
  const guard = useWorkspaceNavigationGuard(Boolean(value));
  const { mosaicActions } = useContext(MosaicContext);
  return <div {...guard}><input aria-label="布局测试笔记" value={value} onChange={(event) => setValue(event.target.value)} />
    <button onClick={() => mosaicActions.updateTree([{ path: [], spec: { $set: { type: "split", direction: "column", children: [mosaicActions.getRoot(), "preview::new"] } } }])}>改变拓扑</button>
    <button onClick={() => mosaicActions.updateTree([{ path: [], spec: { splitPercentages: { $set: [25, 75] } } }])}>调整比例</button>
    <button onClick={() => mosaicActions.remove([])}>移除所有面板</button>
  </div>;
}

function StudioHarness({ initialLayout = tabLayout, onPersist = () => {} }) {
  const [layout, setLayout] = useState(initialLayout);
  const [pending, setPending] = useState(null);
  return <>
    <WorkspaceStudioPanels layout={layout} panelTools={{}} onFocus={() => {}}
      onRequestNavigation={(action) => hasUnsavedWorkspaceEdits() ? setPending({ action }) : action()}
      onLayoutChange={(next) => { onPersist(next); setLayout(next); }}
      renderPanel={(_panelId, type) => type === "notes" ? <Editor /> : <p>目标面板</p>} />
    {pending ? <div role="dialog"><button onClick={() => setPending(null)}>继续编辑</button><button onClick={() => { pending.action(); setPending(null); }}>确认切换</button></div> : null}
  </>;
}

describe("studio layout navigation helpers", () => {
  it("recognizes video paired with diagrams and practice as well as reading documents", () => {
    for (const tool of ["ai-summary", "overview", "mindmap", "practice", "knowledge-cards", "notes", "ai-chat", "studio"]) {
      const layout = { type: "split", direction: "row", children: ["preview::video", "ai-summary::study"] };
      expect(getVideoStudyPanelPair(layout, { "ai-summary::study": tool }))
        .toEqual({ videoPanelId: "preview::video", readingPanelId: "ai-summary::study" });
    }
    expect(getVideoStudyPanelPair({ type: "split", direction: "row", children: ["preview::one", "preview::two"] }, {})).toBeNull();
    expect(getVideoStudyPanelPair({ type: "split", direction: "row", children: ["preview::one", "mindmap::two", "notes::three"] }, {})).toBeNull();
  });

  it("equalizes two pane groups without replacing their tools or changing a complex layout", () => {
    const layout = { type: "split", direction: "row", splitPercentages: [30, 70], children: ["preview::one", tabLayout] };
    const next = equalizeStudioPanels(layout);
    expect(next).toEqual({ ...layout, splitPercentages: [50, 50] });
    expect(next.children).toBe(layout.children);
    expect(layout.splitPercentages).toEqual([30, 70]);
    expect(equalizeStudioPanels(next)).toBe(next);
    expect(equalizeStudioPanels({ ...layout, direction: "column" })).toEqual(next);
    const complex = { type: "split", direction: "row", splitPercentages: [25, 75], children: ["notes::one", layout] };
    expect(canEqualizeStudioPanels(complex)).toBe(false);
    expect(equalizeStudioPanels(complex)).toBe(complex);
  });

  it("finds rendered tabs rather than returning every hidden tab", () => {
    const layout = { type: "split", direction: "row", children: ["preview::first", { ...tabLayout, activeTabIndex: 1 }] };
    expect(getVisibleStudioPanelIds(layout)).toEqual(["preview::first", "overview::two"]);
    expect(getVisibleStudioPanelIds(null)).toEqual([]);
  });

  it("reveals a requested nested tab without changing another branch or split ratios", () => {
    const layout = { type: "split", direction: "column", splitPercentages: [24, 76], children: ["preview::first", tabLayout] };
    const next = activateStudioPanel(layout, "overview::two");
    expect(next).toEqual({ ...layout, children: ["preview::first", { ...tabLayout, activeTabIndex: 1 }] });
    expect(next.splitPercentages).toBe(layout.splitPercentages);
    expect(layout.children[1].activeTabIndex).toBe(0);
    expect(activateStudioPanel(layout, "unknown")).toBe(layout);
  });

  it("allows ratio changes but identifies active tabs, reorders and topology changes", () => {
    const layout = { type: "split", direction: "row", splitPercentages: [40, 60], children: ["notes::one", "overview::two"] };
    expect(hasStudioLayoutStructureChanged(layout, { ...layout, splitPercentages: [25, 75] })).toBe(false);
    expect(hasStudioLayoutStructureChanged(tabLayout, { ...tabLayout, activeTabIndex: 1 })).toBe(true);
    expect(hasStudioLayoutStructureChanged(layout, { ...layout, children: [...layout.children].reverse() })).toBe(true);
    expect(hasStudioLayoutStructureChanged(layout, { ...layout, children: [tabLayout, "preview::three"] })).toBe(true);
    expect(hasStudioLayoutStructureChanged(layout, null)).toBe(true);
  });
});

describe("native Mosaic tab safety", () => {
  it("labels tabs by their effective tool and distinguishes duplicate tools without exposing ids", () => {
    render(<WorkspaceStudioPanels layout={{ type: "tabs", tabs: ["preview::one", "notes::two", "notes::three"], activeTabIndex: 0 }}
      panelTools={{ "preview::one": "mindmap" }} onFocus={() => {}} renderPanel={() => <p>当前内容</p>} />);
    expect(screen.getByRole("tab", { name: "切换到思维导图面板" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "切换到笔记 1面板" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "切换到笔记 2面板" })).toBeVisible();
    expect(screen.queryByText(/Tab preview|notes::|Split|Close/)).not.toBeInTheDocument();
    const first = screen.getByRole("tab", { name: "切换到思维导图面板" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "切换到笔记 1面板" })).toHaveFocus();
  });

  it("distinguishes duplicate tool names in the mobile panel chooser", () => {
    render(<WorkspaceStudioPanels narrow layout={{ type: "tabs", tabs: ["notes::one", "notes::two"], activeTabIndex: 0 }}
      panelTools={{}} onFocus={() => {}} renderPanel={() => <p>当前内容</p>} />);
    expect(screen.getByRole("button", { name: "笔记 1", exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "笔记 2", exact: true })).toBeVisible();
  });

  it.each(["关闭笔记标签", "关闭整个面板组", "在面板组右侧拆分", "在面板组下方拆分", "添加工具标签"])("keeps an unsaved editor until approval for %s", async (actionName) => {
    const onPersist = vi.fn();
    render(<StudioHarness onPersist={onPersist} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "面板操作不能丢稿" } });
    fireEvent.click(screen.getByRole("button", { name: actionName, exact: true }));
    await screen.findByRole("dialog");
    expect(screen.getByRole("textbox")).toHaveValue("面板操作不能丢稿");
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox")).toHaveValue("面板操作不能丢稿");
    fireEvent.click(screen.getByRole("button", { name: actionName, exact: true }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(onPersist).toHaveBeenCalledTimes(1);
    const next = onPersist.mock.calls[0][0];
    if (actionName === "关闭笔记标签") expect(next).toBe("overview::two");
    else if (actionName === "关闭整个面板组") expect(next).toBeNull();
    else if (actionName === "添加工具标签") expect(next).toEqual({ ...tabLayout, tabs: [...tabLayout.tabs, expect.stringMatching(/^studio::/)], activeTabIndex: 2 });
    else expect(next).toEqual({ type: "split", direction: actionName.includes("右侧") ? "row" : "column", splitPercentages: [50, 50], children: [tabLayout, expect.stringMatching(/^studio::/)] });
  });

  it("does not replace a dirty editor before native tab change confirmation", async () => {
    const onPersist = vi.fn();
    render(<StudioHarness onPersist={onPersist} />);
    fireEvent.change(screen.getByRole("textbox", { name: "布局测试笔记" }), { target: { value: "不能丢失" } });
    fireEvent.click(screen.getByRole("tab", { name: "切换到AI 整理逐字稿面板" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "布局测试笔记" })).toHaveValue("不能丢失");
    expect(screen.queryByText("目标面板")).not.toBeInTheDocument();
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    fireEvent.click(screen.getByRole("tab", { name: "切换到AI 整理逐字稿面板" }));
    fireEvent.click(screen.getByRole("button", { name: "确认切换" }));
    await waitFor(() => expect(screen.getByText("目标面板")).toBeVisible());
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(onPersist).toHaveBeenCalledExactlyOnceWith({ ...tabLayout, activeTabIndex: 1 });
  });

  it("switches a clean native tab and persists once without prompting", () => {
    const onPersist = vi.fn();
    render(<StudioHarness onPersist={onPersist} />);
    fireEvent.click(screen.getByRole("tab", { name: "切换到AI 整理逐字稿面板" }));
    expect(screen.getByText("目标面板")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onPersist).toHaveBeenCalledExactlyOnceWith({ ...tabLayout, activeTabIndex: 1 });
  });

  it("returns keyboard focus to the remaining pane when closing a two-tab group", () => {
    render(<StudioHarness />);
    const close = screen.getByRole("button", { name: "关闭笔记标签" });
    close.focus();
    fireEvent.click(close);
    expect(screen.getByText("目标面板")).toBeVisible();
    expect(screen.getByRole("button", { name: "AI 整理逐字稿" })).toHaveFocus();
  });

  it("returns keyboard focus to the remaining active tab when the group still has multiple tabs", () => {
    render(<StudioHarness initialLayout={{ ...tabLayout, tabs: [...tabLayout.tabs, "preview::three"] }} />);
    const close = screen.getByRole("button", { name: "关闭笔记标签" });
    close.focus();
    fireEvent.click(close);
    expect(screen.getByRole("tab", { name: "切换到AI 整理逐字稿面板" })).toHaveFocus();
  });

  it("focuses the add-panel action after closing the final group", () => {
    render(<StudioHarness />);
    const close = screen.getByRole("button", { name: "关闭整个面板组" });
    close.focus();
    fireEvent.click(close);
    expect(screen.getByRole("button", { name: "添加一个面板" })).toHaveFocus();
  });

  it("ignores delayed approval after the workspace scope replaces the layout", async () => {
    const onLayoutChange = vi.fn();
    const requests = [];
    const properties = { panelTools: {}, onFocus: () => {}, onLayoutChange,
      onRequestNavigation: (action) => requests.push(action), renderPanel: (_panelId, type) => <p>{type}</p> };
    const mounted = render(<WorkspaceStudioPanels {...properties} layout={tabLayout} />);
    fireEvent.click(screen.getByRole("tab", { name: "切换到AI 整理逐字稿面板" }));
    expect(requests).toHaveLength(1);
    mounted.rerender(<WorkspaceStudioPanels {...properties} layout="practice::another-scope" />);
    await act(async () => requests[0]());
    expect(screen.getByText("practice")).toBeVisible();
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it("keeps the draft mounted during drag-style topology replacement until approval", () => {
    const onPersist = vi.fn();
    render(<StudioHarness initialLayout="notes::one" onPersist={onPersist} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "拖动也要保留" } });
    fireEvent.click(screen.getByRole("button", { name: "改变拓扑" }));
    expect(screen.getByRole("textbox")).toHaveValue("拖动也要保留");
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("textbox")).toHaveValue("拖动也要保留");
    fireEvent.click(screen.getByRole("button", { name: "改变拓扑" }));
    fireEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(onPersist).toHaveBeenCalledExactlyOnceWith({ type: "split", direction: "column", children: ["notes::one", "preview::new"] });
  });

  it("allows pure resizing without losing editor state or asking to discard", () => {
    const onPersist = vi.fn();
    const layout = { type: "split", direction: "row", children: ["notes::one", "overview::two"], splitPercentages: [40, 60] };
    render(<StudioHarness initialLayout={layout} onPersist={onPersist} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "调整尺寸不丢稿" } });
    fireEvent.click(screen.getByRole("button", { name: "调整比例" }));
    expect(screen.getByRole("textbox")).toHaveValue("调整尺寸不丢稿");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onPersist).toHaveBeenCalledExactlyOnceWith({ ...layout, splitPercentages: [25, 75] });
  });

  it("guards native root removal rather than accepting null through onRelease", () => {
    const onPersist = vi.fn();
    render(<StudioHarness initialLayout="notes::one" onPersist={onPersist} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "关闭保护" } });
    fireEvent.click(screen.getByRole("button", { name: "移除所有面板" }));
    expect(screen.getByRole("textbox")).toHaveValue("关闭保护");
    expect(onPersist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认切换" }));
    expect(screen.getByText("暂无打开的面板")).toBeVisible();
    expect(onPersist).toHaveBeenCalledExactlyOnceWith(null);
  });
});
