import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encodeReviewRecallDraft, normalizeReviewRecall, readReviewRecallDraft, reviewRecallIdentity } from "./reviewRecall";

function initialState(binding) {
  const saved = readReviewRecallDraft(binding.storage, binding.identity);
  return { binding, answer: saved.answer, storageError: saved.error, status: "idle", comparison: null, error: "" };
}

export function useReviewRecall({ api, storage, item, owner }) {
  const recallIdentity = reviewRecallIdentity(item, owner);
  const fingerprint = recallIdentity?.fingerprint ?? "";
  const binding = useMemo(() => ({ api, storage, identity: recallIdentity }), [api, storage, fingerprint]);
  const [state, setState] = useState(() => initialState(binding));
  const snapshot = useRef(state);
  const identity = useRef(binding);
  const mounted = useRef(false);
  const sequence = useRef(0);
  const pending = useRef(null);
  identity.current = binding;
  const live = useCallback(() => mounted.current && identity.current === binding, [binding]);
  const commit = useCallback((update) => {
    if (!live()) return;
    const current = snapshot.current.binding === binding ? snapshot.current : initialState(binding);
    const next = typeof update === "function" ? update(current) : update;
    snapshot.current = next;
    setState(next);
  }, [binding, live]);
  useEffect(() => {
    mounted.current = true;
    pending.current = null;
    commit(initialState(binding));
    return () => { mounted.current = false; sequence.current += 1; pending.current = null; };
  }, [binding, commit]);

  const updateAnswer = useCallback((answer) => {
    if (!live() || !binding.identity || typeof answer !== "string" || answer.length > 10000) return;
    let storageError = "";
    try {
      if (typeof storage?.setItem !== "function") throw new Error();
      storage.setItem(binding.identity.storageKey, encodeReviewRecallDraft(binding.identity, answer));
    } catch { storageError = "浏览器暂时无法保存回忆草稿，当前输入仍在页面中。离开前请复制保留；原练习草稿没有被改动。"; }
    commit((current) => ({ ...current, answer, storageError }));
  }, [binding, storage, live, commit]);

  const reveal = useCallback(async () => {
    if (!live() || !binding.identity || snapshot.current.binding !== binding || !snapshot.current.answer.trim() || pending.current
      || typeof api?.loadPracticeSet !== "function" || typeof api?.loadPracticeAttempt !== "function") return false;
    if (snapshot.current.comparison) return true;
    const operation = { binding, version: ++sequence.current };
    pending.current = operation;
    commit((current) => ({ ...current, status: "loading", error: "" }));
    try {
      // The saved explanation is fetched only after an explicit recall-and-reveal action.
      const [practiceSet, attempt] = await Promise.all([
        api.loadPracticeSet(item.series_id, item.video_id, item.set_id),
        api.loadPracticeAttempt(item.series_id, item.video_id, item.set_id, item.origin_attempt_id),
      ]);
      if (!live() || sequence.current !== operation.version || pending.current !== operation) return false;
      const comparison = normalizeReviewRecall(practiceSet, attempt, item, binding.identity.owner);
      commit((current) => ({ ...current, status: "ready", comparison, error: "" }));
      return true;
    } catch (failure) {
      if (live() && sequence.current === operation.version && pending.current === operation) {
        const error = failure?.status === 401 || failure?.status === 403 ? "当前账号或权限暂时不能读取保存的解释。恢复后可以重新读取；不会重新出题或评阅。"
          : failure?.status === 404 ? "安排时的练习或作答已删除，或当前不可访问。你的回忆草稿仍保留，不会创建替代记录。"
            : failure?.message || "保存的解释暂时读取失败。可以重新读取，回忆草稿不会被覆盖，也不会调用 AI。";
        commit((current) => ({ ...current, status: "error", error }));
      }
      return false;
    } finally { if (pending.current === operation) pending.current = null; }
  }, [api, binding, commit, item?.series_id, item?.video_id, item?.set_id, item?.origin_attempt_id, live]);
  const displayed = state.binding === binding ? state : initialState(binding);
  return { ...displayed, available: Boolean(binding.identity), updateAnswer, reveal };
}
