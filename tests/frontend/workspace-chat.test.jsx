import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceChatPanel } from "@workspace/workspace/ui/WorkspaceChatPanel";
import { applyChatStreamEvent } from "@workspace/workspace/model/workspaceChatState";
import { copyText } from "@workspace/workspace/ui/shared/clipboard";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content, onOpenCitationReference, onOpenCitationSeek }) => (
    <div>
      <p>{content}</p>
      {onOpenCitationSeek ? <button type="button" onClick={() => onOpenCitationSeek({ seriesId: "course", videoId: "lesson", seconds: 42 })}>脚标定位</button> : null}
      {onOpenCitationReference ? <button type="button" onClick={() => onOpenCitationReference({ seriesId: "course", videoId: "lesson", seconds: 42 })}>脚标原文</button> : null}
    </div>
  ),
}));
vi.mock("@workspace/workspace/ui/shared/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));

describe("chat input and following", () => {
  it("names the message field and keeps sending and stopping actions explicit", () => {
    const { rerender } = render(<WorkspaceChatPanel draft="保留的草稿" onDraftChange={() => {}} />);
    expect(screen.getByRole("textbox", { name: "对话消息" })).toHaveValue("保留的草稿");
    expect(screen.getByRole("button", { name: "发送消息" })).toHaveTextContent("发送");
    const onCancelChat = vi.fn();
    rerender(<WorkspaceChatPanel chatPending onCancelChat={onCancelChat} />);
    const stop = screen.getByRole("button", { name: "中断对话" });
    expect(stop).toHaveTextContent("停止");
    fireEvent.click(stop);
    expect(onCancelChat).toHaveBeenCalledOnce();
  });

  it("replaces duplicate thinking status only when the current response is already streaming real text", () => {
    const question = { id: "q", role: "user", content: "当前问题" };
    const answer = { id: "a", role: "assistant", content: "正在形成的答案", streamingStatus: "running" };
    const { rerender } = render(<WorkspaceChatPanel chatPending chatMessages={[question, answer]} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在回答");
    expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
    rerender(<WorkspaceChatPanel chatPending chatMessages={[question, { ...answer, content: " " }]} />);
    expect(screen.getByText("正在思考…")).toBeVisible();
    rerender(<WorkspaceChatPanel chatPending chatMessages={[answer, question]} />);
    expect(screen.getByText("正在思考…")).toBeVisible();
    rerender(<WorkspaceChatPanel chatPending chatMessages={[question, { ...answer, streamingStatus: "completed" }]} />);
    expect(screen.getByText("正在思考…")).toBeVisible();
  });

  it("shows history recovery rather than suggesting a new question before the existing thread loads", () => {
    render(<WorkspaceChatPanel chatRecoveryLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("正在读取对话记录");
    expect(screen.queryByRole("heading", { name: "向课程提问" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "对话消息" })).toBeDisabled();
  });

  it("does not send Enter while Chinese composition is active", () => {
    const onSubmitChat = vi.fn();
    render(<WorkspaceChatPanel onSubmitChat={onSubmitChat} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "中文输入" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(onSubmitChat).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", isComposing: true });
    expect(onSubmitChat).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onSubmitChat).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmitChat).toHaveBeenCalledWith("中文输入");
  });

  it("follows streaming at the bottom but respects reading earlier messages", async () => {
    const messages = [{ id: "user", role: "user", content: "问题" }];
    const { container, rerender } = render(<WorkspaceChatPanel activeSessionId="session" chatMessages={messages} />);
    const history = container.querySelector("[data-chat-history]");
    Object.defineProperties(history, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 200 } });
    await waitFor(() => expect(history.scrollTop).toBe(1000));
    history.scrollTop = 100;
    fireEvent.scroll(history);
    rerender(<WorkspaceChatPanel activeSessionId="session" chatMessages={[...messages, { id: "reply", role: "user", content: "新增内容" }]} />);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(history.scrollTop).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: "回到最新" }));
    expect(history.scrollTop).toBe(1000);
    Object.defineProperty(history, "scrollHeight", { configurable: true, value: 1200 });
    rerender(<WorkspaceChatPanel activeSessionId="session" chatMessages={[...messages, { id: "reply", role: "user", content: "新增内容继续增长" }]} />);
    await waitFor(() => expect(history.scrollTop).toBe(1200));
  });
});

describe("chat user message readability", () => {
  const content = `第一段提问\n\n第二段补充\nhttps://example.com/${"long-path".repeat(30)}`;

  it("preserves user line breaks and constrains long unbroken text to the message width", () => {
    render(<WorkspaceChatPanel chatMessages={[{ id: "multiline-user", role: "user", content }]} />);
    const bubble = screen.getByText(content, { normalizer: (text) => text });
    expect(bubble.textContent).toBe(content);
    expect(bubble).toHaveClass("whitespace-pre-wrap", "[overflow-wrap:anywhere]", "max-w-full");
    expect(bubble.closest('[data-chat-message-id="multiline-user"]')).toHaveClass("min-w-0");
  });

  it("copies the original user text without flattening paragraphs or shortening a long URL", async () => {
    copyText.mockClear();
    render(<WorkspaceChatPanel chatMessages={[{ id: "copy-user", role: "user", content }]} />);
    fireEvent.click(screen.getByRole("button", { name: "复制", exact: true }));
    await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith(content));
    expect(screen.getByRole("button", { name: "已复制", exact: true })).toBeVisible();
  });
});

