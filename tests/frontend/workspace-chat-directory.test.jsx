import { useReducer } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { useChatSessionDirectory } from "@workspace/workspace/model/useChatSessionDirectory";
import { useChatSessionRecovery } from "@workspace/workspace/model/useChatSessionRecovery";
import { useChatDrafts } from "@workspace/workspace/model/useChatDrafts";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { chatDraftStorageKey } from "@workspace/workspace/model/chatDrafts";

const scopeKey = "video|course|lesson";
const remoteSession = { id: `${scopeKey}::from-server`, title: "服务中已有的课程话题", createdAt: 1000, updatedAt: 2000 };
const library = { series: [{ id: "course", title: "课程", videos: [{ id: "lesson", title: "第一课", processed: true }] },
  { id: "another-course", title: "另一门课", videos: [{ id: "another-lesson", title: "另一课", processed: true }] }] };

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function startHarness(api, storage = memoryStorage(), extraState = {}, recover = false) {
  const hook = renderHook(() => {
    const [state, dispatch] = useReducer(workspaceReducer, { ...createInitialWorkspaceState({ storage }), library, loading: false, ...extraState });
    const drafts = useChatDrafts(state.preferenceStorage, state.chatScopeKey);
    const directory = useChatSessionDirectory(api, state, dispatch, drafts.draft);
    const recovery = useChatSessionRecovery(recover ? api : {}, state, dispatch);
    return { state, dispatch, directory, recovery, drafts };
  });
  act(() => hook.result.current.dispatch({ type: "video_selected", seriesId: "course", videoId: "lesson" }));
  return hook;
}

