import { useLayoutEffect } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceProvider, useWorkspaceRuntime } from "@workspace/runtime/WorkspaceProvider";
import { createReaderPreferencesApi, DEFAULT_READER_PREFERENCES, normalizeReaderPreferencesEnvelope } from "@workspace/workspace/model/readerPreferencesApi";
import { useReaderPreferences } from "@workspace/workspace/model/useReaderPreferences";
import { WorkspaceReaderPreferencesControls } from "@workspace/workspace/ui/shared/WorkspaceReaderPreferencesControls";

const owner = { workspace_id: "workspace-1", actor_id: "student-1" };
const envelope = (preferences = DEFAULT_READER_PREFERENCES, version = 0, scope = owner) => ({ scope, preferences, version, updated_at: version ? "2026-11-22T02:00:00Z" : null });
const receipt = (preferences, version, replayed = false) => ({ ...envelope(preferences, version), replayed });

function client() {
  return { fetchJson: vi.fn().mockResolvedValue(envelope()), dispose: vi.fn() };
}

function SharedReader({ onRuntime }) {
  const runtime = useWorkspaceRuntime();
  useLayoutEffect(() => { runtime.setReaderOwner(owner); }, [runtime.setReaderOwner]);
  onRuntime?.(runtime);
  return <><div aria-label="阅读页设置"><WorkspaceReaderPreferencesControls compact /></div><div aria-label="设置页阅读"><WorkspaceReaderPreferencesControls /></div></>;
}

describe("reader preferences contract", () => {
  it("validates the full bounded preference envelope instead of accepting corrupt or unowned data", () => {
    expect(normalizeReaderPreferencesEnvelope(envelope()).preferences).toEqual({ font_size: 16, line_height: 1.88, line_width_px: 768 });
    for (const preferences of [{ ...DEFAULT_READER_PREFERENCES, font_size: 13 }, { ...DEFAULT_READER_PREFERENCES, font_size: 16.5 },
      { ...DEFAULT_READER_PREFERENCES, line_height: Infinity }, { ...DEFAULT_READER_PREFERENCES, line_height: "1.88" },
      { ...DEFAULT_READER_PREFERENCES, line_width_px: 1001 }, { font_size: 16 }]) {
      expect(() => normalizeReaderPreferencesEnvelope(envelope(preferences))).toThrow();
    }
    expect(() => normalizeReaderPreferencesEnvelope(envelope(DEFAULT_READER_PREFERENCES, 0, { ...owner, actor_id: "" }))).toThrow();
    expect(() => normalizeReaderPreferencesEnvelope({ ...envelope(), version: -1 })).toThrow();
    expect(() => normalizeReaderPreferencesEnvelope({ ...envelope(), updated_at: "invalid" })).toThrow();
  });

  it("uses read-only GET and explicit full PUT without browser storage", async () => {
    const api = client();
    const readerApi = createReaderPreferencesApi(api);
    await readerApi.get();
    expect(api.fetchJson).toHaveBeenLastCalledWith("/api/learning/reader-preferences", {});
    const request = { mutation_id: "3863031b-4b5d-49c5-9bfb-9a26347915c3", expected_workspace_id: owner.workspace_id,
      expected_actor_id: owner.actor_id, expected_version: 0, preferences: DEFAULT_READER_PREFERENCES };
    api.fetchJson.mockResolvedValue(receipt(DEFAULT_READER_PREFERENCES, 1));
    await readerApi.update(request);
    expect(api.fetchJson).toHaveBeenLastCalledWith("/api/learning/reader-preferences", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
    });
  });
});

