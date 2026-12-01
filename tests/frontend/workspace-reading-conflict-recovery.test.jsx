import { webcrypto } from "node:crypto";
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { learningContentVersion } from "@workspace/workspace/model/learningReadingPosition";
import { readingSourceText } from "@workspace/workspace/model/readingSelection";
import { useReadingMarks } from "@workspace/workspace/model/useReadingMarks";
import { useReadingSelection } from "@workspace/workspace/model/useReadingSelection";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";
import { WorkspaceReadingSelectionToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingSelectionToolbar";

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const resource = { seriesId: "series-a", videoId: "video-a" };
const quote = " \t发现节点，交换数据。\n ";
const sourceData = { title: "DDS", content: `## DDS\n${quote}` };
const conflict = () => Object.assign(new Error("同一个摘录保存标识不能用于另一段文字或另一门课程。"), {
  status: 409, code: "reading_mark_conflict",
});
let version;
let forbiddenFetch;

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  forbiddenFetch = vi.fn(() => { throw new Error("Reading conflict recovery tests cannot use the real network."); });
  vi.stubGlobal("fetch", forbiddenFetch);
  version = await learningContentVersion(readingSourceText("ai_summary", sourceData));
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function transportFixture() {
  const save = vi.fn(async (request, current) => ({ scope, mark: {
    id: request.mutation_id, series_id: current.seriesId, video_id: current.videoId,
    series_title: "机器人", video_title: "DDS", kind: request.kind, title: request.title,
    quote: request.quote, reference: request.reference, version: 1, source_status: "current",
  } }));
  const fetchJson = vi.fn(async (path, options = {}) => {
    const url = new URL(path, "http://cookie");
    const [, , , seriesId, videoId] = url.pathname.split("/");
    if (url.pathname.endsWith("/reading-source")) return { scope, source: {
      series_id: seriesId, video_id: videoId, source_kind: "ai_summary", note_id: null,
      source_version: 3, content_version: version, title: sourceData.title,
    } };
    if (options.method === "POST") return save(JSON.parse(options.body), { seriesId, videoId });
    if (url.pathname === "/api/learning/reading-marks") return {
      scope, items: [], total: 0, page: 1, page_size: 20, has_more: false,
    };
    throw new Error(`Unexpected request: ${path}`);
  });
  return { fetchJson, save };
}

function SavedRecords({ api, onClose }) {
  const marks = useReadingMarks({ api });
  return <WorkspaceDialog open title="摘录与书签" onClose={onClose}>
    <p>{marks.loading ? "正在读取记录" : `已读取 ${marks.items.length} 条记录`}</p>
    {marks.error ? <p role="alert">{marks.error}</p> : null}
    <button type="button" onClick={onClose}>返回原选段</button>
  </WorkspaceDialog>;
}

function ReadingFixture({ api, stateRef, currentResource = resource, sourceIdentity = "owner-a:body-1", onOpen, onPrepareQuestion }) {
  const containerRef = useRef(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const selectionState = useReadingSelection({ api, containerRef, ...currentResource, sourceIdentity, onPrepareQuestion });
  stateRef.current = selectionState;
  return <>
    <section ref={containerRef}>
      <article data-reading-source-kind="ai_summary" data-reading-content-version={version} data-reading-title={sourceData.title}>
        <h2 id="ai-summary-outline-1">DDS</h2>
        <p data-reading-text data-testid="source-quote">{quote}</p>
      </article>
    </section>
    <WorkspaceReadingSelectionToolbar selectionState={selectionState} canPrepareQuestion={Boolean(onPrepareQuestion)}
      onOpenReadingMarks={async () => {
        if ((await onOpen?.()) === false) return false;
        setSavedOpen(true);
        return true;
      }} />
    {savedOpen ? <SavedRecords api={api} onClose={() => setSavedOpen(false)} /> : null}
  </>;
}

async function inspectSelection() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 130)); });
}

async function selectQuote() {
  const range = document.createRange();
  range.selectNodeContents(screen.getByTestId("source-quote"));
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  await inspectSelection();
}