describe("server-backed session discovery", () => {
  it("finds and selects existing histories when a new browser has no saved index", async () => {
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [remoteSession] }),
      importAgentSessionDirectory: vi.fn() };
    const { result } = startHarness(api);
    await waitFor(() => expect(result.current.state.chatScopeKey).toBe(remoteSession.id));
    expect(result.current.state.chatSessionListsByScope[scopeKey]).toEqual([expect.objectContaining(remoteSession)]);
    expect(api.importAgentSessionDirectory).not.toHaveBeenCalled();
  });

  it("gives independent browsers unique temporary defaults without registering untouched topics", async () => {
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn() };
    const first = startHarness(api);
    const second = startHarness(api);
    await waitFor(() => expect(first.result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    await waitFor(() => expect(second.result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    const firstId = first.result.current.state.chatScopeKey;
    const secondId = second.result.current.state.chatScopeKey;
    expect(firstId.startsWith(`${scopeKey}::`)).toBe(true);
    expect(secondId.startsWith(`${scopeKey}::`)).toBe(true);
    expect(firstId).not.toBe(secondId);
    expect(first.result.current.state.chatSessionListsByScope[scopeKey]).toEqual([
      expect.objectContaining({ id: firstId, temporary: true }),
    ]);
    first.rerender();
    second.rerender();
    await act(async () => Promise.resolve());
    expect(api.importAgentSessionDirectory).not.toHaveBeenCalled();
  });

  it("registers a temporary topic once when its first draft is edited", async () => {
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn(async (_context, sessions) => ({ scopeKey,
        sessions: sessions.map(({ temporary, ...entry }) => entry) })) };
    const { result, rerender } = startHarness(api);
    await waitFor(() => expect(result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    const sessionId = result.current.state.chatScopeKey;
    act(() => result.current.drafts.setDraft("正在整理第一条问题"));
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.state.chatSessionListsByScope[scopeKey][0].temporary).not.toBe(true));
    expect(api.importAgentSessionDirectory.mock.calls[0][1][0].id).toBe(sessionId);
    act(() => result.current.drafts.setDraft("正在整理第一条问题的完整细节"));
    rerender();
    expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1);
  });

  it("preserves a live unsaved draft and selection when browser storage cannot accept writes", async () => {
    const pending = deferred();
    const storage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    const api = { loadAgentSessionDirectory: vi.fn(() => pending.promise),
      importAgentSessionDirectory: vi.fn(async (_context, sessions) => ({ scopeKey,
        sessions: [...sessions.map(({ temporary, ...entry }) => entry), remoteSession] })) };
    const { result } = startHarness(api, storage);
    const sessionId = result.current.state.chatScopeKey;
    act(() => result.current.drafts.setDraft("浏览器未存成功但页面里仍有的完整草稿"));
    await act(async () => { pending.resolve({ scopeKey, sessions: [remoteSession] }); await pending.promise; });
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1));
    expect(result.current.state.chatScopeKey).toBe(sessionId);
    expect(result.current.drafts.draft).toBe("浏览器未存成功但页面里仍有的完整草稿");
    expect(result.current.drafts.error).toMatch(/请勿刷新/);
  });

  it("imports an old browser index once using its original identifiers and keeps the selected topic", async () => {
    const legacy = { id: `${scopeKey}::legacy`, title: "原来的话题", createdAt: 100, updatedAt: 300 };
    const storage = memoryStorage({ "video-include.chat-sessions": JSON.stringify({ activeSessionIdsByScope: { [scopeKey]: legacy.id },
      sessionListsByScope: { [scopeKey]: [legacy] } }) });
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [remoteSession] }),
      importAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [remoteSession, legacy] }) };
    const { result, rerender } = startHarness(api, storage);
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.state.chatSessionListsByScope[scopeKey]).toHaveLength(2));
    expect(result.current.state.chatScopeKey).toBe(legacy.id);
    expect(api.importAgentSessionDirectory.mock.calls[0][1]).toEqual([legacy]);
    rerender();
    await act(async () => Promise.resolve());
    expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1);
  });

  it("migrates the older active-id-only storage shape without creating a new identifier", async () => {
    const legacyId = `${scopeKey}::legacy-id`;
    const storage = memoryStorage({ "video-include.chat-sessions": JSON.stringify({ [scopeKey]: legacyId }) });
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [{ ...remoteSession, id: legacyId }] }) };
    const { result } = startHarness(api, storage);
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1));
    expect(api.importAgentSessionDirectory.mock.calls[0][1][0].id).toBe(legacyId);
    expect(result.current.state.chatScopeKey).toBe(legacyId);
  });

  it.each(["draft", "new-topic", "user-message"])("does not steal selection when %s changes while discovery is pending", async (interaction) => {
    const pending = deferred();
    const api = { loadAgentSessionDirectory: vi.fn(() => pending.promise) };
    const storage = memoryStorage();
    const { result } = startHarness(api, storage);
    let expectedSessionId = result.current.state.chatScopeKey;
    if (interaction === "draft") {
      storage.setItem(chatDraftStorageKey(expectedSessionId), JSON.stringify({ version: 1, text: "正在编辑的内容", revision: "draft" }));
    } else if (interaction === "new-topic") {
      expectedSessionId = `${scopeKey}::created-while-loading`;
      act(() => result.current.dispatch({ type: "chat_session_started", chatBaseScopeKey: scopeKey,
        sessionId: expectedSessionId, sessionMeta: { id: expectedSessionId, title: "新对话 2", createdAt: 4000, updatedAt: 4000 } }));
    } else {
      act(() => result.current.dispatch({ type: "chat_request_started", chatScopeKey: expectedSessionId,
        chatBaseScopeKey: scopeKey, userMessageId: "user", message: "已开始的提问" }));
    }
    await act(async () => { pending.resolve({ scopeKey, sessions: [remoteSession] }); await pending.promise; });
    expect(result.current.state.chatScopeKey).toBe(expectedSessionId);
    expect(result.current.state.chatSessionListsByScope[scopeKey].filter((entry) => entry.id === expectedSessionId)).toHaveLength(1);
  });

  it("ignores a late result for a different selected course and aborts its transport", async () => {
    const pending = deferred();
    const otherScope = "video|another-course|another-lesson";
    const api = { loadAgentSessionDirectory: vi.fn((context) => context.series_id === "course" ? pending.promise
      : Promise.resolve({ scopeKey: otherScope, sessions: [] })) };
    const { result } = startHarness(api);
    const signal = api.loadAgentSessionDirectory.mock.calls[0][1].signal;
    act(() => result.current.dispatch({ type: "video_selected", seriesId: "another-course", videoId: "another-lesson" }));
    const otherSessionId = result.current.state.chatScopeKey;
    await act(async () => { pending.resolve({ scopeKey, sessions: [remoteSession] }); await pending.promise; });
    expect(signal.aborted).toBe(true);
    expect(result.current.state.chatScopeKey).toBe(otherSessionId);
    expect(otherSessionId.startsWith(`${otherScope}::`)).toBe(true);
    expect(result.current.state.chatSessionListsByScope[otherScope].some((entry) => entry.id === remoteSession.id)).toBe(false);
  });

  it("a failed directory read is retryable without clearing browser topics or generation state", async () => {
    const api = { loadAgentSessionDirectory: vi.fn().mockRejectedValueOnce(new Error("503 目录暂不可用"))
      .mockResolvedValueOnce({ scopeKey, sessions: [remoteSession] }) };
    const { result } = startHarness(api, memoryStorage(), { generatingMindmapKey: "unrelated-task" });
    await waitFor(() => expect(result.current.directory.error).toContain("503"));
    expect(result.current.state.generatingMindmapKey).toBe("unrelated-task");
    expect(result.current.state.chatSessionListsByScope[scopeKey]).toHaveLength(1);
    act(() => result.current.directory.retry());
    await waitFor(() => expect(result.current.state.chatScopeKey).toBe(remoteSession.id));
    expect(api.loadAgentSessionDirectory).toHaveBeenCalledTimes(2);
  });

  it("does not resurrect a topic that was removed while a directory response was in flight", async () => {
    const pending = deferred();
    const api = { loadAgentSessionDirectory: vi.fn(() => pending.promise) };
    const { result } = startHarness(api);
    act(() => result.current.dispatch({ type: "chat_session_removed", chatBaseScopeKey: scopeKey, sessionId: remoteSession.id }));
    await act(async () => { pending.resolve({ scopeKey, sessions: [remoteSession] }); await pending.promise; });
    expect(result.current.state.chatSessionListsByScope[scopeKey].some((entry) => entry.id === remoteSession.id)).toBe(false);
    expect(result.current.state.chatScopeKey).not.toBe(remoteSession.id);
  });

  it("creates a fresh default identifier after removing the only current topic", async () => {
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn() };
    const { result } = startHarness(api);
    await waitFor(() => expect(result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    const removedId = result.current.state.chatScopeKey;
    act(() => result.current.dispatch({ type: "chat_session_removed", chatBaseScopeKey: scopeKey, sessionId: removedId }));
    const nextId = result.current.state.chatScopeKey;
    expect(nextId).not.toBe(removedId);
    expect(nextId.startsWith(`${scopeKey}::`)).toBe(true);
    expect(result.current.state.chatSessionListsByScope[scopeKey]).toEqual([expect.objectContaining({ id: nextId, temporary: true })]);
    expect(api.importAgentSessionDirectory).not.toHaveBeenCalled();
  });

  it("registers explicit empty topics once and retries a failed registration only on request", async () => {
    const sessionId = `${scopeKey}::explicit-empty`;
    const entry = { id: sessionId, title: "新对话 2", createdAt: 4000, updatedAt: 4000 };
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn().mockRejectedValueOnce(new Error("注册暂不可用"))
        .mockResolvedValueOnce({ scopeKey, sessions: [entry] }) };
    const { result, rerender } = startHarness(api);
    await waitFor(() => expect(result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    act(() => result.current.dispatch({ type: "chat_session_started", chatBaseScopeKey: scopeKey, sessionId, sessionMeta: entry }));
    await waitFor(() => expect(result.current.directory.error).toBe("注册暂不可用"));
    expect(result.current.state.chatScopeKey).toBe(sessionId);
    rerender();
    await act(async () => Promise.resolve());
    expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1);
    act(() => result.current.directory.retry());
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.directory.error).toBe(""));
    expect(result.current.state.chatScopeKey).toBe(sessionId);
    expect(api.importAgentSessionDirectory.mock.calls[0][1]).toEqual([entry]);
    expect(api.importAgentSessionDirectory.mock.calls[1][1]).toEqual([entry]);
  });

  it("releases an aborted registration signature when local metadata changes and ignores its late result", async () => {
    const pending = deferred();
    const sessionId = `${scopeKey}::registering`;
    const entry = { id: sessionId, title: "新对话 2", createdAt: 4000, updatedAt: 4000 };
    const lateSession = { ...remoteSession, id: `${scopeKey}::late-result` };
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [] }),
      importAgentSessionDirectory: vi.fn().mockImplementationOnce(() => pending.promise)
        .mockImplementationOnce(async (_context, sessions) => ({ scopeKey, sessions })) };
    const { result, rerender } = startHarness(api);
    await waitFor(() => expect(result.current.state.chatDirectoryByScope[scopeKey]?.loaded).toBe(true));
    act(() => result.current.dispatch({ type: "chat_session_started", chatBaseScopeKey: scopeKey, sessionId, sessionMeta: entry }));
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(1));
    const signal = api.importAgentSessionDirectory.mock.calls[0][2].signal;
    act(() => result.current.dispatch({ type: "chat_request_started", chatBaseScopeKey: scopeKey,
      chatScopeKey: sessionId, userMessageId: "user", message: "正在发送的真实问题" }));
    await waitFor(() => expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(2));
    expect(signal.aborted).toBe(true);
    await act(async () => { pending.resolve({ scopeKey, sessions: [lateSession] }); await pending.promise; });
    expect(result.current.state.chatScopeKey).toBe(sessionId);
    expect(result.current.state.chatSessionListsByScope[scopeKey].some((session) => session.id === lateSession.id)).toBe(false);
    rerender();
    await act(async () => Promise.resolve());
    expect(api.importAgentSessionDirectory).toHaveBeenCalledTimes(2);
  });

  it("a browser-index write failure does not discard server-discovered sessions", async () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    const api = { loadAgentSessionDirectory: vi.fn().mockResolvedValue({ scopeKey, sessions: [remoteSession] }) };
    const { result } = startHarness(api, storage);
    await waitFor(() => expect(result.current.state.chatScopeKey).toBe(remoteSession.id));
    expect(result.current.directory.error).toMatch(/历史仍保存在服务/);
  });
});

