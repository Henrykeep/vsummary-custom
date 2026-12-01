import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { useWorkspaceNavigationGuard } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";
import { readWorkspaceLocation, writeWorkspaceLocation } from "@workspace/workspace/model/workspaceLocation";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, owner: null, editor: {}, confirmations: [] }));
const calls = vi.hoisted(() => ({ select: vi.fn(), generate: vi.fn() }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: () => ({ owner: runtime.owner }) }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => <div>课节列表</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({ WorkspaceLibraryHomePane: () => <div>课程库首页</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceConfirmDialog", () => ({ WorkspaceConfirmDialog: ({ open, title, description, onConfirm, onCancel }) => {
  if (!open) return null;
  runtime.confirmations.push(onConfirm);
  return createPortal(<div role="dialog" aria-label={title}><p>{description}</p>
    <button onClick={onConfirm}>确认测试导航</button><button onClick={onCancel}>取消测试导航</button></div>, document.body);
} }));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({ WorkspaceVideoScopePane: ({ page, panelToolId, practiceEntry }) => {
  const marker = useWorkspaceNavigationGuard(runtime.editor.dirty, { pending: runtime.editor.pending });
  const guard = <div {...marker} aria-label="当前编辑标记" />;
  return <section>
    {runtime.editor.portal ? createPortal(guard, document.body) : guard}
    <p data-testid="current-position">{page.shell.activeSeries?.id}/{page.shell.selectedVideo?.id}/{panelToolId}</p>
    {practiceEntry ? <p data-testid="strict-entry">{practiceEntry.issueId}/{practiceEntry.questionId}/{practiceEntry.attemptId ?? "none"}/{practiceEntry.sourceVersion}/{practiceEntry.revision}</p> : null}
    <button onClick={() => page.actions.openPracticeIssueEntry(entry(2))}>打开同课另一条核对记录</button>
    <button onClick={() => page.actions.openPracticeIssueEntry(entry(1))}>打开同课原核对记录</button>
  </section>;
} }));

const owner = { workspace_id: "workspace", actor_id: "student" };
const uuid = value => `20000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const library = { workspace: { id: "workspace" }, series: [
  { id: "course-a", title: "课程A", videos: [{ id: "lesson-a", title: "第一课", processed: true }] },
  { id: "course-b", title: "课程B", videos: [{ id: "lesson-b", title: "第二课", processed: true }] },
] };

function entry(index = 1) {
  return { strict: true, scope: owner, seriesId: "course-b", videoId: "lesson-b", setId: uuid(100), questionId: uuid(200 + index),
    attemptId: index === 1 ? null : uuid(300), sourceVersion: 3, issueId: uuid(index), mode: "history" };
}

function summary() {
  const saved = entry();
  return { id: saved.issueId, set_id: saved.setId, question_id: saved.questionId, attempt_id: saved.attemptId, series_id: saved.seriesId,
    video_id: saved.videoId, source_version: saved.sourceVersion, target: "question", state: "pending", version: 1,
    reason: "核对这道题的适用条件。", created_at: "2026-11-22T10:00:00.000001Z", updated_at: "2026-11-22T10:00:00.000001Z",
    resolution_authority: "self", reference_visible: false, series_title: "课程B", video_title: "第二课", practice_title: "原练习",
    question_excerpt: "需要核对的原题", question_type: "short_answer", question_number: 21 };
}

function storage(tool = "overview") {
  const values = new Map([["video-include.workspace-presentation", JSON.stringify({ mode: "focus", tools: { video: tool, series: "series-overview" } })]]);
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function api() {
  return { resourceUrl: path => `http://workspace.test${path}`, loadPracticeIssueInbox: vi.fn(query => Promise.resolve({ scope: owner,
    items: [{ ...summary(), state: query.state === "all" ? "pending" : query.state }], limit: 20, has_more: false, next_cursor: null })),
  generateVideoPractice: calls.generate, submitPracticeAttempt: calls.generate };
}

