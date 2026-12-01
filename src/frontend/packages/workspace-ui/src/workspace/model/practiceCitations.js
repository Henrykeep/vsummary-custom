export function normalizePracticeCitations(citations) {
  const records = Array.isArray(citations) ? citations.filter((citation) => citation && typeof citation.id === "string") : [];
  const ids = new Set(records.map((citation) => citation.id));
  const aliases = {};
  const normalized = records.map((citation) => {
    const match = /^source-([1-9]\d*)$/.exec(citation.id);
    if (!match || ids.has(match[1])) return citation;
    aliases[citation.id] = match[1];
    return { ...citation, id: match[1] };
  });
  return { citations: normalized, aliases };
}
