import { useCallback, useEffect, useRef, useState } from "react";
import { hasInvalidPracticeDraft, normalizePracticeAnswer, normalizePracticeDraft, normalizePracticeQuestionTypes, serializePracticeAnswer } from "./practiceQuestionTypes";
import { matchesPracticeOperation, readPracticeOperation, removePracticeOperation, writePracticeOperation } from "./practiceRequests";
import { getPracticeRangeError } from "./practiceTimeRange";
import { getPracticeIssueApiIdentity, normalizePracticeIssueBinding, normalizePracticeIssueId, normalizePracticeIssueScope } from "./practiceIssues";

const ACTIVE_STATUSES = new Set(["queued", "running", "retrying", "cancelling", "grading", "pending"]);
const SUCCESS_STATUSES = new Set(["succeeded", "completed", "ready", "graded"]);
const isTerminalStatus = (status) => SUCCESS_STATUSES.has(status) || status === "failed" || status === "cancelled";
const hasServerJobId = (operation) => typeof operation?.id === "string" && operation.id.length > 0 && !operation.id.startsWith("attempt:");

export function getVideoPracticeStorageKeys(api, owner, seriesId, videoId) {
  const confirmed = normalizePracticeIssueScope(owner);
  const endpoint = getPracticeIssueApiIdentity(api);
  if (!endpoint || !seriesId || !videoId) throw new Error("练习所属账号、接口或课节尚未确认。");
  const scope = JSON.stringify([endpoint, confirmed.workspace_id, confirmed.actor_id, seriesId, videoId]);
  return { scope, selection: `vsummary.practice.selection:${scope}`, pending: `vsummary.practice.pending:${scope}`,
    draft: (setId) => `vsummary.practice.draft:${scope}:${setId}`, view: (setId) => `vsummary.practice.view:${scope}:${setId}`,
    request: (kind) => `vsummary.practice.request:${scope}:${kind}` };
}

