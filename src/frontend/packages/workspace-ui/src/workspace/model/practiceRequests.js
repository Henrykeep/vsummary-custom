export function matchesPracticeOperation(current, expected) {
  if (!current || !expected || current.scope !== expected.scope || current.kind !== expected.kind) return false;
  return expected.requestId ? current.requestId === expected.requestId : Boolean(expected.id && current.id === expected.id);
}

export function readPracticeOperation(storage, key, scope) {
  try {
    const serialized = storage.getItem(key);
    if (serialized == null) return { operation: null };
    const operation = JSON.parse(serialized);
    if (!operation || typeof operation !== "object" || operation.scope !== scope || !["generate", "grade"].includes(operation.kind)) throw new Error("invalid record");
    const confirmed = typeof operation.id === "string" && operation.id.length > 0;
    const frozen = typeof operation.requestId === "string" && operation.requestId.length > 0 && operation.payload && typeof operation.payload === "object"
      && !Array.isArray(operation.payload) && operation.payload.request_id === operation.requestId;
    if (!confirmed && !frozen) throw new Error("invalid record");
    if (operation.kind === "grade" && (!operation.setId || confirmed && !operation.attemptId || !confirmed && !Array.isArray(operation.payload?.answers))) throw new Error("invalid grading record");
    const phases = confirmed ? ["active", "result", "invalid", "forbidden"] : ["uncertain", "rejected", "forbidden"];
    return { operation: { ...operation, phase: phases.includes(operation.phase) ? operation.phase : confirmed ? "active" : "uncertain" } };
  } catch {
    return { operation: null, error: "无法可靠读取本地请求恢复记录，请先恢复浏览器存储权限或检查记录；没有发送新请求。" };
  }
}

export function writePracticeOperation(storage, key, operation, expected) {
  const latest = readPracticeOperation(storage, key, operation.scope);
  if (latest.error) return { ...latest, saved: false };
  if (latest.operation && !matchesPracticeOperation(latest.operation, expected ?? operation)) return { ...latest, saved: false, conflict: true };
  if (!operation.id && latest.operation?.id) return { ...latest, saved: false, conflict: true };
  try {
    const serialized = JSON.stringify(operation);
    storage.setItem(key, serialized);
    if (storage.getItem(key) !== serialized) return { operation, saved: false, error: "恢复记录写入后未能确认，尚未发送请求。" };
    return { operation, saved: true };
  } catch {
    return { operation, saved: false, error: "无法可靠保存请求恢复记录，尚未发送请求。请允许站点存储或释放空间后重试。" };
  }
}

export function removePracticeOperation(storage, key, operation) {
  const latest = readPracticeOperation(storage, key, operation.scope);
  if (latest.error) return { ...latest, removed: false };
  if (latest.operation && !matchesPracticeOperation(latest.operation, operation)) return { ...latest, removed: false, conflict: true };
  try {
    storage.removeItem(key);
    if (storage.getItem(key) != null) return { ...latest, removed: false };
    return { operation: null, removed: true };
  } catch {
    return { ...latest, removed: false };
  }
}
