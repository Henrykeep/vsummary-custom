import { normalizeProgressPercent } from "./reducerShared";

function addDownloadingKey(keys, key) {
  const nextKeys = Array.isArray(keys) ? keys : [];
  return nextKeys.includes(key) ? nextKeys : [...nextKeys, key];
}

function removeDownloadingKey(keys, key) {
  return Array.isArray(keys) ? keys.filter((item) => item !== key) : [];
}

function resolveDownloadingKey(keys) {
  return Array.isArray(keys) && keys.length ? keys[0] : null;
}

function isTerminalDownloadStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function isActiveDownloadStatus(status) {
  return status === "running" || status === "cancelling";
}

function mergeModelsAfterStatusPoll(currentModels, incomingModels, keyField = "key") {
  const currentByKey = new Map(
    (Array.isArray(currentModels) ? currentModels : []).map((model) => [model[keyField], model]),
  );
  return (Array.isArray(incomingModels) ? incomingModels : []).map((incoming) => {
    const existing = currentByKey.get(incoming[keyField]);
    if (!existing) {
      return incoming;
    }
    const existingJobId = existing.jobId ?? existing.job_id ?? null;
    const incomingJobId = incoming.jobId ?? incoming.job_id ?? null;
    const incomingSameJob = Boolean(incomingJobId && incomingJobId === existingJobId);
    const incomingNewerJob = Boolean(incomingJobId && existingJobId && incomingJobId > existingJobId);
    if (existing.pendingSubmission) return existing;
    if (existingJobId && incomingJobId && !incomingSameJob && !incomingNewerJob) return existing;
    if (incomingSameJob && isTerminalDownloadStatus(existing.status) && isActiveDownloadStatus(incoming.status)) return existing;
    if (
      isActiveDownloadStatus(existing.status) &&
      incomingJobId &&
      !existingJobId &&
      isTerminalDownloadStatus(incoming.status)
    ) {
      return existing;
    }
    if (isActiveDownloadStatus(existing.status) && !incomingSameJob && !incomingNewerJob) {
      // A late poll can still return the previous failed job. Job identity is
      // the only reliable way to distinguish it from the newly submitted one.
      return existing;
    }
    if (
      isActiveDownloadStatus(existing.status) &&
      !incoming.downloaded &&
      incoming.status === "idle" &&
      !incomingSameJob
    ) {
      // A status poll can race the durable job submission or read a stale
      // in-memory snapshot. Do not let it erase a live SSE download.
      return existing;
    }
    if (!incomingNewerJob && isActiveDownloadStatus(existing.status) && isActiveDownloadStatus(incoming.status)) {
      const existingProgress = normalizeProgressPercent(existing.progress);
      const incomingProgress = normalizeProgressPercent(incoming.progress);
      return {
        ...existing,
        ...incoming,
        jobId: incomingJobId ?? existingJobId,
        progress:
          existingProgress == null
            ? incomingProgress
            : incomingProgress == null
              ? existingProgress
              : Math.max(existingProgress, incomingProgress),
      };
    }
    if (isActiveDownloadStatus(existing.status) && incoming.status === "failed" && !incomingSameJob) {
      return existing;
    }
    return incoming;
  });
}

function getAsrModel(state, modelId) {
  return {
    ...(state.fasterWhisperModels?.find((model) => model.id === modelId) ?? { id: modelId }),
    ...(state.modelDownloadsById?.[modelId] ?? {}),
  };
}

export function asrDownloadState(models) {
  const active = models.find((model) => isActiveDownloadStatus(model.status));
  const failed = models.find((model) => model.status === "failed");
  return {
    fasterWhisperModels: models,
    modelDownloadsById: Object.fromEntries(models
      .filter((model) => isActiveDownloadStatus(model.status) || model.status === "failed")
      .map((model) => [model.id, model])),
    downloadingModelId: active?.id ?? null,
    modelDownloadStatus: active?.status ?? (failed ? "failed" : null),
    modelDownloadProgress: active?.progress ?? null,
    modelDownloadErrorModelId: failed?.id ?? null,
    modelDownloadError: failed?.error ?? null,
  };
}