export function useVideoPractice({ api, storage, owner, seriesId, videoId, durationSeconds, initialSetId, initialAttemptId,
  initialMode, initialQuestionId, initialScope, initialSourceVersion, initialIssueId, strictEntry = false, linkedRecordId = null, entryRevision }) {
  let confirmedOwner = null;
  let storageKeys = null;
  let exactTarget = null;
  let entryError = "";
  try {
    confirmedOwner = normalizePracticeIssueScope(owner);
    storageKeys = strictEntry ? null : getVideoPracticeStorageKeys(api, confirmedOwner, seriesId, videoId);
    if (strictEntry) {
      normalizePracticeIssueScope(initialScope, confirmedOwner);
      exactTarget = normalizePracticeIssueBinding({ scope: initialScope, series_id: seriesId, video_id: videoId,
        set_id: initialSetId, question_id: initialQuestionId, attempt_id: initialAttemptId, source_version: initialSourceVersion });
      normalizePracticeIssueId(initialIssueId);
      if (initialMode !== "history") throw new Error("原核对记录的历史入口不完整。");
    }
    if (typeof api?.loadPracticeSet !== "function" || typeof api?.[strictEntry ? "loadPracticeSet" : "loadVideoPractice"] !== "function"
      || strictEntry && initialAttemptId !== null && typeof api?.loadPracticeAttempt !== "function") {
      throw new Error("当前接口不支持读取指定练习，未读取其他记录或本地草稿。");
    }
  } catch (failure) {
    entryError = confirmedOwner ? failure.message || "原记录的关联不完整，未读取其他练习。" : "账号与工作区确认前，不读取练习或旧草稿。";
  }
  const identityKey = JSON.stringify([storageKeys?.scope ?? confirmedOwner, seriesId, videoId, strictEntry, linkedRecordId, initialSetId, initialAttemptId, initialMode,
    initialQuestionId, initialScope, initialSourceVersion, initialIssueId, entryRevision]);
  const identity = useRef(null);
  if (!identity.current || identity.current.api !== api || identity.current.storage !== storage || identity.current.key !== identityKey) {
    identity.current = { api, storage, key: identityKey, indexReady: false, scopeBlocked: false };
  }
  const binding = identity.current;
  const [stateBinding, setStateBinding] = useState(binding);
  const [sets, setSets] = useState([]);
  const [supportedQuestionTypes, setSupportedQuestionTypes] = useState(["short_answer"]);
  const [questionTypesSupported, setQuestionTypesSupported] = useState(false);
  const [supportsRequestLookup, setSupportsRequestLookup] = useState(false);
  const [selectedSet, setSelectedSet] = useState(null);
  const [attempt, setAttempt] = useState(null);
  const [answers, setAnswers] = useState({});
  const [loading, setLoading] = useState(Boolean(videoId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const [job, setJob] = useState(null);
  const [jobDetail, setJobDetail] = useState("");
  const [viewMode, setViewMode] = useState("draft");
  const [resultRecovery, setResultRecovery] = useState(null);
  const [recoveringResult, setRecoveringResult] = useState(false);
  const [requestRecovery, setRequestRecovery] = useState(null);
  const [cancellingJob, setCancellingJob] = useState(false);
  const [cancelRetryJobId, setCancelRetryJobId] = useState(null);
  const [operationStorageConfirmed, setOperationStorageConfirmed] = useState(true);
  const [missingLinkedRecordId, setMissingLinkedRecordId] = useState(null);
  const [draftPersistence, setDraftPersistence] = useState({ revision: 0, savedRevision: 0 });
  const resourceSnapshot = useRef(null);
  resourceSnapshot.current = stateBinding === binding ? { binding, selectedSet, attempt } : { binding, selectedSet: null, attempt: null };
  const draftPersistenceRef = useRef({ binding, revision: 0, savedRevision: 0 });
  const answersRef = useRef({});
  const exactRead = useRef(null);
  const alive = useRef(true);
  const selectionVersion = useRef(0);
  const refreshVersion = useRef(0);
  const submitting = useRef(false);
  const recoveryVersion = useRef(0);
  const readingResult = useRef(false);
  const pendingOperation = useRef(null);
  const cancellationRequest = useRef(null);
  const cancellationVersion = useRef(0);
  const cancellationRevision = useRef(0);
  const terminalOperation = useRef(null);
  const scope = storageKeys?.scope ?? "";
  const isCurrent = () => alive.current && identity.current === binding;
  const writable = () => isCurrent() && !strictEntry && Boolean(storageKeys && !entryError);
  const requestable = () => writable() && binding.indexReady && !binding.scopeBlocked;
  const indexOwnerQuery = () => ({ expected_workspace_id: confirmedOwner.workspace_id, expected_actor_id: confirmedOwner.actor_id });
  const selectionKey = storageKeys?.selection ?? "";
  const draftKey = (setId) => storageKeys?.draft(setId) ?? "";
  const viewKey = (setId) => storageKeys?.view(setId) ?? "";
  const pendingKey = storageKeys?.pending ?? "";
  const safeRead = (key, fallback) => {
    if (!writable() || !key) return fallback;
    try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
  };
  const safeWrite = (key, value) => {
    if (!writable() || !key) return false;
    try {
      const serialized = JSON.stringify(value);
      storage.setItem(key, serialized);
      return storage.getItem(key) === serialized;
    } catch { return false; }
  };
  const confirmResponseOwner = (response) => normalizePracticeIssueScope(response?.scope, confirmedOwner);
  const confirmIndexOwner = (response, unlock = true) => {
    try {
      confirmResponseOwner(response);
      if (unlock) {
        binding.indexReady = true;
        binding.scopeBlocked = false;
      }
    } catch (failure) {
      binding.indexReady = false;
      binding.scopeBlocked = true;
      throw failure;
    }
  };
  const rejectIndexOwner = (failure) => {
    if (failure?.code === "practice_scope_changed" || [401, 403].includes(failure?.status)) {
      binding.indexReady = false;
      binding.scopeBlocked = true;
    }
  };
  const adoptAnswers = (value, saved = true) => {
    if (!isCurrent()) return;
    answersRef.current = value;
    const checkpoint = { binding, revision: 0, savedRevision: saved ? 0 : -1 };
    draftPersistenceRef.current = checkpoint;
    setDraftPersistence(checkpoint);
    setAnswers(value);
  };
  const readQuestionTypeSupport = (result) => {
    const supported = normalizePracticeQuestionTypes(result?.supported_question_types);
    setSupportedQuestionTypes(supported.length ? supported : ["short_answer"]);
    setQuestionTypesSupported(supported.length > 0);
    setSupportsRequestLookup(result?.supports_request_lookup === true);
  };
  const adoptOperation = (operation, saved = null) => {
    if (!writable()) return;
    pendingOperation.current = operation;
    if (saved !== null || operation === null) setOperationStorageConfirmed(saved ?? true);
    const paused = ["uncertain", "rejected", "forbidden", "invalid"].includes(operation?.phase);
    setRequestRecovery(paused ? operation : null);
    setResultRecovery(operation?.phase === "result" ? operation : null);
    setJob(operation?.id && !paused && operation?.phase !== "result" ? operation : null);
  };
  const rememberOperation = (operation) => {
    if (!writable()) return null;
    const previous = readPracticeOperation(storage, pendingKey, scope).operation;
    const remembered = matchesPracticeOperation(previous, operation) ? { ...previous, ...operation } : operation;
    const saved = writePracticeOperation(storage, pendingKey, remembered, operation);
    if (saved.conflict) { adoptOperation(saved.operation, !saved.error); return null; }
    if (isCurrent()) {
      setOperationStorageConfirmed(saved.saved);
      pendingOperation.current = remembered;
      if (!saved.saved) setError("请求状态尚未可靠保存。请保持此页并恢复浏览器存储；不会自动再次提交。");
    }
    return remembered;
  };
  const forgetOperation = (operation) => {
    if (!writable()) return false;
    const removed = removePracticeOperation(storage, pendingKey, operation);
    if (removed.conflict) { adoptOperation(removed.operation, !removed.error); return false; }
    if (!removed.removed) {
      setOperationStorageConfirmed(false);
      const paused = operation.id ? { ...operation, phase: "invalid", resumeTarget: "result", message: "结果已读取，但本地请求记录未能清除。请恢复浏览器存储后重新读取；不会重复提交。" }
        : { ...operation, message: "本地请求记录未能清除，请恢复浏览器存储后再确认清除。没有发送新的请求。" };
      adoptOperation(paused);
      return false;
    }
    if (isCurrent() && matchesPracticeOperation(pendingOperation.current, operation)) adoptOperation(null);
    return true;
  };
  const requestId = async (kind, key) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const fingerprint = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
    const storageKey = storageKeys?.request(kind);
    const saved = safeRead(storageKey, null);
    if (!isCurrent()) return null;
    return saved?.fingerprint === fingerprint && typeof saved.id === "string" ? saved.id : crypto.randomUUID();
  };
  const clearRequest = (kind) => {
    if (!writable()) return;
    try { storage.removeItem(storageKeys.request(kind)); } catch { /* Browser storage is optional. */ }
  };
  const pauseOperation = (operation, failure, resumeTarget, fromPost = false) => {
    if (!writable()) return;
    const phase = failure?.status === 401 || failure?.status === 403 ? "forbidden"
      : fromPost && [400, 409, 422].includes(failure?.status) ? "rejected"
        : operation.id ? "invalid" : "uncertain";
    const message = phase === "forbidden" ? "当前账号或权限无法访问原请求。请恢复登录或权限后再检查；已保留原请求，不会自动提交。"
      : phase === "rejected" ? `${failure.message || "服务器拒绝了原请求"} 不会自动更换请求标识；可确认后仅清除本地请求记录。`
        : operation.id ? "原任务或结果暂不可访问，自动同步已暂停。请恢复访问后重新检查；不会再次提交出题或评阅。"
          : "提交响应尚未确认，服务器可能已经接受。原请求与作答已冻结，请检查原请求或使用原请求恢复，不要另起任务。";
    const paused = rememberOperation({ ...operation, phase, resumeTarget, message });
    if (paused) adoptOperation(paused);
  };
  const checkFreshOperation = () => {
    if (!writable()) return false;
    const latest = readPracticeOperation(storage, pendingKey, scope);
    if (latest.error) { setOperationStorageConfirmed(false); setError(latest.error); return false; }
    if (latest.operation) { adoptOperation(latest.operation, true); return false; }
    setOperationStorageConfirmed(true);
    return true;
  };

  const recheckOperationStorage = () => {
    if (!writable() || busy || submitting.current || cancellationRequest.current || readingResult.current) return false;
    const latest = readPracticeOperation(storage, pendingKey, scope);
    if (latest.error) { setOperationStorageConfirmed(false); setError(latest.error); return false; }
    const original = pendingOperation.current;
    if (!original) {
      adoptOperation(latest.operation, true);
      setError("");
      return true;
    }
    if (latest.operation && (!matchesPracticeOperation(latest.operation, original)
      || original.payload && JSON.stringify(latest.operation.payload) !== JSON.stringify(original.payload))) {
      setOperationStorageConfirmed(false);
      setError("另一窗口的恢复记录与当前原请求不一致。原理由和标识仍保留；请检查原提交，不会覆盖其他请求。");
      return false;
    }
    if (latest.operation?.id === original.id && latest.operation) {
      setOperationStorageConfirmed(true);
      setError("");
      return true;
    }
    const saved = writePracticeOperation(storage, pendingKey, original, original);
    setOperationStorageConfirmed(saved.saved);
    setError(saved.saved ? "" : saved.error || "原恢复记录仍未可靠保存，请保持此页并重试。没有向服务器再次提交。");
    return saved.saved;
  };

  useEffect(() => {
    alive.current = true;
    binding.indexReady = false;
    binding.scopeBlocked = false;
    exactRead.current?.abort();
    exactRead.current = null;
    submitting.current = false;
    readingResult.current = false;
    pendingOperation.current = null;
    cancellationRequest.current = null;
    cancellationVersion.current += 1;
    cancellationRevision.current += 1;
    terminalOperation.current = null;
    recoveryVersion.current += 1;
    const cleanup = () => { alive.current = false; exactRead.current?.abort(); selectionVersion.current += 1; refreshVersion.current += 1; recoveryVersion.current += 1; cancellationVersion.current += 1; };
    if (entryError) {
      answersRef.current = {};
      draftPersistenceRef.current = { binding, revision: 0, savedRevision: 0 };
      return cleanup;
    }
    setStateBinding(binding);
    setSets([]);
    setSupportedQuestionTypes(["short_answer"]);
    setQuestionTypesSupported(false);
    setSupportsRequestLookup(false);
    setSelectedSet(null);
    setAttempt(null);
    adoptAnswers({});
    setJob(null);
    setJobDetail("");
    setViewMode(strictEntry ? "history" : "draft");
    setResultRecovery(null);
    setRecoveringResult(false);
    setRequestRecovery(null);
    setBusy(false);
    setCancellingJob(false);
    setCancelRetryJobId(null);
    setOperationStorageConfirmed(true);
    setMissingLinkedRecordId(null);
    setError(entryError);
    setNotice("");
    setDraftNotice("");
    setLoading(Boolean(videoId && !entryError));
    return cleanup;
  }, [binding]);

  const loadExactHistory = useCallback(async () => {
    if (!isCurrent() || !strictEntry || !exactTarget || entryError) return false;
    exactRead.current?.abort();
    const controller = new AbortController();
    exactRead.current = controller;
    const current = () => isCurrent() && exactRead.current === controller && !controller.signal.aborted;
    setLoading(true);
    setError("");
    setNotice("");
    setSelectedSet(null);
    setAttempt(null);
    try {
      const detail = await api.loadPracticeSet(seriesId, videoId, exactTarget.set_id, { signal: controller.signal });
      if (!current()) return false;
      confirmResponseOwner(detail);
      if (detail.id !== exactTarget.set_id || detail.source_version !== exactTarget.source_version || detail.status !== "succeeded"
        || !Array.isArray(detail.questions) || detail.questions.filter((question) => question?.id === exactTarget.question_id).length !== 1) {
        throw new Error("原题集、题目或来源版本无法准确对应，未改为其他练习。");
      }
      let originalAttempt = null;
      if (exactTarget.attempt_id !== null) {
        originalAttempt = await api.loadPracticeAttempt(seriesId, videoId, exactTarget.set_id, exactTarget.attempt_id, { signal: controller.signal });
        if (!current()) return false;
        confirmResponseOwner(originalAttempt);
        if (originalAttempt.id !== exactTarget.attempt_id || originalAttempt.attempt_id !== exactTarget.attempt_id
          || originalAttempt.set_id !== exactTarget.set_id || originalAttempt.source_version !== undefined && originalAttempt.source_version !== exactTarget.source_version
          || !Array.isArray(originalAttempt.answers) || originalAttempt.answers.filter((answer) => answer?.question_id === exactTarget.question_id).length !== 1) {
          throw new Error("原作答与指定题目无法准确对应，未读取最新作答代替。");
        }
      }
      setSelectedSet(detail);
      setAttempt(originalAttempt);
      setViewMode("history");
      return true;
    } catch (failure) {
      if (current()) setError(failure?.status === 404 ? "原题目、题集或作答已删除或不可访问；没有打开其他记录。" : failure.message || "原记录读取失败，请重新读取。");
      return false;
    } finally {
      if (current()) setLoading(false);
    }
  }, [binding]);

  const selectSet = useCallback(async (setId, { restoreAttempt = true, recoverJob = true, attemptId, mode } = {}) => {
    if (!requestable() || draftPersistenceRef.current.binding === binding && draftPersistenceRef.current.revision !== draftPersistenceRef.current.savedRevision) return false;
    const version = ++selectionVersion.current;
    setLoading(true);
    setError("");
    setNotice("");
    setMissingLinkedRecordId(null);
    setAttempt(null);
    setSelectedSet(null);
    setDraftNotice("");
    let requestedAttempt = null;
    try {
      const detail = await api.loadPracticeSet(seriesId, videoId, setId);
      if (!isCurrent() || version !== selectionVersion.current) return;
      confirmResponseOwner(detail);
      if (detail.id !== setId) throw new Error("题集与请求不一致，未读取其他练习。");
      setSelectedSet(detail);
      const savedDraft = safeRead(draftKey(setId), {});
      const pendingDraft = pendingOperation.current?.kind === "grade" && pendingOperation.current?.setId === setId
        ? pendingOperation.current.submittedAnswers : null;
      const draft = normalizePracticeDraft(detail.questions, pendingDraft ?? savedDraft);
      adoptAnswers(draft);
      if (hasInvalidPracticeDraft(detail.questions, savedDraft)) setDraftNotice("部分草稿格式与当前题型不匹配，仅这些题已恢复为空白，其他作答仍保留；请检查后再提交。");
      safeWrite(selectionKey, setId);
      const history = detail.attempts ?? [];
      const savedView = safeRead(viewKey(setId), null);
      const active = recoverJob ? history.find((entry) => ACTIVE_STATUSES.has(entry.status)) : null;
      const latest = active ?? (attemptId ? history.find((entry) => entry.id === attemptId)
        : mode !== "draft" && restoreAttempt && savedView?.mode !== "draft"
          ? history.find((entry) => entry.id === savedView?.attemptId) ?? history[0] : null);
      setViewMode(latest ? "history" : "draft");
      if (latest) {
        requestedAttempt = { id: latest.job_id ?? `attempt:${latest.id}`, kind: "grade", setId, attemptId: latest.id, scope, status: latest.status };
        const result = await api.loadPracticeAttempt(seriesId, videoId, setId, latest.id);
        if (!isCurrent() || version !== selectionVersion.current) return;
        confirmResponseOwner(result);
        if (result.id !== latest.id || result.attempt_id !== latest.id || result.set_id !== setId) throw new Error("作答与原题集不一致，未显示其他记录。");
        setAttempt(result);
        if (recoverJob && ACTIVE_STATUSES.has(result.status) && (result.job_id || latest.job_id)) {
          const operation = { ...requestedAttempt, id: result.job_id || latest.job_id };
          const remembered = rememberOperation(operation);
          if (remembered) setJob(remembered);
        }
      }
      return true;
    } catch (failure) {
      if (isCurrent() && version === selectionVersion.current) {
        setError(failure.message || "读取练习失败");
        if (requestedAttempt && !pendingOperation.current?.requestId) {
          const recovery = { ...requestedAttempt, phase: "result" };
          if (rememberOperation(recovery)) setResultRecovery(recovery);
        }
      }
      return false;
    } finally {
      if (isCurrent() && version === selectionVersion.current) setLoading(false);
    }
  }, [binding]);

  const recoverResult = useCallback(async (operation) => {
    if (!operation || readingResult.current || !requestable()) return false;
    readingResult.current = true;
    const version = ++recoveryVersion.current;
    const recovery = { ...operation, phase: "result" };
    if (!rememberOperation(recovery)) { readingResult.current = false; return false; }
    setRequestRecovery(null);
    setResultRecovery(recovery);
    setRecoveringResult(true);
    setError("");
    setNotice("");
    try {
      if (operation.kind === "grade") {
        const result = await api.loadPracticeAttempt(seriesId, videoId, operation.setId, operation.attemptId);
        if (!isCurrent() || version !== recoveryVersion.current) return false;
        confirmResponseOwner(result);
        const detail = await api.loadPracticeSet(seriesId, videoId, operation.setId);
        if (!isCurrent() || version !== recoveryVersion.current) return false;
        confirmResponseOwner(detail);
        if (detail.id !== operation.setId || result.id !== operation.attemptId || result.attempt_id !== operation.attemptId
          || result.set_id !== operation.setId) throw new Error("原任务的题目与作答不一致，请重新核对原记录。");
        setSelectedSet(detail);
        setAttempt(result);
        setViewMode("history");
        safeWrite(selectionKey, detail.id);
        safeWrite(viewKey(detail.id), { mode: "history", attemptId: result.id });
        if (ACTIVE_STATUSES.has(result.status) && result.job_id) {
          if (SUCCESS_STATUSES.has(operation.status) || ["failed", "cancelled"].includes(operation.status)) {
            throw new Error("任务已结束，反馈状态尚未同步，请稍后重新读取；不会重复评阅");
          }
          const activeOperation = { ...operation, id: result.job_id, phase: "active" };
          const remembered = rememberOperation(activeOperation);
          if (!remembered) return false;
          setJob(remembered);
        } else {
          if (SUCCESS_STATUSES.has(result.status) && operation.submittedAnswers
            && JSON.stringify(safeRead(draftKey(detail.id), {})) === JSON.stringify(operation.submittedAnswers)) {
            adoptAnswers({}, safeWrite(draftKey(detail.id), {}));
          }
          if (!forgetOperation(operation)) return false;
        }
      } else {
        const result = await api.loadVideoPractice(seriesId, videoId, indexOwnerQuery());
        if (!isCurrent() || version !== recoveryVersion.current) return false;
        confirmIndexOwner(result);
        const entries = result.sets ?? [];
        readQuestionTypeSupport(result);
        setSets(entries);
        const isStopped = ["failed", "cancelled"].includes(operation.status);
        const target = entries.find((entry) => entry.id === operation.setId || entry.job_id === operation.id)
          ?? (!isStopped && !operation.setId && entries.every((entry) => !entry.job_id) ? entries[0] : null);
        if (!target) {
          if (isStopped) {
            if (!forgetOperation(operation)) return false;
            setResultRecovery(null);
            if (operation.status === "failed") {
              setError(operation.failureDetail || "这次出题未完成，未保存题目；请调整设置后重新生成。");
            } else {
              setNotice("这次出题已取消，未保存新题目；已有练习和草稿仍保留。");
            }
            return true;
          }
          throw new Error("已完成的练习暂未读取到，请重试读取，不要重新出题");
        }
        if (!await selectSet(target.id, { restoreAttempt: false, recoverJob: false })) return false;
        if (!isCurrent() || version !== recoveryVersion.current) return false;
        if (!forgetOperation(operation)) return false;
      }
      setResultRecovery(null);
      return true;
    } catch (failure) {
      if (isCurrent() && version === recoveryVersion.current) {
        rejectIndexOwner(failure);
        if ([401, 403, 404].includes(failure?.status)) pauseOperation(operation, failure, "result");
        else setError(failure.message || "反馈读取失败，请重新读取已提交记录");
      }
      return false;
    } finally {
      if (isCurrent() && version === recoveryVersion.current) {
        readingResult.current = false;
        setRecoveringResult(false);
      }
    }
  }, [binding, selectSet]);

  const finishKnownOperation = useCallback(async (operation, snapshot) => {
    if (!isCurrent() || !isTerminalStatus(snapshot?.status) || terminalOperation.current === operation.id) return;
    const scopeVersion = cancellationVersion.current;
    terminalOperation.current = operation.id;
    setCancelRetryJobId(null);
    const failureDetail = typeof snapshot?.failure_detail === "string" && snapshot.failure_detail.trim()
      ? snapshot.failure_detail.trim()
      : typeof snapshot?.error === "string" && snapshot.error.trim()
        ? snapshot.error.trim()
        : "";
    await recoverResult({ ...operation, status: snapshot.status, ...(failureDetail ? { failureDetail } : {}) });
    if (isCurrent() && scopeVersion === cancellationVersion.current) {
      setJob((current) => current?.id === operation.id ? null : current);
      setJobDetail("");
    }
  }, [binding, recoverResult]);

  const refresh = useCallback(async ({ selectNewest = false, recoverJob = true, targetSetId, targetAttemptId, targetMode, ownerOnly = false } = {}) => {
    if (strictEntry) return loadExactHistory();
    if (!videoId || !writable() || !ownerOnly && draftPersistenceRef.current.binding === binding
      && draftPersistenceRef.current.revision !== draftPersistenceRef.current.savedRevision) return false;
    const version = ++refreshVersion.current;
    setLoading(true);
    setError("");
    setNotice("");
    const stored = recoverJob ? readPracticeOperation(storage, pendingKey, scope) : { operation: null };
    if (stored.error) { setOperationStorageConfirmed(false); setError(stored.error); }
    const pending = recoverJob ? stored.operation ?? pendingOperation.current : null;
    const retainedSet = resourceSnapshot.current.binding === binding ? resourceSnapshot.current.selectedSet : null;
    const retainedAttempt = resourceSnapshot.current.binding === binding ? resourceSnapshot.current.attempt : null;
    if (pending?.scope === scope) {
      pendingOperation.current = pending;
      setOperationStorageConfirmed(Boolean(!stored.error && stored.operation && matchesPracticeOperation(stored.operation, pending)));
    } else if (!stored.error) setOperationStorageConfirmed(true);
    try {
      const result = await api.loadVideoPractice(seriesId, videoId, indexOwnerQuery());
      if (!isCurrent() || version !== refreshVersion.current) return;
      confirmIndexOwner(result, !ownerOnly);
      if (ownerOnly) {
        const originalSetId = retainedSet?.id ?? pending?.setId;
        if (originalSetId) {
          const summary = result.sets?.find((entry) => entry.id === originalSetId);
          if (!summary || retainedSet && (summary.source_version !== retainedSet.source_version || Boolean(summary.stale) !== Boolean(retainedSet.stale))) {
            throw new Error("账号已核对，但原练习已删除或来源关联已变化。原草稿和提交标识仍保留，只读查看后再决定如何继续；没有切换到其他题集。");
          }
          const detail = await api.loadPracticeSet(seriesId, videoId, originalSetId);
          if (!isCurrent() || version !== refreshVersion.current) return false;
          confirmResponseOwner(detail);
          if (detail.id !== originalSetId || detail.source_version !== summary.source_version
            || !Array.isArray(detail.questions) || retainedSet && (detail.source_version !== retainedSet.source_version
              || Boolean(detail.stale) !== Boolean(retainedSet.stale) || JSON.stringify(detail.questions) !== JSON.stringify(retainedSet.questions))) {
            throw new Error("原题目或来源关联已变化。草稿仍按原记录保留，不会用新题替换；请明确读取原记录后再核对。");
          }
          const originalAttemptId = retainedAttempt?.id ?? (pending?.kind === "grade" ? pending.attemptId : null);
          if (originalAttemptId) {
            const originalAttempt = await api.loadPracticeAttempt(seriesId, videoId, originalSetId, originalAttemptId);
            if (!isCurrent() || version !== refreshVersion.current) return false;
            confirmResponseOwner(originalAttempt);
            if (originalAttempt.id !== originalAttemptId || originalAttempt.attempt_id !== originalAttemptId
              || originalAttempt.set_id !== originalSetId || originalAttempt.source_version !== undefined && originalAttempt.source_version !== detail.source_version) {
              throw new Error("原作答与题目或来源关联已变化。原理由和提交标识仍保留，不会恢复其他作答或再次提交。");
            }
          }
        }
        binding.indexReady = true;
        binding.scopeBlocked = false;
        if (pending?.scope === scope) adoptOperation(pending);
        return true;
      }
      const entries = result.sets ?? [];
      readQuestionTypeSupport(result);
      setSets(entries);
      if (pending?.scope === scope) {
        if (pending.phase === "result") {
          await recoverResult(pending);
          return;
        }
        adoptOperation(pending);
      } else if (recoverJob && result.active_job_id) {
        const operation = { id: result.active_job_id, kind: "generate", scope };
        const remembered = rememberOperation(operation);
        if (remembered) setJob(remembered);
      }
      const savedId = safeRead(selectionKey, null);
      if (!strictEntry && linkedRecordId && !pending) {
        const linked = entries.find((item) => item.id === linkedRecordId);
        if (linked) {
          setMissingLinkedRecordId(null);
          await selectSet(linked.id, { recoverJob, attemptId: targetAttemptId, mode: targetMode, restoreAttempt: true });
        } else {
          setMissingLinkedRecordId(linkedRecordId);
          setSelectedSet(null);
          setAttempt(null);
          adoptAnswers({});
        }
      } else {
        setMissingLinkedRecordId(null);
        const next = entries.find((item) => item.id === pending?.setId)
          ?? entries.find((item) => item.id === targetSetId)
          ?? (selectNewest ? entries[0] : entries.find((item) => item.id === savedId) ?? entries[0]);
        if (next) await selectSet(next.id, { recoverJob: recoverJob && !pending,
          attemptId: pending ? undefined : targetAttemptId, mode: pending ? undefined : targetMode,
          restoreAttempt: !pending?.requestId || Boolean(pending.id) || pending.kind === "generate" });
        else { setSelectedSet(null); setAttempt(null); adoptAnswers({}); }
      }
    } catch (failure) {
      if (isCurrent() && version === refreshVersion.current) {
        if (ownerOnly) { binding.indexReady = false; binding.scopeBlocked = true; }
        rejectIndexOwner(failure);
        setError(failure.message || "读取练习列表失败");
      }
    } finally {
      if (isCurrent() && version === refreshVersion.current) setLoading(false);
    }
  }, [binding, selectSet, recoverResult, loadExactHistory]);

  useEffect(() => { refresh({ targetSetId: initialSetId, targetAttemptId: initialAttemptId, targetMode: initialMode }); }, [refresh, initialSetId, initialAttemptId, initialMode, entryRevision]);

  useEffect(() => {
    if (!job || job.scope !== scope || !requestable()) return undefined;
    let stopped = false;
    let finishing = false;
    let polling = false;
    let pollAgain = false;
    let sequence = -1;
    let timer;
    const updateDetail = (snapshot) => {
      if (stopped || finishing || !requestable() || terminalOperation.current === job.id) return;
      const operation = pendingOperation.current;
      setJobDetail(operation?.cancelRequested ? "停止请求已记录，正在核验服务器任务状态；确认结束前不会重复提交。"
        : snapshot.detail || (job.kind === "generate" ? "正在生成练习题…" : "正在逐题评阅…"));
    };
    const receive = (snapshot) => {
      if (stopped || finishing || !requestable() || terminalOperation.current === job.id) return;
      if (Number.isInteger(snapshot.sequence)) {
        if (snapshot.sequence <= sequence) return;
        sequence = snapshot.sequence;
      }
      if (isTerminalStatus(snapshot.status)) { void poll(); return; }
      updateDetail(snapshot);
    };
    let unsubscribe;
    const poll = async () => {
      if (stopped || finishing || !requestable() || terminalOperation.current === job.id) return;
      if (polling) { pollAgain = true; return; }
      polling = true;
      const cancelRevision = cancellationRevision.current;
      window.clearTimeout(timer);
      try {
        const snapshot = await api.loadJob(job.id);
        if (stopped || !requestable() || terminalOperation.current === job.id) return;
        if (snapshot.job_id && snapshot.job_id !== job.id) throw new Error("任务编号未确认");
        if (isTerminalStatus(snapshot.status)) {
          finishing = true;
          await finishKnownOperation(pendingOperation.current?.id === job.id ? pendingOperation.current : job, snapshot);
        } else {
          if (pendingOperation.current?.cancelRequested && cancelRevision === cancellationRevision.current && !cancellationRequest.current) {
            const canRetry = ACTIVE_STATUSES.has(snapshot.status) && snapshot.status !== "cancelling"
              && snapshot.cancel_requested === false && pendingOperation.current.cancelState !== "accepted";
            setCancelRetryJobId(canRetry ? job.id : null);
          }
          updateDetail(snapshot);
        }
      } catch (failure) {
        if (!stopped && isCurrent() && terminalOperation.current !== job.id && [401, 403, 404].includes(failure?.status)) {
          stopped = true;
          window.clearTimeout(timer);
          unsubscribe?.();
          pauseOperation(job, failure, "job");
          return;
        }
        if (!stopped && isCurrent() && terminalOperation.current !== job.id) setJobDetail("连接暂时中断，正在恢复任务状态；原任务与作答仍保留，不会重复提交");
      } finally {
        polling = false;
        if (!stopped && !finishing && requestable() && terminalOperation.current !== job.id) {
          timer = window.setTimeout(poll, pollAgain ? 0 : 4000);
          pollAgain = false;
        }
      }
    };
    try { unsubscribe = api.subscribeDurableJobProgress?.(job.id, receive); } catch { setJobDetail("正在通过任务状态接口同步，无需重复提交。"); }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); unsubscribe?.(); };
  }, [job?.id, binding, finishKnownOperation, binding.indexReady, binding.scopeBlocked]);

  async function cancelKnownJob(expectedId, retry = false) {
    if (!requestable()) return false;
    const operation = pendingOperation.current;
    if (!hasServerJobId(operation) || operation.id !== expectedId || operation.cancelRequested && (!retry || cancelRetryJobId !== expectedId) || cancellationRequest.current
      || terminalOperation.current === operation.id || typeof api.cancelDurableJob !== "function" || resultRecovery) return false;
    const version = cancellationVersion.current;
    const current = () => requestable() && version === cancellationVersion.current
      && matchesPracticeOperation(pendingOperation.current, operation) && terminalOperation.current !== operation.id;
    cancellationRequest.current = operation.id;
    cancellationRevision.current += 1;
    setCancelRetryJobId(null);
    setCancellingJob(true);
    setError("");
    let recorded = null;
    try {
      const snapshot = await api.loadJob(operation.id);
      if (!current()) return false;
      if (snapshot?.job_id !== operation.id || snapshot.resource?.type !== "video" || snapshot.resource.id !== videoId
        || snapshot.operation !== (operation.kind === "grade" ? "grade_video_practice" : "generate_video_practice")) {
        throw new Error("任务编号或所属视频尚未核验，未发送停止请求。");
      }
      if (isTerminalStatus(snapshot.status)) { await finishKnownOperation(operation, snapshot); return true; }
      if (!ACTIVE_STATUSES.has(snapshot.status)) throw new Error("任务状态尚未确认，未发送停止请求。");
      if (retry && snapshot.cancel_requested !== false && snapshot.cancel_requested !== true && snapshot.status !== "cancelling") {
        throw new Error("服务器尚未明确确认停止请求是否送达，本次未重复发送。请恢复任务查询后再试。");
      }
      const latest = readPracticeOperation(storage, pendingKey, scope);
      if (latest.error) throw new Error("未发送停止请求：无法可靠读取原任务恢复记录。");
      if (latest.operation && (!matchesPracticeOperation(latest.operation, operation)
        || latest.operation.cancelRequested && (!retry || latest.operation.cancelAttempt !== operation.cancelAttempt))) {
        adoptOperation(latest.operation);
        return false;
      }
      const pending = { ...operation, phase: "active", cancelRequested: true, cancelState: "pending",
        cancelAttempt: (operation.cancelAttempt ?? 0) + 1, message: "", resumeTarget: null };
      const saved = writePracticeOperation(storage, pendingKey, pending, operation);
      if (saved.conflict) { adoptOperation(saved.operation, !saved.error); return false; }
      setOperationStorageConfirmed(saved.saved);
      if (!saved.saved) { setError("未发送停止请求：无法可靠保存取消状态。请恢复浏览器存储后重试。"); return false; }
      recorded = pending;
      adoptOperation(pending);
      setJobDetail("停止请求已记录，正在核验服务器任务状态；确认结束前不会重复提交。");
      const result = snapshot.cancel_requested || snapshot.status === "cancelling" ? snapshot : await api.cancelDurableJob(operation.id);
      if (!current()) return true;
      if (result?.job_id !== operation.id) throw new Error("停止响应未返回原任务编号。");
      if (isTerminalStatus(result.status)) await finishKnownOperation(pending, result);
      else if (result.status === "cancelling" || result.cancel_requested) {
        const accepted = rememberOperation({ ...pending, cancelState: "accepted" });
        if (accepted) adoptOperation(accepted);
      } else throw new Error("停止请求尚未确认，正在核验原任务。");
      return true;
    } catch (failure) {
      if (!current()) return false;
      if ([401, 403, 404].includes(failure?.status)) pauseOperation(recorded ?? operation, failure, "job");
      setError(recorded ? "停止请求的结果尚未确认。原任务与作答已保留，将继续只读核验；不会自动重发。若服务器确认尚未收到停止请求，可明确再次请求停止同一任务。"
        : failure.message || "暂时无法核验原任务，未发送停止请求。请恢复连接后重试。");
      return false;
    } finally {
      if (isCurrent() && version === cancellationVersion.current) {
        cancellationRequest.current = null;
        cancellationRevision.current += 1;
        setCancellingJob(false);
      }
    }
  }

  function updateAnswer(questionId, answer) {
    if (!writable() || viewMode !== "draft" || busy || job || resultRecovery || requestRecovery || pendingOperation.current) return;
    const question = selectedSet?.questions?.find((entry) => entry.id === questionId);
    if (!question) return;
    const next = { ...answersRef.current, [questionId]: normalizePracticeAnswer(question, answer) };
    const previous = draftPersistenceRef.current;
    const revision = previous.binding === binding ? previous.revision + 1 : 1;
    const saved = safeWrite(draftKey(selectedSet.id), next);
    const checkpoint = { binding, revision, savedRevision: saved ? revision : previous.savedRevision };
    answersRef.current = next;
    draftPersistenceRef.current = checkpoint;
    setDraftPersistence(checkpoint);
    setAnswers(next);
    setDraftNotice(saved ? "" : "草稿尚未可靠保存到浏览器，当前页面仍可编辑。请勿刷新或关闭，先恢复存储权限或释放空间。");
    safeWrite(viewKey(selectedSet.id), { mode: "draft" });
  }

  function saveDraft() {
    if (!writable() || !selectedSet || busy || pendingOperation.current) return false;
    const saved = safeWrite(draftKey(selectedSet.id), answersRef.current);
    if (saved) {
      const checkpoint = { ...draftPersistenceRef.current, savedRevision: draftPersistenceRef.current.revision };
      draftPersistenceRef.current = checkpoint;
      setDraftPersistence(checkpoint);
      setDraftNotice("");
    }
    return saved;
  }

  const acceptSubmission = (operation, result) => {
    if (!requestable()) return false;
    if (!result?.job_id || operation.kind === "grade" && !result.attempt_id) throw new Error("提交未返回完整任务标识，受理状态尚未确认。");
    const accepted = rememberOperation({ ...operation, id: result.job_id, setId: result.set_id ?? operation.setId,
      attemptId: result.attempt_id ?? operation.attemptId, phase: "active", message: "", resumeTarget: null });
    if (accepted) { adoptOperation(accepted); clearRequest(operation.kind); }
    return Boolean(accepted);
  };

  async function sendOriginal(operation) {
    if (!requestable()) return false;
    const pending = { ...operation, phase: "uncertain", message: "正在确认原请求，请勿重复提交。" };
    const saved = writePracticeOperation(storage, pendingKey, pending, operation);
    if (saved.conflict) { adoptOperation(saved.operation, !saved.error); return false; }
    setOperationStorageConfirmed(saved.saved);
    if (!saved.saved) { if (isCurrent()) setError(saved.error || "尚未发送请求：无法可靠保存恢复记录。"); return false; }
    if (isCurrent()) adoptOperation(pending);
    try {
      const payload = JSON.parse(JSON.stringify(pending.payload));
      const result = pending.kind === "generate" ? pending.variant || payload.origin_set_id
        ? await api.generatePracticeVariants(seriesId, videoId, payload) : await api.generateVideoPractice(seriesId, videoId, payload)
        : await api.submitPracticeAttempt(seriesId, videoId, pending.setId, payload);
      return acceptSubmission(pending, result);
    } catch (failure) {
      pauseOperation(pending, failure, "submission", true);
      return false;
    }
  }

  async function startSubmission(kind, payload, detail = {}) {
    if (!requestable()) return false;
    if (!checkFreshOperation()) return false;
    submitting.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const key = kind === "generate" ? `${scope}:generate:${JSON.stringify(payload)}` : `${scope}:grade:${detail.setId}:${JSON.stringify(payload.answers)}`;
    try {
      const id = await requestId(kind, key);
      if (!id || !isCurrent()) return false;
      const operation = { version: 2, kind, scope, seriesId, videoId, ...detail, requestId: id,
        payload: JSON.parse(JSON.stringify({ ...payload, request_id: id })), phase: "uncertain" };
      return await sendOriginal(operation);
    } catch (failure) {
      if (isCurrent()) setError(failure.message || "尚未发送请求：无法准备可靠的恢复记录。");
      return false;
    } finally { if (isCurrent()) { submitting.current = false; setBusy(false); } }
  }

  async function generate(options) {
    if (!requestable() || submitting.current || loading || busy || job || resultRecovery || pendingOperation.current) return;
    const rangeError = getPracticeRangeError(options, durationSeconds);
    if (rangeError) { setError(rangeError); return false; }
    const questionTypes = options.question_types == null ? null : normalizePracticeQuestionTypes(options.question_types);
    if (questionTypes && !questionTypes.length) { setError("请至少选择一种题型后再生成"); return; }
    if (questionTypes?.some((type) => !supportedQuestionTypes.includes(type))) { setError("当前服务尚未启用所选题型，请升级并重启后端，或明确选择简答题。"); return; }
    const legacyOptions = { ...options };
    delete legacyOptions.question_types;
    const requestOptions = questionTypesSupported && questionTypes ? { ...legacyOptions, question_types: questionTypes } : legacyOptions;
    return startSubmission("generate", requestOptions);
  }

  async function submit() {
    if (!requestable() || !selectedSet || viewMode !== "draft" || submitting.current || busy || loading || job || resultRecovery || pendingOperation.current) return;
    if (selectedSet.stale) { setError("课程内容已更新，旧题已停止评阅。草稿与历史记录仍保留，请生成一组新题。"); return; }
    const responses = selectedSet.questions.map((question) => ({ question_id: question.id, answer: serializePracticeAnswer(question, answers[question.id]) }));
    if (!responses.some((item) => item.answer)) { setError("请至少回答一道题后再提交"); return; }
    return startSubmission("grade", { answers: responses }, { setId: selectedSet.id, submittedAnswers: { ...answers } });
  }

  async function generateVariant(options) {
    if (!requestable() || submitting.current || loading || busy || job || resultRecovery || pendingOperation.current) return false;
    if (typeof api.generatePracticeVariants !== "function") { setError("当前服务尚未启用变式练习。"); return false; }
    if (!Array.isArray(options.focus_points) || options.focus_points.length < 1 || options.focus_points.length > 3) {
      setError("请明确选择 1–3 个可信薄弱点后再生成。"); return false;
    }
    return startSubmission("generate", options, { variant: true });
  }

  async function recoverRequest(replay = false) {
    const operation = requestRecovery;
    if (!operation || submitting.current || busy || loading || !requestable()) return false;
    const latest = readPracticeOperation(storage, pendingKey, scope);
    if (latest.error) { setError(latest.error); return false; }
    if (latest.operation && !matchesPracticeOperation(latest.operation, operation)) { adoptOperation(latest.operation); return false; }
    if (latest.operation?.id && !operation.id) { adoptOperation(latest.operation); return true; }
    if (operation.id) {
      if (operation.resumeTarget === "result") return recoverResult(operation);
      const confirmed = rememberOperation({ ...operation, phase: "active", message: "" });
      if (confirmed) adoptOperation(confirmed);
      return Boolean(confirmed);
    }
    if (operation.phase === "rejected") return false;
    submitting.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (replay) return await sendOriginal(operation);
      if (!supportsRequestLookup || !api.lookupPracticeRequest) return false;
      try {
        const result = await api.lookupPracticeRequest(seriesId, videoId, operation.requestId, operation.kind);
        return acceptSubmission(operation, result);
      } catch (failure) {
        if (failure?.status === 404) {
          const unresolved = rememberOperation({ ...operation, phase: "uncertain", message: "目前没有查到可见的已提交请求；这不代表请求永远不会被接受。记录仍保留，可使用同一请求标识和原内容恢复。" });
          if (unresolved) adoptOperation(unresolved);
        } else pauseOperation(operation, failure, "submission");
        return false;
      }
    } finally { if (isCurrent()) { submitting.current = false; setBusy(false); } }
  }

  function clearRejectedRequest() {
    if (!writable() || !requestRecovery || requestRecovery.phase !== "rejected" || requestRecovery.id || busy || submitting.current) return false;
    if (!forgetOperation(requestRecovery)) return false;
    clearRequest(requestRecovery.kind);
    setError("");
    return true;
  }

  async function showAttempt(attemptId) {
    if (!requestable() || !selectedSet || job || busy || resultRecovery || pendingOperation.current
      || draftPersistenceRef.current.binding === binding && draftPersistenceRef.current.revision !== draftPersistenceRef.current.savedRevision) return;
    const version = ++selectionVersion.current;
    setLoading(true);
    setError("");
    setNotice("");
    setMissingLinkedRecordId(null);
    setAttempt(null);
    setViewMode("history");
    safeWrite(viewKey(selectedSet.id), { mode: "history", attemptId });
    try {
      const result = await api.loadPracticeAttempt(seriesId, videoId, selectedSet.id, attemptId);
      if (isCurrent() && version === selectionVersion.current) {
        confirmResponseOwner(result);
        if (result.id !== attemptId || result.attempt_id !== attemptId || result.set_id !== selectedSet.id) throw new Error("作答与指定原记录不一致。");
        setAttempt(result);
        if (ACTIVE_STATUSES.has(result.status) && result.job_id) {
          const operation = { id: result.job_id, kind: "grade", setId: selectedSet.id, attemptId, scope };
          const remembered = rememberOperation(operation);
          if (remembered) setJob(remembered);
        }
      }
    } catch (failure) {
      if (isCurrent() && version === selectionVersion.current) {
        const history = selectedSet.attempts?.find((entry) => entry.id === attemptId);
        const recovery = { id: history?.job_id ?? `attempt:${attemptId}`, kind: "grade", setId: selectedSet.id, attemptId, scope, phase: "result" };
        if (rememberOperation(recovery)) setResultRecovery(recovery);
        setError(failure.message || "读取反馈失败");
      }
    }
    finally { if (isCurrent() && version === selectionVersion.current) setLoading(false); }
  }

  async function deleteSelectedSet() {
    if (!requestable() || !selectedSet || job || busy || resultRecovery || pendingOperation.current) return;
    setBusy(true);
    try {
      await api.deletePracticeSet(seriesId, videoId, selectedSet.id);
      if (!isCurrent()) return false;
      try { storage.removeItem(draftKey(selectedSet.id)); storage.removeItem(viewKey(selectedSet.id)); } catch { /* Optional browser draft cleanup. */ }
      if (isCurrent()) await refresh({ selectNewest: true });
    } catch (failure) { if (isCurrent()) setError(failure.message || "删除练习失败"); }
    finally { if (isCurrent()) setBusy(false); }
  }

  function continueDraft() {
    if (!requestable() || !selectedSet || loading || busy || job || resultRecovery || pendingOperation.current) return;
    selectionVersion.current += 1;
    setAttempt(null);
    setViewMode("draft");
    setError("");
    setNotice("");
    safeWrite(viewKey(selectedSet.id), { mode: "draft" });
  }

  const boundVisible = stateBinding === binding && !entryError;
  const visible = boundVisible && !binding.scopeBlocked;
  const cancelTarget = visible ? job ?? requestRecovery : null;
  const operation = pendingOperation.current;
  const durableNavigation = operation && hasServerJobId(operation) && operationStorageConfirmed
    && !["uncertain", "rejected", "forbidden", "invalid"].includes(operation.phase) && !operation.cancelRequested;
  return { sets: visible ? sets : [], selectedSet: visible ? selectedSet : null, attempt: visible ? attempt : null,
    answers: visible ? answers : {}, supportedQuestionTypes: visible ? supportedQuestionTypes : ["short_answer"],
    questionTypesSupported: visible && questionTypesSupported, supportsRequestLookup: visible && supportsRequestLookup,
    requestRecovery: visible ? requestRecovery : null, strictEntry, scope: confirmedOwner, scopeConfirmed: !entryError && !binding.scopeBlocked,
    indexReady: boundVisible && (strictEntry || binding.indexReady), scopeBlocked: boundVisible && binding.scopeBlocked,
    retainedContext: boundVisible && binding.scopeBlocked ? { sets, selectedSet, attempt, answers, supportedQuestionTypes,
      questionTypesSupported, supportsRequestLookup, requestRecovery, viewMode, hasDraft: Object.values(answers).some((answer) => typeof answer === "string" && answer.trim()),
      resultRecovery, job, jobDetail } : null,
    draftDirty: boundVisible && !strictEntry && draftPersistence.revision !== draftPersistence.savedRevision,
    navigationPending: boundVisible && !strictEntry && Boolean(busy || cancellingJob || recoveringResult || !operationStorageConfirmed || operation && !durableNavigation), saveDraft,
    operationStorageBlocked: boundVisible && !strictEntry && !operationStorageConfirmed, recheckOperationStorage,
    cancelJob: cancelKnownJob, cancellingJob: visible && cancellingJob, cancelRequested: Boolean(cancelTarget?.cancelRequested),
    retryCancelJobId: cancelTarget?.id === cancelRetryJobId ? cancelRetryJobId : null,
    cancellableJobId: hasServerJobId(cancelTarget) && !cancelTarget.cancelRequested && !resultRecovery && typeof api.cancelDurableJob === "function" ? cancelTarget.id : null,
    checkOriginalRequest: () => recoverRequest(false), replayOriginalRequest: () => recoverRequest(true), clearRejectedRequest,
    viewMode: visible ? viewMode : strictEntry ? "history" : "draft", hasDraft: visible && Object.values(answers).some((answer) => typeof answer === "string" && answer.trim()),
    resultRecovery: visible ? resultRecovery : null, recoveringResult: visible && (recoveringResult || Boolean(resultRecovery && (loading || busy))),
    retryResult: () => loading || busy ? false : recoverResult(resultRecovery), loading: boundVisible ? loading : Boolean(videoId && !entryError),
    busy: boundVisible && busy, error: entryError || (boundVisible ? error : ""), notice: visible ? notice : "", draftNotice: visible ? draftNotice : "",
    missingLinkedRecordId: visible ? missingLinkedRecordId : null,
    job: visible ? job : null, jobDetail: visible ? jobDetail : "",
    refresh, selectSet, updateAnswer, generate, generateVariant, submit, showAttempt, deleteSelectedSet, continueDraft, practiceAgain: continueDraft };
}
