import { normalizeLearningEnvelope } from "./learningProgressApi";
import { normalizeStoredLearningEntry, validLearningPendingField } from "./learningPendingValidation";

const keyFor = (seriesId, videoId) => `${seriesId}/${videoId}`;
const sameOwner = (first, second) => first?.workspace_id === second?.workspace_id && first?.actor_id === second?.actor_id;
const sameValue = (first, second) => JSON.stringify(first) === JSON.stringify(second);
const pendingKey = (owner) => `vsummary.learning.pending.v1:${encodeURIComponent(owner.workspace_id)}:${encodeURIComponent(owner.actor_id)}`;
const hasPending = (entry) => Boolean(entry.inflight || Object.keys(entry.pending).length);

function newEntry(seriesId, videoId) {
  return { seriesId, videoId, progress: null, pending: {}, revisions: {}, baseVersion: null, inflight: null,
    sequence: 0, loadRevision: 0, restoreRevision: 0, loading: false, saving: false, error: "", conflict: null, localStudiedAt: null, timer: null };
}

function mergeProgress(entry) {
  if (!entry.progress) return null;
  const progress = { ...entry.progress, reading: { ...entry.progress.reading } };
  for (const [name, value] of Object.entries(entry.pending)) {
    if (name.startsWith("reading.")) {
      const tool = name.slice(8);
      if (value === null) delete progress.reading[tool];
      else progress.reading[tool] = value;
    } else progress[name] = value;
  }
  if (entry.localStudiedAt && hasPending(entry)) progress.last_studied_at = entry.localStudiedAt;
  return progress;
}

