import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalHost } from "@src/local-features/workspace/localHost";


const originalStorage = Object.getOwnPropertyDescriptor(window, "localStorage");

beforeEach(() => {
  Object.defineProperty(window, "localStorage", { configurable: true, value: {
    getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn(),
  } });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalStorage) Object.defineProperty(window, "localStorage", originalStorage);
  else delete window.localStorage;
});


describe("Local server-side study pack capability", () => {
  it("explicitly offers a Local callback rather than browser download storage", async () => {
    const host = createLocalHost();
    const response = { scope: { workspace_id: "workspace", actor_id: "student" }, export: { complete: true } };
    const request = { expected_workspace_id: "workspace", expected_actor_id: "student", filters: { q: "控制" } };
    const fetchJson = vi.spyOn(host.api, "fetchJson").mockResolvedValue(response);
    const signal = new AbortController().signal;
    expect(host.features.studyPackExport).toBe(true);
    await expect(host.exportStudyPack(request, { signal })).resolves.toEqual(response);
    expect(fetchJson).toHaveBeenCalledWith("/api/local/study-packs/reading-marks", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), signal,
    });
  });

  it("does not mask a rejected or cancelled export as a successful download", async () => {
    const host = createLocalHost();
    const failure = new DOMException("Export cancelled", "AbortError");
    vi.spyOn(host.api, "fetchJson").mockRejectedValue(failure);
    await expect(host.exportStudyPack({ filters: {} })).rejects.toBe(failure);
  });

  it("keeps the established installation storage namespace without adding a new export cache", () => {
    const host = createLocalHost();
    const write = vi.spyOn(window.localStorage, "setItem");
    const fetchJson = vi.spyOn(host.api, "fetchJson").mockResolvedValue({});
    host.exportStudyPack({ filters: {} });
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });
});
