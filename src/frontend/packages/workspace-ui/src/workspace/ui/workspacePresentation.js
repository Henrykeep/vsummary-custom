import { isPanelAllowedForScope } from "./workspaceLayout";

export const WORKSPACE_PRESENTATION_KEY = "video-include.workspace-presentation";

export function normalizeWorkspacePresentation(value) {
  const tools = {};
  for (const scope of ["video", "series"]) {
    const candidate = value?.tools?.[scope];
    tools[scope] = isPanelAllowedForScope(candidate, scope)
      ? candidate : scope === "video" ? "ai-summary" : "series-overview";
  }
  return { mode: value?.mode === "split" ? "split" : "focus", tools };
}

export function loadWorkspacePresentation(storage) {
  try {
    return normalizeWorkspacePresentation(JSON.parse(storage?.getItem(WORKSPACE_PRESENTATION_KEY) ?? "null"));
  } catch {
    return normalizeWorkspacePresentation(null);
  }
}

export function persistWorkspacePresentation(presentation, storage) {
  try {
    storage?.setItem(WORKSPACE_PRESENTATION_KEY, JSON.stringify(normalizeWorkspacePresentation(presentation)));
  } catch {
    return false;
  }
  return true;
}

export function resolveFocusTool(presentation, scope, mediaPreviewEnabled = true) {
  const tool = normalizeWorkspacePresentation(presentation).tools[scope];
  return tool === "preview" && !mediaPreviewEnabled ? "overview" : tool;
}
