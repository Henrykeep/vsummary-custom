import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { WorkspaceReadingMarksTutorial } from "@workspace/workspace/ui/views/WorkspaceReadingMarksTutorial";
import { findSavedNavigationTarget, savedReadingMarkNavigation, savedSearchNavigation, savedTaskNavigation } from "@workspace/workspace/model/savedContentNavigation";

const runtime = vi.hoisted(() => ({ host: { features: { mediaPreview: true } }, api: {
  resourceUrl: value => value, fetchJson: vi.fn(), loadJobs: vi.fn(), loadReviewQueue: vi.fn(), loadPracticeIssueInbox: vi.fn(), searchWorkspace: vi.fn(), loadWorkspaceSearchSourcePreview: vi.fn(),
} }));
const calls = vi.hoisted(() => ({ select: vi.fn(), citation: vi.fn(), mutate: vi.fn(), home: vi.fn() }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: () => ({
  enabled: false, current: null, owner: null, resume: null, resumeLoading: false, resumeError: "",
}) }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({ WorkspaceLibraryPanel: () => <div>课节列表</div> }));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({ WorkspaceLibraryHomePane: ({ library: courseLibrary, learningTools }) =>
  <section aria-label="课程库首页"><p>课程库首页</p>{courseLibrary.series.length ? learningTools : null}</section> }));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({
  WorkspaceVideoScopePane: ({ page, panelToolId, practiceEntry, readingTarget, onOpenSearchSourcePreview, onOpenReadingMarks, readingGuideRequest }) => {
    const [draft, setDraft] = useState("");
    return <section data-workspace-unsaved-edits={panelToolId === "notes" && draft ? "true" : undefined}>
      <p>当前内容：{page.shell.activeSeries?.id}/{page.shell.selectedVideo?.id}/{panelToolId}</p>
      {readingGuideRequest ? <p>本课摘录引导已开启</p> : null}
      {onOpenReadingMarks ? <button onClick={onOpenReadingMarks}>打开本课摘录</button> : null}
      {panelToolId === "notes" ? <input aria-label="当前笔记草稿" value={draft} onChange={event => setDraft(event.target.value)} /> : null}
      {practiceEntry ? <p>练习入口：{practiceEntry.setId}/{practiceEntry.attemptId ?? "草稿"}/{practiceEntry.mode}/{practiceEntry.questionId ?? ""}</p> : null}
      {readingTarget ? <p>阅读入口：{readingTarget.sourceKind}/{readingTarget.anchor ?? ""}/{readingTarget.noteId ?? ""}</p> : null}
      {readingTarget?.searchResult ? <button onClick={() => onOpenSearchSourcePreview(readingTarget.searchResult, readingTarget.searchQuery)}>查看保存原文字段</button> : null}
    </section>;
  },
}));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));
vi.mock("@workspace/workspace/ui/WorkspaceSearchSourcePreview", () => ({ WorkspaceSearchSourcePreview: ({ result, query }) => <section aria-label="原文字段窗口">{result.id}/{query}</section> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceReadingMarksDialog", () => ({ WorkspaceReadingMarksDialog: ({ onStartReading, startReadingLabel, onClose }) =>
  <section role="dialog" aria-label="摘录与书签"><WorkspaceReadingMarksTutorial onStartReading={onStartReading}
    startReadingLabel={startReadingLabel} onClose={onClose} /></section> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceTaskCenter", () => ({ WorkspaceTaskCenter: ({ onOpenResource, onStartLearning, startLearningLabel }) => <>
  <button onClick={onStartLearning}>{startLearningLabel}</button>
  <button onClick={() => onOpenResource({ seriesId: "course-b", videoId: "lesson-b", task: {
    operation: "grade_video_practice", status: "succeeded", result_reference: { set_id: "saved-set", attempt_id: "saved-attempt" },
  } })}>打开任务的原结果</button></> }));