describe("chat citation navigation", () => {
  it("routes assistant citation markers through seek-only and leaves explicit source navigation available", () => {
    const onOpenCitationReference = vi.fn();
    const onOpenCitationSeek = vi.fn();
    render(<WorkspaceChatPanel
      onOpenCitationReference={onOpenCitationReference}
      onOpenSeekReference={onOpenCitationSeek}
      chatMessages={[{ id: "citation", role: "assistant", content: "课程依据[1]", citations: [] }]}
    />);

    fireEvent.click(screen.getByRole("button", { name: "脚标定位" }));
    expect(onOpenCitationSeek).toHaveBeenCalledExactlyOnceWith({ seriesId: "course", videoId: "lesson", seconds: 42 });
    expect(onOpenCitationReference).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "脚标原文" }));
    expect(onOpenCitationReference).toHaveBeenCalledExactlyOnceWith({ seriesId: "course", videoId: "lesson", seconds: 42 });
    expect(onOpenCitationSeek).toHaveBeenCalledTimes(1);
  });
});

describe("chat execution disclosures", () => {
  it.each([
    ["running", "调用中", "正在处理后台任务..."],
    ["failed", "失败", "任务执行过程中发生错误"],
    ["cancelled", "已中断", "任务已被中断"],
    ["idle", null, "当前步骤已完成，正在准备后续处理"],
  ])("keeps %s tool status visible while logs stay collapsed", (status, badge, description) => {
    const { container } = render(<WorkspaceChatPanel chatMessages={[{ id: "tools", role: "assistant", kind: "tool-trace", content: "检索课程", toolTrace: {
      status, durationMs: 1200, steps: [{ toolName: "search_transcript", label: "寻找来源", status, target: "章节一", durationMs: 230 }],
    } }]} />);
    expect(container.querySelector("details, summary")).toBeNull();
    const trigger = screen.getByRole("button", { name: /检索课程/, expanded: false });
    if (badge) expect(within(trigger).getByText(badge)).toBeVisible();
    expect(within(trigger).getByText(description)).toBeVisible();
    expect(within(trigger).getByText("用时 1.2秒")).toBeVisible();
    expect(screen.getByText("search_transcript")).not.toBeVisible();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(trigger.getAttribute("aria-controls"))).toBeVisible();
    expect(screen.getByText("search_transcript").tagName).toBe("CODE");
    expect(screen.getByText("search_transcript")).toBeVisible();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.getByText("search_transcript")).not.toBeVisible();
  });

  it("retains opened graph steps across streaming status updates", () => {
    const message = { id: "thought", role: "assistant", kind: "thought-trace", content: "执行学习分析", thoughtTrace: {
      status: "running", durationMs: 500, stages: [{ id: "stage-one", nodeId: "retrieval", label: "检索证据", status: "running" }],
    } };
    const { rerender } = render(<WorkspaceChatPanel chatMessages={[message]} />);
    const trigger = screen.getByRole("button", { name: /执行学习分析/, expanded: false });
    expect(screen.getByText("正在执行：检索证据")).toBeVisible();
    expect(screen.getByText("检索证据")).not.toBeVisible();
    fireEvent.click(trigger);
    expect(screen.getByText("retrieval")).toBeVisible();
    rerender(<WorkspaceChatPanel chatMessages={[{ ...message, thoughtTrace: {
      ...message.thoughtTrace, status: "failed", stages: [{ ...message.thoughtTrace.stages[0], status: "failed", durationMs: 1200 }],
    } }]} />);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("本轮图节点执行失败")).toBeVisible();
    expect(screen.getByText("检索证据")).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.getByText("本轮图节点执行失败")).toBeVisible();
    expect(screen.getByText("检索证据")).not.toBeVisible();
  });

  it("surfaces a provider retry wait without requiring the trace to be expanded", () => {
    render(<WorkspaceChatPanel chatMessages={[{ id: "thought", role: "assistant", kind: "thought-trace", content: "执行中", thoughtTrace: {
      status: "running",
      stages: [{
        id: "model-retry-2",
        nodeId: "model_provider",
        label: "模型服务限流，等待 17 秒后重试（第 2/3 次）",
        status: "running",
      }],
    } }]} />);
    expect(screen.getByText("正在执行：模型服务限流，等待 17 秒后重试（第 2/3 次）")).toBeVisible();
  });

  it("keeps retry waits visible above an active planner and separate across successive model calls", () => {
    const scope = "video|course|lesson";
    let state = { chatScopeKey: scope, chatThreads: { [scope]: [] }, chatMessages: [], chatPending: true };
    const { rerender } = render(<WorkspaceChatPanel chatMessages={state.chatMessages} />);
    const sendStage = (type, stageId, nodeId, label) => {
      state = applyChatStreamEvent(state, scope, "request", { type, payload: { stage_id: stageId, node_id: nodeId, label } });
      rerender(<WorkspaceChatPanel chatMessages={state.chatMessages} />);
    };
    sendStage("stage_started", "planner", "plan_and_execute_video_actions", "规划学习动作");
    sendStage("stage_started", "model-retry-planner-call-2", "model_provider", "模型服务限流，等待 17 秒后重试（第 2/3 次）");
    expect(screen.getByText("正在执行：模型服务限流，等待 17 秒后重试（第 2/3 次）")).toBeVisible();
    sendStage("stage_completed", "model-retry-planner-call-2", "model_provider", "模型服务限流，等待 17 秒后重试（第 2/3 次）");
    expect(screen.getByText("正在执行：规划学习动作")).toBeVisible();
    sendStage("stage_completed", "planner", "plan_and_execute_video_actions", "规划学习动作");
    sendStage("stage_started", "answer", "generate_answer", "生成完整回答");
    sendStage("stage_started", "model-retry-answer-call-2", "model_provider", "模型服务限流，等待 5 秒后重试（第 2/3 次）");
    expect(screen.getByText("正在执行：模型服务限流，等待 5 秒后重试（第 2/3 次）")).toBeVisible();
    const stages = state.chatMessages.find((message) => message.kind === "thought-trace").thoughtTrace.stages;
    expect(stages.filter((stage) => stage.nodeId === "model_provider")).toEqual([
      expect.objectContaining({ id: "model-retry-planner-call-2", status: "completed" }),
      expect.objectContaining({ id: "model-retry-answer-call-2", status: "running" }),
    ]);
  });

  it("shows a model queue before output and records an abandoned wait as interrupted", () => {
    const scope = "video|course|lesson";
    const stage = { stage_id: "model-queue-answer", node_id: "model_provider" };
    let state = { chatScopeKey: scope, chatThreads: { [scope]: [] }, chatMessages: [], chatPending: true };
    state = applyChatStreamEvent(state, scope, "request", { type: "stage_started", payload: { ...stage, label: "等待模型名额" } });
    const { rerender } = render(<WorkspaceChatPanel chatMessages={state.chatMessages} />);
    const trigger = screen.getByRole("button", { name: /正在执行：等待模型名额/ });
    expect(trigger).toBeVisible();
    fireEvent.click(trigger);
    state = applyChatStreamEvent(state, scope, "request", { type: "stage_cancelled", payload: { ...stage, label: "已退出模型队列" } });
    rerender(<WorkspaceChatPanel chatMessages={state.chatMessages} />);
    expect(screen.getByText("已退出模型队列")).toBeVisible();
    expect(screen.getByText("已中断")).toBeVisible();
    expect(screen.queryByText("正在执行：等待模型名额")).not.toBeInTheDocument();
  });

  it("retains thought failure state outside its optional detailed summary", () => {
    render(<WorkspaceChatPanel chatMessages={[{ id: "thought", role: "assistant", kind: "thought-trace", content: "推理过程", thoughtTrace: {
      status: "failed", summary: "具体调用错误仍保留", durationMs: 0,
    } }]} />);
    const trigger = screen.getByRole("button", { name: /推理过程/, expanded: false });
    expect(screen.getByText("思考过程执行失败，展开查看错误摘要")).toBeVisible();
    expect(screen.getByText("具体调用错误仍保留")).not.toBeVisible();
    fireEvent.click(trigger);
    expect(screen.getByText("具体调用错误仍保留")).toBeVisible();
  });

  it("keeps exact seek references and does not nest the jump action inside the disclosure trigger", () => {
    const onOpenSeekReference = vi.fn();
    const reference = { seconds: 42, endSeconds: 55, chapterTitle: "核心概念", query: "什么是反馈", matchedText: "原始转写片段" };
    render(<WorkspaceChatPanel onOpenSeekReference={onOpenSeekReference} chatMessages={[{ id: "seek", role: "assistant", kind: "seek-reference", seekReference: reference }]} />);
    const trigger = screen.getByRole("button", { name: /已定位到.*核心概念/, expanded: false });
    expect(trigger).toBeVisible();
    expect(screen.queryByRole("button", { name: "跳到视频定位" })).not.toBeInTheDocument();
    expect(onOpenSeekReference).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    const jump = screen.getByRole("button", { name: "跳到视频定位" });
    expect(jump.parentElement.closest("button")).toBeNull();
    expect(screen.getByText("原始转写片段")).toBeVisible();
    fireEvent.click(jump);
    expect(onOpenSeekReference).toHaveBeenCalledExactlyOnceWith(reference);
    fireEvent.keyDown(jump, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