describe("shared reader preference state", () => {
  it("waits for a verified owner, retains defaults, and never writes merely on mount", async () => {
    const api = client();
    const mounted = renderHook(({ scope }) => useReaderPreferences({ api, owner: scope }), { initialProps: { scope: null } });
    expect(mounted.result.current.applied).toEqual(DEFAULT_READER_PREFERENCES);
    expect(mounted.result.current.controlsDisabled).toBe(true);
    await act(async () => { await mounted.result.current.save(); });
    expect(api.fetchJson).not.toHaveBeenCalled();
    mounted.rerender({ scope: owner });
    await waitFor(() => expect(mounted.result.current.ready).toBe(true));
    expect(api.fetchJson).toHaveBeenCalledOnce();
    expect(api.fetchJson.mock.calls[0][1].method).toBeUndefined();
  });

  it("shares previews between reading and settings without recreating action factories", async () => {
    const api = client();
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    const runtimes = [];
    render(<WorkspaceProvider host={{ api, storage }}><SharedReader onRuntime={(runtime) => runtimes.push(runtime)} /></WorkspaceProvider>);
    const reading = within(screen.getByLabelText("阅读页设置"));
    const settings = within(screen.getByLabelText("设置页阅读"));
    await waitFor(() => expect(reading.getByRole("button", { name: "正文字号：18px" })).toBeEnabled());
    fireEvent.click(reading.getByRole("button", { name: "正文字号：18px" }));
    expect(settings.getByRole("button", { name: "正文字号：18px" })).toHaveAttribute("aria-pressed", "true");
    expect(api.fetchJson).toHaveBeenCalledOnce();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(new Set(runtimes.map((runtime) => runtime.createContentActions)).size).toBe(1);
    expect(new Set(runtimes.map((runtime) => runtime.useDataEffects)).size).toBe(1);
  });

  it("freezes duplicate saves and uses the confirmed scope plus version", async () => {
    const api = client();
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change({ font_size: 18 }));
    let resolveSave;
    api.fetchJson.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    let saving;
    act(() => { saving = result.current.save(); });
    await act(async () => { await result.current.save(); });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    const request = JSON.parse(api.fetchJson.mock.calls[1][1].body);
    expect(request).toEqual({ mutation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), expected_workspace_id: owner.workspace_id,
      expected_actor_id: owner.actor_id, expected_version: 0, preferences: { ...DEFAULT_READER_PREFERENCES, font_size: 18 } });
    act(() => result.current.change({ font_size: 20 }));
    expect(result.current.draft.font_size).toBe(18);
    await act(async () => { resolveSave(receipt(request.preferences, 1)); await saving; });
    expect(result.current.dirty).toBe(false);
    expect(result.current.version).toBe(1);
  });

  it("retains a conflict draft, compares the current save, and reapplies only explicitly", async () => {
    const api = client();
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change({ font_size: 18 }));
    const current = envelope({ ...DEFAULT_READER_PREFERENCES, font_size: 20 }, 3);
    api.fetchJson.mockRejectedValueOnce(Object.assign(new Error("另一窗口已修改"), { status: 409,
      code: "reader_preferences_conflict", detail: { current } }));
    await act(async () => { await result.current.save(); });
    expect(result.current.draft.font_size).toBe(18);
    expect(result.current.conflict.current.preferences.font_size).toBe(20);
    expect(result.current.version).toBe(3);
    await act(async () => { await result.current.save(); });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    api.fetchJson.mockResolvedValueOnce(receipt({ ...DEFAULT_READER_PREFERENCES, font_size: 18 }, 4));
    await act(async () => { await result.current.reapply(); });
    const request = JSON.parse(api.fetchJson.mock.calls[2][1].body);
    expect(request.expected_version).toBe(3);
    expect(request.preferences.font_size).toBe(18);
    expect(result.current.conflict).toBeNull();
  });

  it("does not write when choosing the server value after a conflict", async () => {
    const api = client();
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change({ font_size: 18 }));
    api.fetchJson.mockRejectedValueOnce(Object.assign(new Error("冲突"), { status: 409, code: "reader_preferences_conflict",
      detail: { current: envelope({ ...DEFAULT_READER_PREFERENCES, font_size: 20 }, 1) } }));
    await act(async () => { await result.current.save(); });
    act(() => result.current.useCurrent());
    expect(result.current.draft.font_size).toBe(20);
    expect(result.current.conflict).toBeNull();
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("retains an uncertain request and retries the identical UUID and body without a blind overwrite", async () => {
    const api = client();
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change({ font_size: 18 }));
    api.fetchJson.mockRejectedValueOnce(new Error("保存响应丢失"));
    await act(async () => { await result.current.save(); });
    const firstBody = api.fetchJson.mock.calls[1][1].body;
    expect(result.current.pendingMutation).not.toBeNull();
    expect(result.current.controlsDisabled).toBe(true);
    api.fetchJson.mockResolvedValueOnce(envelope({ ...DEFAULT_READER_PREFERENCES, font_size: 20 }, 2));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.draft.font_size).toBe(18);
    expect(api.fetchJson.mock.calls.filter(([, options]) => options.method === "PUT")).toHaveLength(1);
    api.fetchJson.mockResolvedValueOnce(receipt({ ...DEFAULT_READER_PREFERENCES, font_size: 20 }, 2, true));
    await act(async () => { await result.current.retry(); });
    expect(api.fetchJson.mock.calls[3][1].body).toBe(firstBody);
    expect(result.current.pendingMutation).toBeNull();
    expect(result.current.conflict.current.preferences.font_size).toBe(20);
    expect(result.current.draft.font_size).toBe(18);
  });

  it("clears old drafts and late receipts on an actor change even when the API object stays the same", async () => {
    const api = client();
    const mounted = renderHook(({ scope }) => useReaderPreferences({ api, owner: scope }), { initialProps: { scope: owner } });
    await waitFor(() => expect(mounted.result.current.ready).toBe(true));
    act(() => mounted.result.current.change({ font_size: 18 }));
    let resolveSave;
    api.fetchJson.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    let saving;
    act(() => { saving = mounted.result.current.save(); });
    const other = { ...owner, actor_id: "student-2" };
    api.fetchJson.mockResolvedValueOnce(envelope(DEFAULT_READER_PREFERENCES, 0, other));
    mounted.rerender({ scope: other });
    await waitFor(() => expect(mounted.result.current.ready).toBe(true));
    expect(mounted.result.current.draft).toEqual(DEFAULT_READER_PREFERENCES);
    expect(mounted.result.current.pendingMutation).toBeNull();
    await act(async () => { resolveSave(receipt({ ...DEFAULT_READER_PREFERENCES, font_size: 18 }, 1)); await saving; });
    expect(mounted.result.current.scope.actor_id).toBe("student-2");
    expect(mounted.result.current.draft.font_size).toBe(16);
    mounted.rerender({ scope: null });
    expect(mounted.result.current.applied).toEqual(DEFAULT_READER_PREFERENCES);
    expect(mounted.result.current.controlsDisabled).toBe(true);
  });

  it("clears preferences when a GET scope echo disagrees instead of silently adopting a different actor", async () => {
    const api = client();
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change({ font_size: 18 }));
    api.fetchJson.mockResolvedValueOnce(envelope({ ...DEFAULT_READER_PREFERENCES, font_size: 22 }, 7, { ...owner, actor_id: "other" }));
    await act(async () => { await result.current.refresh(); });
    expect(result.current.ready).toBe(false);
    expect(result.current.applied).toEqual(DEFAULT_READER_PREFERENCES);
    expect(result.current.draft).toEqual(DEFAULT_READER_PREFERENCES);
    expect(result.current.pendingMutation).toBeNull();
    await act(async () => { await result.current.save(); });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("resets through a normal scoped, versioned PUT, not the global settings endpoint", async () => {
    const api = client();
    api.fetchJson.mockResolvedValueOnce(envelope({ ...DEFAULT_READER_PREFERENCES, font_size: 20 }, 4));
    const { result } = renderHook(() => useReaderPreferences({ api, owner }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    api.fetchJson.mockResolvedValueOnce(receipt(DEFAULT_READER_PREFERENCES, 5));
    await act(async () => { await result.current.reset(); });
    const request = JSON.parse(api.fetchJson.mock.calls[1][1].body);
    expect(request.expected_version).toBe(4);
    expect(request.preferences).toEqual(DEFAULT_READER_PREFERENCES);
    expect(api.fetchJson.mock.calls.every(([path]) => path === "/api/learning/reader-preferences")).toBe(true);
  });
});
