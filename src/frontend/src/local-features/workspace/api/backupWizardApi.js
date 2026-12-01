import {
  normalizeBackupPreflightResponse,
  normalizeRestorePreviewResponse,
} from "../model/backupWizardContract";

const BACKEND_UNAVAILABLE_MESSAGE = "完整备份与恢复预检接口当前尚未就绪（后端尚未启用 /api/backup/preflight 与 /api/backup/restore-preview）。已有命令行工具 tools/workspace_backup.py 与 tools/workspace_recovery.py 仍可直接使用。";

function createBackupApiError(message, details = {}) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

async function readJsonSafely(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function extractDetail(payload, fallback) {
  if (payload && typeof payload.detail === "string" && payload.detail.trim()) {
    return payload.detail.trim();
  }
  return fallback;
}

export function createBackupWizardApi(fetchImpl = fetch) {
  async function requestEndpoint(url, { signal, fallbackError, normalizer }) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal,
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw createBackupApiError("无法连接到本地备份预检服务，请确认应用服务正在运行。", {
        code: "backup_api_network_error",
        backendUnavailable: true,
        cause: error,
      });
    }

    const payload = await readJsonSafely(response);
    if (response.status === 404 || response.status === 501 || response.status === 503) {
      throw createBackupApiError(BACKEND_UNAVAILABLE_MESSAGE, {
        code: "backup_api_unavailable",
        status: response.status,
        backendUnavailable: true,
      });
    }
    if (!response.ok) {
      throw createBackupApiError(extractDetail(payload, fallbackError), {
        code: "backup_api_request_failed",
        status: response.status,
        backendUnavailable: false,
      });
    }
    return normalizer(payload);
  }

  return {
    async fetchPreflight({ destination, signal } = {}) {
      const trimmed = typeof destination === "string" ? destination.trim() : "";
      if (!trimmed) {
        throw createBackupApiError("请先填写完整备份目标目录（建议使用独立的非系统盘目录）。", {
          code: "backup_destination_required",
          backendUnavailable: false,
        });
      }
      const query = new URLSearchParams({ destination: trimmed });
      return requestEndpoint(`/api/backup/preflight?${query.toString()}`, {
        signal,
        fallbackError: "读取备份预检失败，请检查目标路径后重试。",
        normalizer: normalizeBackupPreflightResponse,
      });
    },

    async fetchRestorePreview({ backup, destination = "", signal } = {}) {
      const trimmedBackup = typeof backup === "string" ? backup.trim() : "";
      if (!trimmedBackup) {
        throw createBackupApiError("请先填写已验证的完整备份归档目录。", {
          code: "restore_backup_required",
          backendUnavailable: false,
        });
      }
      const query = new URLSearchParams({ backup: trimmedBackup });
      const trimmedDestination = typeof destination === "string" ? destination.trim() : "";
      if (trimmedDestination) {
        query.set("destination", trimmedDestination);
      }
      return requestEndpoint(`/api/backup/restore-preview?${query.toString()}`, {
        signal,
        fallbackError: "读取恢复演练预览失败，请检查备份归档目录后重试。",
        normalizer: normalizeRestorePreviewResponse,
      });
    },
  };
}

export const defaultBackupWizardApi = createBackupWizardApi();
