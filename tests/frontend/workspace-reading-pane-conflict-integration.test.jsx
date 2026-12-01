import { webcrypto } from "node:crypto";
import { StrictMode, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { learningContentVersion } from "@workspace/workspace/model/learningReadingPosition";
import { readingSourceText } from "@workspace/workspace/model/readingSelection";
import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";
import { WorkspaceReadingMarksDialog } from "@workspace/workspace/ui/views/WorkspaceReadingMarksDialog";

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const video = { id: "video-1", title: "DDS 原理", processed: true };
const series = { id: "series-1", title: "机器人课程", videos: [video] };
const source = { title: "课程重点", content: "```text\n    发现节点，交换数据。\n\t可靠性需要边界。  \n```" };
let version;
let forbiddenFetch;

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  forbiddenFetch = vi.fn(() => { throw new Error("Real reading-pane tests cannot use the network."); });
  vi.stubGlobal("fetch", forbiddenFetch);
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.closest("[hidden],[inert]") ? null : this.parentElement;
  });
  version = await learningContentVersion(readingSourceText("ai_summary", source));
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function hostFixture({ failSave = true } = {}) {
  let saved = null;
  const mutations = [];
  const api = {
    resourceUrl: path => path,
    dispose: vi.fn(),
    fetchJson: vi.fn(async (path, options = {}) => {
      const url = new URL(path, "http://cookie");
      if (url.pathname.endsWith("/reading-source")) return { scope, source: {
        series_id: series.id, video_id: video.id, source_kind: "ai_summary", note_id: null,
        source_version: 3, content_version: version, title: source.title,
      } };
      if (options.method === "POST") {
        const request = JSON.parse(options.body);
        mutations.push(request);
        saved = { id: request.mutation_id, series_id: series.id, video_id: video.id, series_title: series.title,
          video_title: video.title, kind: request.kind, title: request.title, quote: failSave ? request.quote.trim() : request.quote,
          reference: request.reference, version: 1, source_status: "current" };
        if (failSave) throw Object.assign(new Error("同一个摘录保存标识不能用于另一段文字或另一门课程。"), {
          status: 409, code: "reading_mark_conflict",
        });
        return { scope, mark: saved };
      }
      if (url.pathname === "/api/learning/reading-marks") return { scope, items: saved ? [saved] : [], total: saved ? 1 : 0,
        page: 1, page_size: 20, has_more: false };
      throw new Error(`Unexpected request: ${options.method ?? "GET"} ${path}`);
    }),
  };
  return { api, mutations, storage: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
    features: { aiSummaryEditing: false, contentEditing: false, mediaPreview: true } };
}

function PaneFixture({ host, guard = null, insideDialog = false }) {
  const [marksOpen, setMarksOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const returnFocusRef = useRef(null);
  const content = <>
    <button type="button" onClick={() => setOtherOpen(true)}>打开其他工具</button>
    <WorkspaceReadingPane ui={{}} tools={{}} learning={{ scope }} activeSeries={series} selectedVideo={video}
      selectedContextType="video" toolId="ai-summary" embeddedInStudioPanel aiSummary={source}
      onOpenReadingMarks={request => {
        if (guard?.(request) === false) return false;
        returnFocusRef.current = document.activeElement;
        setMarksOpen(true);
        return true;
      }} />
    <WorkspaceReadingMarksDialog open={marksOpen} onClose={() => setMarksOpen(false)}
      seriesId={series.id} videoId={video.id} scopeKey="workspace-1:student" returnFocusRef={returnFocusRef} />
    <WorkspaceDialog open={otherOpen} title="其他工具" onClose={() => setOtherOpen(false)}>
      <button type="button">工具操作</button>
    </WorkspaceDialog>
  </>;
  return <WorkspaceProvider host={host}>{insideDialog
    ? <WorkspaceDialog open title="课程阅读器" showClose={false}>{content}</WorkspaceDialog>
    : content}</WorkspaceProvider>;
}

function SplitPaneFixture({ host }) {
  const [marksOpen, setMarksOpen] = useState(false);
  const returnFocusRef = useRef(null);
  return <WorkspaceProvider host={host}>
    {["pane-a", "pane-b"].map(name => <section key={name} data-testid={name}>
      <WorkspaceReadingPane ui={{}} tools={{}} learning={{ scope }} activeSeries={series} selectedVideo={video}
        selectedContextType="video" toolId="ai-summary" embeddedInStudioPanel aiSummary={source}
        onOpenReadingMarks={() => {
          returnFocusRef.current = document.activeElement;
          setMarksOpen(true);
          return true;
        }} />
    </section>)}
    <WorkspaceReadingMarksDialog open={marksOpen} onClose={() => setMarksOpen(false)}
      seriesId={series.id} videoId={video.id} scopeKey="workspace-1:student" returnFocusRef={returnFocusRef} />
  </WorkspaceProvider>;
}

async function settleSelection() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 130)); });
}

