import { useCallback, useEffect, useRef, useState } from "react";
import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { hasRecoveredChatScope } from "./workspaceState";

export function useChatSessionRecovery(api, state, dispatch) {
  const requestRef = useRef(0);
  const forcedSessionRef = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [revision, setRevision] = useState(0);
  const sessionId = state.chatScopeKey;
  const scopeKey = state.chatBaseScopeKey;
  const directory = state.chatDirectoryByScope?.[scopeKey];
  const directoryReady = typeof api.loadAgentSessionDirectory !== "function" || directory?.loaded || Boolean(directory?.error);
  const recovered = hasRecoveredChatScope(state.chatRecoveryByScope, sessionId);
  const hasLocalMessages = (state.chatThreads[sessionId] ?? []).some((message) => message.role === "user");
  const ready = Boolean(state.library && sessionId && scopeKey && directoryReady);

  useEffect(() => {
    const replaceExisting = forcedSessionRef.current === sessionId;
    if (!ready || stateRef.current.chatPending || (!replaceExisting && (recovered || hasLocalMessages))
        || typeof api.loadAgentSessionRecovery !== "function") return;
    const current = stateRef.current;
    const context = buildAgentChatContextPayload(current.library, current.selectedContextType,
      current.selectedSeriesId, current.selectedVideoId);
    const requestId = ++requestRef.current;
    const controller = new AbortController();
    let cancelled = false;
    dispatch({ type: "chat_recovery_started", chatScopeKey: sessionId, requestId });
    api.loadAgentSessionRecovery(sessionId, context, { signal: controller.signal }).then((recovery) => {
      if (!cancelled) {
        forcedSessionRef.current = null;
        dispatch({ type: "chat_recovery_loaded", chatScopeKey: sessionId, requestId, replaceExisting,
          restored: recovery.restored, messages: recovery.messages });
      }
    }).catch((error) => {
      if (!cancelled) {
        forcedSessionRef.current = null;
        dispatch({ type: "chat_recovery_failed", chatScopeKey: sessionId, requestId,
          message: error instanceof Error ? error.message : "历史对话暂未读取，请重试；不会重新发送问题。" });
      }
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [api, dispatch, hasLocalMessages, ready, recovered, revision, scopeKey, sessionId]);

  return { retry: useCallback(() => {
    forcedSessionRef.current = sessionId;
    setRevision((current) => current + 1);
  }, [sessionId]),
    error: state.chatRecoveryErrorByScope?.[sessionId] ?? "" };
}
