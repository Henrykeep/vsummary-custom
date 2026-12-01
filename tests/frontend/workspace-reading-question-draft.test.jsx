import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { readingQuestionDraft } from "@workspace/workspace/model/readingQuestionDraft";

const context = vi.hoisted(() => ({ api: { resourceUrl: value => value, fetchJson: vi.fn() }, host: { features: { mediaPreview: true } } }));
const calls = vi.hoisted(() => ({ save: vi.fn(), submit: vi.fn(), open: vi.fn(), failures: 0 }));
const digest = `sha256:${"a".repeat(64)}`;
const selectedText = { scope: { workspace_id: "workspace", actor_id: "actor" }, seriesId: "course", videoId: "lesson", sourceKind: "ai_summary",
  noteId: null, sourceVersion: 4, contentVersion: digest, displayedContentVersion: digest, anchorLabel: "适用条件", quote: "条件必须兼容，发现节点不等于完成数据通信。" };
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => context }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: () => ({ owner: { workspace_id: "workspace", actor_id: "actor" } }) }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => null }));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({ WorkspaceVideoScopePane: ({ onPrepareQuestion }) => {
  const [message, setMessage] = useState("");
  const prepare = async selection => { try { setMessage(await onPrepareQuestion(selection) ? "草稿准备完成" : "未完成"); } catch (failure) { setMessage(failure.message); } };
  return <><button onClick={() => prepare(selectedText)}>准备选段问题</button><button onClick={() => prepare({ ...selectedText, videoId: "other" })}>准备其他课节的选段</button><p role="status">{message}</p></>;
} }));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: ({ isOpen, draft }) => isOpen ? <section aria-label="问题草稿">{draft}</section> : null }));

function PageHarness({ recoveryLoading = false }) {
  const [draft, setDraft] = useState("我原来的问题，不能覆盖。\n");
  const [session, setSession] = useState("session-1");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [storage] = useState(() => ({ getItem: () => null, setItem: () => {} }));
  const series = { id: "course", title: "DDS课程", videos: [{ id: "lesson", title: "通信条件", processed: true }] };
  const page = { shell: { state: { preferenceStorage: storage }, ui: {}, library: { workspace: { id: "workspace" }, series: [series] },
    activeSeries: series, selectedVideo: series.videos[0], selectedContextType: "video", tools: {} }, generation: {},
    chat: { draft, activeSessionId: session, recoveryLoading, drawerOpen, messages: [], sessions: [], submit: calls.submit,
      openDrawer: () => { calls.open(); setDrawerOpen(true); }, closeDrawer: () => setDrawerOpen(false),
      changeDraft: value => { calls.save(value); setDraft(value); if (calls.failures) { calls.failures -= 1; return false; } return true; } }, actions: {} };
  return <><button onClick={() => setSession("session-2")}>切换对话</button><WorkspacePage page={page} /></>;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.failures = 0;
  context.api.fetchJson.mockResolvedValue({ scope: selectedText.scope, source: { series_id: "course", video_id: "lesson", source_kind: "ai_summary",
    source_version: 4, content_version: digest, title: "通信条件", note_id: null } });
});

describe("reading question draft", () => {
  it("preserves the entire quote and original draft, including a retry after an in-memory save", () => {
    const quote = "必须保留的完整选段。".repeat(300);
    const result = readingQuestionDraft("原来的草稿\n", { ...selectedText, quote }, { seriesTitle: "课程", videoTitle: "课节" });
    expect(result.startsWith("原来的草稿\n\n\n")).toBe(true);
    expect(result.endsWith(quote)).toBe(true);
    expect(readingQuestionDraft(result, { ...selectedText, quote }, { seriesTitle: "课程", videoTitle: "课节" })).toBe(result);
  });

  it("prepares a scoped question without submitting or clearing the existing draft", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    expect(await screen.findByText("草稿准备完成")).toBeVisible();
    const draftSection = await screen.findByLabelText("问题草稿");
    expect(draftSection.textContent).toContain("我原来的问题，不能覆盖。");
    expect(draftSection.textContent).toContain(selectedText.quote);
    expect(draftSection.textContent).toContain("课程：DDS课程");
    expect(calls.save).toHaveBeenCalledTimes(1);
    expect(calls.submit).not.toHaveBeenCalled();
    expect(context.api.fetchJson).toHaveBeenCalledWith("/api/videos/course/lesson/reading-source?source_kind=ai_summary", {});
  });

  it("keeps an unconfirmed draft and avoids repeating the quote when saving is retried", async () => {
    calls.failures = 1;
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    expect(await screen.findByText(/浏览器保存未成功/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    expect(await screen.findByText("草稿准备完成")).toBeVisible();
    expect(calls.save.mock.calls[0][0]).toBe(calls.save.mock.calls[1][0]);
    expect(calls.submit).not.toHaveBeenCalled();
  });

  it("rejects a different lesson before any source request or draft change", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "准备其他课节的选段" }));
    expect(await screen.findByText(/不属于当前课节/)).toBeVisible();
    expect(context.api.fetchJson).not.toHaveBeenCalled();
    expect(calls.save).not.toHaveBeenCalled();
  });

  it("does not write to a session selected while the source check was pending", async () => {
    let resolveSource;
    const response = context.api.fetchJson.getMockImplementation()();
    context.api.fetchJson.mockImplementation(() => new Promise(resolve => { resolveSource = resolve; }));
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    await waitFor(() => expect(resolveSource).toBeTypeOf("function"));
    fireEvent.click(screen.getByRole("button", { name: "切换对话" }));
    await act(async () => resolveSource(await response));
    expect(await screen.findByText(/对话已切换/)).toBeVisible();
    expect(calls.save).not.toHaveBeenCalled();
    expect(calls.open).not.toHaveBeenCalled();
  });

  it.each(["owner", "version"])("rejects a changed %s rather than treating the old quote as current", async scenario => {
    context.api.fetchJson.mockResolvedValue({ scope: { ...selectedText.scope, actor_id: scenario === "owner" ? "other" : "actor" },
      source: { series_id: "course", video_id: "lesson", source_kind: "ai_summary", source_version: scenario === "version" ? 5 : 4,
        content_version: digest, title: "通信条件", note_id: null } });
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    expect(await screen.findByText(scenario === "owner" ? /账号、课节或对话已切换/ : /正文已更新/)).toBeVisible();
    expect(calls.save).not.toHaveBeenCalled();
  });

  it("waits for conversation recovery before touching its draft", async () => {
    render(<PageHarness recoveryLoading />);
    fireEvent.click(screen.getByRole("button", { name: "准备选段问题" }));
    expect(await screen.findByText(/仍在处理或恢复/)).toBeVisible();
    expect(calls.save).not.toHaveBeenCalled();
    expect(context.api.fetchJson).not.toHaveBeenCalled();
  });
});
