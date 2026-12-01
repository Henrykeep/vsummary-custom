export const DEFAULT_READER_PREFERENCES = Object.freeze({ font_size: 16, line_height: 1.88, line_width_px: 768 });

export function readerScopeKey(scope) {
  return typeof scope?.workspace_id === "string" && scope.workspace_id.trim()
    && typeof scope?.actor_id === "string" && scope.actor_id.trim()
    ? JSON.stringify([scope.workspace_id, scope.actor_id]) : "";
}

export function sameReaderPreferences(left, right) {
  return left?.font_size === right?.font_size && left?.line_height === right?.line_height && left?.line_width_px === right?.line_width_px;
}

export function normalizeReaderPreferences(value) {
  if (!value || !Number.isSafeInteger(value.font_size) || value.font_size < 14 || value.font_size > 22
    || !Number.isFinite(value.line_height) || value.line_height < 1.45 || value.line_height > 2.2
    || !Number.isSafeInteger(value.line_width_px) || value.line_width_px < 560 || value.line_width_px > 1000) {
    throw new Error("阅读设置格式不正确，请重新读取；不会使用异常字号或保存值。");
  }
  return { font_size: value.font_size, line_height: value.line_height, line_width_px: value.line_width_px };
}

export function normalizeReaderPreferencesEnvelope(value) {
  if (!readerScopeKey(value?.scope) || !Number.isSafeInteger(value?.version) || value.version < 0
    || !(value.updated_at === null || typeof value.updated_at === "string" && Number.isFinite(Date.parse(value.updated_at)))
    || value.replayed !== undefined && typeof value.replayed !== "boolean") {
    throw new Error("无法确认阅读设置的所属账号或版本，请重新读取。");
  }
  return { scope: { workspace_id: value.scope.workspace_id, actor_id: value.scope.actor_id },
    preferences: normalizeReaderPreferences(value.preferences), version: value.version, updated_at: value.updated_at,
    ...(value.replayed === undefined ? {} : { replayed: value.replayed }) };
}

export function createReaderPreferencesApi(api) {
  return {
    get: async (options = {}) => normalizeReaderPreferencesEnvelope(await api.fetchJson("/api/learning/reader-preferences", options)),
    update: async (request, options = {}) => normalizeReaderPreferencesEnvelope(await api.fetchJson("/api/learning/reader-preferences", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), ...options,
    })),
  };
}
