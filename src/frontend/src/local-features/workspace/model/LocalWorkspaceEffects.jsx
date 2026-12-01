import {useEffect, useMemo, useRef, useState} from 'react';
import {createVisiblePoller} from '@alpha03123/vsummary-workspace-ui';
import {getProviderApiKeyDraftToken, getSettingsDraftState, getSettingsDraftToken, getSettingsWriteState, subscribeSettingsWrites} from './settingsWriteLifecycle';
import {normalizeUiSettings} from './localUiNormalizer';

const MODEL_DISCOVERY_DELAY_MS = 5000;
const MODEL_INVENTORY_FRESH_MS = 60000;
const SKIPPED_INVENTORY_READ = Symbol('skipped model inventory read');
const SKIPPED_SETTINGS_READ = Symbol('skipped settings read');
const ACTIVE_MODEL_STATUSES = new Set(['queued', 'running', 'retrying', 'cancelling']);
const PROVIDER_DRAFT_SETTING_KEYS = ['openaiBaseUrl', 'openaiModel', 'hfEndpoint', 'openaiApiKey'];

function retainSettingsDrafts(dispatch, kind, settings, ui, writes) {
  const retained = { ...settings };
  const confirmedDrafts = writes[`${kind}ConfirmedDrafts`];
  for (const [key, token] of Object.entries(getSettingsDraftState(dispatch))) {
    if (Object.hasOwn(settings, key) && confirmedDrafts[key] !== token) retained[key] = ui[key];
  }
  const secretKeys = kind === 'provider' ? ['openaiApiKey'] : ['asrApiKey', 'exaApiKey', 'tavilyApiKey'];
  for (const secretKey of secretKeys) {
    if (ui[secretKey] && confirmedDrafts[secretKey] !== getSettingsDraftToken(dispatch, secretKey)) retained[secretKey] = ui[secretKey];
  }
  return retained;
}

function useModelInventoryPolling(options) {
  const latest = useRef(options);
  const current = useRef(null);
  latest.current = options;
  const {binding, enabled, demand, activeKey} = options;

  useEffect(() => {
    if (!enabled) return;
    const generation = {
      poller: null, active: false, failed: false, discoveryDue: false,
      started: false, lastSuccess: null, demand: latest.current.demand,
      activeKey: latest.current.activeKey,
    };
    current.current = generation;
    let discoveryTimer;
    const live = () => current.current === generation && latest.current.enabled && latest.current.binding === binding;
    const poller = createVisiblePoller({
      read() {
        if (!live()) return SKIPPED_INVENTORY_READ;
        const input = latest.current;
        const active = generation.active || Boolean(input.activeKey);
        const stale = generation.lastSuccess === null || Date.now() - generation.lastSuccess >= MODEL_INVENTORY_FRESH_MS;
        if (!active && !generation.failed && !generation.discoveryDue && !(input.demand && stale)) return SKIPPED_INVENTORY_READ;
        generation.started = true;
        window.clearTimeout(discoveryTimer);
        if (generation.lastSuccess === null || generation.failed) input.onStart();
        return input.read();
      },
      onResult(models) {
        if (models === SKIPPED_INVENTORY_READ || !live()) return;
        generation.active = models.some(model => ACTIVE_MODEL_STATUSES.has(model.status));
        generation.lastSuccess = Date.now();
        generation.failed = false;
        generation.discoveryDue = false;
        latest.current.onResult(models);
      },
      isActive: () => live() && (generation.active || Boolean(latest.current.activeKey)),
      onError(error) {
        if (!live()) return;
        generation.failed = true;
        latest.current.onError(error);
      },
    });
    generation.poller = poller;
    // One delayed discovery finds downloads from before this page without making an idle home poll full inventories.
    if (!generation.started) discoveryTimer = window.setTimeout(() => {
      if (!live() || generation.started) return;
      generation.discoveryDue = true;
      poller.refresh();
    }, MODEL_DISCOVERY_DELAY_MS);
    return () => {
      if (current.current === generation) current.current = null;
      window.clearTimeout(discoveryTimer);
      poller.stop();
    };
  }, [binding, enabled]);

  useEffect(() => {
    const generation = current.current;
    if (!generation || !enabled) return;
    const opened = demand && !generation.demand;
    const startedDownload = activeKey && activeKey !== generation.activeKey;
    generation.demand = demand;
    generation.activeKey = activeKey;
    // Demand changes reuse this generation; active reads never wait for the idle-cache freshness window.
    if (!generation.active && (startedDownload || (opened && !activeKey))) generation.poller.refresh();
  }, [binding, enabled, demand, activeKey]);
}

