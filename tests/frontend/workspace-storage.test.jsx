import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceStoragePanel, formatStorageBytes } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceStoragePanel";

afterEach(() => vi.unstubAllGlobals());

describe("storage management", () => {
  it("formats logical storage sizes", () => {
    expect(formatStorageBytes(1024 ** 3)).toBe("1.0 GiB");
    expect(formatStorageBytes(null)).toBe("未单独统计");
  });

  it("only deletes after a preview and explicit confirmation", async () => {
    const snapshot = { locations: [], volumes: [], warnings: [] };
    const request = vi.fn(async (path) => ({ ok: true, json: async () => path.endsWith("cleanup-preview") ? { token: "token", bytes: 10, files: [{ path: "D:/cache/summary.json", bytes: 10 }] } : path.endsWith("cleanup") ? { removed_files: 1, freed_bytes: 10 } : snapshot }));
    vi.stubGlobal("fetch", request);
    render(<WorkspaceStoragePanel />);
    await waitFor(() => expect(screen.getByText("预览可清理文件")).not.toBeDisabled());
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("预览可清理文件"));
    const remove = await screen.findByText("确认清理");
    expect(remove).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(remove);
    await screen.findByText("已清理 1 个文件，释放 10 B");
    const cleanup = request.mock.calls.find(([path]) => path === "/api/storage/cleanup");
    expect(JSON.parse(cleanup[1].body)).toEqual({ token: "token", confirm: true });
  });
});