vi.mock("@workspace/workspace/ui/views/WorkspaceReviewQueue", () => ({ WorkspaceReviewQueue: ({ onOpenPractice, onOpenCitationReference, onStartPractice, startPracticeLabel }) => <>
  <button onClick={onStartPractice}>{startPracticeLabel}</button>
  <button onClick={() => onOpenPractice({ seriesId: "course-b", videoId: "lesson-b", setId: "review-set", attemptId: "review-attempt", mode: "history", questionId: "question-2" })}>查看复习原题</button>
  <button onClick={() => onOpenCitationReference({ seriesId: "course-b", videoId: "lesson-b", seconds: 390, endSeconds: 402 })}>查看复习原文</button>
</> }));
vi.mock("@workspace/workspace/ui/views/WorkspacePracticeIssueInbox", () => ({ WorkspacePracticeIssueInbox: ({ onStartPractice, startPracticeLabel }) =>
  <section role="dialog" aria-label="练习疑问"><button onClick={onStartPractice}>{startPracticeLabel}</button></section> }));
vi.mock("@workspace/workspace/ui/WorkspaceSearchDialog", () => ({ WorkspaceSearchDialog: ({ onSelect, initialQuery, initialPage }) => <>
  <p>检索条件：{initialQuery}/{initialPage}</p>
  <button onClick={() => onSelect({ id: "source", series_id: "course-b", video_id: "lesson-b", source_kind: "ai_summary", anchor: "topic-2", excerpt: "课程末尾内容", source_version: 4,
    reference: { field: "content", match_offset: 20000, excerpt_offset: 19960 } }, { query: "课程末尾", page: 2 })}>打开全文命中</button>
</> }));

const library = { workspace: { id: "workspace" }, series: [
  { id: "course-a", title: "课程A", videos: [{ id: "lesson-a", title: "第一课", processed: true }] },
  { id: "course-b", title: "课程B", videos: [{ id: "lesson-b", title: "第二课", processed: true }] },
] };

function memoryStorage(tool, studioLayout = null) {
  const values = new Map([["video-include.workspace-presentation", JSON.stringify({ mode: studioLayout ? "split" : "focus", tools: { video: tool, series: "series-overview" } })]]);
  if (studioLayout) values.set("video-include.workspace-layout:video", JSON.stringify({ version: 2, studioLayout,
    panelTools: {}, sidebarWidth: 300, chatDrawerWidth: 420 }));
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function PageHarness({ tool = "overview", courseLibrary = library, initialSelection = { seriesId: "course-a", videoId: "lesson-a" },
  summary = null, aiSummary = null, panels = {}, studioLayout = null }) {
  const [selection, setSelection] = useState(initialSelection);
  const [storage] = useState(() => memoryStorage(tool, studioLayout));
  const [citationFocus, setCitationFocus] = useState(null);
  const activeSeries = courseLibrary.series.find(series => series.id === selection?.seriesId);
  const selectedVideo = activeSeries?.videos.find(video => video.id === selection?.videoId);
  const page = { shell: { state: { preferenceStorage: storage }, ui: {}, library: courseLibrary, activeSeries, selectedVideo,
    selectedContextType: selectedVideo ? "video" : activeSeries ? "series" : null, tools: {}, citationFocus, summary, aiSummary },
    generation: {}, chat: { messages: [], sessions: [], openCitationReference: reference => {
      calls.citation({ seriesId: selection.seriesId, videoId: selection.videoId, reference });
      setCitationFocus({ ...reference });
    } }, actions: { selectVideo: (seriesId, videoId) => { calls.select(seriesId, videoId); setSelection({ seriesId, videoId }); },
      enterLibraryHome: () => { calls.home(); setSelection(null); }, generateVideo: calls.mutate, refreshLibrary: vi.fn() } };
  return <WorkspacePage page={page} panels={panels} />;
}

function ImportFixture({ request }) {
  return <section aria-label="课程导入"><p>导入方式：{request.mode}</p></section>;
}

async function openMarksFromToolbar() {
  fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "摘录与书签" }));
  return screen.findByRole("dialog", { name: "摘录与书签" });
}

async function completeMarksTutorial() {
  const dialog = await screen.findByRole("dialog", { name: "摘录与书签" });
  fireEvent.click(within(dialog).getByRole("button", { name: "选中这句示例" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "保存示例摘录" }));
  expect(within(dialog).queryByText("示例练习完成")).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "回看示例原文" }));
  expect(within(dialog).getByRole("status")).toHaveTextContent("示例练习完成");
  return dialog;
}

