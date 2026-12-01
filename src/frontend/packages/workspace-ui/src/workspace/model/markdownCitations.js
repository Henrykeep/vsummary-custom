export function remarkCitationLinks({ citationIds = [], citationAliases = {} } = {}) {
  const ids = new Set(citationIds);
  return (tree, file) => {
    const source = file ? String(file) : null;
    function visit(node) {
      if (["link", "linkReference", "code", "inlineCode", "math", "inlineMath"].includes(node.type) || !Array.isArray(node.children)) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text") { visit(child); return [child]; }
        const start = child.position?.start?.offset;
        const end = child.position?.end?.offset;
        if (source != null && Number.isInteger(start) && Number.isInteger(end) && source.slice(start, end) !== child.value) return [child];
        const children = [];
        let cursor = 0;
        const candidates = [];
        for (const match of child.value.matchAll(/\[(\d+(?:\.\d+)?|source-\d+)\]/g)) {
          const before = child.value[match.index - 1] ?? "";
          const after = child.value[match.index + match[0].length] ?? "";
          if (/[A-Za-z0-9_\[)!]/.test(before) || /[A-Za-z0-9_\]]/.test(after)) continue;
          const citationId = match[1].startsWith("source-") ? citationAliases?.[match[1]] : match[1];
          candidates.push({ match, citationId, known: ids.has(citationId) });
        }
        for (let index = 0; index < candidates.length;) {
          let runEnd = index + 1;
          while (
            runEnd < candidates.length
            && candidates[runEnd].match.index === candidates[runEnd - 1].match.index + candidates[runEnd - 1].match[0].length
          ) {
            runEnd += 1;
          }
          const run = candidates.slice(index, runEnd);
          if (run.some((candidate) => candidate.known)) {
            for (const candidate of run) {
              if (candidate.match.index > cursor) children.push({ type: "text", value: child.value.slice(cursor, candidate.match.index) });
              if (candidate.known) {
                children.push({ type: "link", url: `#citation-${candidate.citationId}`, children: [{ type: "text", value: candidate.citationId }] });
              }
              cursor = candidate.match.index + candidate.match[0].length;
            }
          }
          index = runEnd;
        }
        if (!children.length) return [child];
        if (cursor < child.value.length) children.push({ type: "text", value: child.value.slice(cursor) });
        return children;
      });
    }
    visit(tree);
  };
}
