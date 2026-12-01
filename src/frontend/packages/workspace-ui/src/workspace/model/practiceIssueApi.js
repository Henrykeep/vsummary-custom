import { normalizePracticeIssueBinding, normalizePracticeIssueEnvelope, normalizePracticeIssueId,
  normalizePracticeIssueLookup, normalizePracticeIssueRequest, normalizePracticeIssuesPage } from "./practiceIssues";
import { normalizePracticeIssueInboxPage, normalizePracticeIssueInboxQuery } from "./practiceIssueInbox";

function bindingFor(seriesId, videoId, setId, query) {
  return normalizePracticeIssueBinding({ scope: { workspace_id: query.expected_workspace_id, actor_id: query.expected_actor_id },
    series_id: seriesId, video_id: videoId, set_id: setId, question_id: query.question_id,
    attempt_id: query.attempt_id === "" ? null : query.attempt_id ?? null, source_version: query.source_version });
}

function queryString(query) {
  return new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => [key, String(value)])).toString();
}

export function createPracticeIssueApi(fetchJson) {
  const base = (seriesId, videoId, setId) => `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/practice/${encodeURIComponent(setId)}/issues`;
  const post = (body, options) => ({ ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return {
    loadPracticeIssueInbox: async (query, options = {}) => {
      const expected = normalizePracticeIssueInboxQuery(query);
      return normalizePracticeIssueInboxPage(await fetchJson(`/api/practice/issues?${queryString(expected)}`, { ...options, method: "GET" }), expected);
    },
    loadPracticeIssues: async (seriesId, videoId, setId, query, options = {}) => {
      const binding = bindingFor(seriesId, videoId, setId, query);
      const page = { offset: query.offset ?? 0, limit: query.limit ?? 20 };
      if (!Number.isSafeInteger(page.offset) || page.offset < 0 || !Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > 50) {
        throw new Error("核对记录分页格式不正确，请重新读取。");
      }
      return normalizePracticeIssuesPage(await fetchJson(`${base(seriesId, videoId, setId)}?${queryString({ ...query, ...page })}`, options), binding, page);
    },
    loadPracticeIssue: async (seriesId, videoId, setId, issueId, query, options = {}) => {
      const binding = bindingFor(seriesId, videoId, setId, query);
      const id = normalizePracticeIssueId(issueId);
      return normalizePracticeIssueEnvelope(await fetchJson(`${base(seriesId, videoId, setId)}/${id}?${queryString(query)}`, options), binding, null, null, id);
    },
    createPracticeIssue: async (seriesId, videoId, setId, payload, options = {}) => {
      const binding = bindingFor(seriesId, videoId, setId, payload);
      const request = normalizePracticeIssueRequest(payload, binding);
      return normalizePracticeIssueEnvelope(await fetchJson(base(seriesId, videoId, setId), post(request, options)), binding, request, "create");
    },
    appendPracticeIssueEvent: async (seriesId, videoId, setId, issueId, payload, options = {}) => {
      const binding = bindingFor(seriesId, videoId, setId, payload);
      const id = normalizePracticeIssueId(issueId);
      const request = normalizePracticeIssueRequest(payload, binding, payload.action);
      return normalizePracticeIssueEnvelope(await fetchJson(`${base(seriesId, videoId, setId)}/${id}/events`, post(request, options)), binding, request, request.action, id);
    },
    lookupPracticeIssueRequest: async (seriesId, videoId, setId, requestId, query, options = {}) => {
      const binding = bindingFor(seriesId, videoId, setId, query);
      const id = normalizePracticeIssueId(requestId);
      if (!["create", "comment", "confirm", "dismiss", "reopen"].includes(query.operation)
        || query.operation !== "create" && !query.issue_id || query.operation === "create" && query.issue_id != null) throw new Error("原提交关联不完整，请重新打开这条记录。");
      if (query.issue_id) normalizePracticeIssueId(query.issue_id);
      const value = await fetchJson(`${base(seriesId, videoId, setId)}/requests/${id}?${queryString(query)}`, options);
      return normalizePracticeIssueLookup(value, binding, id, query.operation, query.issue_id ?? null);
    },
  };
}