let forbiddenFetch;

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
  runtime.api.fetchJson.mockImplementation(() => { throw new Error("Navigation tests must not access application APIs."); });
  forbiddenFetch = vi.fn(() => { throw new Error("Navigation tests must not use real network requests."); });
  vi.stubGlobal("fetch", forbiddenFetch);
});

afterEach(() => {
  try {
    cleanup();
    expect(forbiddenFetch).not.toHaveBeenCalled();
    expect(runtime.api.fetchJson).not.toHaveBeenCalled();
    expect(calls.mutate).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("saved content navigation helpers", () => {
  it("maps saved practice feedback to its own attempt without starting generation", () => {
    expect(savedTaskNavigation({ videoId: "video", task: { operation: "grade_video_practice", status: "succeeded", result_reference: { set_id: "set", attempt_id: "attempt" } } }))
      .toMatchObject({ toolId: "practice", practiceEntry: { setId: "set", attemptId: "attempt", mode: "history" } });
    expect(savedTaskNavigation({ videoId: "video", task: { operation: "download_linked_video" } }, false).toolId).toBe("overview");
    expect(savedTaskNavigation({ seriesId: "course", task: { operation: "generate_series_mindmap" } }).toolId).toBe("series-mindmap");
  });

  it("keeps full-text source offsets and rejects a mismatched declared course", () => {
    const result = { series_id: "course-b", video_id: "lesson-b", source_kind: "transcript", start_ms: 390000, end_ms: 402000, source_version: 5,
      excerpt: "原文", reference: { field: "segments.text", ordinal: 20, segment_id: "segment", part_id: "segment", match_offset: 70000, excerpt_offset: 69940 } };
    const target = savedSearchNavigation(result, "原文");
    expect(target.reference).toMatchObject({ seconds: 390, endSeconds: 402 });
    expect(target.readingReference).toMatchObject({ sourceVersion: 5, ordinal: 20, matchOffset: 70000, segmentId: "segment" });
    expect(target.readingReference).toMatchObject({ searchResult: result, searchQuery: "原文", partId: "segment" });
    expect(findSavedNavigationTarget(library, { videoId: "lesson-b" })?.series.id).toBe("course-b");
    expect(findSavedNavigationTarget(library, { seriesId: "course-a", videoId: "lesson-b" })).toBeNull();
  });

  it("keeps the original bookmark version and maps each saved source to its own reader", () => {
    const reference = { seriesId: "course-b", videoId: "lesson-b", sourceKind: "manual_note", noteId: "note", sourceStatus: "changed", sourceVersion: 3 };
    expect(savedReadingMarkNavigation(reference)).toMatchObject({ toolId: "notes", readingReference: reference, reference: null });
    expect(savedReadingMarkNavigation({ ...reference, sourceKind: "transcript", startSeconds: 390, endSeconds: 402, matchedText: "原文" }))
      .toMatchObject({ toolId: "overview", reference: { videoId: "lesson-b", seconds: 390, endSeconds: 402, matchedText: "原文" } });
  });
});

describe("global learning entry integration", () => {
  it("returns keyboard focus to the persistent menu trigger after closing a learning dialog", async () => {
    render(<PageHarness />);
    const trigger = screen.getByRole("button", { name: "更多应用操作" });
    vi.spyOn(trigger, "getClientRects").mockReturnValue([new DOMRect(0, 0, 36, 36)]);
    fireEvent.click(trigger);
    const entry = await screen.findByRole("menuitem", { name: "复习安排" });
    entry.focus();
    fireEvent.click(entry);
    const dialog = await screen.findByRole("dialog", { name: "复习安排" });
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭", exact: true }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("returns to the home shortcut when it opened the learning dialog", async () => {
    render(<PageHarness initialSelection={null} />);
    const trigger = await screen.findByRole("button", { name: "复习安排", exact: true });
    vi.spyOn(trigger, "getClientRects").mockReturnValue([new DOMRect(0, 0, 100, 40)]);
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "复习安排" });
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭", exact: true }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it.each(["复习安排", "练习疑问"])("takes %s guidance to the current lesson and back without selecting a historical attempt", async label => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    fireEvent.click(await screen.findByRole("button", { name: "去本课练习" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/practice")).toBeVisible();
    expect(screen.queryByText(/练习入口：/)).not.toBeInTheDocument();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
    fireEvent.click(screen.getByRole("button", { name: `返回${label}` }));
    await waitFor(() => expect(screen.getByRole("button", { name: "去本课练习" })).toBeVisible());
  });

  it("protects an unsaved note when the guide starts a practice session", async () => {
    render(<PageHarness tool="notes" />);
    fireEvent.change(screen.getByLabelText("当前笔记草稿"), { target: { value: "待保存的课程心得" } });
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复习安排" }));
    fireEvent.click(await screen.findByRole("button", { name: "去本课练习" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "离开未保存的编辑？" })).toBeVisible());
    expect(calls.select).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    expect(screen.getByLabelText("当前笔记草稿")).toHaveValue("待保存的课程心得");
    fireEvent.click(screen.getByRole("button", { name: "去本课练习" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/practice")).toBeVisible();
  });

  it("uses a prepared lesson for practice guidance opened from the library", async () => {
    const courseLibrary = { ...library, series: [{ id: "new", title: "待处理", videos: [{ id: "new-lesson", title: "等待内容", processed: false }] }, ...library.series] };
    render(<PageHarness initialSelection={null} courseLibrary={courseLibrary} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复习安排" }));
    fireEvent.click(await screen.findByRole("button", { name: "去「第一课」练习" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/practice")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
  });

  it("explains that an unprocessed current lesson needs content before practice", async () => {
    const courseLibrary = { ...library, series: library.series.map(course => ({ ...course, videos: course.videos.map(video => ({ ...video, processed: false })) })) };
    render(<PageHarness courseLibrary={courseLibrary} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "练习疑问" }));
    fireEvent.click(await screen.findByRole("button", { name: "先准备本课内容" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByRole("button", { name: "返回练习疑问" })).toBeVisible();
    expect(screen.queryByText(/练习入口：/)).not.toBeInTheDocument();
  });

  it.each(["复习安排", "练习疑问", "下载与生成任务"])("offers import from %s when no lesson exists without starting a download", async label => {
    render(<PageHarness courseLibrary={{ workspace: library.workspace, series: [] }} initialSelection={null} panels={{ Import: ImportFixture }} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    expect(screen.queryByLabelText("课程导入")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: label === "下载与生成任务" ? "添加视频" : "添加第一节课" }));
    expect(await screen.findByLabelText("课程导入")).toHaveTextContent("导入方式：series");
    expect(calls.select).not.toHaveBeenCalled();
  });

  it("takes task guidance to the course library if the host cannot import", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "下载与生成任务" }));
    fireEvent.click(await screen.findByRole("button", { name: "去课程库", exact: true }));
    expect(await screen.findByLabelText("课程库首页")).toBeVisible();
    expect(calls.home).toHaveBeenCalledExactlyOnceWith();
  });

  it("starts excerpt onboarding in the current lesson without creating content", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.queryByRole("button", { name: "去本课，带我保存一次" })).not.toBeInTheDocument();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.mutate).not.toHaveBeenCalled();
  });

  it("does not discard an unsaved note when the excerpt guide opens its reader", async () => {
    render(<PageHarness tool="notes" />);
    fireEvent.change(screen.getByLabelText("当前笔记草稿"), { target: { value: "尚未保存的摘录想法" } });
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(screen.queryByRole("dialog", { name: "离开未保存的编辑？" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去本课，带我保存一次" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("当前笔记草稿")).toHaveValue("尚未保存的摘录想法");
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.mutate).not.toHaveBeenCalled();
  });

  it("opens the original saved attempt from tasks without a generation request", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "下载与生成任务" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开任务的原结果" }));
    expect(await screen.findByText("当前内容：course-b/lesson-b/practice")).toBeVisible();
    expect(screen.getByText("练习入口：saved-set/saved-attempt/history/")).toBeVisible();
    expect(calls.mutate).not.toHaveBeenCalled();
  });

  it("protects dirty notes while opening a cross-course review question", async () => {
    render(<PageHarness tool="notes" />);
    fireEvent.change(screen.getByLabelText("当前笔记草稿"), { target: { value: "我还没保存" } });
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复习安排" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看复习原题" }));
    const confirmation = await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    await waitFor(() => expect(confirmation).toBeVisible());
    expect(calls.select).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "离开未保存的编辑？" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "查看复习原题" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看复习原题" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并离开" }));
    expect(await screen.findByText("练习入口：review-set/review-attempt/history/question-2")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-b", "lesson-b");
    expect(calls.mutate).not.toHaveBeenCalled();
  });

  it("applies a cross-course source jump only after the target context is selected", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复习安排" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看复习原文" }));
    await waitFor(() => expect(calls.citation).toHaveBeenCalledExactlyOnceWith({ seriesId: "course-b", videoId: "lesson-b",
      reference: { seriesId: "course-b", videoId: "lesson-b", seconds: 390, endSeconds: 402, sourcePanelId: "focus::video" } }));
    expect(screen.getByRole("button", { name: "返回复习安排" })).toBeVisible();
  });

  it("keeps exact search source anchors and restores the query on return", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "查找课程内容" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开全文命中" }));
    expect(await screen.findByText("阅读入口：ai_summary/topic-2/")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "返回搜索结果" }));
    expect(await screen.findByText("检索条件：课程末尾/2")).toBeVisible();
    expect(calls.mutate).not.toHaveBeenCalled();
  });

  it("opens the exact saved source when a reader passes the raw search result and query", async () => {
    render(<PageHarness />);
    fireEvent.click(screen.getByRole("button", { name: "查找课程内容" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开全文命中" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看保存原文字段" }));
    expect(await screen.findByLabelText("原文字段窗口")).toHaveTextContent("source/课程末尾");
    expect(calls.mutate).not.toHaveBeenCalled();
  });
});