export function createLocalWorkspaceEffects(api){
const {loadFasterWhisperModels,loadProviderSettings,loadProviderUsage,loadRagModels,loadWorkspaceSettings}=api;
return function LocalWorkspaceEffects({state,dispatch}){
const [settingsReady, setSettingsReady] = useState(false);
const [confirmedAsrSettings, setConfirmedAsrSettings] = useState(null);
const [, setSettingsWriteRevision] = useState(0);
const settingsWrites = getSettingsWriteState(dispatch);
useEffect(() => subscribeSettingsWrites(dispatch, () => setSettingsWriteRevision(revision => revision + 1)), [dispatch]);
const settingsBinding = useMemo(() => ({}), [dispatch, state.backendReady]);
const settingsUiFingerprint = useMemo(() => JSON.stringify(Object.keys(state.ui).sort().map(key => [key, state.ui[key]])), [state.ui]);
const settingsUiBinding = useMemo(() => ({}), [settingsUiFingerprint]);
const currentSettings = useRef(null);
currentSettings.current = {binding: settingsBinding, uiBinding: settingsUiBinding, ui: state.ui, backendReady: state.backendReady};
const modelReadsReady = state.backendReady && settingsReady;
const modelSettings = (settingsWrites.pending > 0 || settingsWrites.workspaceFailed) && confirmedAsrSettings?.binding === settingsBinding
  ? confirmedAsrSettings.settings : state.ui;
const modelAsrProvider = modelSettings.asrProvider;
const localAsrAvailable = modelAsrProvider !== 'aliyun_bailian'
  && (modelAsrProvider !== 'faster_whisper' || normalizeUiSettings(modelSettings).runtimeCapabilities?.fasterWhisperAvailable !== false);
const ragBinding = useMemo(() => ({}), [modelReadsReady]);
const asrBinding = useMemo(() => ({}), [modelReadsReady, modelAsrProvider, localAsrAvailable]);
const activeRagDownloadKey = Array.isArray(state.downloadingRagModelKeys)
  ? [...state.downloadingRagModelKeys].sort().join("|")
  : "";
const activeAsrDownloadKey = modelAsrProvider === state.ui.asrProvider ? Object.entries(state.modelDownloadsById ?? {})
  .filter(([, download]) => ACTIVE_MODEL_STATUSES.has(download.status))
  .map(([modelId, download]) => `${modelId}:${download.jobId ?? download.job_id ?? "pending"}`)
  .sort()
  .join("|") : "";
useModelInventoryPolling({
  binding: ragBinding, enabled: modelReadsReady, demand: state.settingsPanelOpen, activeKey: activeRagDownloadKey,
  read: loadRagModels,
  onStart: () => dispatch({type: 'rag_models_loading_started'}),
  onResult: models => dispatch({type: 'rag_models_loaded', models}),
  onError: error => dispatch({type: 'rag_models_load_failed', message: error instanceof Error
    ? `RAG 模型状态读取失败：${error.message}` : 'RAG 模型状态读取失败，正在自动重试。'}),
});
useModelInventoryPolling({
  binding: asrBinding, enabled: modelReadsReady && localAsrAvailable, demand: state.settingsPanelOpen, activeKey: activeAsrDownloadKey,
  read: () => loadFasterWhisperModels(modelAsrProvider),
  onStart: () => dispatch({type: 'faster_whisper_models_loading_started', provider: modelAsrProvider}),
  onResult: models => dispatch({type: 'faster_whisper_models_loaded', provider: modelAsrProvider, models}),
  onError: error => dispatch({type: 'faster_whisper_models_load_failed', provider: modelAsrProvider, message: error instanceof Error
    ? `语音模型状态读取失败：${error.message}；正在自动重试。` : '语音模型状态读取失败，正在自动重试。'}),
});
useEffect(() => {
    setSettingsReady(false);
    if (!state.backendReady) {
      return;
    }

    let reported = false;
    let confirmedWrites = null;
    const live = () => currentSettings.current.binding === settingsBinding && currentSettings.current.backendReady;
    const poller = createVisiblePoller({
      async read() {
        const writes = getSettingsWriteState(dispatch);
        if (!live() || writes.pending > 0 || writes === confirmedWrites) return SKIPPED_SETTINGS_READ;
        const uiBinding = currentSettings.current.uiBinding;
        try {
          return {settings: await loadWorkspaceSettings(), uiBinding, writes};
        } catch (error) {
          return {error, uiBinding, writes};
        }
      },
      onResult(result) {
        if (result === SKIPPED_SETTINGS_READ || !live()) return;
        const {settings, error, uiBinding, writes} = result;
        if (getSettingsWriteState(dispatch) !== writes || writes.pending > 0 || currentSettings.current.uiBinding !== uiBinding) return;
        if (error) {
          if (!reported) {
            reported = true;
            dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "设置加载失败" });
          }
          return;
        }
        if (!writes.workspaceFailed) dispatch({ type: "workspace_settings_loaded",
          settings: retainSettingsDrafts(dispatch, 'workspace', settings, currentSettings.current.ui, writes) });
        confirmedWrites = writes;
        setConfirmedAsrSettings({binding: settingsBinding, settings: normalizeUiSettings(settings)});
        setSettingsReady(true);
      },
      idleInterval: 15000,
    });
    return () => poller.stop();
  }, [settingsBinding]);
