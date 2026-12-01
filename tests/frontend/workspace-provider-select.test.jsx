import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceProviderSelect } from "@workspace/workspace/ui/shared/WorkspaceSettingsControls";
import { WorkspaceSettingsPanel } from "@src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { defaultLocalUiSettings } from "@src/local-features/workspace/model/localUiSettings";

const options = [
  { id: "auto", label: "自动" },
  { id: "standard", label: "标准" },
  { id: "unavailable", label: "暂不可用", disabled: true, disabledReason: "此模型尚未下载" },
  { id: "detailed", label: "详细" },
];

function renderSelect(properties = {}) {
  const onChange = vi.fn();
  const onParentKeyDown = vi.fn();
  render(
    <div onKeyDown={onParentKeyDown}>
      <button type="button">前一个控件</button>
      <WorkspaceProviderSelect ariaLabel="导图层级" value="standard" options={options} onChange={onChange} {...properties} />
      <button type="button">后一个控件</button>
    </div>,
  );
  const trigger = screen.getByRole("button", { name: "导图层级" });
  trigger.focus();
  return { trigger, onChange, onParentKeyDown };
}

describe("workspace provider select keyboard behavior", () => {
  it.each([false, true])("closes on Tab without cancelling native focus navigation (reverse=%s)", (shiftKey) => {
    const { trigger, onChange } = renderSelect();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const selected = screen.getByRole("option", { name: "标准" });
    expect(selected).toHaveFocus();

    const defaultAllowed = fireEvent.keyDown(selected, { key: "Tab", shiftKey });

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
    expect(defaultAllowed).toBe(true);
  });

  it("closes on Escape, returns focus and does not dismiss an enclosing surface", () => {
    const { trigger, onChange, onParentKeyDown } = renderSelect();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const selected = screen.getByRole("option", { name: "标准" });
    onParentKeyDown.mockClear();

    const defaultAllowed = fireEvent.keyDown(selected, { key: "Escape" });

    expect(defaultAllowed).toBe(false);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(onParentKeyDown).not.toHaveBeenCalled();
  });

  it("focuses the selected option and uses arrows, Home and End without selecting disabled options", () => {
    const { trigger, onChange } = renderSelect();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const automatic = screen.getByRole("option", { name: "自动" });
    const standard = screen.getByRole("option", { name: "标准" });
    const unavailable = screen.getByRole("option", { name: "暂不可用" });
    const detailed = screen.getByRole("option", { name: "详细" });
    expect(standard).toHaveFocus();
    expect(unavailable).toBeDisabled();

    fireEvent.keyDown(standard, { key: "ArrowDown" });
    expect(detailed).toHaveFocus();
    fireEvent.keyDown(detailed, { key: "ArrowDown" });
    expect(automatic).toHaveFocus();
    fireEvent.keyDown(automatic, { key: "ArrowUp" });
    expect(detailed).toHaveFocus();
    fireEvent.keyDown(detailed, { key: "Home" });
    expect(automatic).toHaveFocus();
    fireEvent.keyDown(automatic, { key: "End" });
    expect(detailed).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("preserves option selection and returns focus to the trigger", () => {
    const { trigger, onChange } = renderSelect();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    fireEvent.click(screen.getByRole("option", { name: "详细" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("detailed");
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("does not open a disabled select", () => {
    const { trigger, onChange } = renderSelect({ disabled: true });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("workspace settings switch names", () => {
  it.each([
    { initialTab: "general", label: "显示关键收获", setting: "showTakeaways" },
    { initialTab: "ai", label: "AI 概括多模态", setting: "aiSummaryMultimodalEnabled" },
    { initialTab: "rag", label: "开启 RAG 重排序模型", setting: "ragRerankEnabled" },
    { initialTab: "keys", label: "联网搜索", setting: "webSearchEnabled" },
  ])("names $label and preserves its setting change", ({ initialTab, label, setting }) => {
    const onChangeSetting = vi.fn();
    render(<WorkspaceSettingsPanel ui={defaultLocalUiSettings} initialTab={initialTab} fasterWhisperModels={[]} onChangeSetting={onChangeSetting} />);
    const toggle = screen.getByRole("button", { name: label, pressed: defaultLocalUiSettings[setting] });
    fireEvent.click(toggle);
    expect(onChangeSetting).toHaveBeenCalledExactlyOnceWith(setting, !defaultLocalUiSettings[setting]);
  });
});
