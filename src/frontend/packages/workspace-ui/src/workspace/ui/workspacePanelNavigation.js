import { getPanelType } from "./workspaceLayout";

export function getVisibleStudioPanelIds(layout) {
  if (typeof layout === "string") return [layout];
  if (!layout || typeof layout !== "object") return [];
  if (layout.type === "tabs") {
    const panelId = layout.tabs?.[layout.activeTabIndex ?? 0];
    return typeof panelId === "string" ? [panelId] : [];
  }
  return layout.type === "split" && Array.isArray(layout.children)
    ? layout.children.flatMap(getVisibleStudioPanelIds) : [];
}

export function isVideoStudyReadingTool(toolId) {
  return toolId === "ai-summary" || toolId === "overview" || toolId === "notes";
}

export function getVideoStudyPanelPair(layout, panelTools) {
  const panelIds = getVisibleStudioPanelIds(layout);
  if (panelIds.length !== 2) return null;
  const getTool = (panelId) => panelTools[panelId] ?? getPanelType(panelId);
  const videoPanelId = panelIds.find((panelId) => getTool(panelId) === "preview");
  const readingPanelId = panelIds.find((panelId) => getTool(panelId) !== "preview");
  return videoPanelId && readingPanelId ? { videoPanelId, readingPanelId } : null;
}

export function canEqualizeStudioPanels(layout) {
  return layout?.type === "split" && layout.children?.length === 2
    && layout.children.every(child => typeof child === "string" || child?.type === "tabs");
}

export function equalizeStudioPanels(layout) {
  if (!canEqualizeStudioPanels(layout)) return layout;
  if (layout.direction === "row" && (!layout.splitPercentages || layout.splitPercentages.every(value => value === 50))) return layout;
  return { ...layout, direction: "row", splitPercentages: [50, 50] };
}

export function activateStudioPanel(layout, panelId) {
  if (!layout || typeof layout !== "object") return layout;
  if (layout.type === "tabs") {
    const activeTabIndex = layout.tabs.indexOf(panelId);
    return activeTabIndex >= 0 && activeTabIndex !== layout.activeTabIndex ? { ...layout, activeTabIndex } : layout;
  }
  if (layout.type !== "split" || !Array.isArray(layout.children)) return layout;
  const children = layout.children.map((child) => activateStudioPanel(child, panelId));
  return children.some((child, index) => child !== layout.children[index]) ? { ...layout, children } : layout;
}

// Keep the existing arrangement when carrying a focused tool into split mode.
// The added tool shares the target pane's tab group instead of replacing it.
export function addStudioPanelTab(layout, targetPanelId, newPanelId) {
  if (typeof layout === "string") return layout === targetPanelId
    ? { type: "tabs", tabs: [layout, newPanelId], activeTabIndex: 1 } : layout;
  if (!layout || typeof layout !== "object") return layout;
  if (layout.type === "tabs") return layout.tabs.includes(targetPanelId)
    ? { ...layout, tabs: [...layout.tabs, newPanelId], activeTabIndex: layout.tabs.length } : layout;
  if (layout.type !== "split" || !Array.isArray(layout.children)) return layout;
  const children = layout.children.map(child => addStudioPanelTab(child, targetPanelId, newPanelId));
  return children.some((child, index) => child !== layout.children[index]) ? { ...layout, children } : layout;
}

export function hasStudioLayoutStructureChanged(previous, next) {
  if (previous === next) return false;
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object") return true;
  if (previous.type !== next.type) return true;
  if (previous.type === "tabs") {
    return previous.activeTabIndex !== next.activeTabIndex || previous.tabs.length !== next.tabs.length
      || previous.tabs.some((panelId, index) => panelId !== next.tabs[index]);
  }
  return previous.direction !== next.direction || previous.children.length !== next.children.length
    || previous.children.some((child, index) => hasStudioLayoutStructureChanged(child, next.children[index]));
}
