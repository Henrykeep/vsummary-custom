import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceFeatureGuide } from "@workspace/workspace/ui/shared/WorkspaceFeatureGuide";

const steps = [
  { title: "打开课程", description: "选择已经学过的一课。" },
  { title: "做一次练习", description: "在练习页作答并提交。" },
  { title: "回来复习", description: "从需要巩固的知识点开始。" },
];

afterEach(cleanup);

describe("feature guide", () => {
  it("keeps help discoverable without displaying a tutorial wall", () => {
    const onAction = vi.fn();
    render(<WorkspaceFeatureGuide title="复习怎么开始" steps={steps} actionLabel="去课程" onAction={onAction} />);
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "复习怎么开始" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    const region = screen.getByRole("region", { name: "复习怎么开始" });
    expect(within(region).getAllByRole("listitem")).toHaveLength(3);
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(within(region).getByRole("button", { name: "去课程" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("opens once when an asynchronous read confirms an empty collection", () => {
    const mounted = render(<WorkspaceFeatureGuide title="使用指南" steps={steps} />);
    mounted.rerender(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen />);
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    mounted.rerender(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen={false} />);
    mounted.rerender(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen />);
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
  });

  it("respects a user who has already read and closed the guide before loading finishes", () => {
    const mounted = render(<WorkspaceFeatureGuide title="使用指南" steps={steps} />);
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    mounted.rerender(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen />);
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps instructions readable while a start action is disabled", () => {
    const onAction = vi.fn();
    render(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen disabled actionLabel="去课程" onAction={onAction} />);
    const action = screen.getByRole("button", { name: "去课程" });
    expect(action).toBeDisabled();
    fireEvent.click(action);
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.keyDown(action, { key: "Escape" });
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
  });

  it("does not display a dead action without a callback", () => {
    render(<WorkspaceFeatureGuide title="使用指南" steps={steps} defaultOpen actionLabel="去课程" />);
    expect(screen.queryByRole("button", { name: "去课程" })).not.toBeInTheDocument();
  });
});
