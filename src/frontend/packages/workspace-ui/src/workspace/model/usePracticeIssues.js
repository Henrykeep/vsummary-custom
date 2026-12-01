import { useCallback, useEffect, useRef, useState } from "react";
import { emptyPracticeIssueLocal, getPracticeIssueApiIdentity, getPracticeIssueContext, normalizePracticeIssue, normalizePracticeIssueBinding, normalizePracticeIssueScope,
  normalizePracticeIssueEnvelope, normalizePracticeIssueId, normalizePracticeIssueRequest, normalizePracticeIssueSummary,
  normalizePracticeIssuesPage, practiceIssueActions, practiceIssueQuery, practiceIssueReasonError, practiceIssueStorageKey,
  readPracticeIssueLocal, writePracticeIssueLocal } from "./practiceIssues";

function empty(binding) {
  return { binding, opened: false, mode: "new", items: [], total: 0, hasMore: false, loading: false, detailLoading: false,
    selected: null, selectedId: null, saving: false, checking: false, error: "", notice: "", storageError: "", scopeBlocked: false,
    local: emptyPracticeIssueLocal(binding.key), conflict: null, editing: !binding.strictEntry, draftRevision: 0, savedDraftRevision: 0,
    foreignPending: null, foreignIssue: null };
}

function readFailure(failure) {
  if ([401, 403].includes(failure?.status)) return "当前账号或权限无法读取这条记录。恢复登录或权限后可重新检查，理由仍保留。";
  if (failure?.status === 404) return "这条核对记录、原练习或作答已删除，或当前不可访问。理由仍保留，可以重新读取。";
  return failure instanceof Error && failure.message ? failure.message : "核对记录暂时读取失败，请重新读取；理由仍保留。";
}

function samePending(actual, expected) {
  return Boolean(actual && expected && actual.request_id === expected.request_id && actual.operation === expected.operation
    && actual.issue_id === expected.issue_id && JSON.stringify(actual.payload) === JSON.stringify(expected.payload));
}

