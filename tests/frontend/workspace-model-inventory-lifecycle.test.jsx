import { StrictMode, useCallback, useMemo, useReducer } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createLocalWorkspaceEffects } from "../../src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects";
import { createWorkspaceSettingsActions } from "../../src/frontend/src/local-features/workspace/model/workspaceSettingsActions";
import { createLocalWorkspaceApi } from "../../src/frontend/src/local-features/api/localWorkspaceApi";
import { getSettingsWriteState } from "../../src/frontend/src/local-features/workspace/model/settingsWriteLifecycle";
import { defaultLocalUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiSettings";

const idleAsr = () => ({ id: "small", status: "idle", downloaded: false, job_id: null });
const idleRag = () => ({ key: "embedding", status: "idle", downloaded: false, job_id: null });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

function createApi(overrides = {}) {
  return {
    loadWorkspaceSettings: vi.fn().mockResolvedValue({ asrProvider: "faster_whisper", runtimeCapabilities: { fasterWhisperAvailable: true } }),
    loadFasterWhisperModels: vi.fn().mockResolvedValue([idleAsr()]),
    loadRagModels: vi.fn().mockResolvedValue([idleRag()]),
    loadProviderSettings: vi.fn().mockResolvedValue({}),
    loadProviderUsage: vi.fn().mockResolvedValue({}),
    ...overrides,
  };
}

function createSettingsLedger(initialUi = defaultLocalUiSettings, { providerReads = false } = {}) {
  let server = Object.fromEntries(Object.entries(initialUi).map(([key, value]) => [
    key.replace(/[A-Z]/g, character => `_${character.toLowerCase()}`), value,
  ]));
  const requests = [];
  const copy = value => JSON.parse(JSON.stringify(value));
  const fetchJson = vi.fn((path, options = {}) => {
    const completion = deferred();
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    const snapshot = copy(server);
    let committed = null;
    const request = {
      path, method, body, snapshot, completed: false,
      commit() {
        if (method === "PUT" && committed === null) {
          server = { ...server, ...body };
          committed = copy(server);
        }
      },
      complete() {
        request.completed = true;
        request.commit();
        completion.resolve(method === "PUT" ? committed : snapshot);
      },
      fail(error) { request.completed = true; completion.reject(error); },
    };
    requests.push(request);
    if (path !== "/api/settings" && path !== "/api/provider-settings") {
      throw new Error(`Unexpected fixture endpoint: ${method} ${path}`);
    }
    return completion.promise;
  });
  const localApi = createLocalWorkspaceApi({ fetchJson });
  const api = createApi({
    loadWorkspaceSettings: localApi.loadWorkspaceSettings,
    updateWorkspaceSettings: localApi.updateWorkspaceSettings,
    updateProviderSettings: localApi.updateProviderSettings,
    testAsrSettings: vi.fn().mockResolvedValue({ ok: true }),
    ...(providerReads ? { loadProviderSettings: localApi.loadProviderSettings } : {}),
  });
  return {
    api, requests,
    reads: (path = "/api/settings") => requests.filter(request => request.path === path && request.method === "GET"),
    writes: () => requests.filter(request => request.method === "PUT"),
    setServerFields(fields) {
      for (const [key, value] of Object.entries(fields)) server[key.replace(/[A-Z]/g, character => `_${character.toLowerCase()}`)] = value;
    },
    completeReads(path = "/api/settings") {
      requests.filter(request => request.path === path && request.method === "GET" && !request.completed)
        .forEach(request => request.complete());
    },
  };
}

function setup({ api = createApi(), initial = {}, strict = false, commitActions = true } = {}) {
  const storage = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() };
  const actions = vi.fn();
  const current = { state: null, dispatch: null };
  let activeApi = api;
  let overrides = {};
  function Harness({ client, stateOverrides }) {
    const [state, dispatch] = useReducer(workspaceReducer, null, () => ({
      ...createInitialWorkspaceState({ storage, ui: defaultLocalUiSettings }),
      backendReady: true,
      loading: false,
      ...initial,
    }));
    const observedDispatch = useCallback((action) => { actions(action); if (commitActions) dispatch(action); }, []);
    const Effects = useMemo(() => createLocalWorkspaceEffects(client), [client]);
    const effective = { ...state, ...stateOverrides, ui: { ...state.ui, ...stateOverrides.ui } };
    current.state = effective;
    current.dispatch = observedDispatch;
    return <Effects state={effective} dispatch={observedDispatch} />;
  }
  const element = () => strict
    ? <StrictMode><Harness client={activeApi} stateOverrides={overrides} /></StrictMode>
    : <Harness client={activeApi} stateOverrides={overrides} />;
  const view = render(element());
  return {
    api, actions, current,
    unmount: view.unmount,
    rerender(next = {}, client = activeApi) {
      activeApi = client;
      overrides = { ...overrides, ...next };
      view.rerender(element());
    },
  };
}

const settle = () => act(async () => {});
const advance = (milliseconds) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
let hidden;
let network;

