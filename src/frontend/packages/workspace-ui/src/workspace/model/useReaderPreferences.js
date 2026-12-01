import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createReaderPreferencesApi, DEFAULT_READER_PREFERENCES, normalizeReaderPreferences,
  normalizeReaderPreferencesEnvelope, readerScopeKey, sameReaderPreferences } from "./readerPreferencesApi";

function emptyState(binding) {
  return { binding, saved: DEFAULT_READER_PREFERENCES, draft: DEFAULT_READER_PREFERENCES, version: 0,
    updatedAt: null, ready: false, loading: false, saving: false, blocked: false,
    error: "", notice: "", conflict: null, pendingMutation: null };
}

export function useReaderPreferences({ api, owner }) {
  const scopeKey = readerScopeKey(owner);
  const binding = useMemo(() => ({ api, scopeKey, scope: scopeKey
    ? { workspace_id: owner.workspace_id, actor_id: owner.actor_id } : null }), [api, scopeKey]);
  const client = useMemo(() => createReaderPreferencesApi(api), [api]);
  const available = typeof api?.fetchJson === "function";
  const [state, setState] = useState(() => emptyState(binding));
  const snapshot = useRef(state);
  const identity = useRef(binding);
  const mounted = useRef(true);
  const readSequence = useRef(0);
  const readController = useRef(null);
  const mutation = useRef(null);
  identity.current = binding;

  const live = useCallback(() => mounted.current && identity.current === binding, [binding]);
  const commit = useCallback((update) => {
    if (!live()) return;
    const previous = snapshot.current.binding === binding ? snapshot.current : emptyState(binding);
    const next = typeof update === "function" ? update(previous) : update;
    snapshot.current = next;
    setState(next);
  }, [binding, live]);

  const clearScope = useCallback(() => {
    readSequence.current += 1;
    readController.current?.abort();
    mutation.current = null;
    commit({ ...emptyState(binding), blocked: true, error: "账号或工作区已变化。已清除旧阅读草稿，请先重新确认当前账号。" });
  }, [binding, commit]);

  const checkScope = useCallback((response) => {
    if (readerScopeKey(response.scope) !== binding.scopeKey) {
      clearScope();
      return false;
    }
    return true;
  }, [binding, clearScope]);

  const refresh = useCallback(async () => {
    if (!live() || !available || !binding.scope || mutation.current) return false;
    const sequence = ++readSequence.current;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    commit((previous) => ({ ...previous, loading: true, error: "", notice: "" }));
    try {
      const response = await client.get({ signal: controller.signal });
      if (!live() || sequence !== readSequence.current || !checkScope(response)) return false;
      commit((previous) => {
        const keepDraft = previous.ready && (!sameReaderPreferences(previous.draft, previous.saved)
          || previous.pendingMutation || previous.conflict);
        const conflict = keepDraft && !previous.pendingMutation && !sameReaderPreferences(previous.draft, response.preferences)
          ? { current: response, message: "已读到另一窗口的保存值。你的阅读草稿仍保留，选择后才会再次保存。" } : null;
        return { ...previous, saved: response.preferences, draft: keepDraft ? previous.draft : response.preferences,
          version: response.version, updatedAt: response.updated_at, ready: true, loading: false, blocked: false, error: "", conflict,
          notice: previous.pendingMutation ? "已读到当前保存值；原保存响应仍未确认。再次确认只重放原请求，不自动覆盖新版本。" : "" };
      });
      return true;
    } catch (failure) {
      if (!live() || sequence !== readSequence.current || failure.name === "AbortError") return false;
      if (failure.code === "reader_preferences_scope_changed") clearScope();
      else commit((previous) => ({ ...previous, loading: false, error: failure.message || "阅读设置暂时无法读取，当前草稿仍保留。" }));
      return false;
    } finally {
      if (live() && sequence === readSequence.current) readController.current = null;
    }
  }, [available, binding, checkScope, clearScope, client, commit, live]);

  useEffect(() => {
    mounted.current = true;
    mutation.current = null;
    commit(emptyState(binding));
    if (available && binding.scope) void refresh();
    return () => {
      mounted.current = false;
      readSequence.current += 1;
      readController.current?.abort();
      mutation.current = null;
    };
  }, [available, binding, commit, refresh]);

  const submit = useCallback(async (request) => {
    if (!live() || !binding.scope || mutation.current) return false;
    const operation = { binding, request };
    mutation.current = operation;
    readSequence.current += 1;
    readController.current?.abort();
    commit((previous) => ({ ...previous, saving: true, pendingMutation: request, error: "", notice: "" }));
    try {
      const response = await client.update(request);
      if (!live() || mutation.current !== operation || !checkScope(response)) return false;
      if (typeof response.replayed !== "boolean" || response.version <= request.expected_version) {
        throw new Error("保存响应缺少可靠的版本确认，请重新读取并确认原保存请求。");
      }
      const changedAfterSave = !sameReaderPreferences(response.preferences, request.preferences);
      commit((previous) => ({ ...previous, saved: response.preferences,
        draft: changedAfterSave ? request.preferences : response.preferences, version: response.version,
        updatedAt: response.updated_at, ready: true, saving: false, blocked: false, pendingMutation: null,
        conflict: changedAfterSave ? { current: response, message: "原保存已确认，但另一窗口随后更新了设置。保留你的草稿，请先比较。" } : null,
        error: "", notice: changedAfterSave ? "" : response.replayed ? "已确认原保存，没有重复覆盖。" : "阅读设置已保存到当前账号的工作区。" }));
      return !changedAfterSave;
    } catch (failure) {
      if (!live() || mutation.current !== operation) return false;
      if (failure.code === "reader_preferences_scope_changed") clearScope();
      else if (["reader_preferences_conflict", "reader_preferences_mutation_reused"].includes(failure.code)) {
        try {
          const current = normalizeReaderPreferencesEnvelope(failure.detail?.current);
          if (!checkScope(current)) return false;
          commit((previous) => ({ ...previous, saved: current.preferences, version: current.version, updatedAt: current.updated_at,
            saving: false, pendingMutation: null, conflict: { current, message: failure.message || "另一窗口已修改阅读设置。" }, error: "", notice: "" }));
        } catch {
          commit((previous) => ({ ...previous, saving: false, pendingMutation: null, ready: false,
            error: "冲突响应无法确认当前保存值。阅读草稿仍保留，请重新读取后再比较。" }));
        }
      } else {
        const uncertain = !Number.isInteger(failure.status) || failure.status >= 500;
        commit((previous) => ({ ...previous, saving: false, pendingMutation: uncertain ? request : null,
          error: failure.message || "保存结果尚未确认。", notice: uncertain
            ? "没有再次提交。可先读取当前值，或明确再次确认同一保存请求。" : "当前草稿仍保留，尚未保存。" }));
      }
      return false;
    } finally {
      if (mutation.current === operation) mutation.current = null;
    }
  }, [binding, checkScope, clearScope, client, commit, live]);

  const save = useCallback((preferences, reapply = false) => {
    const current = snapshot.current;
    if (!live() || current.binding !== binding || !current.ready || current.blocked || current.loading
      || current.saving || current.pendingMutation || current.conflict && !reapply) return Promise.resolve(false);
    const validated = normalizeReaderPreferences(preferences ?? current.draft);
    if (typeof globalThis.crypto?.randomUUID !== "function") {
      commit((previous) => ({ ...previous, error: "当前浏览器不支持安全保存请求标识，请更新浏览器后重试。" }));
      return Promise.resolve(false);
    }
    const request = { mutation_id: globalThis.crypto.randomUUID(), expected_workspace_id: binding.scope.workspace_id,
      expected_actor_id: binding.scope.actor_id, expected_version: current.version, preferences: validated };
    return submit(request);
  }, [binding, commit, live, submit]);

  const change = useCallback((patch) => {
    const current = snapshot.current;
    if (!live() || current.binding !== binding || !current.ready || current.blocked || current.loading
      || current.saving || current.pendingMutation) return;
    try {
      const draft = normalizeReaderPreferences({ ...current.draft, ...patch });
      commit((previous) => ({ ...previous, draft, error: "", notice: "" }));
    } catch (failure) {
      commit((previous) => ({ ...previous, error: failure.message }));
    }
  }, [binding, commit, live]);

  const useCurrent = useCallback(() => {
    if (!live() || mutation.current || snapshot.current.pendingMutation) return;
    commit((previous) => ({ ...previous, draft: previous.saved, conflict: null, error: "", notice: "已使用当前保存值，没有提交修改。" }));
  }, [commit, live]);

  const displayed = state.binding === binding ? state : emptyState(binding);
  return { ...displayed, scope: binding.scope, available, dirty: !sameReaderPreferences(displayed.draft, displayed.saved),
    applied: displayed.ready && !displayed.blocked ? displayed.draft : DEFAULT_READER_PREFERENCES,
    controlsDisabled: !binding.scope || !available || !displayed.ready || displayed.blocked || displayed.loading || displayed.saving || Boolean(displayed.pendingMutation),
    refresh, change, save: () => save(), useCurrent, reapply: () => save(undefined, true),
    reset: () => save(DEFAULT_READER_PREFERENCES), retry: () => {
      const current = snapshot.current;
      return live() && current.binding === binding && current.ready && !current.blocked && !current.loading && current.pendingMutation
        ? submit(current.pendingMutation) : Promise.resolve(false);
    } };
}