export function usePracticeIssues({ api, storage, owner, seriesId, videoId, practiceSet, question, attempt = null,
  strictEntry = false, initialIssueId, initialScope, initialSourceVersion, entryRevision, mutationsBlocked = false }) {
  let context = getPracticeIssueContext({ owner, seriesId, videoId, practiceSet, question, attempt });
  let directIssueId = null;
  if (strictEntry) {
    try {
      const scope = normalizePracticeIssueScope(owner);
      normalizePracticeIssueScope(initialScope, scope);
      normalizePracticeIssueScope(practiceSet?.scope, scope);
      if (attempt !== null) normalizePracticeIssueScope(attempt.scope, scope);
      const exact = normalizePracticeIssueBinding({ scope, series_id: seriesId, video_id: videoId,
        set_id: practiceSet?.id, question_id: question?.id, attempt_id: attempt === null ? null : attempt.id,
        source_version: initialSourceVersion });
      if (practiceSet.source_version !== initialSourceVersion || !Array.isArray(practiceSet.questions)
        || practiceSet.questions.filter((row) => row?.id === exact.question_id).length !== 1
        || attempt !== null && (attempt.attempt_id !== exact.attempt_id || attempt.set_id !== exact.set_id)) throw new Error("原记录关联不完整。");
      directIssueId = normalizePracticeIssueId(initialIssueId);
      context = { ...exact, targets: ["question"] };
    } catch { context = null; }
  }
  const apiKey = getPracticeIssueApiIdentity(api);
  const key = context ? practiceIssueStorageKey(apiKey, context) : "";
  const identity = useRef(null);
  if (!identity.current || identity.current.api !== api || identity.current.storage !== storage || identity.current.key !== key
    || identity.current.practiceSet !== practiceSet || identity.current.question !== question || identity.current.attempt !== attempt
    || identity.current.context?.reference_visible !== context?.reference_visible || identity.current.strictEntry !== strictEntry
    || identity.current.directIssueId !== directIssueId || identity.current.entryRevision !== entryRevision) {
    identity.current = { api, storage, key, context, practiceSet, question, attempt, strictEntry, directIssueId, entryRevision };
  }
  const binding = identity.current;
  context = binding.context;
  const [state, setState] = useState(() => empty(binding));
  const snapshot = useRef(state);
  const mounted = useRef(false);
  const reads = useRef({ list: null, detail: null });
  const mutation = useRef(null);
  const lookup = useRef(null);
  const parentBlocked = useRef(mutationsBlocked);
  parentBlocked.current = mutationsBlocked;
  const supported = ["loadPracticeIssues", "loadPracticeIssue", "createPracticeIssue", "appendPracticeIssueEvent", "lookupPracticeIssueRequest"]
    .every((method) => typeof api?.[method] === "function");
  const storageAvailable = Boolean(storage && typeof storage.getItem === "function" && typeof storage.setItem === "function");
  const confirmed = Boolean(context && (strictEntry || storageAvailable));
  const current = state.binding === binding ? state : empty(binding);
  const live = useCallback(() => mounted.current && identity.current === binding, [binding]);
  const commit = useCallback((update) => {
    if (!live()) return;
    const previous = snapshot.current.binding === binding ? snapshot.current : empty(binding);
    const next = typeof update === "function" ? update(previous) : update;
    snapshot.current = next;
    setState(next);
  }, [binding, live]);

  const blockScope = useCallback(() => {
    reads.current.list?.controller.abort();
    reads.current.detail?.controller.abort();
    commit((previous) => ({ ...empty(binding), local: previous.local, editing: previous.editing,
      draftRevision: previous.draftRevision, savedDraftRevision: previous.savedDraftRevision,
      scopeBlocked: true, error: "账号或工作区已变化，请重新确认身份后打开记录。原账号的草稿和提交记录仍保留。" }));
  }, [binding, commit]);

  const adoptLocal = useCallback((local, storageError = "", saved = false) => {
    commit((previous) => {
      if (!local || !strictEntry) return { ...previous, local: local ?? previous.local, storageError };
      const original = previous.local.pending;
      const foreign = local.pending && (local.pending.operation === "create" || local.pending.issue_id !== directIssueId
        || original && !samePending(local.pending, original));
      const receiptConfirmed = saved && original && local.receipt?.request_id === original.request_id
        && local.receipt.operation === original.operation && local.receipt.issue_id === original.issue_id;
      const currentDraft = previous.local.drafts[directIssueId];
      const changedDraft = !saved && currentDraft && JSON.stringify(currentDraft) !== JSON.stringify(local.drafts[directIssueId]);
      const drafts = !saved && currentDraft ? { ...local.drafts, [directIssueId]: currentDraft } : local.drafts;
      const pending = foreign ? receiptConfirmed ? null : original : !saved && original && !samePending(local.pending, original) ? original : local.pending;
      return { ...previous, local: { ...local, drafts, pending }, storageError,
        ...(changedDraft ? { draftRevision: previous.draftRevision + 1 } : {}),
        foreignPending: foreign ? local.pending : null, foreignIssue: samePending(previous.foreignPending, local.pending) ? previous.foreignIssue : null,
        ...(foreign ? { notice: original ? "另一窗口另有原提交。当前原标识与理由仍保留，请先检查当前原提交；不会转交或覆盖另一笔请求。"
          : "这道题另有未确认的原提交。当前理由仍保留，可先可靠保存当前草稿，再明确打开它对应的记录；不会向当前记录提交。" } : {}) };
    });
  }, [commit, directIssueId, strictEntry]);

  const saveLocal = useCallback((local, expectedRequestId, expectedLocal = null) => {
    if (!live() || !confirmed || !storageAvailable || snapshot.current.scopeBlocked || !snapshot.current.editing) return false;
    const revision = snapshot.current.draftRevision + 1;
    if (strictEntry && !expectedLocal && local.drafts[directIssueId]) commit((value) => ({ ...value,
      local: { ...value.local, drafts: { ...value.local.drafts, [directIssueId]: local.drafts[directIssueId] } } }));
    let durableLocal = local;
    let expected = expectedRequestId;
    if (strictEntry && expected === null && !local.pending && !snapshot.current.local.pending && snapshot.current.foreignPending) {
      const latest = readPracticeIssueLocal(storage, key, context);
      if (!latest.local || latest.local.pending && !samePending(latest.local.pending, snapshot.current.foreignPending)) {
        adoptLocal(latest.local, latest.error || "另一窗口的原提交已变化，当前理由仍保留；未覆盖任何请求。");
        commit((value) => ({ ...value, draftRevision: revision }));
        return false;
      }
      durableLocal = { ...latest.local, drafts: { ...latest.local.drafts, [directIssueId]: local.drafts[directIssueId] } };
      expected = latest.local.pending?.request_id ?? null;
    }
    const result = writePracticeIssueLocal(storage, key, context, durableLocal, expected, expectedLocal);
    if (result.saved) {
      adoptLocal(result.local, "", true);
      commit((value) => ({ ...value, draftRevision: revision, savedDraftRevision: revision }));
    }
    else {
      adoptLocal(result.conflict || expectedLocal ? result.local : local,
        result.error || "另一窗口已更新原提交或草稿，请先检查原提交；没有发送新请求。");
      commit((value) => ({ ...value, draftRevision: revision }));
    }
    return result.saved;
  }, [adoptLocal, commit, confirmed, context, directIssueId, key, live, storage, storageAvailable, strictEntry]);

  useEffect(() => {
    mounted.current = true;
    reads.current = { list: null, detail: null };
    mutation.current = null;
    lookup.current = null;
    const local = supported && confirmed && !strictEntry ? readPracticeIssueLocal(storage, key, context) : null;
    const initial = { ...empty(binding), opened: strictEntry, mode: strictEntry ? "detail" : "new",
      ...(local ? { local: local.local ?? emptyPracticeIssueLocal(key), storageError: local.error } : {}) };
    snapshot.current = initial;
    if (supported && confirmed) commit(initial);
    return () => {
      mounted.current = false;
      reads.current.list?.controller.abort();
      reads.current.detail?.controller.abort();
      mutation.current?.controller.abort();
      lookup.current?.controller.abort();
      reads.current = { list: null, detail: null };
      mutation.current = null;
      lookup.current = null;
    };
  }, [binding, commit, confirmed, key, storage, supported]);

  const refresh = useCallback(async (append = false) => {
    if (!live() || strictEntry || !supported || !confirmed || !snapshot.current.opened || snapshot.current.scopeBlocked || mutation.current) return false;
    reads.current.list?.controller.abort();
    const previous = snapshot.current;
    const offset = append ? previous.items.length : 0;
    const operation = { binding, controller: new AbortController() };
    reads.current.list = operation;
    commit((value) => ({ ...value, loading: true, error: "" }));
    try {
      const response = await api.loadPracticeIssues(seriesId, videoId, context.set_id, { ...practiceIssueQuery(context), offset, limit: 20 },
        { signal: operation.controller.signal });
      if (!live() || reads.current.list !== operation || operation.controller.signal.aborted) return false;
      const page = normalizePracticeIssuesPage(response, context, { offset, limit: 20 });
      commit((value) => ({ ...value, items: [...new Map([...(append ? value.items : []), ...page.items].map((item) => [item.id, item])).values()],
        total: page.total, hasMore: page.has_more, loading: false, error: "" }));
      return true;
    } catch (failure) {
      if (!live() || reads.current.list !== operation || operation.controller.signal.aborted) return false;
      if (failure?.code === "practice_issue_scope_changed") blockScope();
      else commit((value) => ({ ...value, loading: false, error: readFailure(failure) }));
      return false;
    } finally {
      if (reads.current.list === operation) reads.current.list = null;
    }
  }, [api, binding, blockScope, commit, confirmed, context, live, seriesId, strictEntry, supported, videoId]);

  const setOpened = useCallback((opened) => {
    if (!live() || snapshot.current.scopeBlocked) return;
    commit((value) => ({ ...value, opened }));
    if (opened && supported && confirmed && !strictEntry) void refresh();
    if (!opened) {
      reads.current.list?.controller.abort();
      reads.current.detail?.controller.abort();
      reads.current = { list: null, detail: null };
      commit((value) => ({ ...value, loading: false, detailLoading: false }));
    }
  }, [commit, confirmed, live, refresh, strictEntry, supported]);

  const inspect = useCallback(async (issueId) => {
    if (!live() || !supported || !confirmed || !snapshot.current.opened && !strictEntry || snapshot.current.scopeBlocked && !strictEntry || mutation.current || lookup.current
      || snapshot.current.draftRevision !== snapshot.current.savedDraftRevision || snapshot.current.local.pending) return false;
    let id;
    try { id = normalizePracticeIssueId(issueId); } catch { return false; }
    if (strictEntry ? id !== directIssueId : !snapshot.current.items.some((item) => item.id === id)
      && snapshot.current.local.pending?.issue_id !== id && snapshot.current.selected?.id !== id) return false;
    reads.current.detail?.controller.abort();
    const operation = { binding, controller: new AbortController() };
    reads.current.detail = operation;
    commit((value) => ({ ...value, opened: strictEntry || value.opened, scopeBlocked: false,
      mode: "detail", selected: null, selectedId: id, detailLoading: true, error: "", conflict: null }));
    try {
      const response = await api.loadPracticeIssue(seriesId, videoId, context.set_id, id, practiceIssueQuery(context), { signal: operation.controller.signal });
      if (!live() || reads.current.detail !== operation || operation.controller.signal.aborted) return false;
      const result = normalizePracticeIssueEnvelope(response, context, null, null, id);
      commit((value) => ({ ...value, selected: result.issue, detailLoading: false, error: "" }));
      return true;
    } catch (failure) {
      if (!live() || reads.current.detail !== operation || operation.controller.signal.aborted) return false;
      if (failure?.code === "practice_issue_scope_changed") blockScope();
      else commit((value) => ({ ...value, detailLoading: false, error: readFailure(failure) }));
      return false;
    } finally {
      if (reads.current.detail === operation) reads.current.detail = null;
    }
  }, [api, binding, blockScope, commit, confirmed, context, directIssueId, live, seriesId, strictEntry, supported, videoId]);

  useEffect(() => {
    if (strictEntry && confirmed && supported && directIssueId) void inspect(directIssueId);
  }, [binding, confirmed, directIssueId, inspect, strictEntry, supported]);

  const beginEdit = useCallback((action = "comment") => {
    if (!live() || parentBlocked.current || !confirmed || !storageAvailable || snapshot.current.scopeBlocked || mutation.current || lookup.current) return false;
    const selected = snapshot.current.selected;
    if (!selected || strictEntry && selected.id !== directIssueId || !practiceIssueActions(selected.state).includes(action)) return false;
    const stored = snapshot.current.editing ? { local: snapshot.current.local, error: snapshot.current.storageError }
      : readPracticeIssueLocal(storage, key, context);
    const local = stored.local ?? snapshot.current.local;
    if (strictEntry && local.pending && (local.pending.operation === "create" || local.pending.issue_id !== directIssueId)) {
      commit((value) => ({ ...value, editing: false, storageError: stored.error ?? "", foreignPending: local.pending, foreignIssue: null,
        notice: "这道题另有未确认的原提交。原理由与标识保持不变，请打开它对应的记录继续；没有向当前记录提交。", error: "" }));
      return false;
    }
    commit((value) => ({ ...value, editing: true, local, storageError: stored.error ?? "", notice: "", error: "", foreignPending: null, foreignIssue: null }));
    if (local.pending) return false;
    const existing = local.drafts[selected.id] ?? { action: "comment", reason: "" };
    return saveLocal({ ...local, drafts: { ...local.drafts, [selected.id]: { ...existing, action } } }, null);
  }, [commit, confirmed, context, directIssueId, key, live, saveLocal, storage, storageAvailable, strictEntry]);

  const editDraft = useCallback((updates) => {
    if (!live() || parentBlocked.current || !confirmed || !snapshot.current.editing || snapshot.current.scopeBlocked || mutation.current || snapshot.current.local.pending) return false;
    const previous = snapshot.current;
    const draftKey = previous.mode === "detail" ? previous.selected?.id : "new";
    if (!draftKey) return false;
    const oldDraft = previous.local.drafts[draftKey] ?? (draftKey === "new" ? { target: "question", reason: "" } : { action: "comment", reason: "" });
    const draft = { ...oldDraft, ...updates };
    if (typeof draft.reason !== "string" || draftKey === "new" && !context.targets.includes(draft.target)
      || draftKey !== "new" && !practiceIssueActions(previous.selected.state).includes(draft.action)) return false;
    const fresh = readPracticeIssueLocal(storage, key, context);
    if (fresh.local?.pending) {
      commit((value) => ({ ...value, local: { ...value.local, drafts: { ...value.local.drafts, [draftKey]: draft } } }));
      adoptLocal(fresh.local, "另一窗口已有原提交记录，请先检查原提交；当前理由仍保留。");
      commit((value) => ({ ...value, draftRevision: value.draftRevision + 1 }));
      return false;
    }
    const local = { ...(fresh.local ?? previous.local), drafts: { ...(fresh.local?.drafts ?? previous.local.drafts), [draftKey]: draft } };
    commit((value) => ({ ...value, local, error: "", notice: "" }));
    return saveLocal(local, null);
  }, [adoptLocal, commit, confirmed, context, key, live, saveLocal, storage]);

  const applyReceipt = useCallback((response, pending) => {
    if (!live() || parentBlocked.current) return false;
    const result = normalizePracticeIssueEnvelope(response, context, pending.payload, pending.operation, pending.issue_id);
    const latest = readPracticeIssueLocal(storage, key, context);
    if (!latest.local || !strictEntry && !samePending(latest.local.pending, pending)) {
      adoptLocal(latest.local, latest.error || "原提交记录已由另一窗口更新，请重新检查；没有发送新请求。");
      return false;
    }
    const originalStored = samePending(latest.local.pending, pending);
    const draftKey = pending.operation === "create" ? "new" : pending.issue_id;
    const draft = latest.local.drafts[draftKey] ?? snapshot.current.local.drafts[draftKey];
    // A receipt acknowledges only its frozen submission, never a newer draft saved by another window.
    const submittedDraft = draft && draft.reason.trim() === pending.payload.reason
      && (pending.operation === "create" ? draft.target === pending.payload.target : draft.action === pending.payload.action);
    const drafts = { ...latest.local.drafts, ...(draft ? { [draftKey]: submittedDraft
      ? draftKey === "new" ? { target: pending.payload.target, reason: "" } : { action: "comment", reason: "" } : draft } : {}) };
    const local = { ...latest.local, pending: originalStored ? null : latest.local.pending, drafts,
      receipt: { ...result.receipt, issue_id: result.issue.id } };
    const saved = saveLocal(local, latest.local.pending?.request_id ?? null, latest.local);
    commit((value) => ({ ...value,
      selected: value.selected?.id === result.issue.id && value.selected.version > result.issue.version ? value.selected : result.issue,
      selectedId: result.issue.id, mode: "detail", saving: false, checking: false,
      items: [value.items.find((item) => item.id === result.issue.id && item.version > result.issue.version)
        ?? normalizePracticeIssueSummary(result.issue, context), ...value.items.filter((item) => item.id !== result.issue.id)],
      total: Math.max(value.total + (pending.operation === "create" && !value.items.some((item) => item.id === result.issue.id) ? 1 : 0), 1),
      conflict: null, error: "",
      notice: saved ? "已保存本人核对记录；成绩和复习资格保持原值。" : "服务器已返回保存收据，本地记录尚未确认。请检查原提交；理由仍保留。" }));
    return saved;
  }, [adoptLocal, commit, context, key, live, saveLocal, storage, strictEntry]);

  const handleMutationFailure = useCallback((failure, pending) => {
    if (!live() || parentBlocked.current) return;
    if (failure?.code === "practice_issue_scope_changed") { blockScope(); return; }
    let conflict = null;
    if (failure?.code === "practice_issue_version_conflict") {
      try {
        conflict = normalizePracticeIssue(failure.detail?.current, context);
        if (conflict.id !== pending.issue_id) conflict = null;
      } catch { conflict = null; }
    }
    const rejected = [400, 404, 409, 422].includes(failure?.status);
    const next = { ...pending, phase: rejected ? "rejected" : [401, 403].includes(failure?.status) ? "forbidden" : "uncertain" };
    const latest = readPracticeIssueLocal(storage, key, context);
    if (samePending(latest.local?.pending, pending)) saveLocal({ ...latest.local, pending: next }, pending.request_id);
    else if (strictEntry) {
      adoptLocal(latest.local, latest.error || "另一窗口的恢复记录已变化，当前原提交与理由仍保留。");
      commit((value) => ({ ...value, local: { ...value.local, pending: next } }));
    }
    commit((value) => ({ ...value, saving: false, checking: false, conflict,
      error: failure?.code === "practice_issue_version_conflict" ? "这条记录已由另一窗口更新。请先查看最新记录，再决定如何继续；原理由仍保留。"
        : rejected ? `${readFailure(failure)} 服务器已拒绝原提交，可保留理由并继续编辑。`
          : [401, 403].includes(failure?.status) ? "账号或权限尚未恢复，原提交仍保留。恢复后检查原提交或用原请求再试。"
            : "保存结果尚未确认，服务器可能已经接受。请先检查原提交；再次提交会沿用原标识和原理由。",
      notice: "" }));
  }, [adoptLocal, blockScope, commit, context, key, live, saveLocal, storage, strictEntry]);

  const sendPending = useCallback(async (pending) => {
    if (!live() || parentBlocked.current || !supported || !confirmed || !snapshot.current.editing || snapshot.current.scopeBlocked || mutation.current || lookup.current
      || strictEntry && (pending.operation === "create" || pending.issue_id !== directIssueId)) return false;
    const operation = { binding, pending, controller: new AbortController() };
    mutation.current = operation;
    reads.current.list?.controller.abort();
    reads.current.detail?.controller.abort();
    reads.current = { list: null, detail: null };
    commit((value) => ({ ...value, saving: true, loading: false, detailLoading: false, error: "", notice: "" }));
    try {
      const response = pending.operation === "create"
        ? await api.createPracticeIssue(seriesId, videoId, context.set_id, pending.payload, { signal: operation.controller.signal })
        : await api.appendPracticeIssueEvent(seriesId, videoId, context.set_id, pending.issue_id, pending.payload, { signal: operation.controller.signal });
      if (!live() || parentBlocked.current || mutation.current !== operation || operation.controller.signal.aborted) return false;
      return applyReceipt(response, pending);
    } catch (failure) {
      if (live() && mutation.current === operation) handleMutationFailure(failure, pending);
      return false;
    } finally {
      if (mutation.current === operation) {
        mutation.current = null;
        commit((value) => ({ ...value, saving: false }));
      }
    }
  }, [api, applyReceipt, binding, commit, confirmed, context, directIssueId, handleMutationFailure, live, seriesId, strictEntry, supported, videoId]);

  const submit = useCallback(async () => {
    if (!live() || parentBlocked.current || !supported || !confirmed || !snapshot.current.editing || !snapshot.current.opened || snapshot.current.scopeBlocked || mutation.current || lookup.current) return false;
    const currentState = snapshot.current;
    const latest = readPracticeIssueLocal(storage, key, context);
    if (!latest.local || latest.local.pending) {
      adoptLocal(latest.local, latest.error || "请先检查原提交，再记录新的意见。");
      return false;
    }
    const selected = currentState.mode === "detail" ? currentState.selected : null;
    if (currentState.mode === "detail" && !selected) return false;
    if (strictEntry && selected?.id !== directIssueId) return false;
    const draft = currentState.local.drafts[selected?.id ?? "new"] ?? { action: "comment", reason: "" };
    const reasonError = practiceIssueReasonError(draft.reason);
    if (reasonError) { commit((value) => ({ ...value, error: reasonError })); return false; }
    const action = selected ? draft.action : "create";
    if (selected ? !practiceIssueActions(selected.state).includes(action) : !context.targets.includes(draft.target)) return false;
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      commit((value) => ({ ...value, error: "浏览器无法生成可靠的提交编号，请使用支持安全连接的浏览器；理由仍保留。" }));
      return false;
    }
    const payload = normalizePracticeIssueRequest({ ...practiceIssueQuery(context), request_id: crypto.randomUUID(), reason: draft.reason,
      ...(selected ? { action, expected_version: selected.version } : { target: draft.target }) }, context, action);
    const pending = { request_id: payload.request_id, operation: action, issue_id: selected?.id ?? null, payload, phase: "uncertain" };
    // Freeze and verify the original request before sending it, so a lost response can be looked up or replayed.
    const local = { ...latest.local, drafts: { ...latest.local.drafts, [selected?.id ?? "new"]: draft }, pending };
    if (!saveLocal(local, null)) {
      if (live() && snapshot.current.local.pending?.request_id === pending.request_id) {
        commit((value) => ({ ...value, local: { ...value.local, pending: null } }));
      }
      return false;
    }
    return sendPending(pending);
  }, [adoptLocal, commit, confirmed, context, directIssueId, key, live, saveLocal, sendPending, storage, strictEntry, supported]);

  const checkPending = useCallback(async () => {
    const pending = snapshot.current.local.pending;
    if (!live() || parentBlocked.current || !supported || !confirmed || !snapshot.current.editing || !snapshot.current.opened || snapshot.current.scopeBlocked || !pending || mutation.current || lookup.current
      || strictEntry && (pending.operation === "create" || pending.issue_id !== directIssueId)) return false;
    const operation = { binding, controller: new AbortController() };
    lookup.current = operation;
    commit((value) => ({ ...value, checking: true, error: "", notice: "" }));
    try {
      const response = await api.lookupPracticeIssueRequest(seriesId, videoId, context.set_id, pending.request_id,
        { ...practiceIssueQuery(context), operation: pending.operation, ...(pending.issue_id ? { issue_id: pending.issue_id } : {}) },
        { signal: operation.controller.signal });
      if (!live() || parentBlocked.current || lookup.current !== operation || operation.controller.signal.aborted) return false;
      return applyReceipt(response, pending);
    } catch (failure) {
      if (!live() || parentBlocked.current || lookup.current !== operation || operation.controller.signal.aborted) return false;
      if (failure?.code === "practice_issue_scope_changed") blockScope();
      else commit((value) => ({ ...value, checking: false,
        error: failure?.status === 404 ? "" : readFailure(failure),
        notice: failure?.status === 404 ? "尚未查到原提交。恢复连接后可以用原提交再试，仍使用原标识和原理由。" : "" }));
      return false;
    } finally {
      if (lookup.current === operation) { lookup.current = null; commit((value) => ({ ...value, checking: false })); }
    }
  }, [api, applyReceipt, binding, blockScope, commit, confirmed, context, directIssueId, live, seriesId, strictEntry, supported, videoId]);

  const checkForeignPending = useCallback(async () => {
    const pending = snapshot.current.foreignPending;
    if (!live() || parentBlocked.current || !strictEntry || !supported || !confirmed || snapshot.current.scopeBlocked || !pending || mutation.current || lookup.current) return false;
    const operation = { binding, controller: new AbortController() };
    lookup.current = operation;
    commit((value) => ({ ...value, checking: true, error: "", notice: "" }));
    try {
      const response = await api.lookupPracticeIssueRequest(seriesId, videoId, context.set_id, pending.request_id,
        { ...practiceIssueQuery(context), operation: pending.operation, ...(pending.issue_id ? { issue_id: pending.issue_id } : {}) },
        { signal: operation.controller.signal });
      if (!live() || parentBlocked.current || lookup.current !== operation || operation.controller.signal.aborted) return false;
      const result = normalizePracticeIssueEnvelope(response, context, pending.payload, pending.operation, pending.issue_id);
      commit((value) => ({ ...value, foreignIssue: result.issue, checking: false,
        notice: "已查到原提交对应的准确记录。请明确打开它继续核对；原提交标识和本地记录没有被清除。" }));
      return true;
    } catch (failure) {
      if (!live() || parentBlocked.current || lookup.current !== operation || operation.controller.signal.aborted) return false;
      if (failure?.code === "practice_issue_scope_changed") blockScope();
      else commit((value) => ({ ...value, checking: false, error: failure?.status === 404 ? "" : readFailure(failure),
        notice: failure?.status === 404 ? "尚未查到这次原提交。原理由和标识仍保留；请恢复连接后再检查，未发起新提交。" : "" }));
      return false;
    } finally {
      if (lookup.current === operation) { lookup.current = null; commit((value) => ({ ...value, checking: false })); }
    }
  }, [api, binding, blockScope, commit, confirmed, context, live, seriesId, strictEntry, supported, videoId]);

  const retryPending = useCallback(async () => {
    if (!live() || parentBlocked.current || !supported || !confirmed || !snapshot.current.editing || !snapshot.current.opened || snapshot.current.scopeBlocked
      || mutation.current || lookup.current) return false;
    const latest = readPracticeIssueLocal(storage, key, context);
    if (strictEntry && snapshot.current.local.pending && !samePending(latest.local?.pending, snapshot.current.local.pending)) {
      adoptLocal(latest.local, latest.error || "原提交的本地标识已由另一窗口改变。请先只读检查当前原提交，不会重放或覆盖其他请求。");
      return false;
    }
    if (!latest.local?.pending || latest.local.pending.phase === "rejected") { adoptLocal(latest.local, latest.error); return false; }
    if (strictEntry && (latest.local.pending.operation === "create" || latest.local.pending.issue_id !== directIssueId)) {
      adoptLocal(latest.local, "这笔原提交属于其他记录，没有向当前记录重放。请明确打开它对应的记录继续。");
      return false;
    }
    adoptLocal(latest.local);
    return sendPending(latest.local.pending);
  }, [adoptLocal, confirmed, context, directIssueId, key, live, sendPending, storage, strictEntry, supported]);

  const continueEditing = useCallback(() => {
    if (!live() || parentBlocked.current || !snapshot.current.editing || mutation.current || lookup.current || snapshot.current.scopeBlocked
      || snapshot.current.local.pending?.phase !== "rejected") return false;
    const original = snapshot.current.local.pending;
    const latest = readPracticeIssueLocal(storage, key, context);
    if (!latest.local) { adoptLocal(null, latest.error); return false; }
    const originalStored = samePending(latest.local.pending, original);
    if (!originalStored && !strictEntry || originalStored && latest.local.pending.phase !== "rejected") return false;
    const local = { ...latest.local, pending: originalStored ? null : latest.local.pending,
      drafts: { ...latest.local.drafts, ...(strictEntry ? { [directIssueId]: snapshot.current.local.drafts[directIssueId] } : {}) } };
    if (!saveLocal(local, latest.local.pending?.request_id ?? null)) return false;
    commit((value) => ({ ...value, local: { ...value.local, pending: null }, selected: value.conflict ?? value.selected, conflict: null,
      error: "", notice: "原提交未受理。理由仍保留，请核对当前记录后再保存；另一笔原提交没有被更改。" }));
    return true;
  }, [adoptLocal, commit, context, directIssueId, key, live, saveLocal, storage, strictEntry]);

  const startNew = useCallback(() => {
    if (!live() || parentBlocked.current || strictEntry || mutation.current || lookup.current || snapshot.current.scopeBlocked || snapshot.current.local.pending
      || snapshot.current.draftRevision !== snapshot.current.savedDraftRevision) return;
    reads.current.detail?.controller.abort();
    reads.current.detail = null;
    commit((value) => ({ ...value, mode: "new", selected: null, selectedId: null, detailLoading: false, conflict: null, error: "" }));
  }, [commit, live, strictEntry]);

  const saveDraft = useCallback(() => {
    if (!live() || !snapshot.current.editing || mutation.current || lookup.current || snapshot.current.local.pending) return false;
    return saveLocal(snapshot.current.local, null);
  }, [live, saveLocal]);

  const draft = (current.scopeBlocked ? null : current.local.drafts[current.mode === "detail" ? current.selected?.id : "new"])
    ?? (current.mode === "detail" ? { action: "comment", reason: "" } : { target: "question", reason: "" });
  const foreignIssueId = current.foreignIssue?.id ?? current.foreignPending?.issue_id;
  const foreignEntry = context && foreignIssueId ? { strict: true, scope: context.scope, seriesId: context.series_id, videoId: context.video_id,
    setId: context.set_id, questionId: context.question_id, attemptId: context.attempt_id, sourceVersion: context.source_version,
    issueId: foreignIssueId, mode: "history", revision: entryRevision } : null;
  return { ...current, draft, pending: current.local.pending, supported, confirmed, strictEntry, mutationsBlocked, targets: context?.targets ?? ["question"],
    foreignEntry,
    draftDirty: current.draftRevision !== current.savedDraftRevision,
    navigationPending: Boolean(current.saving || current.checking || current.local.pending),
    setOpened, refresh, inspect, beginEdit, editDraft, saveDraft, submit, checkPending, checkForeignPending, retryPending, continueEditing, startNew };
}