async function selectBody(root = document) {
  const code = await waitFor(() => {
    const element = root.querySelector('[data-reading-source-kind="ai_summary"][data-reading-content-version] pre code');
    expect(element).not.toBeNull();
    return element;
  });
  act(() => {
    const range = document.createRange();
    range.selectNodeContents(code);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await settleSelection();
  return code.textContent;
}

async function clickBody(root) {
  const code = root.querySelector('[data-reading-source-kind="ai_summary"][data-reading-content-version] pre code');
  const pointer = type => fireEvent(code, Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    pointerType: "mouse", pointerId: 41, isPrimary: true, button: 0,
  }));
  pointer("pointerdown");
  act(() => {
    const range = document.createRange();
    range.setStart(code.firstChild, 2);
    range.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  pointer("pointerup");
  await settleSelection();
}

async function createConflict() {
  const exactQuote = await selectBody();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true })); });
  expect(screen.getByRole("button", { name: "保存摘录", exact: true })).toBeDisabled();
  return exactQuote;
}

function toolbarNode() {
  return document.querySelector('.workspace-selection-toolbar[aria-label="选中文字操作"]');
}

function expectSuspended(toolbar, dialog) {
  expect(toolbar).toHaveAttribute("aria-hidden", "true");
  expect(toolbar).toHaveStyle({ opacity: "0", pointerEvents: "none" });
  expect(Number(toolbar.style.zIndex)).toBeLessThan(Number(dialog.parentElement.style.zIndex));
  for (const button of toolbar.querySelectorAll("button")) expect(button.tabIndex).toBe(-1);
}

function pressEscape(element = document.activeElement) {
  fireEvent.keyDown(element, { key: "Escape" });
}