function Harness({ currentOwner = owner, currentApi, practiceStorage, preferences, editor = {} }) {
  runtime.api = currentApi;
  runtime.host = { storage: practiceStorage, features: { mediaPreview: false } };
  runtime.owner = currentOwner;
  runtime.editor = editor;
  const [selection, setSelection] = useState({ seriesId: "course-a", videoId: "lesson-a" });
  const page = useMemo(() => {
    const activeSeries = library.series.find(course => course.id === selection.seriesId);
    const selectedVideo = activeSeries?.videos.find(video => video.id === selection.videoId);
    return { shell: { state: { preferenceStorage: preferences }, ui: {}, library, activeSeries, selectedVideo,
      selectedContextType: selectedVideo ? "video" : "series", tools: {} }, generation: {}, chat: { messages: [], sessions: [] },
    actions: { selectVideo: (seriesId, videoId) => { calls.select(seriesId, videoId); setSelection({ seriesId, videoId }); },
      selectSeries: seriesId => setSelection({ seriesId, videoId: null }), enterLibraryHome: () => setSelection({ seriesId: null, videoId: null }),
      generateVideo: calls.generate, refreshLibrary: vi.fn() } };
  }, [selection, preferences]);
  return <WorkspacePage page={page} />;
}

function setup(changes = {}) {
  const props = { currentApi: api(), practiceStorage: storage(), preferences: storage(), ...changes };
  const view = render(<Harness {...props} />);
  return { ...view, props, update: change => view.rerender(<Harness {...props} {...change} />) };
}

async function openInbox() {
  fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "练习疑问" }));
  return screen.findByRole("button", { name: "查看第 21 题核对记录：第二课" });
}

