import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../packages/workspace-ui/src/styles.css";
import "../styles.css";
import { WorkspaceProvider } from "../../packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceChatPanel } from "../../packages/workspace-ui/src/workspace/ui/WorkspaceChatPanel";
import { ChatDrawer } from "../../packages/workspace-ui/src/workspace/ui/ChatDrawer";

const params = new URLSearchParams(location.search);
const mode = params.get("mode") ?? "empty";
const layout = params.get("layout") ?? "panel";
if (params.has("dark")) document.documentElement.classList.add("dark");
const sessions = Array.from({ length: 18 }, (_, index) => ({ id: `session-${index}`, title: index === 0 ? "节点发现与通信条件的课堂讨论" : index === 17 ? "分布式发现、服务质量策略与可靠性测试的长篇讨论记录" : `讨论 ${index + 1} · 发布订阅验证` }));
const citation = { id: "1", label: "原文 12 秒", source_type: "transcript", slots: [{ slot: 1, target_type: "video", series_id: "fixture-course", video_id: "fixture-video", start_seconds: 12, end_seconds: 25, text: "发现参与者不等于数据传输成功。", video_title: "节点发现的适用边界" }] };
const answer = "## 发现与传输的区别\n\n节点出现只说明发现消息已经交换，还需要核对主题、类型和服务质量。\n\n- 检查主题名称与类型\n- 确认发布订阅的可靠性配置\n- 记录实际数据是否到达\n\n原文强调，发现成功与数据传输是两个阶段[1]。";
const initialMessages = mode === "empty" || mode === "errors" || mode === "recovering" ? [] : Array.from({ length: mode === "long" ? 10 : 1 }, (_, index) => [
  { id: `question-${index}`, role: "user", content: `第 ${index + 1} 个问题：节点互相发现以后，为什么仍收不到数据？\n请说明具体检查步骤。`, meta: "你" },
  { id: `answer-${index}`, role: "assistant", content: mode === "streaming" ? "发现参与者只是第一步，接下来" : answer, citations: [citation], meta: "助手", ...(mode === "streaming" ? { streamingStatus: "running" } : {}) },
]).flat();
const recorded = { submissions: [], cancel: 0, selected: [], created: 0, references: [], retries: [] };
window.chatFixture = recorded;
const host = { api: { dispose() {}, resourceUrl: (value) => value }, storage: { getItem: () => null, setItem() {}, removeItem() {} } };

function Fixture() {
  const [draft, setDraft] = useState(mode === "errors" ? "尚未发送的笔记问题" : "");
  const [active, setActive] = useState(sessions[0].id);
  const [messages, setMessages] = useState(initialMessages);
  const [pending, setPending] = useState(mode === "streaming" || mode === "waiting");
  const [errors, setErrors] = useState(mode === "errors");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(480);
  const triggerRef = useRef(null);
  recorded.appendStream = () => setMessages((current) => current.map((message) => message.id === "answer-0" ? { ...message, content: message.content + "继续核对主题、消息类型与服务质量。" } : message));
  const props = {
    workspaceTitle: "学习工作区", selectedContextType: "video", activeSeries: { title: "ROS 2 系统工程实践" }, selectedVideo: { id: "fixture-video", title: "第一课：节点发现与数据传输的适用边界" },
    chatSessions: sessions, activeSessionId: active, chatMessages: messages, draft, onDraftChange: setDraft, chatPending: pending,
    chatRecoveryLoading: mode === "recovering",
    draftError: errors ? "草稿保存在当前页面，浏览器存储暂不可用。" : "", directoryError: errors ? "会话目录暂时无法同步，已有会话仍可查看。" : "", requestError: errors ? "连接中断，回答可能尚未完成。" : "",
    onRetryDirectory: () => { recorded.retries.push("directory"); }, onRetryRecovery: () => { recorded.retries.push("recovery"); setErrors(false); },
    onSelectChatSession: (id) => { recorded.selected.push(id); setActive(id); }, onStartNewChat: () => { recorded.created++; },
    onSubmitChat: (content) => { recorded.submissions.push(content); setMessages((current) => [...current, { id: `sent-${recorded.submissions.length}`, role: "user", content }]); setDraft(""); return true; },
    onCancelChat: () => { recorded.cancel++; setPending(false); setMessages((current) => current.map((message) => message.streamingStatus === "running" ? { ...message, streamingStatus: "cancelled" } : message)); }, onOpenCitationReference: (reference) => recorded.references.push(reference),
  };
  return <WorkspaceProvider host={host}><div className="h-dvh bg-canvas text-body">
    <header className="flex h-14 items-center justify-between border-b border-line bg-surface px-4"><span className="text-sm">课程对话</span><button ref={triggerRef} className="rounded-lg border border-line px-3 py-2 text-sm" onClick={() => setDrawerOpen(true)}>打开对话抽屉</button></header>
    <main className={layout === "split" ? "flex h-[calc(100dvh-56px)]" : "h-[calc(100dvh-56px)]"}>
      {layout === "split" ? <section className="min-w-0 flex-1 p-6"><h1 className="text-xl font-semibold">课程正文</h1><p className="mt-4">对照原文阅读与提问。</p></section> : null}
      <section className={`h-full min-h-0 min-w-0 border-line bg-surface ${layout === "split" ? "w-[360px] border-l" : "mx-auto max-w-5xl"}`}><WorkspaceChatPanel {...props} /></section>
    </main>
    <ChatDrawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} width={drawerWidth} onWidthChange={setDrawerWidth} fullWidth={innerWidth <= 640} restoreFocusRef={triggerRef} {...props} />
  </div></WorkspaceProvider>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