beforeEach(() => {
  vi.useFakeTimers();
  hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  network = vi.fn(() => { throw new Error("Real network is forbidden in model inventory fixtures"); });
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  cleanup();
  expect(network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("model inventory demand and verified settings", () => {
  it("waits for real settings and reads only the resolved ASR provider", async () => {
    const settings = deferred();
    const api = createApi({ loadWorkspaceSettings: vi.fn(() => settings.promise) });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    await advance(300000);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await act(async () => settings.resolve({ asrProvider: "whisper_cpp", runtimeCapabilities: { fasterWhisperAvailable: false } }));
    expect(api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.ui.asrProvider).toBe("whisper_cpp");
  });

  it.each([
    { asrProvider: "aliyun_bailian", runtimeCapabilities: { fasterWhisperAvailable: true } },
    { asrProvider: "faster_whisper", runtimeCapabilities: { fasterWhisperAvailable: false } },
  ])("does not query an unavailable local ASR inventory: %j", async (settings) => {
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockResolvedValue(settings) });
    setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    await advance(300000);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).toHaveBeenCalled();
  });

  it("does not invent model readiness or start inventories after settings failure", async () => {
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockRejectedValue(new Error("settings unavailable")) });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    await advance(300000);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    expect(test.current.state.fasterWhisperModels).toEqual([]);
    expect(test.current.state.ragModels).toEqual([]);
    expect(test.actions).toHaveBeenCalledWith(expect.objectContaining({ type: "load_failed", message: "settings unavailable" }));
  });

  it("recovers transient settings failure before discovering restart-era downloads", async () => {
    const api = createApi({
      loadWorkspaceSettings: vi.fn().mockRejectedValueOnce(new Error("settings offline"))
        .mockResolvedValue({ asrProvider: "whisper_cpp" }),
      loadFasterWhisperModels: vi.fn().mockResolvedValue([{ ...idleAsr(), status: "running", job_id: "restart-asr", progress: 31 }]),
    });
    const test = setup({ api });
    await settle();
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await advance(14999);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledOnce();
    await advance(1);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    await advance(5000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.modelDownloadsById.small).toEqual(expect.objectContaining({ job_id: "restart-asr", progress: 31 }));
    await advance(1000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
  });

  it("does not let late initial settings overwrite the user's newly saved settings", async () => {
    const oldSettings = deferred();
    const savedSettings = { ...defaultLocalUiSettings, asrProvider: "aliyun_bailian", theme: "dark" };
    const api = createApi({
      loadWorkspaceSettings: vi.fn().mockImplementationOnce(() => oldSettings.promise).mockResolvedValue(savedSettings),
      updateWorkspaceSettings: vi.fn().mockResolvedValue(savedSettings),
    });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    await act(async () => test.current.dispatch({ type: "workspace_setting_edited", key: "theme", value: "dark" }));
    const actions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api, coreApi: {} });
    await act(async () => actions.onChangeSetting("asrProvider", "aliyun_bailian"));
    expect(api.updateWorkspaceSettings).toHaveBeenCalledWith(expect.objectContaining({ asrProvider: "aliyun_bailian", theme: "dark" }));
    await act(async () => oldSettings.resolve({ ...defaultLocalUiSettings, asrProvider: "faster_whisper", theme: "light" }));
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
    expect(test.current.state.ui.theme).toBe("dark");
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await advance(14999);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledOnce();
    await advance(1);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.ui.theme).toBe("dark");
  });

  it("does not repeat global failure resets while retrying settings and cancels retries on unmount", async () => {
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockRejectedValue(new Error("settings offline")) });
    const test = setup({ api });
    await settle();
    await advance(15000);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(test.actions.mock.calls.filter(([action]) => action.type === "load_failed")).toHaveLength(1);
    test.unmount();
    await advance(300000);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
  });

  it("pauses settings retry in hidden browser pages and confirms settings after visibility returns", async () => {
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockRejectedValueOnce(new Error("settings offline"))
      .mockResolvedValue({ asrProvider: "whisper_cpp" }) });
    setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(300000);
    expect(api.loadWorkspaceSettings).toHaveBeenCalledOnce();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
  });

  it("keeps a newer UI generation when settings edits go A to B and back to A", async () => {
    const oldSettings = deferred();
    const confirmed = { asrProvider: "aliyun_bailian", theme: "light" };
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockImplementationOnce(() => oldSettings.promise).mockResolvedValue(confirmed) });
    const test = setup({ api, initial: { settingsPanelOpen: true, ui: { ...defaultLocalUiSettings, asrProvider: "aliyun_bailian" } } });
    await settle();
    await act(async () => test.current.dispatch({ type: "workspace_setting_edited", key: "theme", value: "dark" }));
    await act(async () => test.current.dispatch({ type: "workspace_setting_edited", key: "theme", value: "light" }));
    await act(async () => oldSettings.resolve({ asrProvider: "aliyun_bailian", theme: "dark" }));
    expect(test.current.state.ui.theme).toBe("light");
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await advance(15000);
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.ui.theme).toBe("light");
  });

  it("defers one hidden-settings discovery and does not keep reading idle inventories", async () => {
    const test = setup();
    await settle();
    expect(test.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(test.api.loadRagModels).not.toHaveBeenCalled();
    expect(test.current.state.fasterWhisperModels).toEqual([]);
    expect(test.current.state.ragModels).toEqual([]);
    await advance(4999);
    expect(test.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    await advance(1);
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.fasterWhisperModels[0].downloaded).toBe(false);
    expect(test.current.state.ragModels[0].downloaded).toBe(false);
    await advance(300000);
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
  });

  it("reads on first demand and reuses only fresh successful inventories across close/reopen", async () => {
    const test = setup();
    await settle();
    test.rerender({ settingsPanelOpen: true });
    await settle();
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
    test.rerender({ settingsPanelOpen: false });
    await advance(3000);
    test.rerender({ settingsPanelOpen: true });
    await settle();
    test.rerender({ settingsPanelOpen: false });
    await advance(56000);
    test.rerender({ settingsPanelOpen: true });
    await settle();
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
    test.rerender({ settingsPanelOpen: false });
    await advance(1001);
    test.rerender({ settingsPanelOpen: true });
    await settle();
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(test.api.loadRagModels).toHaveBeenCalledTimes(2);
  });

  it("does not overlap or replay an in-flight idle read during rapid settings toggles", async () => {
    const asr = deferred();
    const rag = deferred();
    const api = createApi({ loadFasterWhisperModels: vi.fn(() => asr.promise), loadRagModels: vi.fn(() => rag.promise) });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({ settingsPanelOpen: false });
    test.rerender({ settingsPanelOpen: true });
    test.rerender({ settingsPanelOpen: false });
    test.rerender({ settingsPanelOpen: true });
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    await act(async () => { asr.resolve([idleAsr()]); rag.resolve([idleRag()]); });
    await advance(0);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
  });
});