describe("isolated history recovery", () => {
  it("only starts recovery after discovery has selected the real history", async () => {
    const pending = deferred();
    const api = { loadAgentSessionDirectory: vi.fn(() => pending.promise),
      loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: true, messages: [{ id: "history", role: "user", content: "历史问题" }] }) };
    const { result } = startHarness(api, memoryStorage(), {}, true);
    expect(api.loadAgentSessionRecovery).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ scopeKey, sessions: [remoteSession] }); await pending.promise; });
    await waitFor(() => expect(result.current.state.chatMessages[0]?.content).toBe("历史问题"));
    expect(api.loadAgentSessionRecovery).toHaveBeenCalledTimes(1);
    expect(api.loadAgentSessionRecovery.mock.calls[0][0]).toBe(remoteSession.id);
  });

  it("failure ends the loading state and retries only history, never a chat generation POST", async () => {
    const api = { loadAgentSessionRecovery: vi.fn().mockRejectedValueOnce(new Error("历史读取失败"))
      .mockResolvedValueOnce({ restored: true, messages: [{ id: "history", role: "user", content: "恢复成功" }] }), streamAgentChat: vi.fn() };
    const { result } = startHarness(api, memoryStorage(), { generatingMindmapKey: "unrelated-task" }, true);
    await waitFor(() => expect(result.current.recovery.error).toBe("历史读取失败"));
    expect(result.current.state.chatRecoveryLoading).toBe(false);
    expect(result.current.state.generatingMindmapKey).toBe("unrelated-task");
    act(() => result.current.recovery.retry());
    await waitFor(() => expect(result.current.state.chatMessages[0]?.content).toBe("恢复成功"));
    expect(api.streamAgentChat).not.toHaveBeenCalled();
    expect(api.loadAgentSessionRecovery).toHaveBeenCalledTimes(2);
  });

  it("a user-requested reread can reconcile an interrupted topic that already has local messages", async () => {
    const api = { loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: true,
      messages: [{ id: "saved", role: "assistant", content: "服务保存的完整回答" }] }) };
    const { result } = startHarness(api, memoryStorage(), {}, true);
    const sessionId = result.current.state.chatScopeKey;
    act(() => result.current.dispatch({ type: "chat_request_started", chatScopeKey: sessionId,
      userMessageId: "local", message: "本地未确认问题" }));
    act(() => result.current.dispatch({ type: "chat_pending_cleared", chatScopeKey: sessionId }));
    act(() => result.current.recovery.retry());
    await waitFor(() => expect(result.current.state.chatMessages[0]?.content).toBe("服务保存的完整回答"));
    expect(result.current.state.chatRecoveryLoading).toBe(false);
  });

  it("ends old history loading when a new topic starts and ignores the old response and usage snapshot", async () => {
    const pending = deferred();
    const api = { loadAgentSessionRecovery: vi.fn(() => pending.promise) };
    const { result } = startHarness(api, memoryStorage(), {}, true);
    await waitFor(() => expect(result.current.state.chatRecoveryLoading).toBe(true));
    const previousId = result.current.state.chatScopeKey;
    const signal = api.loadAgentSessionRecovery.mock.calls[0][2].signal;
    const sessionId = `${scopeKey}::new-during-history`;
    act(() => result.current.dispatch({ type: "chat_session_started", chatBaseScopeKey: scopeKey,
      sessionId, sessionMeta: { id: sessionId, title: "新对话 2", createdAt: 4000, updatedAt: 4000 } }));
    expect(result.current.state.chatRecoveryLoading).toBe(false);
    expect(signal.aborted).toBe(true);
    act(() => result.current.dispatch({ type: "context_usage_loaded", chatScopeKey: sessionId, usage: { marker: "new" } }));
    act(() => result.current.dispatch({ type: "context_usage_loading_started" }));
    act(() => result.current.dispatch({ type: "context_usage_loaded", chatScopeKey: previousId,
      currentScopeKey: previousId, usage: { marker: "old" } }));
    await act(async () => { pending.resolve({ restored: true, messages: [{ id: "old", role: "user", content: "旧历史不可覆盖新话题" }] });
      await pending.promise; });
    expect(result.current.state.chatScopeKey).toBe(sessionId);
    expect(result.current.state.chatMessages.some((message) => message.content === "旧历史不可覆盖新话题")).toBe(false);
    expect(result.current.state.contextUsage).toEqual({ marker: "new" });
    expect(result.current.state.contextUsageLoading).toBe(true);
    expect(result.current.state.contextUsageByScope[previousId]).toEqual({ marker: "old" });
  });
});

