const sourceKinds = new Set(["series_title", "video_title", "transcript", "structured_summary", "ai_summary", "manual_note"]);

export function normalizeWorkspaceSearchQuery(query) {
  return String(query ?? "").trim().split(/\s+/u).filter(Boolean).join(" ");
}

export function createWorkspaceSearchApi(fetchJson) {
  return {
    async searchWorkspace({ query = "", page = 1, pageSize = 20, signal } = {}) {
      const normalized = normalizeWorkspaceSearchQuery(query);
      const parameters = new URLSearchParams({ q: normalized, page: String(page), page_size: String(pageSize) });
      const response = await fetchJson(`/api/workspace/search?${parameters}`, { signal });
      if (!response || response.query !== normalized || response.page !== page || response.page_size !== pageSize
          || !Number.isInteger(response.total) || response.total < 0 || typeof response.has_more !== "boolean"
          || !Array.isArray(response.results) || response.results.some((result) => !result
            || typeof result.id !== "string" || !sourceKinds.has(result.source_kind)
            || typeof result.title !== "string" || typeof result.series_id !== "string"
            || typeof result.series_title !== "string" || typeof result.excerpt !== "string")) {
        throw new Error("检索响应与当前查询不一致，未显示可能过期的结果，请重试。");
      }
      return response;
    },
    async loadWorkspaceSearchSourcePreview({ result, query, signal } = {}) {
      if (!result?.id || !result.reference || !normalizeWorkspaceSearchQuery(query)) {
        throw new Error("保存原文引用不完整，请重新检索后打开片段。");
      }
      const payload = await fetchJson("/api/workspace/search/source-preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ result_id: result.id, query: normalizeWorkspaceSearchQuery(query),
          source_version: result.source_version ?? null, reference: result.reference, expected_excerpt: result.excerpt }),
      });
      if (!payload || payload.id !== result.id || payload.query !== normalizeWorkspaceSearchQuery(query)
          || !sourceKinds.has(payload.source_kind) || payload.source_kind !== result.source_kind
          || typeof payload.available !== "boolean" || typeof payload.changed !== "boolean"
          || typeof payload.notice !== "string" || typeof payload.window_text !== "string" || Array.from(payload.window_text).length > 2500
          || !Number.isInteger(payload.window_offset) || payload.window_offset < 0
          || typeof payload.has_before !== "boolean" || typeof payload.has_after !== "boolean"
          || (payload.available && (!payload.match || payload.match.id !== result.id
            || typeof payload.match.reference?.field !== "string"))) {
        throw new Error("保存原文片段响应不一致，未显示可能错误的窗口，请重新检索。");
      }
      return payload;
    },
  };
}