describe("settings write events and authoritative model confirmation", () => {
  it("does not query a server-disabled faster-whisper runtime after a failed provider edit", async () => {
    const ledger = createSettingsLedger({
      ...defaultLocalUiSettings,
      runtimeCapabilities: { faster_whisper_available: false, gpu_embedding_available: false, unavailable_reason: "fixture runtime unavailable" },
    });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"); });
    await act(async () => ledger.reads()[0].complete());
    await act(async () => { ledger.writes()[0].fail(new Error("fixture write failed")); await saving; });
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(ledger.reads()[1].snapshot.runtime_capabilities.faster_whisper_available).toBe(false);
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
    expect(test.current.state.error).toBe("fixture write failed");
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
    await advance(300000);
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
  });

  it("retains a confirmed snake-case runtime disablement while another real save is pending", async () => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, runtimeCapabilities: { faster_whisper_available: false } });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    await act(async () => ledger.completeReads());
    expect(test.current.state.ui.runtimeCapabilities.faster_whisper_available).toBe(false);
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    const themeActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let themeSaving;
    await act(async () => { themeSaving = themeActions.onChangeSetting("theme", "dark"); });
    await act(async () => { ledger.writes()[0].complete(); await themeSaving; });
    expect(test.current.state.ui.asrProvider).toBe("faster_whisper");
    expect(test.current.state.ui.theme).toBe("dark");
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"); });
    await advance(300000);
    expect(getSettingsWriteState(test.current.dispatch).pending).toBe(1);
    expect(ledger.reads()).toHaveLength(1);
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    await act(async () => { ledger.writes()[1].complete(); await saving; });
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(ledger.reads()).toHaveLength(2);
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
  });

  it.each([
    { key: "openaiModel", value: "fixture-unsaved-provider-model" },
    { key: "hfEndpoint", value: "https://fixture-unsaved-endpoint.invalid" },
  ])("keeps an unsaved $key text draft through old and fresh provider reads without blocking models", async ({ key, value }) => {
    const ledger = createSettingsLedger(defaultLocalUiSettings, { providerReads: true });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => settingsActions.onChangeSetting(key, value));
    expect(ledger.writes()).toEqual([]);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(test.current.state.ui[key]).toBe(value);
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(test.current.state.ui[key]).toBe(value);
    expect(ledger.reads("/api/provider-settings")).toHaveLength(2);
    expect(ledger.api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("faster_whisper");
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
    await advance(300000);
    expect(ledger.reads("/api/provider-settings")).toHaveLength(2);
    expect(test.current.state.ui[key]).toBe(value);
    const saveActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = saveActions.onSaveProviderSettings(); });
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    const canonical = key === "openaiModel" ? "fixture-canonical-provider-model" : "https://fixture-canonical-endpoint.invalid";
    ledger.setServerFields({ [key]: canonical });
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(ledger.reads("/api/provider-settings")).toHaveLength(3);
    expect(test.current.state.ui[key]).toBe(canonical);
    const noKeySave = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => { saving = noKeySave.onSaveProviderSettings(); });
    expect(ledger.writes()[1].body.openai_api_key).toBeNull();
    const keyEdit = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => keyEdit.onChangeSetting("openaiApiKey", "fixture-key-after-no-key-save"));
    await act(async () => { ledger.writes()[1].complete(); await saving; });
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-key-after-no-key-save");
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-key-after-no-key-save");
    const firstKeySave = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => { saving = firstKeySave.onSaveApiKey(); });
    ledger.writes()[2].commit();
    const nextKeyEdit = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => nextKeyEdit.onChangeSetting("openaiApiKey", "fixture-newer-key-draft"));
    await act(async () => { ledger.writes()[2].complete(); await saving; });
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-newer-key-draft");
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-newer-key-draft");
    expect(getSettingsWriteState(test.current.dispatch).providerConfirmedSettings).not.toHaveProperty("openaiApiKey");
    expect(JSON.stringify(getSettingsWriteState(test.current.dispatch))).not.toContain("fixture-newer-key-draft");
    const finalKeySave = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => { saving = finalKeySave.onSaveApiKey(); });
    await act(async () => { ledger.writes()[3].complete(); await saving; });
    expect(test.current.state.ui.openaiApiKey).toBe("");
    const heldTextSave = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => { saving = heldTextSave.onSaveProviderSettings(); });
    ledger.writes()[4].commit();
    const newerText = key === "openaiModel" ? "fixture-later-public-draft" : "https://fixture-later-public-draft.invalid";
    const newerTextEdit = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => newerTextEdit.onChangeSetting(key, newerText));
    const preQueueKeyEdit = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => preQueueKeyEdit.onChangeSetting("openaiApiKey", "fixture-enqueued-key-draft"));
    const queuedKeyActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let queuedKeySave;
    await act(async () => { queuedKeySave = queuedKeyActions.onSaveApiKey(); });
    expect(getSettingsWriteState(test.current.dispatch).pending).toBe(2);
    expect(ledger.writes()).toHaveLength(5);
    const postQueueEdit = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    await act(async () => postQueueEdit.onChangeSetting("openaiApiKey", "fixture-key-after-enqueue"));
    await act(async () => { ledger.writes()[4].complete(); await saving; });
    expect(test.current.state.ui[key]).toBe(newerText);
    expect(ledger.writes()).toHaveLength(6);
    expect(ledger.writes()[5].body.openai_api_key).toBe("fixture-enqueued-key-draft");
    await act(async () => { ledger.writes()[5].complete(); await queuedKeySave; });
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-key-after-enqueue");
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(test.current.state.ui[key]).toBe(newerText);
    expect(test.current.state.ui.openaiApiKey).toBe("fixture-key-after-enqueue");
  });

  it("does not replay an older same-domain ACK into UI or a later full settings PUT", async () => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, showTakeaways: false });
    const test = setup({ api: ledger.api });
    await settle();
    await act(async () => ledger.completeReads());
    const firstActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let firstSave;
    await act(async () => { firstSave = firstActions.onChangeSetting("showTakeaways", true); });
    ledger.writes()[0].commit();
    const secondActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let secondSave;
    await act(async () => { secondSave = secondActions.onChangeSetting("showTakeaways", false); });
    expect(getSettingsWriteState(test.current.dispatch).pending).toBe(2);
    expect(ledger.writes()).toHaveLength(1);
    await advance(300000);
    expect(ledger.writes()).toHaveLength(1);
    expect(ledger.writes()[0].completed).toBe(false);
    expect(test.current.state.ui.showTakeaways).toBe(false);
    await act(async () => { ledger.writes()[0].complete(); await firstSave; });
    expect(test.current.state.ui.showTakeaways).toBe(false);
    expect(ledger.writes()).toHaveLength(2);
    expect(ledger.writes()[1].body.show_takeaways).toBe(false);
    await act(async () => { ledger.writes()[1].complete(); await secondSave; });
    expect(test.current.state.ui.showTakeaways).toBe(false);
    const nextActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let nextSave;
    await act(async () => { nextSave = nextActions.onChangeSetting("webSearchEnabled", true); });
    expect(ledger.writes()[2].body.show_takeaways).toBe(false);
    await act(async () => { ledger.writes()[2].complete(); await nextSave; });
    expect(test.current.state.ui.showTakeaways).toBe(false);
  });

  it.each(["workspace", "provider"])("keeps the other response domain when an older %s ACK arrives last", async (firstDomain) => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, showTakeaways: firstDomain === "provider" });
    const test = setup({ api: ledger.api });
    await settle();
    await act(async () => ledger.completeReads());
    const firstActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let firstSave;
    await act(async () => { firstSave = firstDomain === "workspace"
      ? firstActions.onChangeSetting("showTakeaways", true) : firstActions.onSelectProviderModel("fixture-current-provider-model"); });
    ledger.writes()[0].commit();
    const secondActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let secondSave;
    await act(async () => { secondSave = firstDomain === "workspace"
      ? secondActions.onSelectProviderModel("fixture-current-provider-model") : secondActions.onChangeSetting("showTakeaways", false); });
    await act(async () => { ledger.writes()[1].complete(); await secondSave; });
    await act(async () => { ledger.writes()[0].complete(); await firstSave; });
    expect(test.current.state.ui.openaiModel).toBe("fixture-current-provider-model");
    expect(test.current.state.ui.showTakeaways).toBe(firstDomain === "workspace");
    const nextActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let nextSave;
    await act(async () => { nextSave = firstDomain === "workspace"
      ? nextActions.onSaveProviderSettings() : nextActions.onChangeSetting("webSearchEnabled", true); });
    expect(ledger.writes()[2].body).toEqual(expect.objectContaining(firstDomain === "workspace"
      ? { openai_model: "fixture-current-provider-model" } : { show_takeaways: false }));
    await act(async () => { ledger.writes()[2].complete(); await nextSave; });
  });

  it("does not accept a retry read across an optimistic edit and same-content save acknowledgement", async () => {
    const ledger = createSettingsLedger();
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"); });
    const optimisticUi = { ...test.current.state.ui };
    await act(async () => ledger.reads()[0].complete());
    await advance(15000);
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    expect(test.current.state.ui).toEqual(optimisticUi);
    await act(async () => ledger.completeReads());
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
    expect(test.current.state.ui).toEqual(optimisticUi);
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(ledger.reads()).toHaveLength(2);
    expect(ledger.reads()[1].snapshot.asr_provider).toBe("aliyun_bailian");
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
  });

  it("does not pile up settings GETs or use a default provider while a real save is pending", async () => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, asrProvider: "whisper_cpp" });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"); });
    await act(async () => ledger.reads()[0].complete());
    await advance(300000);
    expect(ledger.reads()).toHaveLength(1);
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(ledger.api.loadRagModels).not.toHaveBeenCalled();
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(ledger.reads()).toHaveLength(2);
    expect(ledger.reads()[1].snapshot.asr_provider).toBe("aliyun_bailian");
    expect(ledger.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
  });

  it("preserves a failed user edit while a fresh GET confirms the actual server provider for downloads", async () => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, asrProvider: "whisper_cpp" });
    ledger.api.loadFasterWhisperModels.mockResolvedValue([{ ...idleAsr(), status: "running", job_id: "actual-server-download", progress: 17 }]);
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"); });
    await act(async () => ledger.reads()[0].complete());
    await act(async () => { ledger.writes()[0].fail(new Error("fixture save rejected")); await saving; });
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
    expect(test.actions).toHaveBeenCalledWith({ type: "load_failed", message: "fixture save rejected" });
    expect(ledger.reads()).toHaveLength(2);
    expect(ledger.reads()[1].snapshot.asr_provider).toBe("whisper_cpp");
    expect(ledger.api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.fasterWhisperModels).toEqual([]);
    expect(test.current.state.modelDownloadsById).toEqual({});
    expect(test.current.state.error).toBe("fixture save rejected");
    expect(test.actions).toHaveBeenCalledWith(expect.objectContaining({ type: "faster_whisper_models_loaded", provider: "whisper_cpp" }));
    await advance(1000);
    expect(ledger.api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(test.current.state.fasterWhisperModels).toEqual([]);
    ledger.api.loadFasterWhisperModels.mockResolvedValue([idleAsr()]);
    await advance(300000);
    expect(ledger.reads()).toHaveLength(2);
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
  });

  it("rejects an old provider-settings GET after a same-content provider save", async () => {
    const ledger = createSettingsLedger(defaultLocalUiSettings, { providerReads: true });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    await act(async () => test.current.dispatch({ type: "workspace_setting_edited", key: "openaiModel", value: "fixture-new-model" }));
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onSaveProviderSettings(); });
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    expect(test.current.state.ui.openaiModel).toBe("fixture-new-model");
    await act(async () => ledger.completeReads("/api/provider-settings"));
    expect(test.current.state.ui.openaiModel).toBe("fixture-new-model");
    expect(ledger.writes()[0]).toEqual(expect.objectContaining({ method: "PUT", path: "/api/provider-settings" }));
    expect(ledger.reads("/api/provider-settings")[0].snapshot.openai_model).toBe(defaultLocalUiSettings.openaiModel);
  });

  const saveEntrances = [
    { name: "workspace setting", invoke: actions => actions.onChangeSetting("showTakeaways", true), path: "/api/settings" },
    { name: "provider setting", invoke: actions => actions.onChangeSetting("llmProvider", "openai"), path: "/api/provider-settings" },
    { name: "provider API key", invoke: actions => actions.onSaveApiKey(), path: "/api/provider-settings" },
    { name: "ASR settings", invoke: actions => actions.onSaveAsrSettings(), path: "/api/settings" },
    { name: "provider settings", invoke: actions => actions.onSaveProviderSettings(), path: "/api/provider-settings" },
    { name: "provider model selection", invoke: actions => actions.onSelectProviderModel("gpt-5.4"), path: "/api/provider-settings" },
    { name: "ASR connection test persistence", invoke: actions => actions.onTestAsrConnection(), path: "/api/settings" },
    { name: "settings reset", invoke: actions => actions.onResetSettings(), path: "/api/settings" },
  ];

  it.each(saveEntrances)("invalidates an earlier GET at the $name write boundary without relying on a React commit", async ({ invoke, path }) => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, theme: "dark" });
    const test = setup({ api: ledger.api, initial: { ui: { ...defaultLocalUiSettings, openaiApiKey: "fixture-only-key-draft" } }, commitActions: false });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = invoke(settingsActions); });
    expect(ledger.writes()).toHaveLength(1);
    expect(ledger.writes()[0].path).toBe(path);
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    const before = test.actions.mock.calls.filter(([action]) => action.type === "workspace_settings_loaded").length;
    await act(async () => ledger.reads()[0].complete());
    expect(test.actions.mock.calls.filter(([action]) => action.type === "workspace_settings_loaded")).toHaveLength(before);
  });

  it.each(saveEntrances)("also invalidates an earlier GET after the $name write fails without a React commit", async ({ invoke, path }) => {
    const ledger = createSettingsLedger({ ...defaultLocalUiSettings, theme: "dark" });
    const test = setup({ api: ledger.api, initial: { ui: { ...defaultLocalUiSettings, openaiApiKey: "fixture-only-key-draft" } }, commitActions: false });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    const beforeWrites = getSettingsWriteState(test.current.dispatch);
    let saving;
    await act(async () => { saving = invoke(settingsActions); });
    expect(ledger.writes()).toHaveLength(1);
    expect(ledger.writes()[0].path).toBe(path);
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 1, revision: beforeWrites.revision + 1 }));
    await act(async () => { ledger.writes()[0].fail(new Error("fixture write rejected")); await saving; });
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 0, revision: beforeWrites.revision + 2 }));
    const before = test.actions.mock.calls.filter(([action]) => action.type === "workspace_settings_loaded").length;
    await act(async () => ledger.reads()[0].complete());
    expect(test.actions.mock.calls.filter(([action]) => action.type === "workspace_settings_loaded")).toHaveLength(before);
  });

  it("keeps overlapping writes pending until both settle and performs one fresh verification", async () => {
    const ledger = createSettingsLedger();
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let firstSave;
    let secondSave;
    await act(async () => {
      firstSave = settingsActions.onSaveProviderSettings();
      secondSave = settingsActions.onSaveProviderSettings();
    });
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 2, revision: 2 }));
    expect(ledger.writes()).toHaveLength(1);
    await act(async () => ledger.reads()[0].complete());
    await act(async () => { ledger.writes()[0].fail(new Error("older fixture save failed")); await firstSave; });
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 1, revision: 3 }));
    expect(ledger.writes()).toHaveLength(2);
    expect(test.actions.mock.calls.filter(([action]) => action.type === "load_failed")).toEqual([]);
    await advance(15000);
    expect(ledger.reads()).toHaveLength(1);
    await act(async () => { ledger.writes()[1].complete(); await secondSave; });
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 0, revision: 4, providerFailed: false }));
    await advance(15000);
    await act(async () => ledger.completeReads());
    expect(ledger.reads()).toHaveLength(2);
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
    await advance(300000);
    expect(ledger.reads()).toHaveLength(2);
  });

  it("pairs a synchronous save throw with a finished write event and preserves the failed edit", async () => {
    const firstRead = deferred();
    let test;
    const api = createApi({
      loadWorkspaceSettings: vi.fn().mockImplementationOnce(() => firstRead.promise).mockResolvedValue({ asrProvider: "whisper_cpp" }),
      updateWorkspaceSettings: vi.fn(() => {
        expect(getSettingsWriteState(test.current.dispatch).pending).toBe(1);
        throw new Error("synchronous fixture write failure");
      }),
    });
    test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api, coreApi: {} });
    await act(async () => settingsActions.onChangeSetting("asrProvider", "aliyun_bailian"));
    expect(getSettingsWriteState(test.current.dispatch)).toEqual(expect.objectContaining({ pending: 0, revision: 2, workspaceFailed: true }));
    await act(async () => firstRead.resolve({ asrProvider: "faster_whisper" }));
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    await advance(15000);
    expect(test.current.state.ui.asrProvider).toBe("aliyun_bailian");
    expect(test.current.state.error).toBe("synchronous fixture write failure");
    expect(api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
  });

  it("preserves a failed provider draft through old and fresh provider-settings GETs", async () => {
    const ledger = createSettingsLedger(defaultLocalUiSettings, { providerReads: true });
    const test = setup({ api: ledger.api, initial: { settingsPanelOpen: true } });
    await settle();
    await act(async () => test.current.dispatch({ type: "workspace_setting_edited", key: "openaiModel", value: "fixture-unsaved-model" }));
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onSaveProviderSettings(); });
    await act(async () => { ledger.writes()[0].fail(new Error("provider fixture save failed")); await saving; });
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    await advance(15000);
    await act(async () => { ledger.completeReads(); ledger.completeReads("/api/provider-settings"); });
    expect(ledger.reads("/api/provider-settings")).toHaveLength(2);
    expect(test.current.state.ui.openaiModel).toBe("fixture-unsaved-model");
    expect(test.current.state.error).toBe("provider fixture save failed");
    await advance(300000);
    expect(ledger.reads("/api/provider-settings")).toHaveLength(2);
    expect(test.current.state.ui.openaiModel).toBe("fixture-unsaved-model");
  });

  it("does not report an obsolete settings-read failure after a new write has begun", async () => {
    const ledger = createSettingsLedger();
    const test = setup({ api: ledger.api });
    await settle();
    const settingsActions = createWorkspaceSettingsActions({ state: test.current.state, dispatch: test.current.dispatch, api: ledger.api, coreApi: {} });
    let saving;
    await act(async () => { saving = settingsActions.onSaveProviderSettings(); });
    await act(async () => ledger.reads()[0].fail(new Error("obsolete fixture GET failure")));
    expect(test.actions.mock.calls.filter(([action]) => action.type === "load_failed")).toEqual([]);
    await act(async () => { ledger.writes()[0].complete(); await saving; });
    await advance(15000);
    await act(async () => ledger.completeReads());
    await advance(5000);
    expect(ledger.api.loadRagModels).toHaveBeenCalledOnce();
  });
});

