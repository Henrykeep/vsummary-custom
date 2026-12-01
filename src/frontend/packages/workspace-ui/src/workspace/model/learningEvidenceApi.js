import { normalizeLearningEvidencePage, normalizeLearningEvidenceQuery } from "./learningEvidenceTimeline";

function queryString(query) {
  return new URLSearchParams(
    Object.entries(query)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)]),
  ).toString();
}

export function createLearningEvidenceApi(fetchJson) {
  return {
    loadLearningEvidenceTimeline: async (query, options = {}) => {
      const expected = normalizeLearningEvidenceQuery(query);
      const raw = await fetchJson(`/api/learning/evidence-timeline?${queryString(expected)}`, {
        ...options,
        method: "GET",
      });
      return normalizeLearningEvidencePage(raw, expected);
    },
  };
}
