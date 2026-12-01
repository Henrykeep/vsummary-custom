import { describe, expect, it } from "vitest";
import { buildWorkspaceToolExportActions } from "@workspace/workspace/ui/workspaceToolExports";

const scope = { activeSeries: { id: "series" }, selectedVideo: { id: "video" } };

describe.each(["mindmap", "series-mindmap"])("%s export availability", (toolId) => {
  const property = toolId === "mindmap" ? "mindmap" : "seriesMindmap";

  it("keeps absent and unread maps disabled even if a stale tool flag says generated", () => {
    const actions = buildWorkspaceToolExportActions({ ...scope, toolId, tools: { mindmap: { generated: true } } });
    expect(actions).toHaveLength(2);
    expect(actions.every(action => !action.enabled && action.disabledReason.includes("读取"))).toBe(true);
  });

  it("enables both downloads once actual saved content is loaded", () => {
    const actions = buildWorkspaceToolExportActions({ ...scope, toolId, [property]: { id: "root", title: "课程" } });
    expect(actions.every(action => action.enabled)).toBe(true);
    expect(actions.map(action => action.href)).toEqual(toolId === "mindmap"
      ? ["/api/videos/series/video/mindmap/export?format=md", "/api/videos/series/video/mindmap/export?format=html"]
      : ["/api/series/series/mindmap/export?format=md", "/api/series/series/mindmap/export?format=html"]);
  });
});
