import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { readWorkspaceLocation } from "@workspace/workspace/model/workspaceLocation";

const OWNER = { workspace_id: "ws-1", actor_id: "actor-1" };
const SET_A_1 = "00000000-0000-4000-8000-000000000011";
const SET_A_2 = "00000000-0000-4000-8000-000000000012";
const SET_DELETED = "00000000-0000-4000-8000-000000000099";

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

const runtime = vi.hoisted(() => ({
  host: { features: { mediaPreview: false }, storage: null },
  readerPreferences: { scope: null, applied: { font_size: 15, line_height: 1.75, line_width_px: 720 } },
  setReaderOwner: vi.fn(),
  api: {
    baseUrl: "http://localhost:4173",
    resourceUrl: (value) => value,
    loadVideoPractice: vi.fn(),
    loadPracticeSet: vi.fn(),
    loadPracticeAttempt: vi.fn(),
    deletePracticeSet: vi.fn(),
  },
}));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({
  useLearningProgress: () => ({
    enabled: false,
    current: null,
    owner: OWNER,
    resume: null,
    resumeLoading: false,
    resumeError: "",
  }),
}));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content }) => <p>{content}</p>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => <div>课节列表</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => <section aria-label="课程库首页">课程库首页</section>,
}));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({
  WorkspaceChatPanel: () => null,
  WorkspaceChatSessionManager: () => null,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));

const library = {
  workspace: { id: OWNER.workspace_id, title: "测试工作区" },
  series: [
    { id: "course-a", title: "课程 A", videos: [{ id: "lesson-a", title: "课节 A1", processed: true, durationSeconds: 300 }] },
    { id: "course-b", title: "课程 B", videos: [{ id: "lesson-b", title: "课节 B1", processed: true, durationSeconds: 300 }] },
  ],
};

const notesByLesson = {
  "course-a/lesson-a": {
    seriesId: "course-a",
    videoId: "lesson-a",
    notes: [
      { id: "note-a-1", title: "A 课笔记一", content: "A 课第一条正文", source: "manual", version: 1, createdAt: "2026-12-01T01:00:00Z", updatedAt: "2026-12-01T01:00:00Z" },
      { id: "note-a-2", title: "A 课笔记二", content: "A 课第二条正文", source: "manual", version: 1, createdAt: "2026-12-01T02:00:00Z", updatedAt: "2026-12-01T02:00:00Z" },
    ],
  },
  "course-b/lesson-b": {
    seriesId: "course-b",
    videoId: "lesson-b",
    notes: [
      { id: "note-b-1", title: "B 课笔记一", content: "B 课第一条正文", source: "manual", version: 1, createdAt: "2026-12-01T03:00:00Z", updatedAt: "2026-12-01T03:00:00Z" },
    ],
  },
};

function createHistoryEmulator() {
  const entries = [{ state: window.history.state, url: window.location.href }];
  let cursor = 0;
  const origPush = window.history.pushState.bind(window.history);
  const origReplace = window.history.replaceState.bind(window.history);

  vi.spyOn(window.history, "pushState").mockImplementation((state, title, url) => {
    const resolved = new URL(String(url), window.location.href).href;
    entries.splice(cursor + 1);
    entries.push({ state, url: resolved });
    cursor = entries.length - 1;
    origReplace(state, title, resolved);
  });

  vi.spyOn(window.history, "replaceState").mockImplementation((state, title, url) => {
    const resolved = url ? new URL(String(url), window.location.href).href : window.location.href;
    entries[cursor] = { state, url: resolved };
    origReplace(state, title, resolved);
  });

  vi.spyOn(window.history, "go").mockImplementation((delta) => {
    const next = cursor + delta;
    if (next < 0 || next >= entries.length) return;
    cursor = next;
    const entry = entries[cursor];
    origReplace(entry.state, "", entry.url);
    queueMicrotask(() => {
      act(() => {
        window.dispatchEvent(new PopStateEvent("popstate", { state: entry.state }));
      });
    });
  });

  return {
    back: () => window.history.go(-1),
    forward: () => window.history.go(1),
    get entries() { return entries; },
    get cursor() { return cursor; },
  };
}