function applyAsrDownload(state, modelId, changes) {
  const download = { ...getAsrModel(state, modelId), ...changes };
  const models = [...(state.fasterWhisperModels ?? [])];
  const modelIndex = models.findIndex((model) => model.id === modelId);
  if (modelIndex < 0) models.push(download);
  else models[modelIndex] = download;
  return { ...state, ...asrDownloadState(models) };
}

function isStaleAsrDownloadAction(state, action) {
  const current = getAsrModel(state, action.modelId);
  const currentJobId = current.jobId ?? current.job_id;
  return Boolean(action.jobId && (
    current.pendingSubmission || (currentJobId && currentJobId !== action.jobId)
  ));
}

export function reduceModelDownloadsAction(state, action) {
  if (action.type.startsWith("faster_whisper_") && action.provider && state.ui?.asrProvider
      && action.provider !== state.ui.asrProvider) {
    return state;
  }

  switch (action.type) {
    case "faster_whisper_models_loading_started":
      return {
        ...state,
        fasterWhisperModelsLoading: true,
      };
    case "faster_whisper_models_load_failed":
      return {
        ...state,
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: action.message || "语音模型状态读取失败，正在自动重试。",
      };
    case "faster_whisper_model_download_started":
      return {
        ...applyAsrDownload(state, action.modelId, {
          status: "running",
          progress: null,
          detail: null,
          error: null,
          jobId: null,
          job_id: null,
          pendingSubmission: true,
        }),
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: "",
      };
    case "faster_whisper_model_download_job_attached":
      return applyAsrDownload(state, action.modelId, { jobId: action.jobId, pendingSubmission: false });
    case "faster_whisper_model_download_cancel_requested":
      return applyAsrDownload(state, action.modelId, {
        status: "cancelling",
        error: null,
      });
    case "faster_whisper_model_download_progress_updated": {
      if (isStaleAsrDownloadAction(state, action)) return state;
      const current = getAsrModel(state, action.modelId);
      const status = action.status ?? current.status ?? "running";
      if (isTerminalDownloadStatus(current.status) && isActiveDownloadStatus(status)) return state;
      const isTerminal = isTerminalDownloadStatus(status);
      const previousProgress = normalizeProgressPercent(current.progress);
      const incomingProgress = normalizeProgressPercent(action.progress);
      const progress = isTerminal
        ? null
        : previousProgress == null
          ? incomingProgress
          : incomingProgress == null
            ? previousProgress
            : Math.max(previousProgress, incomingProgress);
      return applyAsrDownload(state, action.modelId, {
        status,
        progress,
        jobId: action.jobId ?? current.jobId ?? current.job_id ?? null,
        detail: action.detail ?? current.detail ?? null,
        downloaded: status === "completed" ? true : current.downloaded,
        error: null,
      });
    }
    case "faster_whisper_model_download_failed": {
      if (isStaleAsrDownloadAction(state, action)) return state;
      return {
        ...applyAsrDownload(state, action.modelId, {
          status: "failed", progress: null, error: action.message, pendingSubmission: false,
        }),
        fasterWhisperModelsLoading: false,
      };
    }
    case "faster_whisper_model_download_failure_cleared": {
      if (getAsrModel(state, action.modelId).status !== "failed") return state;
      return applyAsrDownload(state, action.modelId, { status: "idle", progress: null, error: null, detail: null });
    }
    case "faster_whisper_models_loaded": {
      const models = mergeModelsAfterStatusPoll(state.fasterWhisperModels, action.models, "id");
      return {
        ...state,
        ...asrDownloadState(models),
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: "",
      };
    }
    case "rag_models_loading_started":
      return {
        ...state,
        ragModelsLoading: true,
        ragModelsError: "",
      };
    case "rag_models_load_failed":
      return {
        ...state,
        ragModelsLoading: false,
        ragModelsError: action.message || "RAG 模型状态读取失败，正在自动重试。",
      };
    case "rag_model_download_started": {
      const downloadingRagModelKeys = addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
      return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: true,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "running",
            progress: 0,
            jobId: null,
            job_id: null,
            pendingSubmission: true,
            error: null,
          }
          : model),
        error: "",
      };
    }
    case "rag_model_download_job_attached":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            jobId: action.jobId ?? model.jobId ?? null,
            pendingSubmission: false,
            status: isTerminalDownloadStatus(action.status)
              ? action.status
              : action.status === "cancelling" ? "cancelling" : "running",
          }
          : model),
      };
    case "rag_model_download_progress_updated": {
      const currentModel = state.ragModels.find((model) => model.key === action.modelKey);
      const currentJobId = currentModel?.jobId ?? currentModel?.job_id ?? null;
      const eventJobId = action.jobId ?? action.job_id ?? null;
      const isStaleJob = Boolean(
        currentJobId &&
        eventJobId &&
        eventJobId !== currentJobId,
      );
      if (isStaleJob) {
        return state;
      }
      const nextModelStatus = action.status ?? currentModel?.status;
      if (currentModel?.pendingSubmission || (
        isTerminalDownloadStatus(currentModel?.status) && isActiveDownloadStatus(nextModelStatus)
      )) return state;
      const downloadingRagModelKeys = isTerminalDownloadStatus(nextModelStatus)
        ? removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey)
        : addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
      return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => {
          if (model.key !== action.modelKey) {
            return model;
          }
          const nextStatus = action.status ?? model.status;
          const existingProgress = normalizeProgressPercent(model.progress);
          const incomingProgress = normalizeProgressPercent(action.progress);
          const progress = nextStatus === "completed"
            ? 100
            : isActiveDownloadStatus(nextStatus) && existingProgress != null && incomingProgress != null
              ? Math.max(existingProgress, incomingProgress)
              : incomingProgress ?? existingProgress;
          return {
            ...model,
            status: nextStatus,
            downloaded: nextStatus === "completed" ? true : model.downloaded,
            jobId: eventJobId ?? model.jobId ?? model.job_id ?? null,
            progress,
            detail: action.detail ?? model.detail,
            error: action.error ?? model.error,
          };
        }),
      };
    }
    case "rag_model_download_cancel_requested":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "cancelling",
            error: null,
          }
          : model),
      };
    case "rag_model_download_failed": {
      const currentModel = state.ragModels.find((model) => model.key === action.modelKey);
      const currentJobId = currentModel?.jobId ?? currentModel?.job_id ?? null;
      const failureJobId = action.jobId ?? action.job_id ?? null;
      if (
        failureJobId &&
        isActiveDownloadStatus(currentModel?.status) &&
        (!currentJobId || failureJobId !== currentJobId)
      ) {
        return state;
      }
      const downloadingRagModelKeys = removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
      return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "failed",
            progress: null,
            jobId: failureJobId ?? model.jobId ?? model.job_id ?? null,
            pendingSubmission: false,
            error: action.message,
          }
          : model),
      };
    }
    case "rag_model_download_failure_cleared":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey && model.status === "failed"
          ? {
              ...model,
              status: "idle",
              progress: null,
              detail: null,
              error: null,
            }
          : model),
      };
    case "rag_models_loaded": {
      const models = mergeModelsAfterStatusPoll(state.ragModels, action.models);
      const downloadingRagModelKeys = models
        .filter((model) => isActiveDownloadStatus(model.status))
        .map((model) => model.key);
      return {
        ...state,
        ragModels: models,
        ragModelsLoading: false,
        ragModelsError: "",
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
      };
    }
    default:
      return null;
  }
}
