

import {defaultLocalUiSettings} from "./localUiSettings";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "./modelDownloadMessages";
import {normalizeUiSettings} from "./localUiNormalizer";
import {markSettingsDraft, runSettingsWrite} from "./settingsWriteLifecycle";

const PROVIDER_TEXT_SETTING_KEYS = new Set(["openaiBaseUrl", "openaiModel", "hfEndpoint"]);
const ASR_TEXT_SETTING_KEYS = new Set(["asrBaseUrl", "asrCloudModel"]);
const HUGGINGFACE_OFFICIAL_ENDPOINT = "https://huggingface.co";

function isCompletedDownloadStatus(payload) {
  return payload?.status === "completed" || payload?.downloaded === true;
}

function isFailedDownloadStatus(payload) {
  return payload?.status === "failed";
}

function isCancelledDownloadStatus(payload) {
  return payload?.status === "cancelled";
}

function canLoadLocalAsrModels(provider, runtimeCapabilities) {
  return provider !== "aliyun_bailian" && (
    provider !== "faster_whisper" || (runtimeCapabilities?.fasterWhisperAvailable ?? runtimeCapabilities?.faster_whisper_available) !== false
  );
}

export function createWorkspaceSettingsActions({ state, dispatch, api, coreApi }) {
const {cancelRagModelDownload,cancelFasterWhisperModelDownload,discoverProviderModels,downloadFasterWhisperModel,downloadRagModel,loadApplicationUpdateStatus,loadAsrApiKey,loadFasterWhisperModels,loadOpenaiApiKey,loadRagModels,testAsrSettings,testProviderSettings,updateProviderSettings:saveProviderSettings,updateWorkspaceSettings:saveWorkspaceSettings,scheduleApplicationUpdate,selectLegacyMigrationSource,inspectLegacyMigration,createLegacyMigrationRun,startLegacyMigrationRun,loadLegacyMigrationRun,loadLatestLegacyMigrationRun,cancelLegacyMigrationRun}=api;
const {subscribeDurableJobProgress}=coreApi;
const updateProviderSettings = settings => runSettingsWrite(dispatch, "provider", () => saveProviderSettings(settings), {
  acceptedSecretKeys: settings.openaiApiKey.trim() ? ["openaiApiKey"] : [],
});
const updateWorkspaceSettings = (settings, options) => runSettingsWrite(dispatch, "workspace", () => (
  options ? saveWorkspaceSettings(settings, options) : saveWorkspaceSettings(settings)
), {
  acceptedSecretKeys: [
    ...(settings.asrApiKey.trim() ? ["asrApiKey"] : []),
    ...(options?.includeExaApiKey && settings.exaApiKey.trim() ? ["exaApiKey"] : []),
    ...(options?.includeTavilyApiKey && settings.tavilyApiKey.trim() ? ["tavilyApiKey"] : []),
  ],
});
const resetUiSettings=()=>({...defaultLocalUiSettings});
  const currentAsrProvider = () => state.ui.asrProvider || "faster_whisper";

  function onToggleSettingsPanel() {
    dispatch({ type: "settings_panel_toggled" });
  }

  function onOpenSettingsPanel(initialTab = "general") {
    dispatch({ type: "settings_panel_opened", initialTab });
  }

  function onCloseSettingsPanel() {
    dispatch({ type: "settings_panel_closed" });
  }

  function onOpenUsagePage() {
    dispatch({ type: "usage_page_opened" });
  }

  function onCloseUsagePage() {
    dispatch({ type: "usage_page_closed" });
  }

  async function onCheckApplicationUpdate() {
    return loadApplicationUpdateStatus();
  }

  async function onScheduleApplicationUpdate() {
    return scheduleApplicationUpdate();
  }

  function onChangeProviderUsageRange(range) {
    dispatch({ type: "provider_usage_range_changed", range });
  }

  async function onChangeSetting(key, value) {
    if (PROVIDER_TEXT_SETTING_KEYS.has(key) || ASR_TEXT_SETTING_KEYS.has(key) || key === "openaiApiKey" || key === "asrApiKey" || key === "exaApiKey" || key === "tavilyApiKey") {
      markSettingsDraft(dispatch, key);
    }
    if (PROVIDER_TEXT_SETTING_KEYS.has(key) || ASR_TEXT_SETTING_KEYS.has(key)) {
      dispatch({ type: "workspace_setting_edited", key, value });
      return;
    }

    if (key === "asrProvider" && value === "faster_whisper" && state.ui.runtimeCapabilities?.fasterWhisperAvailable === false) {
      dispatch({ type: "load_failed", message: state.ui.runtimeCapabilities.unavailableReason });
      return;
    }
    if (key === "ragEmbeddingDevice" && value === "gpu" && state.ui.runtimeCapabilities?.gpuEmbeddingAvailable === false) {
      dispatch({ type: "load_failed", message: state.ui.runtimeCapabilities.unavailableReason });
      return;
    }

    let nextUi = normalizeUiSettings({
      ...state.ui,
      [key]: value,
    });
    if (key === "asrProvider" && value !== "aliyun_bailian") {
      try {
        const models = await loadFasterWhisperModels(value);
        const recommendedModel = models.find((model) => model.recommended) ?? models[0];
        if (!recommendedModel) {
          throw new Error("当前 ASR provider 未提供可用模型");
        }
        nextUi = { ...nextUi, asrModelQuality: recommendedModel.id };
      } catch (error) {
        dispatch({
          type: "load_failed",
          message: error instanceof Error ? error.message : "语音模型列表加载失败",
        });
        return;
      }
    }
    dispatch({ type: "workspace_settings_loaded", settings: nextUi });

    if (key === "openaiApiKey" || key === "asrApiKey" || key === "exaApiKey" || key === "tavilyApiKey") {
      return;
    }

    try {
      if (key === "llmProvider" || key === "openaiBaseUrl" || key === "openaiModel" || key === "hfEndpoint") {
        const savedProviderSettings = await updateProviderSettings(nextUi);
        if (!savedProviderSettings) return;
        dispatch({
          type: "workspace_settings_loaded",
          settings: savedProviderSettings,
        });
      } else {
        const savedSettings = await updateWorkspaceSettings(nextUi);
        if (!savedSettings) return;
        dispatch({
          type: "workspace_settings_loaded",
          settings: savedSettings,
        });
        if (canLoadLocalAsrModels(savedSettings.asrProvider, savedSettings.runtimeCapabilities)) {
          const models = await loadFasterWhisperModels(savedSettings.asrProvider);
          dispatch({ type: "faster_whisper_models_loaded", provider: savedSettings.asrProvider, models });
        }
      }
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onSaveApiKey() {
    const nextUi = normalizeUiSettings(state.ui);
    if (!nextUi.openaiApiKey.trim()) {
      return;
    }
    try {
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (!savedProviderSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedProviderSettings,
      });
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "API Key 保存失败",
      });
    }
  }

  async function onSaveAsrSettings() {
    const nextUi = normalizeUiSettings(state.ui);
    if (nextUi.asrBaseUrl && !isSaveableOpenaiBaseUrl(nextUi.asrBaseUrl)) {
      dispatch({ type: "load_failed", message: "ASR API 地址必须包含 http:// 或 https://。" });
      return;
    }
    try {
      const savedSettings = await updateWorkspaceSettings(nextUi);
      if (!savedSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedSettings,
      });
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "ASR 设置保存失败",
      });
    }
  }

  async function onSaveWebSearchSettings() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const savedSettings = await updateWorkspaceSettings(nextUi, { includeExaApiKey: true, includeTavilyApiKey: true });
      if (!savedSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedSettings,
      });
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "联网搜索设置保存失败",
      });
    }
  }

  async function onRevealAsrApiKey() {
    try {
      const asrApiKey = await loadAsrApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          asrApiKey,
        },
      });
      return asrApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "ASR API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onSaveProviderSettings() {
    const normalizedUi = normalizeUiSettings(state.ui);
    const nextUi = {
      ...normalizedUi,
      hfEndpoint: normalizedUi.hfEndpoint || HUGGINGFACE_OFFICIAL_ENDPOINT,
    };
    if (nextUi.openaiBaseUrl && !isSaveableOpenaiBaseUrl(nextUi.openaiBaseUrl)) {
      dispatch({ type: "load_failed", message: "模型接口地址必须包含 http:// 或 https://。" });
      return;
    }
    try {
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (!savedProviderSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedProviderSettings,
      });
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onSelectProviderModel(openaiModel) {
    const nextUi = normalizeUiSettings({
      ...state.ui,
      openaiModel,
    });
    dispatch({ type: "workspace_setting_edited", key: "openaiModel", value: nextUi.openaiModel });
    try {
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (!savedProviderSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedProviderSettings,
      });
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "模型设置保存失败",
      });
    }
  }

  async function onDiscoverProviderModels() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const models = await discoverProviderModels(nextUi);
      if (!models.length) {
        throw new Error("未探测到可用模型");
      }
      return models;
    } catch (error) {
      const message = error instanceof DOMException && error.name === "AbortError"
        ? "模型探测超时"
        : error instanceof Error ? error.message : "模型探测失败";
      dispatch({ type: "load_failed", message });
      throw new Error(message);
    }
  }

  async function onRevealOpenaiApiKey() {
    try {
      const openaiApiKey = await loadOpenaiApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          openaiApiKey,
        },
      });
      return openaiApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onTestAsrConnection() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const savedSettings = await updateWorkspaceSettings(nextUi);
      if (!savedSettings) return { ok: false, message: "设置已更新，请重新测试当前 ASR 设置。" };
      const persistedUi = {
        ...nextUi,
        ...savedSettings,
        asrApiKey: "",
      };
      dispatch({ type: "workspace_settings_loaded", settings: savedSettings });

      const result = await testAsrSettings(persistedUi);
      return {
        ok: result.ok === true,
        message: typeof result.message === "string" ? result.message : "ASR 连接正常",
      };
    } catch (error) {
      const message = toAsrTestErrorMessage(error);
      dispatch({ type: "load_failed", message });
      return {
        ok: false,
        message,
      };
    }
  }

  async function onTestProviderConnection() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const result = await testProviderSettings(nextUi);
      return {
        ok: result.ok === true,
        message: typeof result.message === "string" ? result.message : "模型连接成功",
      };
    } catch (error) {
      const message = toProviderTestErrorMessage(error);
      dispatch({ type: "load_failed", message });
      return {
        ok: false,
        message,
      };
    }
  }

  async function onResetSettings() {
    const nextUi = normalizeUiSettings({
      ...state.ui,
      ...resetUiSettings(),
      llmProvider: state.ui.llmProvider,
      openaiBaseUrl: state.ui.openaiBaseUrl,
      openaiModel: state.ui.openaiModel,
      hasOpenaiApiKey: state.ui.hasOpenaiApiKey,
      openaiApiKeyMasked: state.ui.openaiApiKeyMasked,
      openaiApiKey: "",
      asrApiKey: "",
    });
    dispatch({ type: "workspace_settings_loaded", settings: nextUi });

    try {
      const savedSettings = await updateWorkspaceSettings(nextUi);
      if (!savedSettings) return;
      dispatch({
        type: "workspace_settings_loaded",
        settings: savedSettings,
      });
      if (canLoadLocalAsrModels(savedSettings.asrProvider, savedSettings.runtimeCapabilities)) {
        const models = await loadFasterWhisperModels(savedSettings.asrProvider);
        dispatch({ type: "faster_whisper_models_loaded", provider: savedSettings.asrProvider, models });
      }
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onDownloadFasterWhisperModel(modelId) {
    const provider = currentAsrProvider();
    dispatch({ type: "faster_whisper_model_download_started", provider, modelId });
    let unsubscribe = () => {};
    let failedDispatched = false;
    let activeJobId = null;
    const dispatchFailure = (message) => {
      failedDispatched = true;
      dispatch({
        type: "faster_whisper_model_download_failed",
        provider,
        jobId: activeJobId,
        modelId,
        message,
      });
    };
    const waitForJob = (jobId) => new Promise((resolve, reject) => {
      unsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
        if (snapshot.connectionLost) {
          dispatch({
            type: "faster_whisper_model_download_progress_updated",
            provider,
            modelId,
            jobId,
            progress: snapshot.progress,
            detail: "下载进度连接中断，正在通过状态接口恢复...",
          });
          resolve();
          return;
        }
        if (
          snapshot.status === "running" ||
          snapshot.status === "cancelling" ||
          snapshot.status === "completed" ||
          snapshot.status === "cancelled"
        ) {
          dispatch({
            type: "faster_whisper_model_download_progress_updated",
            provider,
            jobId,
            modelId,
            status: snapshot.status,
            progress: snapshot.progress,
            detail: snapshot.detail,
          });
        }

        if (snapshot.status === "failed") {
          const message = snapshot.error || MODEL_DOWNLOAD_FAILED_MESSAGE;
          dispatchFailure(message);
          reject(new Error(message));
        }
        if (snapshot.status === "completed") {
          resolve();
        }
        if (snapshot.status === "cancelled") {
          resolve();
        }
      });
    });
    try {
      const started = await downloadFasterWhisperModel(provider, modelId);
      activeJobId = started.jobId;
      dispatch({ type: "faster_whisper_model_download_job_attached", provider, modelId, jobId: activeJobId });
      await waitForJob(started.jobId);
      try {
        const models = await loadFasterWhisperModels(provider);
        dispatch({ type: "faster_whisper_models_loaded", provider, models });
      } catch {
        dispatch({
          type: "faster_whisper_models_load_failed",
          provider,
          message: "无法重新同步语音模型状态，正在自动重试；这不代表下载失败。",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "语音模型下载失败";
      if (!failedDispatched) {
        dispatchFailure(message);
      }
    } finally {
      unsubscribe();
    }
  }

  async function onCancelFasterWhisperModelDownload(modelId) {
    const provider = currentAsrProvider();
    dispatch({ type: "faster_whisper_model_download_cancel_requested", provider, modelId });
    try {
      await cancelFasterWhisperModelDownload(provider, modelId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "语音模型取消失败";
      dispatch({
        type: "faster_whisper_models_load_failed",
        provider,
        message: `取消请求未确认：${message}；正在同步实际状态。`,
      });
    }
  }

  async function onDownloadRagModel(modelKey) {
    dispatch({ type: "rag_model_download_started", modelKey });
    let unsubscribe = () => {};
    let failedDispatched = false;
    let activeJobId = null;
    const dispatchFailure = (message) => {
      failedDispatched = true;
      dispatch({
        type: "rag_model_download_failed",
        modelKey,
        jobId: activeJobId,
        message,
      });
    };
    const waitForJob = (jobId) => new Promise((resolve, reject) => {
      activeJobId = jobId;
      unsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
        if (snapshot.connectionLost) {
          dispatch({
            type: "rag_model_download_progress_updated",
            modelKey,
            jobId,
            progress: snapshot.progress,
            detail: "下载进度连接中断，正在通过状态接口恢复...",
            error: null,
          });
          resolve();
          return;
        }
        if (
          snapshot.status === "running" ||
          snapshot.status === "cancelling" ||
          snapshot.status === "completed" ||
          snapshot.status === "cancelled"
        ) {
          dispatch({
            type: "rag_model_download_progress_updated",
            modelKey,
            jobId,
            status: snapshot.status,
            progress: snapshot.progress,
            detail: snapshot.detail,
            error: snapshot.error,
          });
        }

        if (snapshot.status === "failed") {
          const message = snapshot.error || MODEL_DOWNLOAD_FAILED_MESSAGE;
          dispatchFailure(message);
          reject(new Error(message));
        }
        if (snapshot.status === "completed") {
          resolve();
        }
        if (snapshot.status === "cancelled") {
          resolve();
        }
      });
    });
    try {
      const started = await downloadRagModel(modelKey);
      dispatch({
        type: "rag_model_download_job_attached",
        modelKey,
        jobId: started.jobId,
        status: started.status,
      });
      await waitForJob(started.jobId);
      try {
        const models = await loadRagModels();
        dispatch({ type: "rag_models_loaded", models });
      } catch {
        dispatch({
          type: "rag_models_load_failed",
          message: "无法重新同步 RAG 下载状态，正在自动重试；这不代表下载失败。",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "RAG 模型下载失败";
      if (!failedDispatched) {
        dispatchFailure(message);
      }
    } finally {
      unsubscribe();
    }
  }

  async function onCancelRagModelDownload(modelKey) {
    dispatch({ type: "rag_model_download_cancel_requested", modelKey });
    try {
      await cancelRagModelDownload(modelKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : "RAG 模型取消失败";
      dispatch({ type: "rag_models_load_failed", message: `取消请求未确认：${message}；正在同步实际状态。` });
    }
  }

  return {
    onToggleSettingsPanel,
    onOpenSettingsPanel,
    onCloseSettingsPanel,
    onOpenUsagePage,
    onCloseUsagePage,
    onCheckApplicationUpdate,
    onScheduleApplicationUpdate,
    onSelectLegacyMigrationSource: selectLegacyMigrationSource,
    onInspectLegacyMigration: inspectLegacyMigration,
    onCreateLegacyMigrationRun: createLegacyMigrationRun,
    onStartLegacyMigrationRun: startLegacyMigrationRun,
    onLoadLegacyMigrationRun: loadLegacyMigrationRun,
    onLoadLatestLegacyMigrationRun: loadLatestLegacyMigrationRun,
    onCancelLegacyMigrationRun: cancelLegacyMigrationRun,
    onChangeSetting,
    onChangeProviderUsageRange,
    onSaveProviderSettings,
    onSelectProviderModel,
    onDiscoverProviderModels,
    onSaveApiKey,
    onSaveAsrSettings,
    onSaveWebSearchSettings,
    onRevealAsrApiKey,
    onTestAsrConnection,
    onRevealOpenaiApiKey,
    onTestProviderConnection,
    onResetSettings,
    onDownloadFasterWhisperModel,
    onCancelFasterWhisperModelDownload,
    onDownloadRagModel,
    onCancelRagModelDownload,
  };
}

export function toProviderTestErrorMessage(error) {
  if (error instanceof DOMException && error.name === "AbortError") {
    return "模型超时";
  }
  const message = error instanceof Error ? error.message : "模型连接测试失败";
  if (/^\d{3}\s+模型超时$/.test(message)) {
    return "模型超时";
  }
  return message;
}

export function toAsrTestErrorMessage(error) {
  if (error instanceof DOMException && error.name === "AbortError") {
    return "ASR 连接测试超时";
  }
  const message = error instanceof Error ? error.message : "ASR 连接测试失败";
  if (/^\d{3}\s+/.test(message)) {
    return message.replace(/^\d{3}\s+/, "");
  }
  return message;
}

export function isSaveableOpenaiBaseUrl(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
    return false;
  }
  try {
    const parsed = new URL(normalized);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}