export function createLearningProgressController({ api, storage, workspaceId, debounceMs = 2000,
  newMutationId = () => crypto.randomUUID(), now = () => Date.now() }) {
  const entries = new Map();
  const listeners = new Set();
  let owner = null;
  let remoteResume = null;
  let resumeLoading = false;
  let resumeError = "";
  let storageError = "";
  let storedPendingRaw;
  let epoch = 0;
  let resumeRequest = null;
  let disposed = false;
  let snapshot = { owner, resume: null, resumeLoading, resumeError, storageError, entries: {} };

  function entryFor(seriesId, videoId) {
    const key = keyFor(seriesId, videoId);
    if (!entries.has(key)) entries.set(key, newEntry(seriesId, videoId));
    return entries.get(key);
  }

  function publish() {
    const visible = Object.fromEntries([...entries].map(([key, entry]) => [key, {
      progress: mergeProgress(entry), loading: entry.loading, saving: entry.saving, error: entry.error,
      pending: hasPending(entry), pendingFields: { ...entry.pending }, conflict: entry.conflict, restoreRevision: entry.restoreRevision,
    }]));
    const candidates = [...entries.values()].map(mergeProgress).filter((progress) => progress?.last_studied_at && !progress.completed);
    const remoteEntry = remoteResume ? entries.get(keyFor(remoteResume.series_id, remoteResume.video_id)) : null;
    if (remoteResume && !mergeProgress(remoteEntry ?? { progress: remoteResume, pending: {} })?.completed) candidates.push(remoteResume);
    candidates.sort((first, second) => Date.parse(second.last_studied_at) - Date.parse(first.last_studied_at));
    snapshot = { owner, resume: candidates[0] ?? null, resumeLoading, resumeError, storageError, entries: visible };
    if (!disposed) for (const listener of listeners) listener();
  }

  function storePending() {
    if (!owner) {
      if ([...entries.values()].some(hasPending)) storageError = "当前身份尚未确认，待保存学习记录仅在此页保留；连接后才能可靠保存。";
      return;
    }
    const queue = Object.fromEntries([...entries].filter(([, entry]) => hasPending(entry)).map(([key, entry]) => [key, {
      seriesId: entry.seriesId, videoId: entry.videoId, pending: entry.pending, revisions: entry.revisions,
      baseVersion: entry.baseVersion, sequence: entry.sequence, localStudiedAt: entry.localStudiedAt,
      inflight: entry.inflight, conflict: entry.conflict ? { code: entry.conflict.code, fields: entry.conflict.fields } : null,
    }]));
    try {
      if (!storage) throw new Error("storage unavailable");
      const key = pendingKey(owner);
      const currentRaw = storage.getItem(key);
      if (!Object.keys(queue).length) {
        if (currentRaw !== null && currentRaw === storedPendingRaw) {
          storage.removeItem(key);
          if (storage.getItem(key) !== null) throw new Error("pending cleanup verification failed");
        }
        storedPendingRaw = null;
      } else {
        if (currentRaw !== null && currentRaw !== storedPendingRaw) {
          storageError = "检测到另一份待同步记录，已保留。本页新改动暂存于此页，请保持页面并重试保存。";
          return;
        }
        const serialized = JSON.stringify({ version: 1, owner, entries: queue });
        storage.setItem(key, serialized);
        if (storage.getItem(key) !== serialized) throw new Error("pending verification failed");
        storedPendingRaw = serialized;
      }
      storageError = "";
    } catch {
      storageError = "浏览器暂不能保留待保存记录。服务器已保存的位置仍在；请保持此页并重试保存。";
    }
  }

  function restorePending() {
    if (!owner || !storage) return;
    try {
      const raw = storage.getItem(pendingKey(owner));
      if (raw === null) {
        storedPendingRaw = null;
        return;
      }
      const value = JSON.parse(raw);
      if (value?.version !== 1 || !sameOwner(value.owner, owner) || !value.entries || typeof value.entries !== "object"
        || Array.isArray(value.entries)) throw new Error("pending owner mismatch");
      const restored = Object.entries(value.entries).map(([key, stored]) => normalizeStoredLearningEntry(key, stored, owner));
      let fullyRestored = true;
      for (const stored of restored) {
        const entry = entryFor(stored.seriesId, stored.videoId);
        if (hasPending(entry)) {
          fullyRestored = false;
          continue;
        }
        entry.pending = stored.pending;
        entry.revisions = stored.revisions ?? {};
        entry.baseVersion = stored.baseVersion;
        entry.sequence = stored.sequence;
        entry.localStudiedAt = Number.isFinite(Date.parse(stored.localStudiedAt)) ? stored.localStudiedAt : null;
        entry.inflight = stored.inflight ?? null;
        entry.conflict = stored.conflict ?? null;
        if (entry.conflict) entry.error = "另一窗口更新了学习记录，待保存内容仍保留。请重新读取后比较。";
      }
      if (fullyRestored) storedPendingRaw = raw;
    } catch {
      storageError = "本机待保存记录未能读取或校验。服务器记录仍可使用，请保持本页并重试。";
    }
  }

  function acceptOwner(envelope, allowChange = false) {
    if (envelope.scope.workspace_id !== workspaceId) throw new Error("学习记录不属于当前工作区，已阻止恢复。");
    if (owner && !sameOwner(envelope.scope, owner)) {
      if (!allowChange) throw new Error("学习账号已变化，请重新读取当前账号的学习记录。");
      epoch += 1;
      for (const entry of entries.values()) clearTimeout(entry.timer);
      entries.clear();
      remoteResume = null;
    }
    if (!sameOwner(owner, envelope.scope)) {
      owner = envelope.scope;
      storedPendingRaw = undefined;
      storageError = "";
      restorePending();
    }
  }

  function acceptProgress(entry, progress) {
    if (!progress || progress.series_id !== entry.seriesId || progress.video_id !== entry.videoId) throw new Error("学习位置与当前课节不一致，已阻止恢复。");
    if (!entry.progress || progress.version >= entry.progress.version) entry.progress = progress;
    if (entry.baseVersion === null) entry.baseVersion = progress.version;
  }

  function schedule(entry) {
    clearTimeout(entry.timer);
    if (!disposed && hasPending(entry) && !entry.error && !entry.conflict && !entry.saving) {
      entry.timer = setTimeout(() => void flush(entry.seriesId, entry.videoId), debounceMs);
    }
  }

  function refreshResume({ fresh = false } = {}) {
    if (disposed) return Promise.resolve();
    if (resumeRequest) {
      if (fresh && resumeRequest.started && !resumeRequest.followup) {
        // A write acknowledged after dispatch needs a later read, not the old snapshot.
        resumeRequest.followup = new Promise((resolve) => { resumeRequest.completeFollowup = resolve; });
      }
      return fresh && resumeRequest.started ? resumeRequest.followup : resumeRequest.promise;
    }
    const request = { epoch, started: false, promise: null, followup: null, completeFollowup: null };
    request.promise = Promise.resolve().then(async () => {
      if (disposed || resumeRequest !== request || request.epoch !== epoch) return;
      request.started = true;
      try {
        const envelope = await api.resume();
        if (disposed || resumeRequest !== request || request.epoch !== epoch) return;
        acceptOwner(envelope, true);
        remoteResume = envelope.progress;
        if (envelope.progress) acceptProgress(entryFor(envelope.progress.series_id, envelope.progress.video_id), envelope.progress);
        resumeError = "";
      } catch (error) {
        if (!disposed && resumeRequest === request && request.epoch === epoch) resumeError = error.message || "无法读取上次学习位置，请重试。";
      } finally {
        if (!disposed && resumeRequest === request) {
          resumeRequest = null;
          if (request.followup) void refreshResume().then(request.completeFollowup, request.completeFollowup);
          else {
            resumeLoading = false;
            publish();
          }
        } else request.completeFollowup?.();
      }
    });
    resumeRequest = request;
    resumeLoading = true;
    publish();
    return request.promise;
  }

  async function load(seriesId, videoId) {
    if (disposed || !seriesId || !videoId) return;
    const entry = entryFor(seriesId, videoId);
    const revision = ++entry.loadRevision;
    const requestEpoch = epoch;
    entry.loading = true;
    publish();
    try {
      await Promise.resolve();
      if (disposed || requestEpoch !== epoch || revision !== entry.loadRevision) return false;
      const requestOwner = owner;
      const envelope = await api.get(seriesId, videoId);
      if (disposed || requestEpoch !== epoch || revision !== entry.loadRevision) return;
      if (!requestOwner && owner && envelope.scope.workspace_id === workspaceId && !sameOwner(envelope.scope, owner)) {
        return load(seriesId, videoId);
      }
      acceptOwner(envelope);
      acceptProgress(entry, envelope.progress);
      if (!entry.conflict) entry.error = "";
      else entry.conflict = { ...entry.conflict, current: envelope };
      if (hasPending(entry)) storePending();
      return true;
    } catch (error) {
      if (!disposed && requestEpoch === epoch && revision === entry.loadRevision) entry.error = error.message || "学习记录读取失败，稍后可重新读取。";
      return false;
    } finally {
      if (!disposed && requestEpoch === epoch && revision === entry.loadRevision) {
        entry.loading = false;
        schedule(entry);
        publish();
      }
    }
  }

  function change(seriesId, videoId, patch) {
    if (disposed || !seriesId || !videoId) return false;
    const entry = entryFor(seriesId, videoId);
    if (!entry.progress) {
      entry.error = "学习记录尚未读到，请重新读取后再记录位置；当前课程内容仍可使用。";
      publish();
      return false;
    }
    const changes = { ...patch };
    for (const [tool, position] of Object.entries(changes.reading ?? {})) {
      changes[`reading.${tool}`] = position ? { ...position, source_version: entry.progress.current_source_version } : null;
    }
    delete changes.reading;
    const effective = mergeProgress(entry);
    const edits = Object.entries(changes).filter(([name, value]) => {
      if (!validLearningPendingField(name, value)) return false;
      const previous = name.startsWith("reading.") ? effective.reading[name.slice(8)] : effective[name];
      return !sameValue(value, previous);
    });
    if (!edits.length) return false;
    if (edits.length > Number.MAX_SAFE_INTEGER - entry.sequence) {
      entry.error = "本机学习记录编号已到安全上限，原待保存记录仍保留；请先同步，再重新打开页面继续记录。";
      publish();
      return false;
    }
    if (!hasPending(entry)) entry.baseVersion = entry.progress.version;
    for (const [name, value] of edits) {
      entry.pending[name] = value;
      entry.revisions[name] = ++entry.sequence;
    }
    entry.localStudiedAt = new Date(now()).toISOString();
    storePending();
    schedule(entry);
    publish();
    return true;
  }

  function operationFor(entry) {
    if (entry.inflight) return entry.inflight;
    const fields = { ...entry.pending };
    const reading = {};
    const payload = { mutation_id: newMutationId(), expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id,
      expected_version: entry.baseVersion ?? entry.progress.version, source_version: entry.progress.current_source_version };
    for (const [name, value] of Object.entries(fields)) {
      if (name.startsWith("reading.")) {
        if (value === null) reading[name.slice(8)] = null;
        else {
          const { source_version: sourceVersion, ...position } = value;
          if (sourceVersion !== entry.progress.current_source_version) {
            entry.conflict = { code: "learning_content_changed", fields: [name], current: { scope: owner, progress: entry.progress } };
            throw new Error("课程正文已改版。待保存阅读位置仍保留，请重新读取课程后选择服务器记录。");
          }
          reading[name.slice(8)] = position;
        }
      } else payload[name] = value;
    }
    if (Object.keys(reading).length) payload.reading = reading;
    entry.inflight = { payload, revisions: { ...entry.revisions } };
    return entry.inflight;
  }

  async function flush(seriesId, videoId, options = {}) {
    const entry = entryFor(seriesId, videoId);
    clearTimeout(entry.timer);
    if (disposed || !owner || !hasPending(entry) || !entry.progress || entry.loading || entry.saving || entry.conflict) return false;
    const requestEpoch = epoch;
    let operation;
    try {
      operation = operationFor(entry);
      entry.saving = true;
      entry.error = "";
      storePending();
      publish();
      const envelope = await api.update(seriesId, videoId, operation.payload, options);
      if (disposed || requestEpoch !== epoch || entry.inflight !== operation) return false;
      acceptOwner(envelope);
      acceptProgress(entry, envelope.progress);
      for (const [name, revision] of Object.entries(operation.revisions)) {
        if (entry.revisions[name] !== revision) continue;
        delete entry.pending[name];
        delete entry.revisions[name];
      }
      entry.inflight = null;
      entry.baseVersion = envelope.progress.version;
      storePending();
      void refreshResume({ fresh: true });
      return true;
    } catch (error) {
      if (disposed || requestEpoch !== epoch) return false;
      entry.error = error.message || "学习记录尚未保存到服务器，待保存内容仍保留；连接恢复后可重试。";
      if (error.status === 409) {
        let current = null;
        try {
          if (error.detail?.current) {
            current = normalizeLearningEnvelope(error.detail.current);
            acceptOwner(current);
            acceptProgress(entry, current.progress);
          }
        } catch { current = null; }
        entry.conflict = { code: error.code || "learning_progress_conflict", fields: error.detail?.conflict_fields ?? Object.keys(entry.pending), current };
      }
      if (error.status === 401 || error.status === 403) entry.error = "当前学习身份或访问权限已变化。旧账号待保存记录仍隔离保留，请重新连接并读取。";
      storePending();
      return false;
    } finally {
      if (!disposed && requestEpoch === epoch) {
        entry.saving = false;
        schedule(entry);
        publish();
      }
    }
  }

  async function retry(seriesId, videoId) {
    const entry = entryFor(seriesId, videoId);
    if (entry.saving) return;
    if (!await load(seriesId, videoId)) return;
    if (entry.progress && !entry.loading && !entry.conflict) {
      entry.error = "";
      await flush(seriesId, videoId);
    }
  }

  async function resolveConflict(seriesId, videoId, choice) {
    const entry = entryFor(seriesId, videoId);
    if (disposed || entry.loading || entry.saving || !entry.conflict || !["mine", "server"].includes(choice)) return false;
    if (!entry.conflict.current?.progress) {
      entry.error = "还未读到可比较的服务器记录，待保存位置仍保留。请重新读取后再选择。";
      publish();
      return false;
    }
    const comparisonFor = (conflict) => {
      const current = conflict.current;
      const progress = current.progress;
      return JSON.stringify([conflict.code, conflict.fields, current.scope?.workspace_id, current.scope?.actor_id,
        progress.series_id, progress.video_id, progress.version, progress.current_source_version, progress.source_version,
        progress.position_seconds, progress.last_tool, progress.completed, ["ai-summary", "overview"].map((tool) => {
          const position = progress.reading?.[tool];
          return position ? [position.anchor_id, position.anchor_label, position.ordinal, position.offset_ratio,
            position.content_version, position.source_version] : null;
        })]);
    };
    const reviewedComparison = comparisonFor(entry.conflict);
    const requestEpoch = epoch;
    const pendingSequence = entry.sequence;
    if (!await load(seriesId, videoId)) return false;
    if (disposed || requestEpoch !== epoch || entries.get(keyFor(seriesId, videoId)) !== entry) return false;
    if (entry.sequence !== pendingSequence) {
      entry.error = "比较期间又出现了新的学习位置，已保留所有待保存记录。请重新比较后再选择。";
      storePending();
      publish();
      return false;
    }
    if (!entry.conflict?.current || entry.loading) return false;
    const latestConflict = { ...entry.conflict, current: { scope: owner, progress: entry.progress } };
    const currentComparison = comparisonFor(entry.conflict);
    if (currentComparison !== reviewedComparison || currentComparison !== comparisonFor(latestConflict)) {
      entry.conflict = latestConflict;
      entry.error = "服务器学习记录已更新，待保存内容仍保留。请重新比较后再选择。";
      storePending();
      publish();
      return false;
    }
    if (choice === "mine" && entry.conflict.code === "learning_content_changed") return false;
    entry.inflight = null;
    entry.baseVersion = entry.progress.version;
    entry.conflict = null;
    entry.error = "";
    if (choice === "server") {
      entry.pending = {};
      entry.revisions = {};
      entry.localStudiedAt = null;
      entry.restoreRevision += 1;
    }
    storePending();
    publish();
    if (choice === "mine") return flush(seriesId, videoId);
    void refreshResume({ fresh: true });
    return true;
  }

  async function flushAll(options = {}) {
    return Promise.all([...entries.values()].filter(hasPending).map((entry) => flush(entry.seriesId, entry.videoId, options)));
  }

  return {
    getSnapshot: () => snapshot,
    activate() { disposed = false; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    refreshResume, load, change, flush, flushAll, retry, resolveConflict,
    async reconnect() {
      await refreshResume({ fresh: true });
      await Promise.all([...entries.values()].filter(hasPending).map((entry) => retry(entry.seriesId, entry.videoId)));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      epoch += 1;
      resumeRequest?.completeFollowup?.();
      resumeRequest = null;
      resumeLoading = false;
      for (const entry of entries.values()) {
        clearTimeout(entry.timer);
        entry.loadRevision += 1;
        entry.loading = false;
        entry.saving = false;
        // Preserve the original mutation payload for idempotent retry after reactivation.
      }
      publish();
      listeners.clear();
    },
  };
}
