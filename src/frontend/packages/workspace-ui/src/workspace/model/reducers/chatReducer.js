import {
  appendChatSessionForScope,
  buildChatSessionTitleFromMessage,
  createWelcomeChatMessages,
  getChatMessagesForScope,
  getChatSessionMetaForScope,
  getContextUsageForScope,
  mergeChatSessionDirectory,
  persistChatSessionIdsByScope,
  removeChatSessionForScope,
  removeScopedValue,
  resolveChatSessionsForScope,
  setChatMessagesForScope,
  setChatSessionIdForScope,
  setContextUsageForScope,
  setRecoveredChatScope,
  updateChatSessionMetaForScope,
} from "../workspaceState";
import { applyChatStreamEvent, appendChatThreadMessage } from "../workspaceChatState";

function resolveNextSessionTitle(chatSessionListsByScope, chatBaseScopeKey, sessionId, message) {
  const currentMeta = getChatSessionMetaForScope(chatSessionListsByScope, chatBaseScopeKey, sessionId);
  const currentTitle = currentMeta?.title ?? "";
  if (
    currentTitle &&
    currentTitle !== "当前对话" &&
    !currentTitle.startsWith("新对话")
  ) {
    return currentTitle;
  }
  return buildChatSessionTitleFromMessage(message);
}