function pop(position, target) {
  act(() => {
    window.history.replaceState({ cookieWorkspaceLocation: position }, "", writeWorkspaceLocation(window.location.href, target));
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  runtime.confirmations = [];
});

describe("actual Page private learning route", () => {
  it("consumes a legacy lesson link through the unified Page flow", async () => {
    window.history.replaceState(null, "", "/?series=course-b&video=lesson-b&tool=ai-summary");
    setup();
    await waitFor(() => expect(screen.getByTestId("current-position")).toHaveTextContent("course-b/lesson-b/ai-summary"));
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-b", "lesson-b");
    expect(calls.generate).not.toHaveBeenCalled();
  });

  it("waits for authoritative identity before opening an exact historical URL", async () => {
    window.history.replaceState(null, "", writeWorkspaceLocation("/", { kind: "content", seriesId: "course-b", videoId: "lesson-b", toolId: "practice", practiceEntry: entry() }));
    const view = setup({ currentOwner: null });
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strict-entry")).not.toBeInTheDocument();
    view.update({ currentOwner: owner });
    expect(await screen.findByTestId("strict-entry")).toHaveTextContent(`${uuid(1)}/${uuid(201)}/none/3/`);
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-b", "lesson-b");
    expect(calls.generate).not.toHaveBeenCalled();
  });

  it("fails a malformed private URL without treating it as a normal lesson link", async () => {
    window.history.replaceState(null, "", "/?series=course-b&video=lesson-b&tool=practice&practice_source=3");
    setup();
    expect(await screen.findByText(/学习链接的编号或参数不完整/)).toBeInTheDocument();
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strict-entry")).not.toBeInTheDocument();
    expect(calls.generate).not.toHaveBeenCalled();
  });

  it("opens a cross-course original record and returns to its filters and exact focused row", async () => {
    const view = setup();
    await openInbox();
    fireEvent.click(screen.getByRole("button", { name: "全部记录" }));
    const row = await screen.findByRole("button", { name: "查看第 21 题核对记录：第二课" });
    await act(async () => fireEvent.click(row));
    expect(await screen.findByTestId("strict-entry")).toHaveTextContent(`${uuid(1)}/${uuid(201)}/none/3/`);
    expect(readWorkspaceLocation(window.location.href)).toMatchObject({ practiceEntry: { issueId: uuid(1), attemptId: null, sourceVersion: 3 } });
    fireEvent.click(screen.getByRole("button", { name: "返回练习疑问" }));
    const returned = await screen.findByRole("button", { name: "查看第 21 题核对记录：第二课" });
    expect(screen.getByRole("button", { name: "全部记录" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(returned).toHaveFocus());
    expect(view.props.currentApi.loadPracticeIssueInbox.mock.lastCall[0].state).toBe("all");
    expect(calls.generate).not.toHaveBeenCalled();
  });

  it.each(["currentOwner", "currentApi", "practiceStorage"])("invalidates a held dirty confirmation after %s replacement with preferences unchanged", async field => {
    const view = setup({ preferences: storage("notes"), editor: { dirty: true, portal: true } });
    const row = await openInbox();
    await act(async () => fireEvent.click(row));
    expect(runtime.confirmations.length).toBeGreaterThan(0);
    const confirm = runtime.confirmations.at(-1);
    const replacement = field === "currentOwner" ? { ...owner, actor_id: "other" } : field === "currentApi" ? api() : storage();
    await act(async () => view.update({ [field]: replacement, editor: { dirty: true, portal: true } }));
    await act(async () => confirm());
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strict-entry")).not.toBeInTheDocument();
  });

  it("does not commit an old list click after the filters change behind its confirmation", async () => {
    setup({ preferences: storage("notes"), editor: { dirty: true } });
    const row = await openInbox();
    await act(async () => fireEvent.click(row));
    const confirm = runtime.confirmations.at(-1);
    fireEvent.click(screen.getByRole("button", { name: "全部记录" }));
    await screen.findByRole("button", { name: "查看第 21 题核对记录：第二课" });
    act(() => confirm());
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.queryByTestId("strict-entry")).not.toBeInTheDocument();
  });

  it("blocks a pending portal submission even when its original editor is outside the Page root", async () => {
    setup({ editor: { pending: true, portal: true } });
    const row = await openInbox();
    await act(async () => fireEvent.click(row));
    expect(await screen.findByRole("dialog", { name: "内容正在保存" })).toBeInTheDocument();
    act(() => runtime.confirmations.at(-1)());
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.generate).not.toHaveBeenCalled();
  });
});

describe("actual Page context across browser history", () => {
  it.each(["tool", "issue", "issue-aba"])("keeps a newer same-lesson %s route instead of accepting a delayed older pop", async change => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    setup();
    const firstPosition = window.history.state.cookieWorkspaceLocation;
    const firstTarget = readWorkspaceLocation(window.location.href);
    const row = await openInbox();
    await act(async () => fireEvent.click(row));
    const currentPosition = window.history.state.cookieWorkspaceLocation;
    const currentTarget = readWorkspaceLocation(window.location.href);
    pop(firstPosition, firstTarget);
    pop(currentPosition, currentTarget);
    expect(go).toHaveBeenLastCalledWith(firstPosition.index - currentPosition.index);
    if (change === "tool") {
      fireEvent.click(screen.getByRole("tab", { name: "笔记", exact: true }));
    }
    else {
      fireEvent.click(screen.getByRole("button", { name: "打开同课另一条核对记录" }));
      if (change === "issue-aba") fireEvent.click(screen.getByRole("button", { name: "打开同课原核对记录" }));
    }
    const newerText = screen.getByTestId("current-position").textContent;
    const newerEntry = screen.queryByTestId("strict-entry")?.textContent;
    calls.select.mockClear();
    pop(firstPosition, firstTarget);
    expect(screen.getByTestId("current-position")).toHaveTextContent(newerText);
    expect(screen.queryByTestId("strict-entry")?.textContent).toBe(newerEntry);
    expect(calls.select).not.toHaveBeenCalled();
    expect(go).toHaveBeenLastCalledWith(currentPosition.index - firstPosition.index);
    go.mockRestore();
  });

  it("rechecks a newly pending save between accepted discard and destination pop", async () => {
    const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
    const view = setup();
    const firstPosition = window.history.state.cookieWorkspaceLocation;
    const firstTarget = readWorkspaceLocation(window.location.href);
    const row = await openInbox();
    await act(async () => fireEvent.click(row));
    const currentPosition = window.history.state.cookieWorkspaceLocation;
    const currentTarget = readWorkspaceLocation(window.location.href);
    view.update({ editor: { dirty: true, portal: true } });
    pop(firstPosition, firstTarget);
    pop(currentPosition, currentTarget);
    act(() => runtime.confirmations.at(-1)());
    view.update({ editor: { dirty: true, pending: true, portal: true } });
    calls.select.mockClear();
    pop(firstPosition, firstTarget);
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.getByTestId("strict-entry")).toHaveTextContent(uuid(1));
    expect(await screen.findByRole("dialog", { name: "内容正在保存" })).toBeInTheDocument();
    expect(go).toHaveBeenLastCalledWith(currentPosition.index - firstPosition.index);
    go.mockRestore();
  });
});
