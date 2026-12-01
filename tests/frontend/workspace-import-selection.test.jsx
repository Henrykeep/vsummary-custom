import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceImportSelection } from "@workspace/workspace/ui/shared/WorkspaceImportSelection";

const items = [
  { id: "sampling", title: "采样原理", duration_seconds: 121 },
  { id: "filtering", title: "滤波实践", duration_seconds: 240 },
];

function properties(overrides = {}) {
  return { open: true, items, selectedIds: items.map((item) => item.id), onChange: vi.fn(), onConfirm: vi.fn(), onClose: vi.fn(), ...overrides };
}

describe("import selection session and complete content", () => {
  it("resets the search when another selection session replaces the current one", async () => {
    const props = properties({ sessionKey: "first" });
    const { rerender } = render(<WorkspaceImportSelection {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索待导入视频" }), { target: { value: "采样" } });
    expect(screen.queryByRole("checkbox", { name: /滤波实践/ })).not.toBeInTheDocument();

    rerender(<WorkspaceImportSelection {...props} sessionKey="second" />);

    await waitFor(() => expect(screen.getByRole("textbox", { name: "搜索待导入视频" })).toHaveValue(""));
    expect(screen.getByRole("checkbox", { name: /滤波实践/ })).toBeInTheDocument();
  });

  it("clears a cancelled search before reopening the same mounted surface", async () => {
    const props = properties();
    const { rerender } = render(<WorkspaceImportSelection {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索待导入视频" }), { target: { value: "不存在" } });
    rerender(<WorkspaceImportSelection {...props} open={false} />);
    rerender(<WorkspaceImportSelection {...props} open />);

    await waitFor(() => expect(screen.getByRole("textbox", { name: "搜索待导入视频" })).toHaveValue(""));
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("makes hidden selections explicit without changing what confirmation imports", () => {
    const props = properties();
    render(<WorkspaceImportSelection {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索待导入视频" }), { target: { value: "采样" } });

    expect(screen.getByText(/1 个已选视频不在当前搜索结果中/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导入所选视频" }));
    expect(props.onConfirm).toHaveBeenCalledExactlyOnceWith(["sampling", "filtering"]);
    fireEvent.click(screen.getByRole("button", { name: "全不选" }));
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith([]);
  });

  it("keeps bulk actions explicitly scoped to every item while a search is active", async () => {
    const props = properties({ selectedIds: ["sampling"] });
    render(<WorkspaceImportSelection {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索待导入视频" }), { target: { value: "采样" } });
    await waitFor(() => expect(screen.getByText("作用于全部视频")).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "全选", exact: true }));
    expect(props.onChange).toHaveBeenCalledExactlyOnceWith(["sampling", "filtering"]);
    expect(screen.getByText(/已选/, { selector: ".workspace-import-selection-count" })).toHaveTextContent("已选 1 / 2 个视频");
  });

  it("still explains the selected hidden videos when no search result is visible", () => {
    const props = properties();
    render(<WorkspaceImportSelection {...props} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索待导入视频" }), { target: { value: "不存在" } });

    expect(screen.getByText("没有匹配的视频")).toBeInTheDocument();
    expect(screen.getByText(/2 个已选视频不在当前搜索结果中/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入所选视频" })).toBeEnabled();
  });

  it("wraps complete titles, including long identifiers, instead of hiding the distinguishing suffix", () => {
    const title = `第十章完整课程名称 ${"UnbrokenCourseIdentifier".repeat(8)} 最后一课`;
    render(<WorkspaceImportSelection {...properties({ items: [{ id: "long", title }], selectedIds: ["long"] })} />);

    const renderedTitle = screen.getByText(title);
    expect(renderedTitle).not.toHaveClass("truncate");
    expect(renderedTitle).not.toHaveClass("line-clamp-1");
    expect(renderedTitle).toHaveClass("whitespace-normal", "[overflow-wrap:anywhere]");
    expect(screen.getByRole("checkbox", { name: title })).toHaveAttribute("aria-checked", "true");
  });

  it("keeps pending selection immutable, including its search controls", () => {
    render(<WorkspaceImportSelection {...properties({ pending: true })} />);
    expect(screen.getByRole("textbox", { name: "搜索待导入视频" })).toBeDisabled();
    expect(screen.getAllByRole("checkbox").every((element) => element.disabled)).toBe(true);
    expect(screen.getByRole("button", { name: "正在准备…" })).toBeDisabled();
  });
});
