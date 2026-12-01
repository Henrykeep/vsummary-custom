import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  WorkspaceSettingRow, WorkspaceSegmentedControl, WorkspaceMultiSelect,
  WorkspaceTextInput, WorkspaceSelect, WorkspaceProviderSelect, WorkspaceToggleSwitch,
} from "@workspace/workspace/ui/shared/WorkspaceSettingsControls";

const options = [{ id: "standard", label: "标准" }, { id: "detailed", label: "精细" }];

describe("setting row accessible names", () => {
  it.each([
    ["textbox", (onChange) => <WorkspaceTextInput value="" onChange={onChange} />],
    ["combobox", (onChange) => <WorkspaceSelect value="standard" options={options} onChange={onChange} />],
    ["button", (onChange) => <WorkspaceProviderSelect value="standard" options={options} onChange={onChange} />],
    ["button", (onChange) => <WorkspaceToggleSwitch checked onChange={onChange} />],
  ])("associates a %s with its row label and description", (role, control) => {
    render(<WorkspaceSettingRow title="处理策略" description="控制知识整理方式">{control(vi.fn())}</WorkspaceSettingRow>);
    const field = screen.getByRole(role, { name: "处理策略" });
    expect(field).toHaveAccessibleDescription("控制知识整理方式");
  });

  it("keeps an explicit control name ahead of the row default", () => {
    render(<WorkspaceSettingRow title="模型供应商" description="当前连接">
      <WorkspaceTextInput ariaLabel="API 地址" value="" onChange={() => {}} />
      <WorkspaceProviderSelect ariaLabel="模型名称" value="standard" options={options} onChange={() => {}} />
    </WorkspaceSettingRow>);
    expect(screen.getByRole("textbox", { name: "API 地址" })).toHaveAccessibleDescription("当前连接");
    expect(screen.getByRole("button", { name: "模型名称" })).toBeInTheDocument();
  });

  it("preserves native aria-label values without emitting ariaLabel onto an input", () => {
    render(<WorkspaceSettingRow title="默认名称"><WorkspaceTextInput aria-label="自定义名称" value="" onChange={() => {}} /></WorkspaceSettingRow>);
    const field = screen.getByRole("textbox", { name: "自定义名称" });
    expect(field).not.toHaveAttribute("ariaLabel");
  });
});

describe("segmented control semantics", () => {
  it("names the group, reports selection and preserves the exact setting callback", () => {
    const onChange = vi.fn();
    render(<WorkspaceSettingRow title="画面输入" description="按课程需要选择">
      <WorkspaceSegmentedControl value="standard" options={options} onChange={onChange} />
    </WorkspaceSettingRow>);
    const group = screen.getByRole("group", { name: "画面输入" });
    expect(within(group).getByRole("button", { name: "标准", pressed: true })).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: "精细", pressed: false }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("detailed");
  });

  it("uses the row name for a multi-select without changing selected values", () => {
    const onChange = vi.fn();
    render(<WorkspaceSettingRow title="笔记元素">
      <WorkspaceMultiSelect values={["standard"]} options={options} onChange={onChange} />
    </WorkspaceSettingRow>);
    const group = screen.getByRole("group", { name: "笔记元素" });
    fireEvent.click(within(group).getByRole("button", { name: "精细", pressed: false }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith(["standard", "detailed"]);
  });
});