describe("reading tutorial context navigation boundaries", () => {
  it("opens the first-course import from the empty home only after an explicit tutorial action", async () => {
    render(<PageHarness courseLibrary={{ workspace: library.workspace, series: [] }} initialSelection={null} panels={{ Import: ImportFixture }} />);
    expect(await screen.findByLabelText("课程库首页")).toBeVisible();
    const dialog = await openMarksFromToolbar();
    expect(within(dialog).getByText("教学示例 · 不会写入课程")).toBeVisible();
    expect(screen.queryByLabelText("课程导入")).not.toBeInTheDocument();
    expect(calls.select).not.toHaveBeenCalled();
    const completed = await completeMarksTutorial();
    expect(screen.queryByLabelText("课程导入")).not.toBeInTheDocument();
    fireEvent.click(within(completed).getByRole("button", { name: "添加第一节课" }));
    expect(await screen.findByLabelText("课程导入")).toHaveTextContent("导入方式：series");
    expect(screen.queryByRole("dialog", { name: "摘录与书签" })).not.toBeInTheDocument();
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.home).not.toHaveBeenCalled();
  });

  it("uses the explicit library fallback when an empty host has no import component", async () => {
    render(<PageHarness courseLibrary={{ workspace: library.workspace, series: [] }} initialSelection={null} />);
    await openMarksFromToolbar();
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去课程库，添加一节课" }));
    expect(calls.home).toHaveBeenCalledExactlyOnceWith();
    expect(screen.getByLabelText("课程库首页")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "摘录与书签" })).not.toBeInTheDocument();
    expect(calls.select).not.toHaveBeenCalled();
  });

  it("prefers an existing processed lesson from home and opens overview with the real-lesson guide", async () => {
    const courseLibrary = { workspace: library.workspace, series: [
      { id: "course-empty", title: "待处理课程", videos: [{ id: "lesson-empty", title: "尚未处理", processed: false }] },
      ...library.series,
    ] };
    render(<PageHarness initialSelection={null} courseLibrary={courseLibrary} aiSummary={{ content: "其他工具已有概括" }} />);
    fireEvent.click(screen.getByRole("button", { name: "摘录与书签" }));
    const tutorial = await completeMarksTutorial();
    expect(calls.select).not.toHaveBeenCalled();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去「第一课」试试" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
    expect(calls.home).not.toHaveBeenCalled();
  });

  it("still opens the first available lesson from home when none is processed", async () => {
    const courseLibrary = { workspace: library.workspace, series: [
      { id: "course-a", title: "课程A", videos: [{ id: "lesson-a", title: "第一课", processed: false }] },
    ] };
    render(<PageHarness initialSelection={null} courseLibrary={courseLibrary} />);
    fireEvent.click(screen.getByRole("button", { name: "摘录与书签" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去「第一课」试试" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
  });

  it.each([
    ["core problem", { core_problem: "真实正文" }],
    ["takeaway", { key_takeaways: ["真实要点"] }],
    ["chapter summary", { chapters: [{ summary: "真实章节正文" }] }],
    ["chapter key points", { chapters: [{ key_points: ["真实章节要点"] }] }],
    ["transcript", { chapters: [{ transcript_segments: [{ text: "真实原文" }] }] }],
  ])("preserves current overview when its only available text is a %s", async (_source, summary) => {
    render(<PageHarness summary={summary} aiSummary={{ content: "概括也有正文" }} />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).not.toHaveBeenCalled();
  });

  it("uses nonempty AI content when the current tool and overview do not provide text", async () => {
    render(<PageHarness tool="mindmap" aiSummary={{ title: "概括", content: "值得选择的概括正文" }} />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/ai-summary")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
  });

  it.each([{ title: "只有标题" }, { title: "空概括", content: " \n\t " }])("does not mistake %j for usable AI content", async (aiSummary) => {
    render(<PageHarness tool="mindmap" aiSummary={aiSummary} summary={{ core_problem: "本课原文" }} />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
  });

  it("keeps an already readable AI pane mounted instead of reselecting its lesson", async () => {
    render(<PageHarness tool="ai-summary" aiSummary={{ content: "真实概括正文" }} summary={{ core_problem: "原文也存在" }} />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(screen.getByText("当前内容：course-a/lesson-a/ai-summary")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).not.toHaveBeenCalled();
  });

  it("switches an empty AI pane to existing overview text rather than leaving a blank reader", async () => {
    render(<PageHarness tool="ai-summary" aiSummary={{ content: " " }} summary={{ core_problem: "真实原文" }} />);
    fireEvent.click(screen.getByRole("button", { name: "打开本课摘录" }));
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    expect(await screen.findByText("当前内容：course-a/lesson-a/overview")).toBeVisible();
    expect(screen.getByText("本课摘录引导已开启")).toBeVisible();
    expect(calls.select).toHaveBeenCalledExactlyOnceWith("course-a", "lesson-a");
  });

  it("cancels a guided tool switch without losing a dirty note in another split pane", async () => {
    const studioLayout = { type: "split", direction: "row", children: ["mindmap::primary", "notes::draft"] };
    render(<PageHarness tool="mindmap" studioLayout={studioLayout} aiSummary={{ content: "可阅读概括" }} />);
    fireEvent.change(await screen.findByLabelText("当前笔记草稿"), { target: { value: "不要丢掉这段推导" } });
    await openMarksFromToolbar();
    const tutorial = await completeMarksTutorial();
    fireEvent.click(within(tutorial).getByRole("button", { name: "去本课，带我保存一次" }));
    const confirmation = await screen.findByRole("dialog", { name: "离开未保存的编辑？" });
    await waitFor(() => expect(confirmation).toBeVisible());
    expect(calls.select).not.toHaveBeenCalled();
    expect(screen.queryByText("本课摘录引导已开启")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "留在当前页面" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "离开未保存的编辑？" })).not.toBeInTheDocument());
    expect(screen.getByText("当前内容：course-a/lesson-a/mindmap")).toBeVisible();
    expect(screen.getByText("当前内容：course-a/lesson-a/notes")).toBeVisible();
    expect(screen.getByLabelText("当前笔记草稿")).toHaveValue("不要丢掉这段推导");
    expect(screen.getByRole("dialog", { name: "摘录与书签" })).toBeVisible();
    expect(screen.getByRole("button", { name: "去本课，带我保存一次" })).toBeVisible();
    expect(calls.select).not.toHaveBeenCalled();
    expect(calls.home).not.toHaveBeenCalled();
  });
});