describe("real reading pane conflict and modal ownership", () => {
  it.each(["footer", "conflict action"])("retains the exact quote and conflict through the %s, reads only and returns focus", async entry => {
    const host = hostFixture();
    const guard = vi.fn();
    render(<PaneFixture host={host} guard={guard} />);
    const exactQuote = await createConflict();
    const original = structuredClone(host.mutations[0]);
    const toolbar = toolbarNode();
    const trigger = screen.getByRole("button", { name: entry === "footer" ? "摘录与书签" : "查看已保存记录", exact: true });
    trigger.focus();
    await act(async () => { fireEvent.click(trigger); });
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    await within(dialog).findByText("1 条保存");
    expect(toolbarNode()).toBe(toolbar);
    expectSuspended(toolbar, dialog);
    window.getSelection().removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await settleSelection();
    expect(toolbar.querySelector(".workspace-selection-quote").textContent).toBe(exactQuote);
    expect(guard).toHaveBeenCalledExactlyOnceWith({ seriesId: series.id, videoId: video.id });
    expect(host.mutations).toEqual([original]);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "摘录与书签", exact: true })).not.toBeInTheDocument());
    expect(toolbar).not.toHaveAttribute("aria-hidden", "true");
    expect(trigger).toHaveFocus();
    expect(screen.getByRole("button", { name: "保存摘录", exact: true })).toBeDisabled();
    expect(host.mutations).toEqual([original]);
  });

  it("preserves the footer conflict when host navigation refuses to open saved records", async () => {
    const host = hostFixture();
    const guard = vi.fn(() => false);
    render(<PaneFixture host={host} guard={guard} />);
    const exactQuote = await createConflict();
    const toolbar = toolbarNode();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "摘录与书签", exact: true })); });
    expect(guard).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toolbarNode()).toBe(toolbar);
    expect(toolbar.querySelector(".workspace-selection-quote").textContent).toBe(exactQuote);
    expect(screen.getByRole("button", { name: "保存摘录", exact: true })).toBeDisabled();
    expect(host.mutations).toHaveLength(1);
  });

  it("leaves Alt+Enter and Escape with the actual topmost records or nested confirmation dialog", async () => {
    const host = hostFixture();
    render(<PaneFixture host={host} />);
    const exactQuote = await createConflict();
    const trigger = screen.getByRole("button", { name: "查看已保存记录" });
    trigger.focus();
    await act(async () => { fireEvent.click(trigger); });
    const records = await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    const deletion = await within(records).findByRole("button", { name: "删除摘录：课程重点" });
    const recordsFocus = document.activeElement;
    fireEvent.keyDown(recordsFocus, { key: "Enter", altKey: true });
    expect(document.activeElement).toBe(recordsFocus);
    deletion.focus();
    fireEvent.click(deletion);
    const confirmation = await screen.findByRole("dialog", { name: "删除这条摘录或书签？" });
    const confirmationFocus = document.activeElement;
    expect(confirmation).toContainElement(confirmationFocus);
    fireEvent.keyDown(confirmationFocus, { key: "Enter", altKey: true });
    expect(document.activeElement).toBe(confirmationFocus);
    expectSuspended(toolbarNode(), confirmation);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除这条摘录或书签？" })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "摘录与书签", exact: true })).toBe(records);
    expect(deletion).toHaveFocus();
    expectSuspended(toolbarNode(), records);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(toolbarNode().querySelector(".workspace-selection-quote").textContent).toBe(exactQuote);
    expect(host.mutations).toHaveLength(1);
    expect(host.api.fetchJson.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
  });

  it("cannot activate or discard a background selection even when keyboard focus unexpectedly falls on body", async () => {
    const host = hostFixture();
    render(<PaneFixture host={host} />);
    const exactQuote = await createConflict();
    const toolbar = toolbarNode();
    const closeSelection = within(toolbar).getByRole("button", { name: "关闭选段操作" });
    const viewSaved = within(toolbar).getByRole("button", { name: "查看已保存记录" });
    await act(async () => { fireEvent.click(viewSaved); });
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    await within(dialog).findByText("1 条保存");
    const calls = host.api.fetchJson.mock.calls.length;
    document.body.tabIndex = -1;
    document.body.focus();
    fireEvent.keyDown(document.body, { key: "Enter", altKey: true });
    expect(document.body).toHaveFocus();
    pressEscape(document.body);
    fireEvent.click(closeSelection);
    fireEvent.click(viewSaved);
    expect(toolbarNode()).toBe(toolbar);
    expect(toolbar.querySelector(".workspace-selection-quote").textContent).toBe(exactQuote);
    expect(host.api.fetchJson).toHaveBeenCalledTimes(calls);
    expect(host.mutations).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "摘录与书签", exact: true })).toBe(dialog);
    document.body.removeAttribute("tabindex");
  });

  it("keeps normal selection shortcuts and footer navigation unchanged outside a modal", async () => {
    const host = hostFixture();
    render(<PaneFixture host={host} />);
    await selectBody();
    const save = screen.getByRole("button", { name: "保存摘录", exact: true });
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(save).toHaveFocus();
    pressEscape(save);
    expect(toolbarNode()).toBeNull();
    await selectBody();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "摘录与书签", exact: true })); });
    await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expect(toolbarNode()).toBeNull();
    expect(host.mutations).toHaveLength(0);
  });

  it("suspends an ordinary selection for an unrelated dialog without breaking its keyboard controls after close", async () => {
    const host = hostFixture();
    render(<PaneFixture host={host} />);
    await selectBody();
    const toolbar = toolbarNode();
    fireEvent.click(screen.getByRole("button", { name: "打开其他工具" }));
    const dialog = await screen.findByRole("dialog", { name: "其他工具" });
    expectSuspended(toolbar, dialog);
    const focused = document.activeElement;
    fireEvent.keyDown(focused, { key: "Enter", altKey: true });
    expect(document.activeElement).toBe(focused);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toolbarNode()).toBe(toolbar);
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(screen.getByRole("button", { name: "保存摘录", exact: true })).toHaveFocus();
    expect(host.mutations).toHaveLength(0);
  });

  it("suspends saved-success controls too instead of letting a background click dismiss the notice", async () => {
    const host = hostFixture({ failSave: false });
    render(<PaneFixture host={host} />);
    await selectBody();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true })); });
    const notice = screen.getByRole("region", { name: "保存成功" });
    const dismiss = within(notice).getByRole("button", { name: "关闭保存提示，继续阅读" });
    fireEvent.click(screen.getByRole("button", { name: "打开其他工具" }));
    const dialog = await screen.findByRole("dialog", { name: "其他工具" });
    expectSuspended(notice, dialog);
    fireEvent.click(dismiss);
    expect(notice).toBeInTheDocument();
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "保存成功" })).toBe(notice);
    expect(host.mutations).toHaveLength(1);
  });

  it("keeps a reader in its owning modal usable but yields to its nested saved-records dialog", async () => {
    const host = hostFixture();
    render(<PaneFixture host={host} insideDialog />);
    const readerDialog = await screen.findByRole("dialog", { name: "课程阅读器" });
    await createConflict();
    const toolbar = toolbarNode();
    expect(toolbar).not.toHaveAttribute("aria-hidden", "true");
    expect(Number(toolbar.style.zIndex)).toBeGreaterThan(Number(readerDialog.parentElement.style.zIndex));
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(toolbar).toContainElement(document.activeElement);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    const records = await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expectSuspended(toolbar, records);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "摘录与书签", exact: true })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "课程阅读器" })).toBe(readerDialog);
    expect(toolbar).not.toHaveAttribute("aria-hidden", "true");
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(toolbar).toContainElement(document.activeElement);
    expect(host.mutations).toHaveLength(1);
  });

  it("does not leave stale modal ownership after StrictMode cleanup and remount", async () => {
    const firstHost = hostFixture();
    const first = render(<StrictMode><PaneFixture host={firstHost} /></StrictMode>);
    await createConflict();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "查看已保存记录" })); });
    await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expectSuspended(toolbarNode(), screen.getByRole("dialog", { name: "摘录与书签", exact: true }));
    first.unmount();
    expect(document.body.style.overflow).toBe("");
    const nextHost = hostFixture();
    render(<StrictMode><PaneFixture host={nextHost} /></StrictMode>);
    await selectBody();
    expect(toolbarNode()).not.toHaveAttribute("aria-hidden", "true");
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(screen.getByRole("button", { name: "保存摘录", exact: true })).toHaveFocus();
    expect(nextHost.mutations).toHaveLength(0);
  });

  it("keeps a conflicted pane parked while another pane is selected, then restores it without another save", async () => {
    const host = hostFixture();
    render(<SplitPaneFixture host={host} />);
    const firstPane = screen.getByTestId("pane-a");
    const secondPane = screen.getByTestId("pane-b");
    const exactQuote = await selectBody(firstPane);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true })); });
    const firstToolbar = toolbarNode();
    const firstRequest = structuredClone(host.mutations[0]);
    await selectBody(secondPane);
    expect(firstToolbar).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByRole("region", { name: "选中文字操作" })).toHaveLength(1);
    const secondToolbar = screen.getByRole("region", { name: "选中文字操作" });
    expect(secondToolbar).not.toBe(firstToolbar);
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(within(secondToolbar).getByRole("button", { name: "保存摘录", exact: true })).toHaveFocus();
    fireEvent.click(within(secondToolbar).getByRole("button", { name: "关闭选段操作" }));
    expect(screen.queryByRole("region", { name: "选中文字操作" })).not.toBeInTheDocument();
    expect(firstToolbar).toBeInTheDocument();
    await clickBody(firstPane);
    expect(screen.getByRole("region", { name: "选中文字操作" })).toBe(firstToolbar);
    expect(firstToolbar.querySelector(".workspace-selection-quote").textContent).toBe(exactQuote);
    expect(within(firstToolbar).getByRole("button", { name: "保存摘录", exact: true })).toBeDisabled();
    expect(host.mutations).toEqual([firstRequest]);
    await act(async () => { fireEvent.click(within(firstToolbar).getByRole("button", { name: "查看已保存记录" })); });
    await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expect(host.mutations).toEqual([firstRequest]);
  });

  it("retains both unresolved requests while only the active pane owns shortcuts, including footer recovery", async () => {
    const host = hostFixture();
    render(<SplitPaneFixture host={host} />);
    const firstPane = screen.getByTestId("pane-a");
    const secondPane = screen.getByTestId("pane-b");
    await selectBody(firstPane);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true })); });
    const firstToolbar = toolbarNode();
    await selectBody(secondPane);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true })); });
    const secondToolbar = screen.getByRole("region", { name: "选中文字操作" });
    const requests = structuredClone(host.mutations);
    expect(requests).toHaveLength(2);
    expect(requests[0].mutation_id).not.toBe(requests[1].mutation_id);
    expect(firstToolbar).toHaveAttribute("aria-hidden", "true");
    await clickBody(firstPane);
    expect(screen.getByRole("region", { name: "选中文字操作" })).toBe(firstToolbar);
    expect(secondToolbar).toHaveAttribute("aria-hidden", "true");
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(firstToolbar).toContainElement(document.activeElement);
    await clickBody(secondPane);
    expect(screen.getByRole("region", { name: "选中文字操作" })).toBe(secondToolbar);
    const footer = within(firstPane).getByRole("button", { name: "摘录与书签" });
    footer.focus();
    await act(async () => { fireEvent.click(footer); });
    const dialog = await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expectSuspended(firstToolbar, dialog);
    expectSuspended(secondToolbar, dialog);
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "选中文字操作" })).toBe(firstToolbar);
    expect(secondToolbar).toHaveAttribute("aria-hidden", "true");
    expect(host.mutations).toEqual(requests);
  });

  it("does not steal another pane when an earlier pending save returns a late conflict", async () => {
    const host = hostFixture();
    const transport = host.api.fetchJson.getMockImplementation();
    let releaseSave;
    const pendingSave = new Promise(resolve => { releaseSave = resolve; });
    host.api.fetchJson.mockImplementation(async (path, options = {}) => {
      if (options.method === "POST") await pendingSave;
      return transport(path, options);
    });
    render(<SplitPaneFixture host={host} />);
    const firstPane = screen.getByTestId("pane-a");
    const secondPane = screen.getByTestId("pane-b");
    await selectBody(firstPane);
    fireEvent.click(screen.getByRole("button", { name: "保存摘录", exact: true }));
    const firstToolbar = toolbarNode();
    expect(within(firstToolbar).getByRole("button", { name: "正在保存", exact: true })).toBeDisabled();
    await selectBody(secondPane);
    await act(async () => { releaseSave(); await pendingSave; });
    await settleSelection();
    expect(firstToolbar).toHaveAttribute("aria-hidden", "true");
    const secondToolbar = screen.getByRole("region", { name: "选中文字操作" });
    expect(secondToolbar).not.toBe(firstToolbar);
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    expect(within(secondToolbar).getByRole("button", { name: "保存摘录", exact: true })).toHaveFocus();
    expect(host.mutations).toHaveLength(1);
    await act(async () => { fireEvent.click(within(firstPane).getByRole("button", { name: "摘录与书签" })); });
    await screen.findByRole("dialog", { name: "摘录与书签", exact: true });
    expect(host.mutations).toHaveLength(1);
  });
});