function Harness({ initialSelection = { seriesId: "course-a", videoId: "lesson-a" }, initialTool = "overview", onUpdateNote = vi.fn() }) {
  const [selection, setSelection] = useState(initialSelection);
  const [prefStorage] = useState(() => createMemoryStorage({
    "video-include.workspace-presentation": JSON.stringify({ mode: "focus", tools: { video: initialTool, series: "series-overview" } }),
  }));
  const activeSeries = library.series.find((series) => series.id === selection?.seriesId) ?? null;
  const selectedVideo = activeSeries?.videos.find((video) => video.id === selection?.videoId) ?? null;
  const key = activeSeries && selectedVideo ? `${activeSeries.id}/${selectedVideo.id}` : null;
  const page = {
    shell: {
      state: { preferenceStorage: prefStorage, error: "" },
      ui: {},
      library,
      activeSeries,
      selectedVideo,
      selectedContextType: selectedVideo ? "video" : activeSeries ? "series" : null,
      tools: { overview: { generated: true }, notes: { available: true }, practice: { available: true } },
      summary: { overview: "本课概览内容", chapters: [] },
      notes: key ? notesByLesson[key] : { notes: [] },
      citationFocus: null,
    },
    generation: { notesLoading: false, savingNote: false },
    chat: { messages: [], sessions: [], drawerOpen: false, closeDrawer: vi.fn(), toggleDrawer: vi.fn() },
    actions: {
      selectVideo: (seriesId, videoId) => setSelection({ seriesId, videoId }),
      selectSeries: (seriesId) => setSelection({ seriesId, videoId: null }),
      enterLibraryHome: () => setSelection(null),
      updateNote: (noteId, payload) => onUpdateNote({ seriesId: selection?.seriesId, videoId: selection?.videoId, noteId, payload }),
      createNote: vi.fn().mockResolvedValue(true),
      deleteNote: vi.fn(),
      generateVideo: vi.fn(),
      refreshLibrary: vi.fn(),
      clearError: vi.fn(),
    },
  };
  return <WorkspacePage page={page} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  runtime.host.storage = createMemoryStorage();
  runtime.readerPreferences.scope = OWNER;
  window.history.replaceState(null, "", "/");
  runtime.api.loadVideoPractice.mockImplementation(async (seriesId, videoId) => {
    if (seriesId === "course-a" && videoId === "lesson-a") {
      return {
        scope: OWNER,
        supported_question_types: ["short_answer"],
        sets: [
          { id: SET_A_1, title: "A 课第一组练习", question_count: 1, status: "succeeded", source_version: 1 },
          { id: SET_A_2, title: "A 课第二组练习", question_count: 1, status: "succeeded", source_version: 1 },
        ],
      };
    }
    return { scope: OWNER, supported_question_types: ["short_answer"], sets: [] };
  });
  runtime.api.loadPracticeSet.mockImplementation(async (seriesId, videoId, setId) => ({
    id: setId,
    scope: OWNER,
    series_id: seriesId,
    video_id: videoId,
    title: setId === SET_A_2 ? "A 课第二组练习" : "A 课第一组练习",
    status: "succeeded",
    source_version: 1,
    attempts: [],
    questions: [{ id: `q-${setId}`, prompt: setId === SET_A_2 ? "第二组题目正文" : "第一组题目正文", type: "short_answer", max_score: 10 }],
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("shareable learning locations, history navigation, and scope safety", () => {
  it("opens a copied note URL directly and copies the exact shareable location link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    window.history.replaceState(null, "", "/?series=course-a&video=lesson-a&tool=notes&note=note-a-2");

    render(<Harness initialSelection={null} />);

    expect(await screen.findByRole("heading", { name: "A 课笔记二" })).toBeVisible();
    expect(readWorkspaceLocation(window.location.href)).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "notes",
      noteId: "note-a-2",
    });

    fireEvent.click(screen.getByRole("button", { name: "复制当前学习位置链接" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(readWorkspaceLocation(writeText.mock.calls[0][0])).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "notes",
      noteId: "note-a-2",
    });
  });

  it("returns to previous learning locations on browser Back/Forward without losing unsaved note drafts", async () => {
    const history = createHistoryEmulator();
    render(<Harness initialSelection={{ seriesId: "course-a", videoId: "lesson-a" }} initialTool="notes" />);

    const noteButton = await screen.findByRole("button", { name: /A 课笔记一/ });
    fireEvent.click(noteButton);
    expect(await screen.findByRole("heading", { name: "A 课笔记一" })).toBeVisible();
    await waitFor(() => expect(readWorkspaceLocation(window.location.href)).toMatchObject({ toolId: "notes", noteId: "note-a-1" }));

    // Enter edit mode and type an unsaved draft
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByRole("textbox", { name: "笔记正文" });
    fireEvent.change(editor, { target: { value: "尚未保存的草稿内容" } });

    // Browser Back should trigger the existing single confirmation dialog and preserve the draft on cancel
    act(() => history.back());
    const dialog = await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "笔记正文" })).toHaveValue("尚未保存的草稿内容");
    expect(readWorkspaceLocation(window.location.href)).toMatchObject({ toolId: "notes", noteId: "note-a-1" });

    // Trigger Back again and confirm discard -> returns to notes list inside the app
    act(() => history.back());
    const secondDialog = await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    fireEvent.click(within(secondDialog).getByRole("button", { name: "放弃修改并离开" }));
    expect(await screen.findByRole("heading", { name: "全部笔记" })).toBeVisible();
    await waitFor(() => expect(readWorkspaceLocation(window.location.href)).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "notes",
    }));

    // Browser Forward re-opens the exact note detail
    act(() => history.forward());
    expect(await screen.findByRole("heading", { name: "A 课笔记一" })).toBeVisible();
  });

  it("shows a clear empty state for deleted notes and cleans the URL when dismissed", async () => {
    window.history.replaceState(null, "", "/?series=course-a&video=lesson-a&tool=notes&note=deleted-note-99");
    render(<Harness initialSelection={null} />);

    const missing = await screen.findByRole("status", { name: "未找到链接指向的笔记" });
    expect(missing).toHaveTextContent("这条笔记已删除或不在当前课节");
    expect(screen.queryByRole("heading", { name: "A 课笔记一" })).not.toBeInTheDocument();

    fireEvent.click(within(missing).getByRole("button", { name: "返回笔记列表" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "未找到链接指向的笔记" })).not.toBeInTheDocument());
    await waitFor(() => expect(readWorkspaceLocation(window.location.href)).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "notes",
    }));
  });

  it("opens an exact practice_record URL and renders a clear missing state for deleted practice records", async () => {
    window.history.replaceState(null, "", `/?series=course-a&video=lesson-a&tool=practice&practice_record=${SET_A_2}`);
    const view = render(<Harness initialSelection={null} />);

    expect(await screen.findByText("第二组题目正文")).toBeVisible();
    expect(readWorkspaceLocation(window.location.href)).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "practice",
      practiceRecordId: SET_A_2,
    });
    view.unmount();

    runtime.host.storage = createMemoryStorage();
    window.history.replaceState(null, "", `/?series=course-a&video=lesson-a&tool=practice&practice_record=${SET_DELETED}`);
    render(<Harness initialSelection={null} />);

    const missingPractice = await screen.findByRole("status", { name: "未找到链接指向的练习记录" });
    expect(missingPractice).toHaveTextContent("这条练习记录已删除或不在当前课节");
    expect(screen.queryByText("第一组题目正文")).not.toBeInTheDocument();

    fireEvent.click(within(missingPractice).getByRole("button", { name: "查看当前课节练习" }));
    expect(await screen.findByText("第一组题目正文")).toBeVisible();

    // Selecting another practice set updates the shareable URL with practice_record
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: SET_A_2 } });
    expect(await screen.findByText("第二组题目正文")).toBeVisible();
    await waitFor(() => expect(readWorkspaceLocation(window.location.href)).toEqual({
      kind: "content",
      seriesId: "course-a",
      videoId: "lesson-a",
      toolId: "practice",
      practiceRecordId: SET_A_2,
    }));
  });

  it("rejects deleted course URLs cleanly and never writes a Course A note into Course B", async () => {
    const onUpdateNote = vi.fn().mockResolvedValue(true);
    // Case 1: Course A's note ID placed on Course B's URL -> Course B shows missing state, never opens or writes Course B's notes
    window.history.replaceState(null, "", "/?series=course-b&video=lesson-b&tool=notes&note=note-a-1");
    const firstRender = render(<Harness initialSelection={{ seriesId: "course-b", videoId: "lesson-b" }} onUpdateNote={onUpdateNote} />);

    const missing = await screen.findByRole("status", { name: "未找到链接指向的笔记" });
    expect(missing).toHaveTextContent("这条笔记已删除或不在当前课节");
    expect(screen.queryByRole("heading", { name: "A 课笔记一" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "B 课笔记一" })).not.toBeInTheDocument();
    expect(onUpdateNote).not.toHaveBeenCalled();
    firstRender.unmount();

    // Case 2: Course A's link opened while starting on Course B -> switches strictly to Course A before any write
    window.history.replaceState(null, "", "/?series=course-a&video=lesson-a&tool=notes&note=note-a-1");
    const secondRender = render(<Harness initialSelection={{ seriesId: "course-b", videoId: "lesson-b" }} onUpdateNote={onUpdateNote} />);
    expect(await screen.findByRole("heading", { name: "A 课笔记一" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "笔记正文" }), { target: { value: "只在 A 课更新" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(onUpdateNote).toHaveBeenCalledTimes(1));
    expect(onUpdateNote).toHaveBeenCalledWith(expect.objectContaining({
      seriesId: "course-a",
      videoId: "lesson-a",
      noteId: "note-a-1",
    }));
    secondRender.unmount();

    // Case 3: Deleted course URL -> shows clear alert and does not generate
    window.history.replaceState(null, "", "/?series=deleted-course&video=deleted-lesson&tool=overview");
    render(<Harness initialSelection={null} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("这份资料暂不在当前课程库");
  });
});