describe("session directory API transport", () => {
  it("uses an encoded GET for discovery and preserves stable identifiers in migration", async () => {
    const raw = { scope_key: "video|课程 /一|视频?二", sessions: [{ session_id: "old-session", title: "旧话题",
      created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-21T00:00:00Z", message_count: 2 }] };
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => raw });
    const api = createWorkspaceApi({ fetch, resourceUrl: (value) => value, dispose: vi.fn() });
    const context = { scope_type: "video", series_id: "课程 /一", video_id: "视频?二" };
    const controller = new AbortController();
    const directory = await api.loadAgentSessionDirectory(context, { signal: controller.signal });
    const url = new URL(fetch.mock.calls[0][0], "http://test.local");
    expect(url.pathname).toBe("/api/agent/sessions");
    expect(url.searchParams.get("series_id")).toBe(context.series_id);
    expect(fetch.mock.calls[0][1].method).not.toBe("POST");
    expect(fetch.mock.calls[0][1].signal).toBe(controller.signal);
    await api.importAgentSessionDirectory(context, directory.sessions, { signal: controller.signal });
    expect(JSON.parse(fetch.mock.calls[1][1].body).sessions[0].session_id).toBe("old-session");
    expect(fetch.mock.calls[1][1].signal).toBe(controller.signal);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("passes cancellation to history recovery and rejects malformed directory results", async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ session_id: "old", restored: false, messages: [] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sessions: [] }) });
    const api = createWorkspaceApi({ fetch, resourceUrl: (value) => value, dispose: vi.fn() });
    const controller = new AbortController();
    await api.loadAgentSessionRecovery("old", { scope_type: "series", series_id: "course" }, { signal: controller.signal });
    expect(fetch.mock.calls[0][1].signal).toBe(controller.signal);
    await expect(api.loadAgentSessionDirectory({ scope_type: "series", series_id: "course" })).rejects.toThrow(/目录响应格式/);
  });
});
