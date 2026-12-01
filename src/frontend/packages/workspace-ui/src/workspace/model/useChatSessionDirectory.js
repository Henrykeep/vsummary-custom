import { useCallback, useEffect, useRef, useState } from "react";
import { readChatDraftRecord } from "./chatDrafts";
import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { getChatSessionListForScope } from "./workspaceState";

export function useChatSessionDirectory(api, state, dispatch, activeDraft = "") {
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeDraftRef = useRef({ sessionId: state.chatScopeKey, text: activeDraft });
  activeDraftRef.current = { sessionId: state.chatScopeKey, text: activeDraft };
  const initialIndexRef = useRef({ ids: { ...state.chatSessionIdsByScope }, lists: { ...state.chatSessionListsByScope } });
  const knownIdsRef = useRef(new Map());
  const importAttemptsRef = useRef(new Map());
  const requestRef = useRef(0);
  const discoveredScopesRef = useRef(new Set());
  const [revision, setRevision] = useState(0);
  const scopeKey = state.chatBaseScopeKey;
  const ready = Boolean(state.library && scopeKey && ["series", "video"].includes(state.selectedContextType));
  const directory = state.chatDirectoryByScope?.[scopeKey];
  const retry = useCallback(() => {
    importAttemptsRef.current.delete(scopeKey);
    setRevision((current) => current + 1);
  }, [scopeKey]);

  useEffect(() => {
    if (!ready || typeof api.loadAgentSessionDirectory !== "function") return;
    const current = stateRef.current;
    const context = buildAgentChatContextPayload(current.library, current.selectedContextType,
      current.selectedSeriesId, current.selectedVideoId);
    const requestedSessionId = current.chatScopeKey;
    const requestId = ++requestRef.current;
    const controller = new AbortController();
    let cancelled = false;
    dispatch({ type: "chat_directory_loading_started", scopeKey, requestId });
    api.loadAgentSessionDirectory(context, { signal: controller.signal }).then((result) => {
      if (cancelled) return;
      if (result.scopeKey !== scopeKey) throw new Error("会话目录与当前课程不匹配。");
      knownIdsRef.current.set(scopeKey, new Set(result.sessions.map((session) => session.id)));
      let preserveSelection = activeDraftRef.current.sessionId === requestedSessionId && Boolean(activeDraftRef.current.text);
      try {
        preserveSelection ||= Boolean(readChatDraftRecord(current.preferenceStorage, requestedSessionId)?.text);
      } catch {
        preserveSelection = true;
      }
      const savedSessionId = initialIndexRef.current.ids[scopeKey];
      const savedMeta = getChatSessionListForScope(initialIndexRef.current.lists, scopeKey)
        .find((entry) => entry.id === savedSessionId);
      const preferredSessionId = discoveredScopesRef.current.has(scopeKey) ? requestedSessionId
        : savedMeta?.temporary ? undefined : savedSessionId;
      discoveredScopesRef.current.add(scopeKey);
      dispatch({ type: "chat_directory_loaded", scopeKey, requestId, sessions: result.sessions,
        requestedSessionId, preferredSessionId, preserveSelection });
    }).catch((error) => {
      if (!cancelled) dispatch({ type: "chat_directory_failed", scopeKey, requestId,
        message: error instanceof Error ? error.message : "会话目录同步失败，已有对话仍保留。" });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [api, dispatch, ready, revision, scopeKey]);

  useEffect(() => {
    if (!ready || !directory?.loaded || directory.loading || typeof api.importAgentSessionDirectory !== "function") return;
    const current = stateRef.current;
    const knownIds = knownIdsRef.current.get(scopeKey) ?? new Set();
    const initialEntries = new Set(getChatSessionListForScope(initialIndexRef.current.lists, scopeKey).map((entry) => entry.id));
    const removed = new Set(current.chatRemovedSessionIdsByScope?.[scopeKey] ?? []);
    const missing = getChatSessionListForScope(current.chatSessionListsByScope, scopeKey).filter((entry) => {
      if (knownIds.has(entry.id) || removed.has(entry.id)) return false;
      if (entry.id !== scopeKey && !entry.id.startsWith(`${scopeKey}::`)) return false;
      if (entry.temporary) {
        if (activeDraftRef.current.sessionId === entry.id && activeDraftRef.current.text) return true;
        try {
          return Boolean(readChatDraftRecord(current.preferenceStorage, entry.id)?.text)
            || (current.chatThreads[entry.id] ?? []).some((message) => message.role === "user");
        } catch {
          return false;
        }
      }
      if (entry.id !== scopeKey || initialEntries.has(entry.id) || initialIndexRef.current.ids[scopeKey] === entry.id) return true;
      try {
        return Boolean(readChatDraftRecord(current.preferenceStorage, entry.id)?.text)
          || (current.chatThreads[entry.id] ?? []).some((message) => message.role === "user");
      } catch {
        return false;
      }
    });
    if (!missing.length) return;
    const signature = missing.map((entry) => entry.id).sort().join("\u0000");
    if (importAttemptsRef.current.get(scopeKey) === signature) return;
    importAttemptsRef.current.set(scopeKey, signature);
    const context = buildAgentChatContextPayload(current.library, current.selectedContextType,
      current.selectedSeriesId, current.selectedVideoId);
    const controller = new AbortController();
    let cancelled = false;
    let settled = false;
    (async () => {
      let result;
      for (let offset = 0; offset < missing.length; offset += 100) {
        if (cancelled) return;
        result = await api.importAgentSessionDirectory(context, missing.slice(offset, offset + 100), { signal: controller.signal });
        if (result.scopeKey !== scopeKey) throw new Error("会话目录与当前课程不匹配。");
      }
      if (cancelled || !result) return;
      settled = true;
      knownIdsRef.current.set(scopeKey, new Set(result.sessions.map((session) => session.id)));
      dispatch({ type: "chat_directory_loaded", scopeKey, sessions: result.sessions, preserveSelection: true });
    })().catch((error) => {
      if (!cancelled) {
        settled = true;
        dispatch({ type: "chat_directory_failed", scopeKey,
          message: error instanceof Error ? error.message : "旧话题暂未同步到服务，浏览器索引仍保留。" });
      }
    });
    return () => {
      cancelled = true;
      controller.abort();
      if (!settled && importAttemptsRef.current.get(scopeKey) === signature) importAttemptsRef.current.delete(scopeKey);
    };
  }, [Boolean(activeDraft), api, directory?.loaded, directory?.loading, dispatch, ready, scopeKey, state.chatScopeKey,
    state.chatSessionListsByScope, state.chatRemovedSessionIdsByScope]);

  return { error: directory?.error ?? "", loading: directory?.loading ?? false, retry };
}
