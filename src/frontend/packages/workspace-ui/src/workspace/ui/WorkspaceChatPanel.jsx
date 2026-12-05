import { lazy, memo, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Sparkles, ArrowDown, ArrowUp, ChevronDown, LoaderCircle, Square, Check, Wrench, Clock3, BrainCircuit, CheckCircle2, FileText, PlayCircle, Plus, MessagesSquare } from "lucide-react";
import { formatRange } from "../../shared/lib/time";

import { CopyToClipboardButton } from "./shared/CopyToClipboardButton";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";
import { WorkspaceDisclosure } from "./shared/WorkspaceDisclosure";
import "./workspaceChat.css";

const TRACE_DISCLOSURE_CLASS = "rounded-xl border [&>.workspace-disclosure-trigger]:flex [&>.workspace-disclosure-trigger]:w-full [&>.workspace-disclosure-trigger]:gap-3 [&>.workspace-disclosure-trigger]:px-4 [&>.workspace-disclosure-trigger]:py-3 [&>.workspace-disclosure-trigger>span]:min-w-0 [&>.workspace-disclosure-trigger>span]:flex-1 [&>.workspace-disclosure-panel]:pt-0";

const WorkspaceMarkdownMessage = lazy(() =>
  import("./shared/WorkspaceMarkdownMessage").then((module) => ({
    default: module.WorkspaceMarkdownMessage,
  })),
);

export function WorkspaceChatSessionManager({ chatSessions = [], activeSessionId = null, onSelectChatSession, onStartNewChat }) {
  const [open, setOpen] = useState(false);
  const managerRef = useRef(null);
  const chatSessionOptions = useMemo(
    () => chatSessions.map((session) => ({ id: session.id, label: session.title || "新话题" })),
    [chatSessions],
  );
  const activeSessionTitle = chatSessionOptions.find((session) => session.id === activeSessionId)?.label;

  function closeAfterSelection() {
    setOpen(false);
    managerRef.current?.querySelector('button[aria-haspopup="menu"]')?.focus();
  }

  return (
    <div ref={managerRef} className="workspace-chat-sessions mx-auto flex w-full max-w-3xl min-w-0 items-center justify-between gap-2">
      <WorkspaceOverflowMenu
        open={open}
        onOpenChange={setOpen}
        disabled={!chatSessionOptions.length && !onStartNewChat}
        label={open ? "收起对话管理" : "展开对话管理"}
        menuLabel="对话管理"
        placement="bottom"
        menuClassName="w-72"
        triggerClassName="workspace-chat-session-trigger inline-flex min-h-10 min-w-0 items-center gap-2 rounded-lg px-2 text-sm font-medium text-subtle hover:bg-soft hover:text-strong focus-visible:ring-2 focus-visible:ring-accent/40"
        triggerContent={<><MessagesSquare size={15} strokeWidth={1.65} aria-hidden="true" /><span className="min-w-0 truncate" title={activeSessionTitle || "对话管理"}>{activeSessionTitle || "对话管理"}</span><ChevronDown size={13} aria-hidden="true" /></>}
      >
        {chatSessionOptions.map((session) => {
          const selected = session.id === activeSessionId;
          return (
            <button
              key={session.id}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              title={session.label}
              onClick={() => {
                onSelectChatSession?.(session.id);
                closeAfterSelection();
              }}
              className={`flex min-h-11 w-full items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${selected ? "bg-soft font-medium text-strong" : "text-subtle hover:text-strong"}`}
            >
              <span className="min-w-0 flex-1 whitespace-normal text-[13.5px] leading-6 [overflow-wrap:anywhere]">{session.label}</span>
              <Check size={14} aria-hidden="true" className={`mt-1 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`} />
            </button>
          );
        })}
        {onStartNewChat ? (
          <>
            {chatSessionOptions.length ? <div role="separator" className="mx-2 my-1 border-t border-line-soft" /> : null}
            <button
              type="button"
              onClick={() => {
                onStartNewChat();
                closeAfterSelection();
              }}
              className="flex min-h-11 w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-[13.5px] font-medium text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
            >
              <Plus size={15} strokeWidth={1.65} aria-hidden="true" />
              新建话题
            </button>
          </>
        ) : null}
      </WorkspaceOverflowMenu>
      {onStartNewChat ? <button type="button" onClick={onStartNewChat}
        className="workspace-chat-new-session inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-body hover:border-line-strong hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
        <Plus size={15} aria-hidden="true" />新建话题
      </button> : null}
    </div>
  );
}

