
import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { createChatSessionIdentifier, createNextChatSessionMeta, getChatSessionListForScope } from "./workspaceState";

export function createWorkspaceChatActions({
  api,
  state,
  dispatch,
  contentActions,
  chatAbortControllerRef,
  chatDrafts,
  refreshChatDirectory,
}) {
  const {streamAgentChat,loadAgentContextUsage,clearAgentSession}=api;
  async function onSubmitChat(message) {
    const trimmedMessage = message.trim();
    if (!trimmedMessage || state.chatPending || chatAbortControllerRef.current || state.chatRecoveryLoading) {
      return false;
    }

    const activeSeries = state.library?.series?.find((item) => item.id === state.selectedSeriesId);
    const selectedVideo = activeSeries?.videos?.find((item) => item.id === state.selectedVideoId);
    const hasSummary = state.selectedContextType === "series"
      ? activeSeries?.videos?.some((video) => video.processed)
      : selectedVideo?.processed === true;
    if (!hasSummary) {
      dispatch({ type: "chat_request_failed", chatScopeKey: state.chatScopeKey, message: "先生成 AI 概括，再开始对话。" });
      return false;
    }

    if (state.selectedContextType === "series") {
      const series = state.library?.series?.find((item) => item.id === state.selectedSeriesId);
      if (series && (!Array.isArray(series.videos) || series.videos.length === 0)) {
        dispatch({ type: "chat_request_failed", chatScopeKey: state.chatScopeKey, message: "此系列没有视频" });
        return false;
      }
    }

    const sessionId = state.chatScopeKey;
    if (!sessionId) {
      throw new Error("先选一个系列或视频，再开始对话。");
    }
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    const requestId = Date.now();
    const submittedDraft = chatDrafts?.captureSubmission(sessionId, trimmedMessage);
    let answerCompleted = false;
    const abortController = new AbortController();
    chatAbortControllerRef.current = {
      controller: abortController,
      requestId,
      sessionId,
    };

    dispatch({
      type: "chat_request_started",
      chatScopeKey: sessionId,
      chatBaseScopeKey: state.chatBaseScopeKey,
      userMessageId: `user-${requestId}`,
      message: trimmedMessage,
    });

    try {
      await streamAgentChat(sessionId, trimmedMessage, context, async (event) => {
        if (chatAbortControllerRef.current?.requestId !== requestId) return;
        dispatch({
          type: "chat_stream_event_received",
          chatScopeKey: sessionId,
          requestId,
          event,
        });

        if (event?.type === "answer_completed") {
          answerCompleted = true;
          chatDrafts?.completeSubmission(sessionId, submittedDraft);
        }

        await applyAgentStreamSideEffects(event);
      }, { signal: abortController.signal });
      if (chatAbortControllerRef.current?.requestId !== requestId) {
        return answerCompleted;
      }
      if (!answerCompleted) throw new Error("对话连接提前结束，草稿已保留。请先重新读取历史，确认结果后再决定是否发送。");
      refreshChatDirectory?.();
      try {
        const usage = await loadAgentContextUsage(sessionId, context);
        dispatch({ type: "context_usage_loaded", chatScopeKey: sessionId, currentScopeKey: state.chatScopeKey, usage });
      } catch (error) {
        dispatch({ type: "chat_usage_failed", chatScopeKey: sessionId,
          message: error instanceof Error ? error.message : "回答已完成，上下文用量暂未同步。" });
      }
      return true;
    } catch (error) {
      if (isChatRequestAborted(error)) {
        return false;
      }
      const message = error instanceof Error ? error.message : "AI 对话失败";
      if (!error?.streamErrorDispatched) {
        dispatch({
          type: "chat_stream_event_received",
          chatScopeKey: sessionId,
          requestId,
          event: {
            type: "error",
            payload: { message },
          },
        });
      }
      dispatch({
        type: "chat_request_failed",
        chatScopeKey: sessionId,
        message,
      });
      return false;
    } finally {
      if (chatAbortControllerRef.current?.requestId === requestId) {
        chatAbortControllerRef.current = null;
        dispatch({ type: "chat_pending_cleared", chatScopeKey: sessionId });
      }
    }
  }

  function onCancelChat() {
    const activeRequest = chatAbortControllerRef.current;
    if (!activeRequest) {
      return;
    }
    chatAbortControllerRef.current = null;
    activeRequest.controller.abort();
    dispatch({
      type: "chat_stream_event_received",
      chatScopeKey: activeRequest.sessionId,
      requestId: activeRequest.requestId,
      event: {
        type: "cancelled",
        payload: { message: "本次对话已中断" },
      },
    });
  }

  function onStartNewChat() {
    const chatBaseScopeKey = state.chatBaseScopeKey;
    if (!chatBaseScopeKey) {
      throw new Error("先选一个系列或视频，再新建对话。");
    }
    const sessionId = createChatSessionIdentifier(chatBaseScopeKey);
    const sessionMeta = createNextChatSessionMeta(state.chatSessionListsByScope, chatBaseScopeKey, sessionId);
    dispatch({
      type: "chat_session_started",
      chatBaseScopeKey,
      sessionId,
      sessionMeta,
    });
  }

  function onSelectChatSession(sessionId) {
    if (!state.chatBaseScopeKey || !sessionId
        || !getChatSessionListForScope(state.chatSessionListsByScope, state.chatBaseScopeKey).some((entry) => entry.id === sessionId)) {
      return;
    }
    dispatch({
      type: "chat_session_selected",
      chatBaseScopeKey: state.chatBaseScopeKey,
      sessionId,
    });
  }

  async function onClearChat() {
    const sessionId = state.chatScopeKey;
    if (!sessionId) {
      throw new Error("先选一个系列或视频，再清空对话。");
    }
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );
    try {
      await clearAgentSession(sessionId, context);
      chatDrafts?.removeSessionDraft(sessionId);
      dispatch({
        type: "chat_session_removed",
        chatBaseScopeKey: state.chatBaseScopeKey,
        sessionId,
      });
    } catch (error) {
      dispatch({
        type: "chat_request_failed",
        chatScopeKey: sessionId,
        message: error instanceof Error ? error.message : "清空对话失败",
      });
    }
  }

  function onOpenCitationReference(reference) {
    if (!reference) {
      return;
    }

    if (reference.videoId && reference.videoId !== state.selectedVideoId) {
      if (state.selectedContextType !== "series") {
        return;
      }
      dispatch({
        type: "citation_focus_requested",
        focus: {
          ...reference,
          requestId: `${Date.now()}-${reference.videoId}`,
        },
      });
      return;
    }
    if (typeof reference.seconds !== "number" && !reference.chapterId) {
      return;
    }
    const hasValidSeconds = Number.isFinite(reference.seconds) && reference.seconds >= 0;
    if (hasValidSeconds) {
      dispatchPlayerSeek(reference);
    }
    if (reference.chapterId || hasValidSeconds) {
      dispatch({
        type: "citation_focus_requested",
        focus: {
          ...reference,
          requestId: `${Date.now()}-${reference.seconds ?? reference.chapterId}`,
        },
      });
    }
  }

  function onOpenSeekReference(reference) {
    if (!reference || !Number.isFinite(reference.seconds) || reference.seconds < 0) {
      return;
    }
    dispatchPlayerSeek(reference);
  }

  function dispatchPlayerSeek(reference) {
    dispatch({
      type: "player_seek_requested",
      seconds: reference.seconds,
      endSeconds: typeof reference.endSeconds === "number" ? reference.endSeconds : null,
      query: typeof reference.query === "string" ? reference.query : "",
      matchedText: typeof reference.matchedText === "string" ? reference.matchedText : "",
      chapterTitle: typeof reference.chapterTitle === "string" ? reference.chapterTitle : "",
      requestId: `${Date.now()}-${reference.seconds}`,
    });
  }

  async function applyAgentStreamSideEffects(event) {
    if (event?.type !== "tool_completed") {
      return;
    }

    const payload = event.payload?.payload ?? {};

    if (typeof payload.seek_seconds === "number") {
      dispatch({
        type: "player_seek_requested",
        chatScopeKey: state.chatScopeKey,
        contextType: state.selectedContextType,
        seriesId: state.selectedSeriesId,
        videoId: state.selectedVideoId,
        seconds: payload.seek_seconds,
        endSeconds: typeof payload.match_end_seconds === "number" ? payload.match_end_seconds : null,
        query: typeof payload.query === "string" ? payload.query : "",
        matchedText: typeof payload.matched_text === "string" ? payload.matched_text : "",
        chapterTitle: typeof payload.chapter_title === "string" ? payload.chapter_title : "",
        requestId: `${Date.now()}-${payload.seek_seconds}`,
      });
    }

    if (payload.action === "generate_overview") {
      void contentActions.onGenerateVideo();
    }

    if (payload.action === "generate_mindmap") {
      void contentActions.onGenerateMindmap();
    }

  }

  return {
    onSubmitChat,
    onCancelChat,
    onStartNewChat,
    onSelectChatSession,
    onClearChat,
    onOpenSeekReference,
    onOpenCitationReference,
  };
}

function isChatRequestAborted(error) {
  return error instanceof DOMException && error.name === "AbortError";
}
