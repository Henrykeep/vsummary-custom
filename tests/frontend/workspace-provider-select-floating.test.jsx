import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProviderSelect } from "@workspace/workspace/ui/shared/WorkspaceSettingsControls";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";

const options = [
  { id: "auto", label: "自动", group: "官方" },
  { id: "local", label: "本地模型", group: "本地" },
  { id: "unavailable", label: "未下载", disabled: true, disabledReason: "模型需要先下载", group: "本地" },
  { id: "custom", label: "自定义模型…", group: "更多" },
];

afterEach(() => vi.restoreAllMocks());

describe("provider listbox portal", () => {
  it("escapes a clipping container and preserves groups, disabled and final options", () => {
    const onChange = vi.fn();
    const mounted = render(<div data-testid="clip" style={{ overflow: "hidden", height: 48 }}>
      <WorkspaceProviderSelect ariaLabel="模型选择" value="local" options={options} onChange={onChange} />
    </div>);
    fireEvent.click(screen.getByRole("button", { name: "模型选择" }));
    const listbox = screen.getByRole("listbox", { name: "模型选择" });
    expect(mounted.container.contains(listbox)).toBe(false);
    expect(listbox).toHaveClass("fixed");
    expect(within(listbox).getByRole("group", { name: "本地" })).toBeInTheDocument();
    expect(within(listbox).getByRole("option", { name: "未下载" })).toBeDisabled();
    fireEvent.click(within(listbox).getByRole("option", { name: "自定义模型…" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("custom");
  });

  it("keeps the modal boundary when reverse Tab returns from a portaled option to its first trigger", () => {
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () { return this.parentElement; });
    render(<WorkspaceDialog open title="选择器弹窗" showClose={false} footer={<button>最后一个控件</button>}>
      <WorkspaceProviderSelect ariaLabel="模型选择" value="local" options={options} onChange={() => {}} />
    </WorkspaceDialog>);
    const trigger = screen.getByRole("button", { name: "模型选择" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const selected = screen.getByRole("option", { name: "本地模型" });
    fireEvent.keyDown(selected, { key: "Tab", shiftKey: true });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最后一个控件" })).toHaveFocus();
  });

  it("closes safely if the select becomes disabled while its menu is open", () => {
    const mounted = render(<WorkspaceProviderSelect ariaLabel="模型选择" value="local" options={options} onChange={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "模型选择" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    mounted.rerender(<WorkspaceProviderSelect ariaLabel="模型选择" value="local" options={options} disabled onChange={() => {}} />);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