export function WorkspaceChatPanel({
  workspaceTitle,
  activeSeries,
  selectedVideo,
  selectedContextType,
  chatMessages = [],
  chatSessions = [],
  activeSessionId = null,
  chatPending = false,
  chatRecoveryLoading = false,
  draftError = "",
  directoryError = "",
  recoveryError = "",
  requestError = "",
  onRetryDirectory,
  onRetryRecovery,
  ragModels = [],
  knowledgeMemorySnapshot = null,
  draft = "",
  onDraftChange,
  onSelectChatSession,
  onStartNewChat,
  onOpenSeekReference,
  onOpenCitationSeek = null,
  onOpenCitationReference,
  onOpenSettings,
  onSubmitChat,
  onCancelChat,
  summaryLocked = false,
}) {
  const [fallbackDraft, setFallbackDraft] = useState("");
  const currentDraft = onDraftChange ? draft : fallbackDraft;
  const updateDraft = onDraftChange ?? setFallbackDraft;
  const chatHistoryRef = useRef(null);
  const composerRef = useRef(null);
  const threadRef = useRef(null);
  const messageScope = useId();
  const getMessageElementId = useCallback((messageId) => `chat-message-${messageScope}-${messageId}`, [messageScope]);
  const followingLatestRef = useRef(true);
  const composingRef = useRef(false);
  const [showLatestButton, setShowLatestButton] = useState(false);
  const embeddingModel = ragModels.find((model) => model.key === "embedding") ?? null;
  const seriesRagLocked = selectedContextType === "series" && embeddingModel != null && !embeddingModel.downloaded;
  const seriesIndexingLocked =
    selectedContextType === "series" &&
    knowledgeMemorySnapshot?.status === "running";
  const interactionDisabled = chatPending || chatRecoveryLoading || summaryLocked || seriesRagLocked || seriesIndexingLocked;
  const lastQuestionIndex = chatMessages.findLastIndex((message) => message.role === "user" && message.kind == null);
  const currentAssistantIndex = chatMessages.findLastIndex((message) => message.role === "assistant" && message.kind == null);
  const currentAssistant = chatMessages[currentAssistantIndex];
  const hasStreamingAnswer = currentAssistantIndex > lastQuestionIndex && currentAssistant?.streamingStatus === "running" && typeof currentAssistant.content === "string" && Boolean(currentAssistant.content.trim());
  // Only surfaced while the composer is blocked — each of these tells the user
  // what to fix. Null in the normal idle state so the row is not rendered.
  const composerHint = summaryLocked
    ? "生成 AI 概括后，这里会恢复对话"
    : seriesRagLocked
      ? "检索模型下载完成后，就能针对整个系列提问"
      : seriesIndexingLocked
        ? "数据整理完成后，就能针对整个系列提问"
        : null;
  const lockedContentClass = summaryLocked || seriesRagLocked || seriesIndexingLocked ? "pointer-events-none select-none blur-[2px] opacity-60" : "";
  const conversationTurns = useMemo(
    () => chatMessages
      .filter((message) => message.role === "user" && message.kind == null && typeof message.content === "string" && message.content.trim())
      .map((message) => ({ id: message.id, prompt: message.content.trim() })),
    [chatMessages],
  );
  const suggestedPrompts = [
    { title: "总结核心结论", desc: "给我总结一下这个视频的核心结论", icon: Sparkles },
    { title: "记录重点知识", desc: "帮我记一下这个视频的重点", icon: FileText },
    { title: "提取系列主题", desc: "这个系列主要讲了哪些主题？", icon: BrainCircuit },
    { title: "时间轴定位", desc: "某个知识点在视频里的什么时间出现？", icon: Clock3 },
  ];

  useEffect(() => {
    followingLatestRef.current = true;
    setShowLatestButton(false);
  }, [activeSessionId]);

  useEffect(() => {
    function followLatest() {
      const chatHistory = chatHistoryRef.current;
      if (chatMessages.length && chatHistory && followingLatestRef.current) {
        chatHistory.scrollTop = chatHistory.scrollHeight;
      }
    }
    const frameId = window.requestAnimationFrame(followLatest);
    const observer = new ResizeObserver(followLatest);
    if (threadRef.current) observer.observe(threadRef.current);
    return () => { window.cancelAnimationFrame(frameId); observer.disconnect(); };
  }, [activeSessionId, chatMessages]);

  // Grow the composer with its content instead of reserving a fixed block.
  // A tall fixed height wasted ~48px of chat space whenever the box was empty,
  // which is the common case. Height is reset to "auto" first so the box can
  // also shrink back down when the draft is shortened or cleared.
  useEffect(() => {
    const composer = composerRef.current;
    if (!composer) {
      return;
    }
    composer.style.height = "auto";
    const nextHeight = composer.scrollHeight;
    composer.style.height = `${nextHeight}px`;
    // Only allow a scrollbar once the box is pinned at its max height, so an
    // empty or single-line draft never shows a scrollbar track.
    const maxHeight = parseFloat(window.getComputedStyle(composer).maxHeight);
    const capped = Number.isFinite(maxHeight) && nextHeight > maxHeight;
    composer.style.overflowY = capped ? "auto" : "hidden";
  }, [currentDraft]);

  function handleSubmit() {
    const trimmed = currentDraft.trim();
    if (!trimmed || interactionDisabled) {
      return;
    }
    const submitted = onSubmitChat?.(trimmed);
    followingLatestRef.current = true;
    setShowLatestButton(false);
    if (!onDraftChange && submitted !== false) updateDraft("");
  }

  function jumpToConversationTurn(messageId) {
    followingLatestRef.current = false;
    setShowLatestButton(true);
    const targetId = getMessageElementId(messageId);
    const target = [...(threadRef.current?.children ?? [])].find((element) => element.id === targetId);
    target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  const renderMessageContent = useCallback((message, isAssistant) => {
    if (message.kind === "thought-trace") {
      return <WorkspaceThoughtTraceMessage message={message} />;
    }

    if (message.kind === "tool-trace") {
      return <WorkspaceToolTraceMessage message={message} />;
    }

    if (message.kind === "seek-reference") {
      return <WorkspaceSeekReferenceMessage message={message} onOpenSeekReference={onOpenSeekReference} />;
    }

    if (!isAssistant) {
      return message.content;
    }

    return (
      <Suspense fallback={<AssistantMessageFallback content={message.content} />}>
        <WorkspaceMarkdownMessage
          content={message.content}
          isStreaming={message.streamingStatus === "running"}
          citations={message.citations}
          onOpenCitationReference={onOpenCitationReference}
          onOpenCitationSeek={onOpenCitationSeek ?? onOpenSeekReference}
        />
      </Suspense>
    );
  }, [onOpenSeekReference, onOpenCitationSeek, onOpenCitationReference]);

  return (
    <div className="workspace-chat-panel @container flex h-full w-full min-w-0 flex-col bg-surface">
      {chatSessions.length || onStartNewChat ? (
        <div className="workspace-chat-session-bar shrink-0 border-b border-line-soft px-4 py-2 @[440px]:px-8">
          <WorkspaceChatSessionManager chatSessions={chatSessions} activeSessionId={activeSessionId}
            onSelectChatSession={onSelectChatSession} onStartNewChat={onStartNewChat} />
        </div>
      ) : null}

      {draftError || directoryError || recoveryError || requestError ? (
        <div role="status" className="workspace-chat-feedback border-b border-warning-border/70 bg-warning-subtle/60 px-4 py-3 text-xs leading-5 text-warning">
          {[draftError, directoryError, recoveryError, requestError].filter(Boolean).map((message, index) => <p key={`${index}-${message}`}>{message}</p>)}
          <div className="workspace-chat-recovery-actions">
            {directoryError && onRetryDirectory ? <button type="button" onClick={onRetryDirectory}>重试会话同步</button> : null}
            {(recoveryError || requestError) && onRetryRecovery ? <button type="button" onClick={onRetryRecovery}>重新读取历史</button> : null}
          </div>
        </div>
      ) : null}

      {seriesRagLocked ? (
        <div className="border-b border-warning-border/80 bg-warning-subtle/90 px-6 py-3 text-sm text-warning">
          <div className="font-semibold">请先下载 RAG 向量模型</div>
          <div className="mt-2 flex items-center justify-between gap-3">
            <p className="text-xs leading-5 text-warning">
              针对整个系列提问需要检索模型，请先在设置里下载。
            </p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 rounded-xl border border-warning-border px-3 py-1.5 text-xs font-bold text-warning transition hover:bg-warning/15"
            >
              去设置下载
            </button>
          </div>
        </div>
      ) : null}

      {summaryLocked ? (
        <div className="border-b border-line/80 bg-muted px-6 py-2.5 text-xs text-subtle" role="status">
          对话基于 AI 概括，先生成概括就能提问。
        </div>
      ) : null}

      {seriesIndexingLocked ? (
        <div className="border-b border-info-border/80 bg-info-subtle/90 px-6 py-3 text-sm text-info">
          <div className="flex items-center gap-2 font-semibold">
            <LoaderCircle size={15} className="animate-spin" />
            知识库正在构建
          </div>
          <p className="mt-1 text-xs leading-5 text-info">
            正在扫描视频并建立关联索引，系列问答将在构建完成后恢复。
          </p>
        </div>
      ) : null}



      <div className={`workspace-chat-history-region relative z-0 min-h-0 flex-1 transition ${lockedContentClass}`}>
        <div ref={chatHistoryRef} data-chat-history onScroll={() => {
          const history = chatHistoryRef.current;
          const nearBottom = history.scrollHeight - history.scrollTop - history.clientHeight < 72;
          followingLatestRef.current = nearBottom;
          setShowLatestButton(!nearBottom);
        }} className="h-full overflow-auto px-4 py-4 @[440px]:px-6 @[440px]:py-5 md:@[440px]:px-8">
          <div ref={threadRef} className="mx-auto flex w-full max-w-3xl flex-col gap-4 @[440px]:gap-6">
            {chatMessages.length === 0 && !chatRecoveryLoading ? (
              <section className="py-2 @[500px]:py-6">
                <h2 className="mb-4 text-2xl font-semibold tracking-tight text-strong">向课程提问</h2>
                <div className="grid grid-cols-1 gap-2 @[550px]:grid-cols-2">
                  {suggestedPrompts.map((prompt) => {
                    const Icon = prompt.icon;
                    return <button key={prompt.title} type="button" disabled={summaryLocked || seriesRagLocked || seriesIndexingLocked}
                      onClick={() => { updateDraft(prompt.desc); composerRef.current?.focus(); }}
                      className="flex min-h-12 items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-left text-sm text-body transition-colors hover:border-accent/45 hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50">
                      <Icon size={16} aria-hidden="true" className="shrink-0 text-accent" />
                      {prompt.desc}
                    </button>;
                  })}
                </div>
              </section>
            ) : null}

            {chatMessages.map((message) => (
              <ConversationMessage
                key={message.id}
                elementId={getMessageElementId(message.id)}
                message={message}
                renderMessageContent={renderMessageContent}
              />
            ))}

            {chatRecoveryLoading && chatMessages.length === 0 ? <div role="status" className="workspace-chat-waiting"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在读取对话记录…</div> : null}
            {chatPending && !hasStreamingAnswer && chatMessages.every((message) => message.kind == null) ? (
              <div role="status" className="workspace-chat-waiting"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在思考…</div>
            ) : null}
          </div>
        </div>
        <ConversationJumpRail turns={conversationTurns} onJump={jumpToConversationTurn} anchorRef={threadRef} getMessageElementId={getMessageElementId} />
        {showLatestButton ? (
          <button type="button" onClick={() => {
            followingLatestRef.current = true;
            setShowLatestButton(false);
            const history = chatHistoryRef.current;
            if (history) history.scrollTop = history.scrollHeight;
          }} className="workspace-elevated-panel absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium text-body shadow-md hover:bg-soft"><ArrowDown size={14} />回到最新</button>
        ) : null}
      </div>

      {/* Floating Composer Area.
          Padding mirrors the header's asymmetry (`pt-3` / `pb-5`): the thread
          scrolls directly above, so a tight top gap keeps the last message
          visually attached to the composer, while the larger bottom gap gives
          the card room to sit inside the panel's rounded corner instead of
          hugging it. Header and composer now bracket the thread with the same
          optical rhythm. */}
      <div
        className={`workspace-chat-composer shrink-0 p-3 @[440px]:p-4 md:@[440px]:px-6 md:@[440px]:pb-5 md:@[440px]:pt-3 bg-transparent transition-all ${lockedContentClass}`}
      >
        <div className="group relative mx-auto flex max-w-3xl items-end overflow-hidden rounded-xl border border-line-strong bg-surface transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/10">
          <textarea
            ref={composerRef}
            aria-label="对话消息"
            placeholder={
              summaryLocked
                ? "请先生成 AI 概括..."
                : seriesRagLocked
                  ? "请先下载 RAG 向量模型..."
                  : seriesIndexingLocked
                    ? "数据库整理完成后可继续提问..."
                    : "向 AI 助手提问或下达指令..."
            }
            /* `overflow-y-auto` draws a permanent scrollbar track in some
               browsers even at one line, so the box scrolls only once it is
               actually capped by `max-h-40`. */
            className="block max-h-40 min-h-[44px] min-w-0 w-full resize-none overflow-y-hidden bg-transparent px-4 py-3 text-base leading-relaxed text-body outline-none placeholder:text-ghost @[440px]:px-5"
          rows={1}
            value={currentDraft}
            onChange={(event) => updateDraft(event.target.value)}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !composingRef.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                handleSubmit();
              }
            }}
            disabled={interactionDisabled}
          />
          {/* In-flow rather than absolute: `items-end` keeps the button aligned
              to the last line as the box grows, and it can no longer overlap
              the text or collide with the composer edge. */}
          <div className="shrink-0 p-2 pr-2.5">
            <button
              type="button"
              onClick={chatPending ? onCancelChat : handleSubmit}
              disabled={chatPending ? false : interactionDisabled || !currentDraft.trim()}
              aria-label={chatPending ? "中断对话" : "发送消息"}
              title={chatPending ? "中断对话" : "发送消息"}
              className="workspace-chat-send inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-inverse px-3 text-sm font-medium text-on-inverse transition-colors hover:bg-accent hover:text-on-accent disabled:cursor-not-allowed disabled:opacity-40 group-focus-within:bg-accent group-focus-within:text-on-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-2"
            >
              {chatPending ? <Square size={12} fill="currentColor" aria-hidden="true" /> : <ArrowUp size={15} strokeWidth={2.2} aria-hidden="true" />}{chatPending ? "停止" : "发送"}
            </button>
          </div>
        </div>
        {/* The idle hint ("AI 已接入当前工作区上下文…") was removed: it cost a
            full 28px row of chat height while carrying no actionable info. The
            locked-state messages stay, because those do explain why the composer
            is unusable and how to recover. */}
        {composerHint ? (
          <div className="mt-3 flex items-center justify-center gap-2 opacity-70">
            <Sparkles size={12} className="text-faint" />
            <p className="text-xs font-medium text-faint">{composerHint}</p>
          </div>
        ) : (
          // One short line marks answers as AI-generated (required labelling); kept small for chat height.
          <p className="mt-2 text-center text-xs text-faint">回答由 AI 生成，可能有误</p>
        )}
      </div>
    </div>
  );
}

