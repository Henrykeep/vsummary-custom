export function createPracticeApi(fetchJson) {
  const base = (seriesId, videoId) => `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/practice`;
  const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return {
    loadVideoPractice: (seriesId, videoId, query = {}, options) => {
      const parameters = new URLSearchParams();
      for (const field of ["expected_workspace_id", "expected_actor_id"]) {
        if (query?.[field] !== undefined) parameters.append(field, query[field]);
      }
      const suffix = parameters.toString();
      return fetchJson(`${base(seriesId, videoId)}${suffix ? `?${suffix}` : ""}`, { ...options, method: "GET" });
    },
    generateVideoPractice: (seriesId, videoId, options) => fetchJson(`${base(seriesId, videoId)}/generate`, post(options)),
    generatePracticeVariants: (seriesId, videoId, options) => fetchJson(`${base(seriesId, videoId)}/variants`, post(options)),
    lookupPracticeRequest: (seriesId, videoId, requestId, kind) => fetchJson(`${base(seriesId, videoId)}/requests/${encodeURIComponent(requestId)}?kind=${encodeURIComponent(kind)}`),
    loadPracticeSet: (seriesId, videoId, setId, options) => fetchJson(`${base(seriesId, videoId)}/${encodeURIComponent(setId)}`, options),
    submitPracticeAttempt: (seriesId, videoId, setId, answers) => fetchJson(`${base(seriesId, videoId)}/${encodeURIComponent(setId)}/attempts`, post(answers)),
    loadPracticeAttempt: (seriesId, videoId, setId, attemptId, options) => fetchJson(`${base(seriesId, videoId)}/${encodeURIComponent(setId)}/attempts/${encodeURIComponent(attemptId)}`, options),
    loadPracticeReviewFocus: (seriesId, videoId, setId, attemptId) => fetchJson(`${base(seriesId, videoId)}/${encodeURIComponent(setId)}/review-focus?attempt_id=${encodeURIComponent(attemptId)}`),
    deletePracticeSet: (seriesId, videoId, setId) => fetchJson(`${base(seriesId, videoId)}/${encodeURIComponent(setId)}`, { method: "DELETE" }),
  };
}