describe("model inventory background recovery", () => {
  it("checks already known downloads immediately after settings confirmation instead of delaying them", async () => {
    const api = createApi({
      loadFasterWhisperModels: vi.fn().mockResolvedValue([{ ...idleAsr(), status: "running", job_id: "known-asr", progress: 11 }]),
      loadRagModels: vi.fn().mockResolvedValue([{ ...idleRag(), status: "cancelling", job_id: "known-rag" }]),
    });
    setup({ api, initial: {
      modelDownloadsById: { small: { status: "running", job_id: "known-asr", progress: 11 } },
      downloadingRagModelKeys: ["embedding"],
    } });
    await settle();
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    await advance(1000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);
  });

  it("discovers restart-era downloads without opening settings and keeps their real one-second checks", async () => {
    const api = createApi({
      loadFasterWhisperModels: vi.fn().mockResolvedValueOnce([{ ...idleAsr(), status: "running", job_id: "asr-original", progress: 17 }])
        .mockResolvedValue([{ ...idleAsr(), status: "running", job_id: "asr-original", progress: 18 }]),
      loadRagModels: vi.fn().mockResolvedValue([{ ...idleRag(), status: "cancelling", job_id: "rag-original", progress: null }]),
    });
    const test = setup({ api });
    await settle();
    await advance(4999);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await advance(1);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.modelDownloadsById.small).toEqual(expect.objectContaining({ job_id: "asr-original", status: "running", progress: 17 }));
    expect(test.current.state.downloadingRagModelKeys).toEqual(["embedding"]);
    await advance(999);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    await advance(1);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);
    expect(test.current.state.modelDownloadsById.small.progress).toBe(18);
    expect(test.current.state.ragModels[0].downloaded).toBe(false);
  });

  it("continues known downloads after closing settings without extra toggle reads", async () => {
    const api = createApi({
      loadFasterWhisperModels: vi.fn().mockResolvedValue([{ ...idleAsr(), status: "running", job_id: "known-asr", progress: 22 }]),
      loadRagModels: vi.fn().mockResolvedValue([{ ...idleRag(), status: "cancelling", job_id: "known-rag" }]),
    });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({ settingsPanelOpen: false });
    test.rerender({ settingsPanelOpen: true });
    test.rerender({ settingsPanelOpen: false });
    await settle();
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    await advance(1000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);
  });

  it("starts a newly registered download immediately even with a fresh hidden-settings cache", async () => {
    const test = setup();
    await settle();
    await advance(5000);
    await act(async () => test.current.dispatch({ type: "faster_whisper_model_download_started", provider: "faster_whisper", modelId: "small" }));
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.modelDownloadsById.small.pendingSubmission).toBe(true);
    expect(test.current.state.modelDownloadsById.small.status).toBe("running");
    await advance(1000);
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledTimes(3);
  });

  it("retries an unconfirmed delayed discovery at fifteen seconds rather than caching failure", async () => {
    const failure = new Error("inventory offline");
    const api = createApi({
      loadFasterWhisperModels: vi.fn().mockRejectedValueOnce(failure).mockResolvedValue([idleAsr()]),
      loadRagModels: vi.fn().mockRejectedValueOnce(failure).mockResolvedValue([idleRag()]),
    });
    const test = setup({ api });
    await settle();
    await advance(5000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(api.loadRagModels).toHaveBeenCalledOnce();
    expect(test.current.state.fasterWhisperModels).toEqual([]);
    expect(test.current.state.fasterWhisperModelsError).toContain("inventory offline");
    await advance(14999);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    await advance(1);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);
    await advance(300000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);
  });

  it("returns to no hidden-settings network reads after an authoritative terminal download snapshot", async () => {
    const api = createApi({
      loadFasterWhisperModels: vi.fn().mockResolvedValueOnce([{ ...idleAsr(), status: "running", job_id: "original" }])
        .mockResolvedValue([{ ...idleAsr(), status: "completed", downloaded: true, job_id: "original" }]),
    });
    const test = setup({ api });
    await settle();
    await advance(5000);
    await advance(1000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    expect(test.current.state.fasterWhisperModels[0].downloaded).toBe(true);
    expect(test.current.state.modelDownloadsById.small).toBeUndefined();
    await advance(300000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
  });

  it("pauses active reads in hidden browser pages and resumes without inventing progress", async () => {
    const api = createApi({ loadFasterWhisperModels: vi.fn().mockResolvedValue([{ ...idleAsr(), status: "cancelling", job_id: "original", progress: null }]) });
    const test = setup({ api });
    await settle();
    await advance(5000);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await advance(300000);
    expect(api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.current.state.modelDownloadsById.small.progress).toBeNull();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
  });
});