function AssistantMessageFallback({ content }) {
  return <div className="whitespace-pre-wrap break-words">{content}</div>;
}

// Hoisted out of `WorkspaceChatPanel`: the composer resizes on every keystroke,
// and rendering the list inline recreated this element 60 times a second. As a
// module-level function it stays reference-equal between renders, so the thread
// is cheap to re-render while typing.
const ConversationMessage = memo(function ConversationMessage({ message, elementId, renderMessageContent }) {
  const isAssistant = message.role === "assistant";
  const isAnswer = isAssistant && message.kind == null;
  const canCopy = message.kind == null && typeof message.content === "string" && message.content.trim();

  return (
    <div
      id={elementId}
      data-chat-message-id={message.id}
      className={`workspace-chat-message flex min-w-0 max-w-[min(42rem,100%)] items-start gap-3 @[440px]:gap-4 ${isAnswer ? "workspace-chat-message--answer" : isAssistant ? "" : "self-end justify-end"}`}
    >
      {isAssistant && !isAnswer ? (
        <div className="w-7 h-7 rounded-xl border border-accent/20 bg-accent/[0.08] flex items-center justify-center shrink-0 mt-1">
          <Sparkles size={13.5} className="text-accent" />
        </div>
      ) : null}
      <div className={`flex min-w-0 max-w-full flex-col gap-2 ${isAnswer ? "w-full" : isAssistant ? "" : "items-end"}`}>
        {isAnswer ? <div className="workspace-chat-answer-header">
              <span className="workspace-chat-answer-author"><Sparkles size={14} aria-hidden="true" /><span>{message.meta || "AI 助手"}</span></span>
          {message.streamingStatus === "running" && canCopy ? <span role="status" className="workspace-chat-answer-progress"><LoaderCircle size={12} className="animate-spin" aria-hidden="true" />正在回答…</span> : null}
          {canCopy ? <CopyToClipboardButton text={message.content} iconSize={12} className="workspace-chat-copy" /> : null}
        </div> : null}
        <div
          className={
            message.kind === "thought-trace"
              || message.kind === "tool-trace"
              || message.kind === "seek-reference"
              ? "w-full"
              : isAssistant
                ? "markdown-body py-1 text-body leading-relaxed"
                : "max-w-full whitespace-pre-wrap px-4 py-3 rounded-2xl rounded-br-md border border-line/75 bg-muted/85 text-strong [overflow-wrap:anywhere] @[440px]:px-5"
          }
        >
          {renderMessageContent(message, isAssistant)}
        </div>
        {/* 窄面板下这一行会被压到宽度不足，`复制` 按钮里的两个字被折成竖排
            （复 / 制 各占一行），而 meta 文本也折成两行。两者都禁止换行：
            文本允许截断，按钮整体不参与收缩。 */}
        {!isAnswer ? <div className={`flex items-center gap-2 text-xs text-faint ${isAssistant ? "ml-1" : ""}`}>
          <span className="min-w-0 truncate">{message.meta}</span>
          {canCopy ? (
            <CopyToClipboardButton
              text={message.content}
              iconSize={12}
              className="workspace-chat-copy shrink-0 whitespace-nowrap gap-1 rounded-full bg-transparent px-2 py-0.5 font-medium text-faint hover:bg-soft hover:text-body dark:bg-transparent"
            />
          ) : null}
        </div> : null}
      </div>
    </div>
  );
});

