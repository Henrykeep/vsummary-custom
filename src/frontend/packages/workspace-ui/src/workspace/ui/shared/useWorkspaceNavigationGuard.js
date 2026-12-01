import { useEffect } from "react";
import { useWorkspaceNavigationScope } from "./WorkspaceNavigationScope";

function hasGuardMarker(root, attribute) {
  const target = root ?? (typeof document === "undefined" ? null : document);
  if (!target) return false;
  const selector = `[${attribute}="true"]`;
  if (target.matches?.(selector) || target.querySelector?.(selector)) return true;
  const scope = target.dataset?.workspaceNavigationScope;
  if (!scope || typeof document === "undefined") return false;
  return Array.from(document.querySelectorAll(selector)).some((marker) => marker.dataset.workspaceNavigationScope === scope);
}

export function hasUnsavedWorkspaceEdits(root) {
  return hasGuardMarker(root, "data-workspace-unsaved-edits");
}

export function hasPendingWorkspaceEdits(root) {
  return hasGuardMarker(root, "data-workspace-pending-edits");
}

export function useWorkspaceNavigationGuard(dirty, { pending = false } = {}) {
  const scope = useWorkspaceNavigationScope();
  const guarded = Boolean(dirty || pending);
  useEffect(() => {
    if (!guarded || typeof window === "undefined") return undefined;
    const preventUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [guarded]);
  return {
    "data-workspace-navigation-scope": scope ?? undefined,
    "data-workspace-unsaved-edits": guarded ? "true" : undefined,
    "data-workspace-pending-edits": pending ? "true" : undefined,
  };
}
