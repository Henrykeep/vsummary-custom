import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useChatDrafts } from "@workspace/workspace/model/useChatDrafts";
import { chatDraftStorageKey, readChatDraftRecord } from "@workspace/workspace/model/chatDrafts";
import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { WorkspaceChatPanel } from "@workspace/workspace/ui/WorkspaceChatPanel";

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), values };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function chatState(sessionId = "video|course|lesson::one") {
  return { chatScopeKey: sessionId, chatBaseScopeKey: "video|course|lesson", chatPending: false,
    selectedContextType: "video", selectedSeriesId: "course", selectedVideoId: "lesson",
    chatSessionListsByScope: { "video|course|lesson": [{ id: sessionId, title: "当前对话" }] },
    library: { series: [{ id: "course", title: "课程", videos: [{ id: "lesson", title: "第一课", processed: true }] }] } };
}

describe("session-bound chat drafts", () => {
  it("separates course and topic drafts and restores the exact text after remount", () => {
    const storage = memoryStorage();
    const first = renderHook(({ id }) => useChatDrafts(storage, id), { initialProps: { id: "video|course|lesson::one" } });
    const original = "第一段\n\n第二段中文 😀\nhttps://example.com/long";
    act(() => first.result.current.setDraft(original));
    first.rerender({ id: "series|another-course::two" });
    expect(first.result.current.draft).toBe("");
    act(() => first.result.current.setDraft("另一门课的问题"));
    first.rerender({ id: "video|course|lesson::one" });
    expect(first.result.current.draft).toBe(original);
    first.unmount();
    const refreshed = renderHook(() => useChatDrafts(storage, "video|course|lesson::one"));
    expect(refreshed.result.current.draft).toBe(original);
    expect(readChatDraftRecord(storage, "series|another-course::two").text).toBe("另一门课的问题");
  });

  it("an old input handler always writes its original session rather than the newly selected topic", () => {
    const storage = memoryStorage();
    const { result, rerender } = renderHook(({ id }) => useChatDrafts(storage, id), { initialProps: { id: "one" } });
    const oldHandler = result.current.setDraft;
    rerender({ id: "two" });
    act(() => result.current.setDraft("新话题"));
    act(() => oldHandler("旧话题迟到输入"));
    expect(result.current.draft).toBe("新话题");
    expect(readChatDraftRecord(storage, "one").text).toBe("旧话题迟到输入");
  });

  it("isolates the same session across storage hosts and rejects callbacks from an old host", () => {
    const originalStorage = memoryStorage();
    const nextStorage = memoryStorage();
    const { result, rerender } = renderHook(({ storage }) => useChatDrafts(storage, "one"),
      { initialProps: { storage: originalStorage } });
    act(() => result.current.setDraft("旧工作区草稿"));
    const oldDrafts = result.current;
    const submitted = oldDrafts.captureSubmission("one", "旧工作区草稿");
    rerender({ storage: nextStorage });
    expect(result.current.draft).toBe("");
    act(() => result.current.setDraft("新工作区独立草稿"));
    act(() => oldDrafts.setDraft("旧工作区迟到输入"));
    act(() => oldDrafts.completeSubmission("one", submitted));
    act(() => oldDrafts.removeSessionDraft("one"));
    expect(result.current.draft).toBe("新工作区独立草稿");
    expect(readChatDraftRecord(originalStorage, "one").text).toBe("旧工作区草稿");
    expect(readChatDraftRecord(nextStorage, "one").text).toBe("新工作区独立草稿");
  });

  it("only clears the acknowledged original draft while another session is being edited", () => {
    const storage = memoryStorage();
    const { result, rerender } = renderHook(({ id }) => useChatDrafts(storage, id), { initialProps: { id: "one" } });
    act(() => result.current.setDraft("  原来的问题\n"));
    const submitted = result.current.captureSubmission("one", "原来的问题");
    rerender({ id: "two" });
    act(() => result.current.setDraft("不能清掉的新话题"));
    act(() => result.current.completeSubmission("one", submitted));
    expect(result.current.draft).toBe("不能清掉的新话题");
    expect(readChatDraftRecord(storage, "one").text).toBe("");
  });

  it("retains a newer revision even when it has exactly the submitted text", () => {
    const storage = memoryStorage();
    const { result } = renderHook(() => useChatDrafts(storage, "one"));
    act(() => result.current.setDraft("问题"));
    const submitted = result.current.captureSubmission("one", "问题");
    act(() => result.current.setDraft("修改中"));
    act(() => result.current.setDraft("问题"));
    act(() => result.current.completeSubmission("one", submitted));
    expect(result.current.draft).toBe("问题");
  });

  it("does not erase a newer copy written by another browser tab", () => {
    const storage = memoryStorage();
    const { result } = renderHook(() => useChatDrafts(storage, "one"));
    act(() => result.current.setDraft("原问题"));
    const submitted = result.current.captureSubmission("one", "原问题");
    storage.setItem(chatDraftStorageKey("one"), JSON.stringify({ version: 1, text: "另一个标签页的草稿", revision: "other-tab" }));
    act(() => result.current.completeSubmission("one", submitted));
    expect(result.current.draft).toBe("另一个标签页的草稿");
    expect(readChatDraftRecord(storage, "one").revision).toBe("other-tab");
  });

  it("keeps the live draft and reports storage quota failures instead of throwing", () => {
    const storage = { getItem: () => null, setItem: () => { throw new DOMException("quota", "QuotaExceededError"); } };
    const { result } = renderHook(() => useChatDrafts(storage, "one"));
    act(() => result.current.setDraft("仍可复制的完整草稿"));
    expect(result.current.draft).toBe("仍可复制的完整草稿");
    expect(result.current.error).toMatch(/请勿刷新/);
  });

  it("does not silently overwrite a malformed saved draft just by opening a topic", () => {
    const storage = memoryStorage();
    storage.setItem(chatDraftStorageKey("one"), "{invalid-json");
    const { result } = renderHook(() => useChatDrafts(storage, "one"));
    expect(result.current.error).toMatch(/未能保存/);
    expect(storage.getItem(chatDraftStorageKey("one"))).toBe("{invalid-json");
  });

  it("clears only the requested topic after an explicit successful history removal", () => {
    const storage = memoryStorage();
    const { result, rerender } = renderHook(({ id }) => useChatDrafts(storage, id), { initialProps: { id: "one" } });
    act(() => result.current.setDraft("旧草稿"));
    rerender({ id: "two" });
    act(() => result.current.setDraft("新草稿"));
    act(() => result.current.removeSessionDraft("one"));
    expect(result.current.draft).toBe("新草稿");
    expect(readChatDraftRecord(storage, "one").text).toBe("");
  });
});