describe("model inventory binding isolation", () => {
  it("rejects late settings when backend readiness goes false and true again", async () => {
    const oldSettings = deferred();
    const newSettings = deferred();
    const api = createApi({ loadWorkspaceSettings: vi.fn().mockImplementationOnce(() => oldSettings.promise).mockImplementationOnce(() => newSettings.promise) });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({ backendReady: false });
    await settle();
    test.rerender({ backendReady: true });
    await settle();
    await act(async () => oldSettings.resolve({ asrProvider: "aliyun_bailian" }));
    expect(api.loadWorkspaceSettings).toHaveBeenCalledTimes(2);
    expect(api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(api.loadRagModels).not.toHaveBeenCalled();
    await act(async () => newSettings.resolve({ asrProvider: "whisper_cpp" }));
    expect(api.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("whisper_cpp");
    expect(api.loadRagModels).toHaveBeenCalledOnce();
  });

  it("rejects the old provider read when the selected provider goes A to B to A", async () => {
    const oldRead = deferred();
    const api = createApi({ loadFasterWhisperModels: vi.fn().mockImplementationOnce(() => oldRead.promise).mockResolvedValue([idleAsr()]) });
    const test = setup({ api, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({ ui: { asrProvider: "whisper_cpp" } });
    await settle();
    test.rerender({ ui: { asrProvider: "faster_whisper" } });
    await settle();
    const before = test.actions.mock.calls.filter(([action]) => action.type === "faster_whisper_models_loaded").length;
    await act(async () => oldRead.resolve([{ ...idleAsr(), status: "completed", downloaded: true, job_id: "old-provider" }]));
    expect(test.actions.mock.calls.filter(([action]) => action.type === "faster_whisper_models_loaded")).toHaveLength(before);
    expect(test.current.state.fasterWhisperModels[0].downloaded).toBe(false);
  });

  it("does not reuse old settings confirmation when API A goes to B and back to A", async () => {
    const oldSettings = deferred();
    const newSettings = deferred();
    const apiA = createApi({ loadWorkspaceSettings: vi.fn().mockImplementationOnce(() => oldSettings.promise).mockImplementationOnce(() => newSettings.promise) });
    const apiB = createApi({ loadWorkspaceSettings: vi.fn().mockResolvedValue({ asrProvider: "whisper_cpp" }) });
    const test = setup({ api: apiA, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({}, apiB);
    await settle();
    test.rerender({}, apiA);
    await settle();
    await act(async () => oldSettings.resolve({ asrProvider: "faster_whisper" }));
    expect(apiA.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(apiA.loadRagModels).not.toHaveBeenCalled();
    await act(async () => newSettings.resolve({ asrProvider: "faster_whisper" }));
    expect(apiA.loadFasterWhisperModels).toHaveBeenCalledExactlyOnceWith("faster_whisper");
    expect(apiA.loadRagModels).toHaveBeenCalledOnce();
  });

  it("rejects both old inventories after API A goes to B and back to A", async () => {
    const oldAsr = deferred();
    const oldRag = deferred();
    const apiA = createApi({
      loadFasterWhisperModels: vi.fn().mockImplementationOnce(() => oldAsr.promise).mockResolvedValue([idleAsr()]),
      loadRagModels: vi.fn().mockImplementationOnce(() => oldRag.promise).mockResolvedValue([idleRag()]),
    });
    const test = setup({ api: apiA, initial: { settingsPanelOpen: true } });
    await settle();
    test.rerender({}, createApi());
    await settle();
    test.rerender({}, apiA);
    await settle();
    const before = test.actions.mock.calls.length;
    await act(async () => {
      oldAsr.resolve([{ ...idleAsr(), downloaded: true, status: "completed", job_id: "old-api" }]);
      oldRag.resolve([{ ...idleRag(), downloaded: true, status: "completed", job_id: "old-api" }]);
    });
    expect(test.actions.mock.calls).toHaveLength(before);
    expect(test.current.state.fasterWhisperModels[0].downloaded).toBe(false);
    expect(test.current.state.ragModels[0].downloaded).toBe(false);
  });

  it("cancels delayed discovery on unmount and ignores a late settings result", async () => {
    const test = setup();
    await settle();
    test.unmount();
    await advance(300000);
    expect(test.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(test.api.loadRagModels).not.toHaveBeenCalled();
    const settings = deferred();
    const waiting = setup({ api: createApi({ loadWorkspaceSettings: vi.fn(() => settings.promise) }), initial: { settingsPanelOpen: true } });
    waiting.unmount();
    const before = waiting.actions.mock.calls.length;
    await act(async () => settings.resolve({ asrProvider: "whisper_cpp" }));
    expect(waiting.actions.mock.calls).toHaveLength(before);
    expect(waiting.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(waiting.api.loadRagModels).not.toHaveBeenCalled();
  });

  it("performs one delayed discovery after StrictMode settles the verified settings lifecycle", async () => {
    const test = setup({ strict: true });
    await settle();
    expect(test.api.loadFasterWhisperModels).not.toHaveBeenCalled();
    expect(test.api.loadRagModels).not.toHaveBeenCalled();
    await advance(5000);
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledOnce();
    expect(test.api.loadRagModels).toHaveBeenCalledOnce();
  });
});