useEffect(() => {
    if (!state.backendReady || !state.settingsPanelOpen) {
      return;
    }

    let cancelled = false;
    let reported = false;
    let confirmedWrites = null;
    const providerDraftKeys = new Set();
    const poller = createVisiblePoller({
      async read() {
        const writes = getSettingsWriteState(dispatch);
        if (cancelled || writes.pending > 0 || writes === confirmedWrites) return SKIPPED_SETTINGS_READ;
        const {uiBinding, ui} = currentSettings.current;
        try {
          return {settings: await loadProviderSettings(), writes, uiBinding, ui};
        } catch (error) {
          return {error, writes, uiBinding, ui};
        }
      },
      onResult(result) {
        if (result === SKIPPED_SETTINGS_READ || cancelled) return;
        const {settings, error, writes, uiBinding, ui} = result;
        if (getSettingsWriteState(dispatch) !== writes || writes.pending > 0) return;
        for (const key of providerDraftKeys) {
          if (key === 'openaiApiKey' ? writes.providerAcceptedApiKeyDraft === getProviderApiKeyDraftToken(dispatch)
            : Object.hasOwn(writes.providerConfirmedSettings ?? {}, key) && currentSettings.current.ui[key] === writes.providerConfirmedSettings[key]) {
            providerDraftKeys.delete(key);
          }
        }
        if (currentSettings.current.uiBinding !== uiBinding) {
          for (const key of PROVIDER_DRAFT_SETTING_KEYS) {
            if (currentSettings.current.ui[key] !== ui[key]) providerDraftKeys.add(key);
          }
          return;
        }
        if (error) {
          if (!reported) {
            reported = true;
            dispatch({ type: "load_failed", message: error instanceof Error ? error.message : "供应商设置加载失败" });
          }
          return;
        }
        if (!writes.providerFailed) {
          const protectedDraft = Object.fromEntries([...providerDraftKeys].map(key => [key, currentSettings.current.ui[key]]));
          if (currentSettings.current.ui.openaiApiKey && writes.providerAcceptedApiKeyDraft !== getProviderApiKeyDraftToken(dispatch)) {
            protectedDraft.openaiApiKey = currentSettings.current.ui.openaiApiKey;
          }
          dispatch({ type: "provider_settings_loaded", settings: {
            ...retainSettingsDrafts(dispatch, 'provider', settings, currentSettings.current.ui, writes), ...protectedDraft,
          } });
        }
        confirmedWrites = writes;
      },
      idleInterval: 15000,
    });
    return () => { cancelled = true; poller.stop(); };
  }, [dispatch, state.backendReady, state.settingsPanelOpen]);
useEffect(() => {
    if (!state.backendReady || (!state.settingsPanelOpen && !state.usagePageOpen)) {
      return;
    }

    let cancelled = false;
    const range = state.providerUsageRange ?? "7d";
    dispatch({ type: "provider_usage_loading_started", range });
    loadProviderUsage(range)
      .then((usage) => {
        if (!cancelled) {
          dispatch({ type: "provider_usage_loaded", range, usage });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "provider_usage_load_failed",
            message: error instanceof Error ? error.message : "用量统计加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.backendReady, state.settingsPanelOpen, state.usagePageOpen, state.providerUsageRange]);
return null;
};
}