describe("chat submission draft acknowledgement", () => {
  it("does not clear a controlled draft in the composer before the request is acknowledged", () => {
    const onDraftChange = vi.fn();
    const pending = deferred();
    const onSubmitChat = vi.fn(() => pending.promise);
    render(<WorkspaceChatPanel activeSessionId="one" draft="原问题" onDraftChange={onDraftChange} onSubmitChat={onSubmitChat} />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmitChat).toHaveBeenCalledExactlyOnceWith("原问题");
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("原问题");
    pending.resolve(false);
  });

  it.each(["success", "failure", "abort", "early-eof"])("handles %s without clearing another topic or retrying the POST", async (mode) => {
    const storage = memoryStorage();
    const hook = renderHook(({ id }) => useChatDrafts(storage, id), { initialProps: { id: "video|course|lesson::one" } });
    act(() => hook.result.current.setDraft("原问题"));
    const stream = deferred();
    let emit;
    const api = { streamAgentChat: vi.fn((_id, _message, _context, listener) => { emit = listener; return stream.promise; }),
      loadAgentContextUsage: vi.fn().mockResolvedValue({}), clearAgentSession: vi.fn() };
    const dispatch = vi.fn();
    const active = { current: null };
    const actions = createWorkspaceChatActions({ api, state: chatState(), dispatch, contentActions: {},
      chatAbortControllerRef: active, chatDrafts: hook.result.current });
    const result = actions.onSubmitChat("原问题");
    hook.rerender({ id: "video|course|lesson::two" });
    act(() => hook.result.current.setDraft("第二话题完整草稿"));
    if (mode === "success") {
      await act(async () => { await emit({ type: "answer_completed", payload: { content: "完整回答" } }); stream.resolve(); await result; });
    } else if (mode === "failure") {
      stream.reject(new Error("503 服务暂不可用"));
      expect(await result).toBe(false);
    } else if (mode === "abort") {
      actions.onCancelChat();
      await emit({ type: "answer_completed", payload: { content: "迟到回答" } });
      stream.reject(new DOMException("aborted", "AbortError"));
      expect(await result).toBe(false);
    } else {
      stream.resolve();
      expect(await result).toBe(false);
    }
    expect(api.streamAgentChat).toHaveBeenCalledTimes(1);
    expect(hook.result.current.draft).toBe("第二话题完整草稿");
    expect(readChatDraftRecord(storage, "video|course|lesson::one").text).toBe(mode === "success" ? "" : "原问题");
    expect(dispatch.mock.calls.some(([action]) => action.type === "load_failed")).toBe(false);
  });

  it("keeps the acknowledged reply successful if only the subsequent usage query fails", async () => {
    const completeSubmission = vi.fn();
    const api = { streamAgentChat: vi.fn(async (_id, _message, _context, listener) => listener({ type: "answer_completed" })),
      loadAgentContextUsage: vi.fn().mockRejectedValue(new Error("用量读取失败")) };
    const dispatch = vi.fn();
    const actions = createWorkspaceChatActions({ api, state: chatState(), dispatch, contentActions: {},
      chatAbortControllerRef: { current: null }, chatDrafts: { captureSubmission: () => ({ revision: "one" }), completeSubmission } });
    expect(await actions.onSubmitChat("原问题")).toBe(true);
    expect(completeSubmission).toHaveBeenCalledExactlyOnceWith("video|course|lesson::one", { revision: "one" });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "chat_usage_failed" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "chat_request_failed" }));
  });

  it("does not submit during history recovery or while an earlier topic still has an active request", async () => {
    const api = { streamAgentChat: vi.fn() };
    for (const [state, current] of [[{ ...chatState(), chatRecoveryLoading: true }, null], [chatState(), { requestId: "other" }]]) {
      const actions = createWorkspaceChatActions({ api, state, dispatch: vi.fn(), contentActions: {}, chatAbortControllerRef: { current } });
      expect(await actions.onSubmitChat("问题")).toBe(false);
    }
    expect(api.streamAgentChat).not.toHaveBeenCalled();
  });

  it.each(["video", "series", "topic"])("keeps a late tool seek in its original scope after changing %s", async (changedScope) => {
    const original = chatState();
    const stream = deferred();
    let emit;
    const api = { streamAgentChat: vi.fn((_id, _message, _context, listener) => { emit = listener; return stream.promise; }),
      loadAgentContextUsage: vi.fn().mockResolvedValue({}) };
    const dispatch = vi.fn();
    const actions = createWorkspaceChatActions({ api, state: original, dispatch, contentActions: {},
      chatAbortControllerRef: { current: null } });
    const pending = actions.onSubmitChat("定位原课程中的片段。");
    const changed = { ...original, playerSeekRequest: { seconds: 10, requestId: "keep-current-position" },
      ...(changedScope === "video" ? { selectedVideoId: "other-lesson", chatScopeKey: "video|course|other-lesson::one" }
        : changedScope === "series" ? { selectedContextType: "series", selectedVideoId: null, chatScopeKey: "series|course::one" }
        : { chatScopeKey: "video|course|lesson::two" }) };
    await emit({ type: "tool_completed", payload: { payload: { seek_seconds: 77, match_end_seconds: 90, query: "原课程" } } });
    const seek = dispatch.mock.calls.map(([action]) => action).find((action) => action.type === "player_seek_requested");
    expect(seek).toMatchObject({ chatScopeKey: original.chatScopeKey, contextType: "video", seriesId: "course", videoId: "lesson" });
    expect(workspaceReducer(changed, seek)).toBe(changed);
    expect(workspaceReducer(original, seek).playerSeekRequest).toMatchObject({ seconds: 77, endSeconds: 90, query: "原课程" });
    await emit({ type: "answer_completed", payload: { content: "仍然保留原话题的完整回答。" } });
    stream.resolve();
    expect(await pending).toBe(true);
    expect(api.streamAgentChat).toHaveBeenCalledTimes(1);
  });
});