function ConversationJumpRail({ turns, onJump, anchorRef, getMessageElementId }) {
  const [activeTurnId, setActiveTurnId] = useState(null);
  // Keep the rail just outside the centred thread column instead of pinned to
  // the panel edge. At wide widths the thread is centred, so a `left-2` rail
  // drifted far away from the messages it indexes; at narrow widths the thread
  // fills the panel and the rail clamps back to the gutter.
  const [railLeft, setRailLeft] = useState(0);
  const activeIndex = turns.findIndex((turn) => turn.id === activeTurnId);
  const activeTurn = activeIndex >= 0 ? turns[activeIndex] : null;

  useEffect(() => {
    const anchor = anchorRef?.current;
    if (!anchor || typeof window === "undefined") {
      return undefined;
    }
    function syncRailPosition() {
      const parent = anchor.offsetParent ?? anchor.parentElement;
      if (!parent) {
        return;
      }
      const anchorRect = anchor.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      // The hit target is 32px wide. Stop it just before the thread column at
      // wide widths; on phones it may overlap the thread's left padding, but
      // not the message text itself.
      setRailLeft(Math.max(0, Math.round(anchorRect.left - parentRect.left) - 40));
    }
    syncRailPosition();
    const observer = new ResizeObserver(syncRailPosition);
    observer.observe(anchor);
    observer.observe(anchor.parentElement ?? anchor);
    return () => observer.disconnect();
  }, [anchorRef, turns.length]);

  if (turns.length < 2) {
    return null;
  }

  function handleRailKeyDown(event, index) {
    const navigationKeys = ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"];
    if (!navigationKeys.includes(event.key)) {
      return;
    }
    event.preventDefault();
    const buttons = Array.from(
      event.currentTarget.closest("[data-conversation-jump-rail]")?.querySelectorAll("[data-conversation-jump-item]") ?? [],
    );
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : event.key === "ArrowDown" || event.key === "ArrowRight"
          ? Math.min(buttons.length - 1, index + 1)
          : Math.max(0, index - 1);
    buttons[nextIndex]?.focus();
  }

  return (
    <nav
      aria-label="对话快速跳转（使用上下方向键切换）"
      onMouseLeave={() => setActiveTurnId(null)}
      className="workspace-chat-jump-nav absolute top-1/2 z-20 -translate-y-1/2"
      style={{ left: `${railLeft}px` }}
    >
      <span className="workspace-chat-jump-label">提问</span>
      <div
        data-conversation-jump-rail
        className="relative flex max-h-[min(64dvh,560px)] w-8 flex-col items-start overflow-y-auto overscroll-contain py-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {turns.map((turn, index) => {
          const distance = activeIndex < 0 ? null : Math.abs(index - activeIndex);
          const width = distance == null ? 10 : Math.max(10, 28 - distance * 6);
          const selected = index === activeIndex;
          return (
            <button
              key={turn.id}
              type="button"
              data-conversation-jump-item
              aria-label={`跳转到第 ${index + 1} 条提问：${turn.prompt}`}
              aria-controls={getMessageElementId(turn.id)}
              title={turn.prompt}
              onMouseEnter={() => setActiveTurnId(turn.id)}
              onFocus={() => setActiveTurnId(turn.id)}
              onBlur={() => setActiveTurnId(null)}
              onKeyDown={(event) => handleRailKeyDown(event, index)}
              onClick={(event) => {
                event.stopPropagation();
                setActiveTurnId(turn.id);
                onJump(turn.id);
              }}
              className="group/rail flex h-11 w-8 shrink-0 items-center rounded-md outline-none transition-colors hover:bg-accent/5 focus-visible:bg-accent/10 focus-visible:ring-2 focus-visible:ring-accent/70 @[440px]:h-8"
            >
              <span aria-hidden="true" className="workspace-chat-jump-number">{index + 1}</span>
              <span
                aria-hidden="true"
                className={`workspace-chat-jump-mark block h-1 rounded-full transition-[width,background-color] duration-200 ${
                  selected
                    ? "bg-surface shadow-[0_0_0_1px_rgba(0,0,0,0.16)]"
                    : "bg-softer/80 group-hover/rail:bg-softer"
                }`}
                style={{ width: `${width}px` }}
              />
            </button>
          );
        })}
      </div>
      {activeTurn ? (
        <div
          aria-hidden="true"
          className="workspace-chat-jump-preview pointer-events-none absolute left-full top-1/2 ml-3 w-52 -translate-y-1/2 rounded-md border border-line/90 bg-surface/95 px-3 py-2 text-xs font-medium leading-5 text-body shadow-lg backdrop-blur"
        >
          {truncateConversationPrompt(activeTurn.prompt)}
        </div>
      ) : null}
    </nav>
  );
}