async function collapseSelection() {
  window.getSelection().removeAllRanges();
  document.dispatchEvent(new Event("selectionchange"));
  await inspectSelection();
}

async function saveSelection(label = "保存摘录") {
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: label })); });
}

describe("reading mark conflict recovery", () => {
  it.each(["保存摘录", "存为书签"])("preserves the exact %s request after a legacy-trim conflict and opens saved records without another write", async label => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    const onOpen = vi.fn();
    render(<ReadingFixture api={api} stateRef={stateRef} onOpen={onOpen} />);
    await selectQuote();
    const selected = stateRef.current.selection;
    await saveSelection(label);
    const request = api.save.mock.calls[0][0];
    expect(request.quote).toBe(quote);
    expect(request.quote).not.toBe(quote.trim());
    expect(stateRef.current.selection).toBe(selected);
    expect(screen.getByRole("alert")).toHaveTextContent(/先查看.*摘录与书签.*核对/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("可重试");
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "存为书签" })).toBeDisabled();
    expect(stateRef.current.notice).toBe("");
    await act(async () => {
      expect(await stateRef.current.saveExcerpt()).toBe(false);
      expect(await stateRef.current.saveBookmark()).toBe(false);
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    await waitFor(() => expect(screen.getByText("已读取 0 条记录")).toBeInTheDocument());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(api.fetchJson.mock.calls.filter(([path]) => path.startsWith("/api/learning/reading-marks"))).toHaveLength(1);
    await collapseSelection();
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.selection.quote).toBe(quote);
    expect(api.save).toHaveBeenCalledOnce();
    expect(api.save.mock.calls[0][0]).toEqual(request);
    expect(stateRef.current.noticeKind).toBeNull();
  });

  it("keeps the conflict selection when the host navigation guard refuses to open the list", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    const onOpen = vi.fn(() => false);
    render(<ReadingFixture api={api} stateRef={stateRef} onOpen={onOpen} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    await collapseSelection();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.error).toMatch(/先查看/);
    expect(stateRef.current.notice).toBe("");
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("does not discard the original selection when Escape closes the saved-records dialog", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签" });
    await collapseSelection();
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "返回原选段" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(stateRef.current.selection).toBe(selected);
    expect(screen.getByRole("alert")).toHaveTextContent(/先查看/);
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("retains the conflict and exact quote when reading saved records fails", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    api.fetchJson.mockRejectedValueOnce(new TypeError("无法读取记录"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签" });
    await waitFor(() => expect(within(dialog).getByRole("alert")).toHaveTextContent("无法读取记录"));
    await collapseSelection();
    fireEvent.click(within(dialog).getByRole("button", { name: "返回原选段" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.selection.quote).toBe(quote);
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "查看已保存记录" })).toBeEnabled();
    expect(stateRef.current.notice).toBe("");
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("ignores a handled Escape instead of treating it as an explicit selection discard", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    event.preventDefault();
    fireEvent(document, event);
    expect(stateRef.current.selection).toBe(selected);
    expect(api.save).toHaveBeenCalledOnce();
  });

  it.each(["course", "owner", "transport"])("rejects a stale saved-records action after the %s changes", async change => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    const fixture = render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const staleViewSaved = stateRef.current.viewSaved;
    const nextApi = change === "transport" ? transportFixture() : api;
    fixture.rerender(<ReadingFixture api={nextApi} stateRef={stateRef}
      currentResource={change === "course" ? { seriesId: "series-b", videoId: "video-b" } : resource}
      sourceIdentity={change === "owner" ? "owner-b:body-1" : "owner-a:body-1"} />);
    expect(stateRef.current.selection).toBeNull();
    await selectQuote();
    const onOpen = vi.fn();
    await act(async () => { expect(await staleViewSaved(onOpen)).toBe(false); });
    expect(onOpen).not.toHaveBeenCalled();
    expect(stateRef.current.selection.quote).toBe(quote);
    expect(stateRef.current.error).toBe("");
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeEnabled();
  });

  it("ignores a delayed old-scope conflict instead of locking the new selection", async () => {
    const api = transportFixture();
    let rejectSave;
    api.save.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectSave = reject; }));
    const stateRef = { current: null };
    const fixture = render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    let pending;
    act(() => { pending = stateRef.current.saveExcerpt(); });
    fixture.rerender(<ReadingFixture api={api} stateRef={stateRef} currentResource={{ seriesId: "series-b", videoId: "video-b" }} />);
    await selectQuote();
    const selected = stateRef.current.selection;
    await act(async () => { rejectSave(conflict()); await pending; });
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.error).toBe("");
    expect(screen.queryByRole("button", { name: "查看已保存记录" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeEnabled();
  });

  it("does not replace new-scope state with a delayed failure to open old saved records", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    const fixture = render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    let rejectOpen;
    const onOpen = vi.fn(() => new Promise((resolve, reject) => { rejectOpen = reject; }));
    let pending;
    act(() => { pending = stateRef.current.viewSaved(onOpen); });
    fixture.rerender(<ReadingFixture api={api} stateRef={stateRef} sourceIdentity="owner-b:body-1" />);
    await selectQuote();
    const selected = stateRef.current.selection;
    await act(async () => { rejectOpen(new Error("旧视图打开失败")); expect(await pending).toBe(false); });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.error).toBe("");
    expect(stateRef.current.notice).toBe("");
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("continues to retry a temporary network failure with the exact same mutation and quote", async () => {
    const api = transportFixture();
    api.save.mockRejectedValueOnce(new TypeError("连接中断"));
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const first = api.fetchJson.mock.calls.find(([, options]) => options?.method === "POST");
    expect(stateRef.current.selection.quote).toBe(quote);
    expect(screen.getByRole("alert")).toHaveTextContent("可重试");
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "查看已保存记录" })).not.toBeInTheDocument();
    await saveSelection();
    const posts = api.fetchJson.mock.calls.filter(([, options]) => options?.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(first);
    expect(JSON.parse(first[1].body).quote).toBe(quote);
    expect(stateRef.current.noticeKind).toBe("excerpt");
    expect(stateRef.current.selection).toBeNull();
  });

  it("does not unlock an existing conflict just because the same quote is selected again", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    await collapseSelection();
    await selectQuote();
    expect(stateRef.current.selection).toBe(selected);
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeDisabled();
    await act(async () => { expect(await stateRef.current.retrySource()).toBe(false); });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("preserves the quote if opening saved records fails and can still prepare a question without a write", async () => {
    const api = transportFixture();
    api.save.mockRejectedValue(conflict());
    const stateRef = { current: null };
    const onOpen = vi.fn(() => { throw new Error("视图暂不可用"); });
    const onPrepareQuestion = vi.fn().mockResolvedValue(false);
    render(<ReadingFixture api={api} stateRef={stateRef} onOpen={onOpen} onPrepareQuestion={onPrepareQuestion} />);
    await selectQuote();
    await saveSelection();
    const selected = stateRef.current.selection;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    expect(stateRef.current.selection).toBe(selected);
    expect(screen.getByRole("alert")).toHaveTextContent(/打开.*选段仍保留/);
    await saveSelection("放进问题草稿");
    expect(onPrepareQuestion).toHaveBeenCalledWith(expect.objectContaining({ quote }));
    expect(stateRef.current.selection).toBe(selected);
    expect(stateRef.current.notice).toBe("");
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("creates a new mutation only after the user explicitly closes, reselects and saves", async () => {
    const api = transportFixture();
    api.save.mockRejectedValueOnce(conflict());
    const stateRef = { current: null };
    render(<ReadingFixture api={api} stateRef={stateRef} />);
    await selectQuote();
    await saveSelection();
    const firstId = api.save.mock.calls[0][0].mutation_id;
    fireEvent.click(screen.getByRole("button", { name: "关闭选段操作" }));
    expect(stateRef.current.selection).toBeNull();
    await selectQuote();
    expect(api.save).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "保存摘录" })).toBeEnabled();
    await saveSelection();
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(api.save.mock.calls[1][0].mutation_id).not.toBe(firstId);
    expect(api.save.mock.calls[1][0].quote).toBe(quote);
    expect(stateRef.current.noticeKind).toBe("excerpt");
  });
});
