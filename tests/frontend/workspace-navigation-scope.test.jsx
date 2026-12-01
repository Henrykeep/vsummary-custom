import { createPortal } from "react-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceNavigationScope } from "@workspace/workspace/ui/shared/WorkspaceNavigationScope";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits, useWorkspaceNavigationGuard } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";

function Editor({ dirty = false, pending = false, portal = false, name }) {
  const marker = useWorkspaceNavigationGuard(dirty, { pending });
  const content = <section {...marker} aria-label={name}>{name}</section>;
  return portal ? createPortal(content, document.body) : content;
}

function Scope({ name, children }) {
  return <WorkspaceNavigationScope value={name}><div data-testid={`scope-${name}`} data-workspace-navigation-scope={name}>{children}</div></WorkspaceNavigationScope>;
}

describe("workspace-scoped portal navigation protection", () => {
  it("detects its own portal's dirty editor outside the page container", () => {
    render(<Scope name="first"><Editor name="本页理由草稿" dirty portal /></Scope>);
    const root = screen.getByTestId("scope-first");
    expect(root).not.toContainElement(screen.getByLabelText("本页理由草稿"));
    expect(hasUnsavedWorkspaceEdits(root)).toBe(true);
    expect(hasPendingWorkspaceEdits(root)).toBe(false);
  });

  it("does not block a different workspace because another portal is saving", () => {
    render(<><Scope name="first"><Editor name="本页编辑" /></Scope><Scope name="second"><Editor name="另页保存" pending portal /></Scope></>);
    expect(hasUnsavedWorkspaceEdits(screen.getByTestId("scope-first"))).toBe(false);
    expect(hasPendingWorkspaceEdits(screen.getByTestId("scope-first"))).toBe(false);
    expect(hasPendingWorkspaceEdits(screen.getByTestId("scope-second"))).toBe(true);
  });

  it("continues detecting legacy descendant markers and root markers", () => {
    const view = render(<div data-testid="root"><div data-workspace-unsaved-edits="true" /></div>);
    expect(hasUnsavedWorkspaceEdits(screen.getByTestId("root"))).toBe(true);
    view.rerender(<div data-testid="root" data-workspace-pending-edits="true" />);
    expect(hasPendingWorkspaceEdits(screen.getByTestId("root"))).toBe(true);
  });

  it("guards beforeunload while pending and releases it only after the editor is no longer guarded", () => {
    const view = render(<Scope name="first"><Editor name="本页保存" pending portal /></Scope>);
    const blocked = new Event("beforeunload", { cancelable: true });
    fireEvent(window, blocked);
    expect(blocked.defaultPrevented).toBe(true);
    view.rerender(<Scope name="first"><Editor name="本页保存" portal /></Scope>);
    const allowed = new Event("beforeunload", { cancelable: true });
    fireEvent(window, allowed);
    expect(allowed.defaultPrevented).toBe(false);
    expect(hasPendingWorkspaceEdits(screen.getByTestId("scope-first"))).toBe(false);
  });
});