function truncateConversationPrompt(prompt) {
  const maximumLength = 42;
  return prompt.length > maximumLength ? `${prompt.slice(0, maximumLength).trimEnd()}...` : prompt;
}

function WorkspaceToolTraceMessage({ message }) {
  const steps = Array.isArray(message.toolTrace?.steps) ? message.toolTrace.steps : [];
  const durationLabel = formatDurationLabel(message.toolTrace?.durationMs);
  const isRunning = message.toolTrace?.status === "running";
  const isIdle = message.toolTrace?.status === "idle";
  const isFailed = message.toolTrace?.status === "failed";
  const isCancelled = message.toolTrace?.status === "cancelled";

  return (
    <WorkspaceDisclosure className={`${TRACE_DISCLOSURE_CLASS} border-line/80 bg-surface/90`} label={
        <span className="flex items-center gap-3 text-body">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning-subtle text-warning">
            <Wrench size={15} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold">{message.content}</strong>
              {durationLabel ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-soft px-2 py-0.5 text-xs font-medium text-subtle">
                  <Clock3 size={12} />
                  用时 {durationLabel}
                </span>
              ) : null}
              {isRunning ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning">
                  <LoaderCircle size={12} className="animate-spin" />
                  调用中
                </span>
              ) : isFailed ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-danger-subtle px-2 py-0.5 text-xs font-medium text-danger">
                  失败
                </span>
              ) : isCancelled ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-soft px-2 py-0.5 text-xs font-medium text-subtle">
                  已中断
                </span>
              ) : null}
            </span>
            <span className="mt-1 block text-xs font-normal text-subtle">
              {isRunning
                ? "正在处理后台任务..."
                : isFailed
                  ? "任务执行过程中发生错误"
                  : isCancelled
                    ? "任务已被中断"
                  : isIdle
                    ? "当前步骤已完成，正在准备后续处理"
                    : "展开查看具体的执行步骤说明"}
            </span>
          </span>
        </span>
      }>
      <div className="border-t border-line/80 px-4 py-3">
        <div className="flex flex-col gap-2.5">
          {steps.map((step, index) => (
            <div
              key={`${step.toolName}-${index}`}
              className="rounded-2xl border border-line/70 bg-muted/80 px-3 py-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded-md bg-softer/80 px-2 py-0.5 text-xs font-semibold text-body">
                  {step.toolName}
                </code>
                <span className="text-sm font-medium text-body">{step.label}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${step.status === "running"
                  ? "bg-warning-subtle text-warning"
                  : step.status === "failed"
                    ? "bg-danger-subtle text-danger"
                    : step.status === "cancelled"
                      ? "bg-soft text-subtle"
                    : "bg-success-subtle text-success"
                  }`}>
                  {step.status === "running" ? "进行中" : step.status === "failed" ? "失败" : step.status === "cancelled" ? "已中断" : "已完成"}
                </span>
                {step.target ? (
                  <span className="truncate text-xs text-subtle">({step.target})</span>
                ) : null}
                {shouldShowDuration(step.durationMs) ? (
                  <span className="text-xs text-faint">用时 {formatDurationLabel(step.durationMs)}</span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </WorkspaceDisclosure>
  );
}

function WorkspaceSeekReferenceMessage({ message, onOpenSeekReference }) {
  const reference = message.seekReference ?? {};
  const hasRange = typeof reference.seconds === "number";
  const title = hasRange
    ? `已定位到 ${formatRange(reference.seconds, reference.endSeconds ?? reference.seconds)}${reference.chapterTitle ? ` · ${reference.chapterTitle}` : ""}`
    : "已找到相关转写片段";

  return (
    <WorkspaceDisclosure className={`${TRACE_DISCLOSURE_CLASS} border-info/20 bg-info-subtle dark:border-info/10`} label={
        <span className="flex items-center gap-3 text-body">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface/80 text-accent dark:bg-accent/10 dark:text-accent">
            <FileText size={15} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold">{title}</strong>
            </span>
            <span className="mt-1 block text-xs font-normal text-subtle">
              展开查看命中的转写片段，再决定是否跳到视频。
            </span>
          </span>
        </span>
      }>
      <div className="border-t border-info/20 px-4 py-4 dark:border-info/10">
        {reference.query ? (
          <p className="text-xs font-medium text-subtle">
            检索问题：{reference.query}
          </p>
        ) : null}
        {reference.matchedText ? (
          <blockquote className="mt-3 rounded-2xl border border-line/60 bg-surface/80 px-4 py-3 text-sm leading-6 text-body">
            {reference.matchedText}
          </blockquote>
        ) : (
          <p className="mt-3 text-sm text-body">
            当前没有返回完整命中原文，但已经定位到对应时间点。
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onOpenSeekReference?.(reference)}
            className="inline-flex items-center gap-2 rounded-full border border-accent/30 bg-surface/90 px-3 py-1.5 text-xs font-semibold text-accent transition hover:border-accent/50 hover:bg-accent/5 dark:hover:bg-accent/10"
          >
            <PlayCircle size={14} />
            跳到视频定位
          </button>
        </div>
      </div>
    </WorkspaceDisclosure>
  );
}

function WorkspaceThoughtTraceMessage({ message }) {
  const isRunning = message.thoughtTrace?.status === "running";
  const isFailed = message.thoughtTrace?.status === "failed";
  const isCancelled = message.thoughtTrace?.status === "cancelled";
  const durationLabel = formatDurationLabel(message.thoughtTrace?.durationMs);
  const summary = typeof message.thoughtTrace?.summary === "string" ? message.thoughtTrace.summary : "";
  const stages = Array.isArray(message.thoughtTrace?.stages) ? message.thoughtTrace.stages : [];
  const hasStages = stages.length > 0;
  const displaySummary = summary || (isRunning ? "正在思考中..." : "暂无思考过程摘要。");
  const runningStages = stages.filter((stage) => stage.status === "running");
  const runningStage = [...runningStages].reverse().find((stage) => stage.nodeId === "model_provider") ?? runningStages.at(-1);
  const runningStageLabel = typeof runningStage?.label === "string" && runningStage.label.trim()
    ? `正在执行：${runningStage.label.trim()}`
    : "当前按图节点顺序执行中";

  if (hasStages) {
    return (
      <WorkspaceDisclosure className={`${TRACE_DISCLOSURE_CLASS} border-line/80 bg-surface/90`} label={
          <span className="flex items-center gap-3 text-body">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
              {isRunning ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <BrainCircuit size={15} aria-hidden="true" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <strong className="text-sm font-semibold">{message.content}</strong>
                {durationLabel ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-soft px-2 py-0.5 text-xs font-medium text-subtle">
                    <Clock3 size={12} />
                    用时 {durationLabel}
                  </span>
                ) : null}
              </span>
              <span className="mt-1 block text-xs font-normal text-subtle">
                {isRunning ? runningStageLabel : isFailed ? "本轮图节点执行失败" : isCancelled ? "本轮图节点执行已中断" : "本轮图节点执行已完成"}
              </span>
            </span>
          </span>
        }>
        <div className="border-t border-line/80 px-4 py-4">
          <div className="flex flex-col gap-3">
            <AnimatePresence initial={false}>
              {stages.map((stage) => {
                const stageRunning = stage.status === "running";
                const stageFailed = stage.status === "failed";
                const stageCancelled = stage.status === "cancelled";
                const stageDurationLabel = formatDurationLabel(stage.durationMs);
                return (
                  <motion.div
                    key={stage.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                    className="rounded-2xl border border-line/70 bg-muted/80 px-3.5 py-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl ${stageRunning
                          ? "bg-info-subtle text-info"
                          : stageFailed
                            ? "bg-danger-subtle text-danger"
                            : stageCancelled
                              ? "bg-soft text-subtle"
                            : "bg-success-subtle text-success"
                          }`}>
                          {stageRunning ? <LoaderCircle size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-body">{stage.label}</div>
                          <div className="mt-0.5 text-xs text-subtle">{stage.nodeId}</div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${stageRunning
                          ? "bg-info-subtle text-info"
                          : stageFailed
                            ? "bg-danger-subtle text-danger"
                            : stageCancelled
                              ? "bg-soft text-subtle"
                            : "bg-success-subtle text-success"
                          }`}>
                          {stageRunning ? "执行中" : stageFailed ? "失败" : stageCancelled ? "已中断" : "已完成"}
                        </span>
                        {stageDurationLabel ? (
                          <span className="text-xs text-faint">用时 {stageDurationLabel}</span>
                        ) : null}
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </div>
      </WorkspaceDisclosure>
    );
  }

  return (
    <WorkspaceDisclosure className={`${TRACE_DISCLOSURE_CLASS} border-line/80 bg-surface/90`} label={
        <span className="flex items-center gap-3 text-body">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
            {isRunning ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <BrainCircuit size={15} aria-hidden="true" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <strong className="text-sm font-semibold">{message.content}</strong>
              {durationLabel ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-soft px-2 py-0.5 text-xs font-medium text-subtle">
                  <Clock3 size={12} />
                  用时 {durationLabel}
                </span>
              ) : null}
            </span>
            <span className="mt-1 block text-xs font-normal text-subtle">
              {isRunning ? "正在分析当前问题，思考过程将实时展开" : isFailed ? "思考过程执行失败，展开查看错误摘要" : isCancelled ? "思考过程已中断" : "展开查看对问题的思考过程摘要"}
            </span>
          </span>
        </span>
      }>
      <div className="border-t border-line/80 px-4 py-3 text-sm leading-6 text-subtle">
        {displaySummary}
      </div>
    </WorkspaceDisclosure>
  );
}

function shouldShowDuration(durationMs) {
  return typeof durationMs === "number" && durationMs > 0;
}

function formatDurationLabel(durationMs) {
  if (typeof durationMs !== "number" || Number.isNaN(durationMs) || durationMs < 0) {
    return "";
  }
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}秒`;
}
