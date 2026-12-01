export function describePracticeFeedbackPoints(points, rubric = []) {
  const descriptions = new Map();
  for (const point of Array.isArray(rubric) ? rubric : []) {
    if (typeof point?.rubric_id !== "string" || !point.rubric_id.trim()) continue;
    const identity = point.rubric_id.trim();
    descriptions.set(identity, descriptions.has(identity) ? null
      : typeof point.description === "string" && point.description.trim() ? point.description.trim() : null);
  }
  return (Array.isArray(points) ? points : []).filter(point => typeof point === "string").map(original => {
    const prefix = original.match(/^\s*([^\s:：]+)\s*[:：]\s*([\s\S]*\S)\s*$/);
    const description = prefix ? descriptions.get(prefix[1]) : null;
    return description ? { original, text: prefix[2], description, resolved: true }
      : { original, text: original, description: null, resolved: false };
  });
}