export function reduceChatAction(state, action) {
  switch (action.type) {
    case "chat_drawer_toggled":
      return { ...state, chatDrawerOpen: !state.chatDrawerOpen };
    case "chat_drawer_opened":
      return { ...state, chatDrawerOpen: true };
    case "chat_drawer_closed":
      return { ...state, chatDrawerOpen: false };
    case "chat_request_started": {
      const nextState = appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.userMessageId,
        role: "user",
        content: action.message,
        meta: "你 • 刚刚",
      }, true);
      const nextSessionListsByScope = updateChatSessionMetaForScope(
        nextState.chatSessionListsByScope,
        action.chatBaseScopeKey ?? nextState.chatBaseScopeKey,
        action.chatScopeKey,
        {
          title: resolveNextSessionTitle(nextState.chatSessionListsByScope, action.chatBaseScopeKey ?? nextState.chatBaseScopeKey, action.chatScopeKey, action.message),
          updatedAt: Date.now(),
          temporary: false,
        },
      );
      persistChatSessionIdsByScope(nextState.chatSessionIdsByScope, nextSessionListsByScope, state.preferenceStorage);
      return {
        ...nextState,
        chatSessionListsByScope: nextSessionListsByScope,
        chatRecoveryByScope: setRecoveredChatScope(nextState.chatRecoveryByScope, action.chatScopeKey, true),
        chatErrorByScope: { ...nextState.chatErrorByScope, [action.chatScopeKey]: "" },
      };
    }
    case "chat_stream_event_received":
      return applyChatStreamEvent(state, action.chatScopeKey, action.requestId, action.event);
    case "chat_response_received":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.assistantMessageId,
        role: "assistant",
        content: action.message,
        meta: action.meta ?? "助手 • 刚刚",
      }, false);
    case "chat_tool_trace_recorded":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.messageId,
        role: "assistant",
        kind: "tool-trace",
        content: action.summary,
        toolTrace: {
          steps: action.steps,
          durationMs: action.durationMs,
        },
        meta: action.meta ?? "助手 • 工具调用",
      }, true);
    case "chat_directory_loading_started":
      return { ...state, chatDirectoryByScope: { ...state.chatDirectoryByScope,
        [action.scopeKey]: { ...state.chatDirectoryByScope?.[action.scopeKey], loading: true, error: "", requestId: action.requestId } } };
    case "chat_directory_loaded": {
      const directory = state.chatDirectoryByScope?.[action.scopeKey];
      if (action.requestId != null && directory?.requestId !== action.requestId) return state;
      let nextLists = mergeChatSessionDirectory(state.chatSessionListsByScope, action.scopeKey, action.sessions,
        state.chatRemovedSessionIdsByScope?.[action.scopeKey]);
      const sessions = nextLists[action.scopeKey] ?? [];
      const hasInteraction = state.chatPending || (state.chatThreads[state.chatScopeKey] ?? []).some((message) => message.role === "user");
      const canChoose = !action.preserveSelection && !hasInteraction && state.chatBaseScopeKey === action.scopeKey
        && state.chatScopeKey === action.requestedSessionId;
      const preferredId = sessions.some((entry) => entry.id === action.preferredSessionId) ? action.preferredSessionId
        : action.sessions.find((entry) => sessions.some((candidate) => candidate.id === entry.id))?.id;
      const sessionId = canChoose && preferredId ? preferredId : state.chatScopeKey;
      const switched = sessionId !== state.chatScopeKey;
      if (switched && nextLists[action.scopeKey]?.some((entry) => entry.id === state.chatScopeKey && entry.temporary)) {
        nextLists = removeChatSessionForScope(nextLists, action.scopeKey, state.chatScopeKey);
      }
      const nextIds = switched ? setChatSessionIdForScope(state.chatSessionIdsByScope, action.scopeKey, sessionId) : state.chatSessionIdsByScope;
      const stored = persistChatSessionIdsByScope(nextIds, nextLists, state.preferenceStorage);
      return { ...state, chatSessionIdsByScope: nextIds, chatSessionListsByScope: nextLists,
        chatDirectoryByScope: { ...state.chatDirectoryByScope, [action.scopeKey]: {
          ...directory, loaded: true, loading: false, error: stored === false ? "会话已从服务读取，但浏览器索引未能缓存；历史仍保存在服务中。" : "" } },
        ...(switched ? { chatScopeKey: sessionId, chatMessages: getChatMessagesForScope(state.chatThreads, sessionId),
          chatRecoveryLoading: false, chatRecoveryRequestId: null,
          contextUsage: getContextUsageForScope(state.contextUsageByScope, sessionId), contextUsageLoading: false } : {}) };
    }
    case "chat_directory_failed": {
      const directory = state.chatDirectoryByScope?.[action.scopeKey];
      if (action.requestId != null && directory?.requestId !== action.requestId) return state;
      return { ...state, chatDirectoryByScope: { ...state.chatDirectoryByScope,
        [action.scopeKey]: { ...directory, loading: false, error: action.message } } };
    }
    case "chat_request_failed":
      return { ...state, chatPending: state.chatScopeKey === action.chatScopeKey ? false : state.chatPending,
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_usage_failed":
      return { ...state, contextUsageLoading: state.chatScopeKey === action.chatScopeKey ? false : state.contextUsageLoading,
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_pending_cleared":
      return {
        ...state,
        chatPending: action.chatScopeKey == null || action.chatScopeKey === state.chatScopeKey ? false : state.chatPending,
      };
    case "chat_recovery_started":
      if (action.chatScopeKey != null && action.chatScopeKey !== state.chatScopeKey) return state;
      return {
        ...state,
        chatRecoveryLoading: true,
        chatRecoveryRequestId: action.requestId ?? null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [state.chatScopeKey]: "" },
      };
    case "chat_recovery_failed":
      if (action.chatScopeKey !== state.chatScopeKey || action.requestId !== state.chatRecoveryRequestId) return state;
      return { ...state, chatRecoveryLoading: false, chatRecoveryRequestId: null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_recovery_loaded": {
      if (action.requestId != null && (action.chatScopeKey !== state.chatScopeKey || action.requestId !== state.chatRecoveryRequestId)) return state;
      if (!action.replaceExisting && (state.chatThreads[action.chatScopeKey] ?? []).some((message) => message.role === "user")) {
        return { ...state, chatRecoveryLoading: false, chatRecoveryRequestId: null,
          chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.chatScopeKey, true) };
      }
      const nextMessages =
        action.restored && action.messages.length ? action.messages : getChatMessagesForScope(state.chatThreads, action.chatScopeKey);
      return {
        ...state,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [action.chatScopeKey]: "" },
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: "" },
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.chatScopeKey, true),
        chatThreads: action.restored && action.messages.length
          ? setChatMessagesForScope(state.chatThreads, action.chatScopeKey, action.messages)
          : state.chatThreads,
        chatMessages: state.chatScopeKey === action.chatScopeKey ? nextMessages : state.chatMessages,
      };
    }
    case "chat_session_started": {
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const chatSessionListsByScope = appendChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionMeta,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatSessionListsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: createWelcomeChatMessages(),
        chatThreads: setChatMessagesForScope(state.chatThreads, action.sessionId, createWelcomeChatMessages()),
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.sessionId, true),
        chatPending: false,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        contextUsage: null,
        contextUsageLoading: false,
        error: "",
      };
    }
    case "chat_session_selected": {
      if (!getChatSessionMetaForScope(state.chatSessionListsByScope, action.chatBaseScopeKey, action.sessionId)) return state;
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, state.chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: getChatMessagesForScope(state.chatThreads, action.sessionId),
        chatPending: false,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, action.sessionId),
        contextUsageLoading: false,
      };
    }
    case "chat_session_removed": {
      const nextSessionListsByScope = removeChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const nextChatThreads = removeScopedValue(state.chatThreads, action.sessionId);
      const nextChatRecoveryByScope = removeScopedValue(state.chatRecoveryByScope, action.sessionId);
      const nextContextUsageByScope = removeScopedValue(state.contextUsageByScope, action.sessionId);
      const remainingIds = { ...state.chatSessionIdsByScope };
      if (remainingIds[action.chatBaseScopeKey] === action.sessionId) delete remainingIds[action.chatBaseScopeKey];
      const resolvedSessions = resolveChatSessionsForScope(
        remainingIds,
        nextSessionListsByScope,
        action.chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(resolvedSessions.chatSessionIdsByScope, resolvedSessions.chatSessionListsByScope, state.preferenceStorage);
      const currentRemoved = state.chatBaseScopeKey === action.chatBaseScopeKey && state.chatScopeKey === action.sessionId;
      return {
        ...state,
        chatPending: currentRemoved ? false : state.chatPending,
        chatRemovedSessionIdsByScope: { ...state.chatRemovedSessionIdsByScope, [action.chatBaseScopeKey]: [
          ...(state.chatRemovedSessionIdsByScope?.[action.chatBaseScopeKey] ?? []), action.sessionId] },
        chatRecoveryErrorByScope: removeScopedValue(state.chatRecoveryErrorByScope, action.sessionId),
        chatErrorByScope: removeScopedValue(state.chatErrorByScope, action.sessionId),
        chatSessionIdsByScope: resolvedSessions.chatSessionIdsByScope,
        chatSessionListsByScope: resolvedSessions.chatSessionListsByScope,
        chatScopeKey: currentRemoved ? resolvedSessions.activeSessionId : state.chatScopeKey,
        chatMessages: currentRemoved ? getChatMessagesForScope(nextChatThreads, resolvedSessions.activeSessionId) : state.chatMessages,
        chatThreads: nextChatThreads,
        chatRecoveryByScope: nextChatRecoveryByScope,
        contextUsageByScope: nextContextUsageByScope,
        ...(currentRemoved ? { contextUsage: getContextUsageForScope(nextContextUsageByScope, resolvedSessions.activeSessionId),
          contextUsageLoading: false, chatRecoveryLoading: false, chatRecoveryRequestId: null, error: "" } : {}),
      };
    }
    case "context_usage_loading_started":
      return {
        ...state,
        contextUsageLoading: state.chatScopeKey != null,
      };
    case "context_usage_loaded":
      return {
        ...state,
        contextUsageLoading: state.chatScopeKey === action.chatScopeKey ? false : state.contextUsageLoading,
        contextUsage:
          state.chatScopeKey === action.chatScopeKey
            ? action.usage
            : state.contextUsage,
        contextUsageByScope: setContextUsageForScope(state.contextUsageByScope, action.chatScopeKey, action.usage),
      };
    case "knowledge_memory_status_loaded":
      return {
        ...state,
        knowledgeMemorySnapshot: action.snapshot,
      };
    default:
      return null;
  }
}
