import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getStudioPanelIds,
  loadWorkspaceLayout,
  persistWorkspaceLayout,
  removeStudioPanel,
  splitStudioPanel,
  WORKSPACE_LAYOUT_STORAGE_KEY,
} from "@workspace/workspace/ui/workspaceLayout";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

function customizedLayout() {
  return {
    version: 2,
    sidebarWidth: 333,
    studioLayout: {
      type: "split", direction: "row", splitPercentages: [35, 65],
      children: ["notes::reading", {
        type: "split", direction: "column", splitPercentages: [60, 40],
        children: ["preview::video", "mindmap::review"],
      }],
    },
    panelTools: { "notes::reading": "ai-summary", "mindmap::review": "practice" },
    chatDrawerWidth: 640,
  };
}

beforeEach(() => vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false }))));
afterEach(() => vi.unstubAllGlobals());

describe("saved workspace layout preservation", () => {
  it("round-trips nested user splits, ratios, dimensions and tool remapping", () => {
    const original = customizedLayout();
    const storage = memoryStorage({ [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify(original) });
    const loaded = loadWorkspaceLayout("video", storage);
    expect(loaded).toEqual(original);
    persistWorkspaceLayout(loaded, "video", storage);
    expect(loadWorkspaceLayout("video", storage)).toEqual(original);
    expect(getStudioPanelIds(loaded.studioLayout)).toEqual(["notes::reading", "preview::video", "mindmap::review"]);
  });

  it("does not collapse a custom desktop split when opened on a narrow viewport", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    const original = customizedLayout();
    const storage = memoryStorage({ [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify(original) });
    expect(loadWorkspaceLayout("video", storage)).toEqual(original);
    expect(JSON.parse(storage.getItem(`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`))).toEqual(original);
  });

  it("keeps per-scope stored layouts independent", () => {
    const storage = memoryStorage();
    const video = customizedLayout();
    const series = { version: 2, sidebarWidth: 280, studioLayout: "series-overview::course", panelTools: {}, chatDrawerWidth: 440 };
    persistWorkspaceLayout(video, "video", storage);
    persistWorkspaceLayout(series, "series", storage);
    expect(loadWorkspaceLayout("video", storage)).toEqual(video);
    expect(loadWorkspaceLayout("series", storage)).toEqual(series);
  });

  it("loads legacy flat panels without replacing a customized arrangement", () => {
    const stored = { version: 1, sidebarWidth: 290, studioPanels: ["notes::one", "practice::two"],
      panelTools: { "notes::one": "ai-summary" }, chatDrawerWidth: 520 };
    const storage = memoryStorage({ [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify(stored) });
    expect(loadWorkspaceLayout("video", storage)).toMatchObject({
      version: 2, sidebarWidth: 290, chatDrawerWidth: 520,
      studioLayout: { type: "split", direction: "row", children: ["notes::one", "practice::two"] },
      panelTools: { "notes::one": "ai-summary" },
    });
  });

  it("filters invalid and duplicate series panes using their effective tool type", () => {
    const stored = { studioLayout: { type: "split", direction: "row",
      children: ["preview::invalid", "notes::remapped", "ai-chat::chat", "ai-chat::chat", "mindmap::invalid"] },
    panelTools: { "notes::remapped": "series-overview", "preview::invalid": "overview" } };
    const storage = memoryStorage({ [`${WORKSPACE_LAYOUT_STORAGE_KEY}:series`]: JSON.stringify(stored) });
    const loaded = loadWorkspaceLayout("series", storage);
    expect(getStudioPanelIds(loaded.studioLayout)).toEqual(["notes::remapped", "ai-chat::chat"]);
    expect(loaded.panelTools).toEqual({ "notes::remapped": "series-overview" });
  });

  it("adds a pane by sharing only its target width without mutating the saved tree", () => {
    const original = { type: "split", direction: "row", splitPercentages: [60, 40], children: ["ai-summary::one", "notes::two"] };
    const snapshot = JSON.stringify(original);
    const split = splitStudioPanel(original, "notes::two", "practice::three", "row");
    expect(split).toEqual({ type: "split", direction: "row", splitPercentages: [60, 20, 20],
      children: ["ai-summary::one", "notes::two", "practice::three"] });
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it("closing a nested pane preserves its siblings and unaffected split ratio", () => {
    const original = customizedLayout();
    const snapshot = JSON.stringify(original);
    const remaining = removeStudioPanel(original.studioLayout, "mindmap::review", "video", original.panelTools);
    expect(remaining).toEqual({ type: "split", direction: "row", splitPercentages: [35, 65],
      children: ["notes::reading", "preview::video"] });
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it.each(["row", "column"])("splits beside a tab group while preserving its active panel and outer ratios (%s)", (direction) => {
    const group = { type: "tabs", tabs: ["notes::one", "mindmap::two"], activeTabIndex: 1 };
    const original = { type: "split", direction: "row", splitPercentages: [35, 65], children: ["preview::three", group] };
    const snapshot = JSON.stringify(original);
    expect(splitStudioPanel(original, "mindmap::two", "studio::four", direction)).toEqual({ ...original,
      children: ["preview::three", { type: "split", direction, children: [group, "studio::four"] }] });
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it("unreadable stored data falls back to a usable layout without writing storage", () => {
    for (const raw of ["not-json", "null", "[]", '{"studioLayout":{"type":"invalid"}}']) {
      const storage = memoryStorage({ [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: raw });
      const loaded = loadWorkspaceLayout("video", storage);
      expect(getStudioPanelIds(loaded.studioLayout).length).toBeGreaterThan(0);
      expect(storage.getItem(`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`)).toBe(raw);
    }
    const storage = { getItem: vi.fn(() => { throw new Error("unavailable"); }), setItem: vi.fn() };
    expect(getStudioPanelIds(loadWorkspaceLayout("video", storage).studioLayout).length).toBeGreaterThan(0);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
