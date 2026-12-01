import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReadingMarksPanel } from "@workspace/workspace/ui/views/WorkspaceReadingMarksPanel";
import { WorkspaceReadingMarksDialog } from "@workspace/workspace/ui/views/WorkspaceReadingMarksDialog";
import { WorkspaceReadingSelectionToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingSelectionToolbar";

const runtime = vi.hoisted(() => ({
  api: { fetchJson: vi.fn(), resourceUrl: (path) => path },
  host: { features: { studyPackExport: true }, exportStudyPack: vi.fn() },
}));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const mark = {
  id: "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5",
  series_id: "series-a",
  video_id: "video-a",
  series_title: "机器人",
  video_title: "节点发现",
  kind: "excerpt",
  title: "保存的重点",
  quote: "先发现节点，再交换数据。完整选段不会因为界面简化而被裁掉。",
  version: 1,
  source_status: "changed",
  reference: {
    source_kind: "ai_summary",
    source_version: 3,
    content_version: `sha256:${"a".repeat(64)}`,
    note_id: null,
    anchor: "document-start",
    anchor_label: "节点发现",
    ordinal: 0,
    start_seconds: null,
    end_seconds: null,
  },
};
let savedMarks;
let realFetch;

function pageFor(items) {
  return {
    scope,
    items,
    total: items.length,
    page: 1,
    page_size: 20,
    has_more: false,
    facets: {
      series: savedMarks.length ? [{ series_id: "series-a", series_title: "机器人", total: savedMarks.length }] : [],
      sources: savedMarks.length ? [{ source_kind: "ai_summary", total: savedMarks.length }] : [],
    },
  };
}

function selectionState(changes = {}) {
  return {
    selection: { quote: "发现节点", scope },
    loading: false,
    saving: null,
    error: "",
    notice: "",
    noticeKind: null,
    clear: vi.fn(),
    dismissNotice: vi.fn(),
    prepareQuestion: vi.fn(),
    saveExcerpt: vi.fn(),
    saveBookmark: vi.fn(),
    retrySource: vi.fn(),
    ...changes,
  };
}

beforeEach(() => {
  savedMarks = [mark];
  runtime.host = { features: { studyPackExport: true }, exportStudyPack: vi.fn() };
  runtime.api.fetchJson.mockReset().mockImplementation(async (relativePath, options = {}) => {
    if ((options.method ?? "GET").toUpperCase() !== "GET") throw new Error("Onboarding must not send a mutation.");
    const address = new URL(relativePath, "http://reading-marks.test");
    if (address.pathname !== "/api/learning/reading-marks") throw new Error("Unexpected onboarding API request.");
    const items = savedMarks.filter((entry) =>
      (!address.searchParams.get("series_id") || entry.series_id === address.searchParams.get("series_id"))
      && (!address.searchParams.get("video_id") || entry.video_id === address.searchParams.get("video_id"))
      && (!address.searchParams.get("kind") || entry.kind === address.searchParams.get("kind"))
      && (!address.searchParams.get("source_kind") || entry.reference.source_kind === address.searchParams.get("source_kind"))
      && (!address.searchParams.get("q") || `${entry.title} ${entry.quote}`.includes(address.searchParams.get("q"))));
    return pageFor(items);
  });
  realFetch = vi.fn(async () => { throw new Error("Real network access is not allowed in onboarding tests."); });
  vi.stubGlobal("fetch", realFetch);
});

afterEach(() => {
  try {
    expect(realFetch).not.toHaveBeenCalled();
    if (typeof runtime.host.exportStudyPack === "function") expect(runtime.host.exportStudyPack).not.toHaveBeenCalled();
    for (const [relativePath, options = {}] of runtime.api.fetchJson.mock.calls) {
      expect((options.method ?? "GET").toUpperCase()).toBe("GET");
      expect(new URL(relativePath, "http://reading-marks.test").pathname).toBe("/api/learning/reading-marks");
    }
  } finally {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("reading marks creation guidance and progressive disclosure", () => {
  it("waits for the initial read before calling a collection empty", async () => {
    savedMarks = [];
    let resolvePage;
    runtime.api.fetchJson.mockReturnValueOnce(new Promise((resolve) => { resolvePage = resolve; }));
    render(<WorkspaceReadingMarksPanel onStartReading={vi.fn()} />);
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("正在读取保存的内容");
    expect(screen.queryByLabelText("摘录与书签使用引导")).not.toBeInTheDocument();
    await act(async () => { resolvePage(pageFor([])); });
    expect(await screen.findByLabelText("摘录与书签使用引导")).toBeVisible();
  });

  it("offers a real three-action rehearsal before empty collection management tools", async () => {
    savedMarks = [];
    const onStartReading = vi.fn();
    render(<WorkspaceReadingMarksPanel onStartReading={onStartReading} startReadingLabel="去本课选一段" />);
    const guide = await screen.findByLabelText("摘录与书签使用引导");
    expect(within(guide).getByText("教学示例 · 不会写入课程")).toBeVisible();
    expect(within(guide).getByRole("button", { name: "选中这句示例" })).toBeVisible();
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /筛选与整理|导出为文件|如何保存/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/50,000|64 MiB|90 秒/)).not.toBeInTheDocument();
    expect(onStartReading).not.toHaveBeenCalled();
    fireEvent.click(within(guide).getByRole("button", { name: "选中这句示例" }));
    fireEvent.click(within(guide).getByRole("button", { name: "保存示例摘录" }));
    fireEvent.click(within(guide).getByRole("button", { name: "回看示例原文" }));
    fireEvent.click(within(guide).getByRole("button", { name: "去本课选一段" }));
    expect(onStartReading).toHaveBeenCalledTimes(1);
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("teaches bookmarks with actual save and return labels without mutating the collection", async () => {
    savedMarks = [];
    const onStartReading = vi.fn();
    render(<WorkspaceReadingMarksPanel onStartReading={onStartReading} startReadingLabel="去本课选一段" />);
    const guide = await screen.findByLabelText("摘录与书签使用引导");
    fireEvent.click(within(guide).getByRole("button", { name: "书签 · 记位置" }));
    expect(within(guide).getByText(/也要先选中文字/)).toBeVisible();
    fireEvent.click(within(guide).getByRole("button", { name: "选中这句示例" }));
    fireEvent.click(within(guide).getByRole("button", { name: "存为书签" }));
    expect(within(guide).getByRole("region", { name: "示例书签卡" })).toBeVisible();
    expect(within(guide).getByText("真实保存后，点「查看已保存」，再在列表里点「回看来源」。")).toBeVisible();
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
    fireEvent.click(within(guide).getByRole("button", { name: "回看来源" }));
    expect(within(guide).getByText("书签返回的位置")).toBeVisible();
    fireEvent.click(within(guide).getByRole("button", { name: "去本课选一段" }));
    expect(onStartReading).toHaveBeenCalledExactlyOnceWith();
    expect(savedMarks).toEqual([]);
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("keeps both real save choices and the return path discoverable after dismissing the tutorial", async () => {
    savedMarks = [];
    render(<WorkspaceReadingMarksPanel onStartReading={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "关闭练习" }));
    expect(screen.getByText("选中文字后，点「保存摘录」留下原文，或点「存为书签」记住位置。保存后点「查看已保存」→「回看来源」。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "带我练习一次" }));
    expect(screen.getByRole("button", { name: "书签 · 记位置" })).toBeVisible();
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("does not claim first use when the private collection cannot be read", async () => {
    savedMarks = [];
    runtime.api.fetchJson.mockRejectedValueOnce(new Error("当前账号尚未确认"));
    render(<WorkspaceReadingMarksPanel onStartReading={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("当前账号尚未确认");
    expect(screen.queryByLabelText("摘录与书签使用引导")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "书签 · 记位置" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新读取摘录与书签" })).toBeVisible();
  });

  it("discards a previous scope's bookmark rehearsal while the next identity is loading", async () => {
    savedMarks = [];
    let resolveNext;
    const mounted = render(<WorkspaceReadingMarksPanel scopeKey="first-owner" onStartReading={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "书签 · 记位置" }));
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    fireEvent.click(screen.getByRole("button", { name: "存为书签" }));
    runtime.api.fetchJson.mockReturnValueOnce(new Promise(resolve => { resolveNext = resolve; }));
    mounted.rerender(<WorkspaceReadingMarksPanel scopeKey="next-owner" onStartReading={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "示例书签卡" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("摘录与书签使用引导")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("正在读取保存的内容");
    await act(async () => resolveNext({ ...pageFor([]), scope: { ...scope, actor_id: "next-student" } }));
    expect(await screen.findByRole("button", { name: "摘录 · 留原文" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("keeps a fixed lesson empty state actionable rather than treating its context as a user filter", async () => {
    savedMarks = [];
    render(<WorkspaceReadingMarksPanel seriesId="series-a" videoId="video-a" onStartReading={vi.fn()}
      startReadingLabel="去本课选一段" />);
    expect(await screen.findByRole("button", { name: "直接去课程" })).toBeVisible();
    expect(screen.queryByText("没有找到这段内容")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清空筛选" })).not.toBeInTheDocument();
    const address = new URL(runtime.api.fetchJson.mock.calls[0][0], "http://reading-marks.test");
    expect(address.searchParams.get("series_id")).toBe("series-a");
    expect(address.searchParams.get("video_id")).toBe("video-a");
  });

  it("does not mount a closed dialog and forwards the guide action when opened", async () => {
    savedMarks = [];
    const onStartReading = vi.fn();
    const mounted = render(<WorkspaceReadingMarksDialog open={false} onClose={vi.fn()}
      onStartReading={onStartReading} startReadingLabel="去本课选一段" />);
    expect(runtime.api.fetchJson).not.toHaveBeenCalled();
    mounted.rerender(<WorkspaceReadingMarksDialog open onClose={vi.fn()}
      onStartReading={onStartReading} startReadingLabel="去本课选一段" />);
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "直接去课程" }));
    expect(onStartReading).toHaveBeenCalledTimes(1);
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("shows type navigation directly while keeping optional course filters collapsed", async () => {
    const onOpenReference = vi.fn();
    render(<WorkspaceReadingMarksPanel onOpenReference={onOpenReference} />);
    expect(await screen.findByText(mark.quote)).toBeVisible();
    expect(screen.getByText(/正文已改版，将按同名小节/)).toBeVisible();
    expect(screen.getByRole("search", { name: "搜索私有摘录与书签" })).toBeVisible();
    expect(screen.getByRole("group", { name: "摘录类型筛选" })).toBeVisible();
    expect(screen.getByRole("button", { name: "全部", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByText(/安全上限/)).not.toBeInTheDocument();
    const reads = runtime.api.fetchJson.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "如何保存" }));
    expect(screen.getByLabelText("摘录与书签使用引导")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭练习" }));
    expect(screen.queryByLabelText("摘录与书签使用引导")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /筛选与整理/ }));
    expect(screen.getByRole("combobox", { name: "课程" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "来源" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "整理方式" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /筛选与整理/ }));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "导出为文件" }));
    expect(screen.getByText(/安全上限：50,000 条、64 MiB、90 秒/)).toBeVisible();
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByRole("button", { name: "回看来源" }));
    expect(onOpenReference).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      seriesId: "series-a", videoId: "video-a", matchedText: mark.quote, sourceStatus: "changed",
    }));
  });

  it("distinguishes a failed keyword match from first use and restores records with clear filters", async () => {
    render(<WorkspaceReadingMarksPanel />);
    await screen.findByText(mark.quote);
    const search = screen.getByRole("textbox", { name: "搜索摘录标题和全文" });
    fireEvent.change(search, { target: { value: "没有这个关键词" } });
    fireEvent.submit(screen.getByRole("search"));
    expect(await screen.findByText("没有找到这段内容")).toBeVisible();
    expect(search).toHaveValue("没有这个关键词");
    expect(screen.queryByLabelText("摘录与书签使用引导")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(await screen.findByText(mark.quote)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "搜索摘录标题和全文" })).toHaveValue("");
    expect(screen.queryByText("没有找到这段内容")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "清空筛选" })).not.toBeInTheDocument();
    expect(new URL(runtime.api.fetchJson.mock.calls.at(-1)[0], "http://reading-marks.test").searchParams.has("q")).toBe(false);
  });

  it("keeps type navigation visible when optional filters close and clears it without dropping a fixed lesson", async () => {
    render(<WorkspaceReadingMarksPanel seriesId="series-a" videoId="video-a" />);
    await screen.findByText(mark.quote);
    fireEvent.click(screen.getByRole("button", { name: "书签", exact: true }));
    await screen.findByText("没有找到这段内容");
    fireEvent.click(screen.getByRole("button", { name: /筛选与整理/ }));
    expect(screen.getByRole("combobox", { name: "来源" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /筛选与整理/ }));
    expect(screen.queryByRole("combobox", { name: "来源" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "摘录类型筛选" })).toBeVisible();
    expect(screen.getByRole("button", { name: "书签", exact: true })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    await screen.findByText(mark.quote);
    const address = new URL(runtime.api.fetchJson.mock.calls.at(-1)[0], "http://reading-marks.test");
    expect(address.searchParams.get("series_id")).toBe("series-a");
    expect(address.searchParams.get("video_id")).toBe("video-a");
    expect(address.searchParams.has("kind")).toBe(false);
    expect(address.searchParams.has("source_kind")).toBe(false);
    expect(address.searchParams.has("q")).toBe(false);
  });

  it.each(["feature disabled", "callback missing"])("hides unavailable export controls when %s", async (reason) => {
    if (reason === "feature disabled") runtime.host.features.studyPackExport = false;
    else runtime.host.exportStudyPack = undefined;
    render(<WorkspaceReadingMarksPanel />);
    await screen.findByText(mark.quote);
    expect(screen.queryByRole("button", { name: "导出为文件" })).not.toBeInTheDocument();
  });
});

describe("selection actions and confirmed save feedback", () => {
  it("focuses the primary save action without running it and keeps explicit actions separate", () => {
    const state = selectionState();
    render(<WorkspaceReadingSelectionToolbar selectionState={state} />);
    expect(screen.getByText(/摘录留下文字，书签记住位置/)).toBeVisible();
    expect(screen.getByText(/提问只放入草稿，不会自动发送/)).toBeVisible();
    expect(state.saveExcerpt).not.toHaveBeenCalled();
    expect(state.saveBookmark).not.toHaveBeenCalled();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(screen.getByRole("button", { name: "保存摘录" })).toHaveFocus();
    expect(state.saveExcerpt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存摘录" }));
    expect(state.saveExcerpt).toHaveBeenCalledTimes(1);
    expect(state.saveBookmark).not.toHaveBeenCalled();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "存为书签" }));
    expect(state.saveBookmark).toHaveBeenCalledTimes(1);
    expect(state.prepareQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放进问题草稿" }));
    expect(state.prepareQuestion).toHaveBeenCalledTimes(1);
    expect(state.saveExcerpt).toHaveBeenCalledTimes(1);
    expect(state.saveBookmark).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["unconfirmed source", { selection: { quote: "发现节点", scope: null } }],
    ["source loading", { loading: true }],
    ["save pending", { saving: "excerpt" }],
  ])("blocks selection actions with %s", (_label, changes) => {
    const state = selectionState(changes);
    render(<WorkspaceReadingSelectionToolbar selectionState={state} />);
    for (const button of within(screen.getByRole("toolbar", { name: "选段动作" })).getAllByRole("button")) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(state.saveExcerpt).not.toHaveBeenCalled();
    expect(state.saveBookmark).not.toHaveBeenCalled();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
    if (state.saving) {
      expect(screen.getByRole("status")).toHaveTextContent("正在保存摘录和出处");
      expect(screen.queryByText(/只准备草稿/)).not.toBeInTheDocument();
    }
  });

  it("does not offer an unavailable question action while preserving both save choices", () => {
    const state = selectionState();
    render(<WorkspaceReadingSelectionToolbar selectionState={state} canPrepareQuestion={false} />);
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "存为书签" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "放进问题草稿" })).not.toBeInTheDocument();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
  });

  it.each([["excerpt", "摘录已保存"], ["bookmark", "书签已保存"]])(
    "keeps confirmed %s feedback visible after the selected range clears", (kind, message) => {
      const state = selectionState({ selection: null, notice: message, noticeKind: kind });
      const onOpenReadingMarks = vi.fn();
      render(<WorkspaceReadingSelectionToolbar selectionState={state} onOpenReadingMarks={onOpenReadingMarks} />);
      expect(screen.getByLabelText("保存成功")).toBeVisible();
      expect(screen.getByRole("status")).toHaveTextContent(message);
      expect(onOpenReadingMarks).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "查看已保存" }));
      expect(onOpenReadingMarks).toHaveBeenCalledTimes(1);
      expect(state.dismissNotice).toHaveBeenCalledTimes(1);
      expect(state.clear).not.toHaveBeenCalled();
      expect(state.saveExcerpt).not.toHaveBeenCalled();
      expect(state.saveBookmark).not.toHaveBeenCalled();
      expect(state.prepareQuestion).not.toHaveBeenCalled();
    },
  );

  it("dismisses only save feedback when continuing to read", () => {
    const state = selectionState({ selection: null, notice: "摘录已保存", noticeKind: "excerpt" });
    const onOpenReadingMarks = vi.fn();
    render(<WorkspaceReadingSelectionToolbar selectionState={state} onOpenReadingMarks={onOpenReadingMarks} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭保存提示，继续阅读" }));
    expect(state.dismissNotice).toHaveBeenCalledTimes(1);
    expect(state.clear).not.toHaveBeenCalled();
    expect(onOpenReadingMarks).not.toHaveBeenCalled();
    expect(state.saveExcerpt).not.toHaveBeenCalled();
    expect(state.saveBookmark).not.toHaveBeenCalled();
    expect(state.prepareQuestion).not.toHaveBeenCalled();
  });

  it("does not describe a question draft as a confirmed saved excerpt", () => {
    const state = selectionState({ selection: null, notice: "已放进问题草稿，尚未发送", noticeKind: "question" });
    render(<WorkspaceReadingSelectionToolbar selectionState={state} onOpenReadingMarks={vi.fn()} />);
    expect(screen.queryByLabelText("保存成功")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看已保存" })).not.toBeInTheDocument();
  });
});
