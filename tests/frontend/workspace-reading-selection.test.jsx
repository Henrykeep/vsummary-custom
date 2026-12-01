import { webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { learningContentVersion } from "@workspace/workspace/model/learningReadingPosition";
import { captureReadingSelection, clearOwnedReadingSelection, readingMarkReference, readingSelectionRequest, readingSourceText } from "@workspace/workspace/model/readingSelection";
import { createReadingMarksApi, normalizeReadingMark, normalizeReadingMarksPage, normalizeReadingSource } from "@workspace/workspace/model/readingMarksApi";
import { useReadingSelection } from "@workspace/workspace/model/useReadingSelection";
import { useReadingMarks } from "@workspace/workspace/model/useReadingMarks";
import { normalizeReadingTargetText, resolveReadingTarget } from "@workspace/workspace/model/readingTarget";
import { WorkspaceReadingSelectionToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingSelectionToolbar";

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const sourceData = { title: "DDS", content: "## DDS\n发现节点，交换数据。\n\n## 可靠性\n重试需要明确的边界。" };
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};
let version;
const requestScope = { seriesId: "series-a", videoId: "video-a" };
const markFrom = (request, changes = {}) => ({ id: request.mutation_id, series_id: "series-a", video_id: "video-a", series_title: "机器人", video_title: "DDS",
  kind: request.kind, title: request.title, quote: request.quote, reference: request.reference, version: 1, source_status: "current", ...changes });
const pageFrom = (items, changes = {}) => ({ scope, items, total: items.length, page: 1, page_size: 20, has_more: false, ...changes });

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  version = await learningContentVersion(readingSourceText("ai_summary", sourceData));
});
afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function sourceFixture({ sourceKind = "ai_summary", seriesId = "series-a", videoId = "video-a", quote = "发现节点，交换数据。" } = {}) {
  const container = document.createElement("section");
  const source = document.createElement("article");
  source.dataset.readingSourceKind = sourceKind;
  source.dataset.readingContentVersion = version;
  source.dataset.readingTitle = sourceData.title;
  const heading = document.createElement("h2");
  heading.id = "ai-summary-outline-1";
  heading.textContent = "DDS";
  const paragraph = document.createElement("p");
  paragraph.setAttribute("data-reading-text", "");
  paragraph.textContent = quote;
  source.append(heading, paragraph);
  container.appendChild(source);
  document.body.appendChild(container);
  const select = (element = paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  return { container, source, heading, paragraph, select, resource: { seriesId, videoId } };
}

function sourceEnvelope(resource = requestScope, changes = {}) {
  return { scope, source: { series_id: resource.seriesId, video_id: resource.videoId, source_kind: "ai_summary", note_id: null,
    source_version: 3, content_version: version, title: "DDS", ...changes } };
}

function transportFixture() {
  const fetchJson = vi.fn(async (path, options = {}) => {
    const url = new URL(path, "http://cookie");
    const [, , , seriesId, videoId] = url.pathname.split("/");
    if (url.pathname.endsWith("/reading-source")) return sourceEnvelope({ seriesId, videoId });
    if (options.method === "POST") {
      const request = JSON.parse(options.body);
      return { scope, mark: markFrom(request, { series_id: seriesId, video_id: videoId }) };
    }
    if (options.method === "DELETE") return { scope, deleted_id: url.pathname.split("/").at(-1) };
    return pageFrom([]);
  });
  return { fetchJson };
}

async function inspectSelection() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 130)); });
}

function dispatchReadingPointer(target, type, changes = {}) {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }),
    { pointerType: "mouse", pointerId: 41, button: 0, isPrimary: true, ...changes });
  fireEvent(target, event);
}

function selectReadingRange(paragraph, startOffset, endOffset, notify = true) {
  const range = document.createRange();
  range.setStart(paragraph.firstChild, startOffset);
  range.setEnd(paragraph.firstChild, endOffset);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  if (notify) document.dispatchEvent(new Event("selectionchange"));
}

async function advanceReadingSelection(milliseconds = 130) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
}

describe("selection belongs to real reading text", () => {
  it("captures text with the current course, section and displayed body version", () => {
    const dom = sourceFixture();
    dom.select();
    expect(captureReadingSelection(window.getSelection(), dom.container, requestScope)).toMatchObject({ ...requestScope,
      sourceKind: "ai_summary", quote: "发现节点，交换数据。", anchor: "ai-summary-outline-1", anchorLabel: "DDS", displayedContentVersion: version });
  });

  it("rejects another course, inputs, editable content and controls", () => {
    const current = sourceFixture();
    const other = sourceFixture({ seriesId: "series-b", videoId: "video-b" });
    other.select();
    expect(captureReadingSelection(window.getSelection(), current.container, requestScope)).toBeNull();
    for (const tag of ["textarea", "input", "button"]) {
      const control = document.createElement(tag);
      control.textContent = "不是课程正文";
      current.source.appendChild(control);
      current.select(control);
      expect(captureReadingSelection(window.getSelection(), current.container, requestScope)).toBeNull();
    }
    current.paragraph.contentEditable = "true";
    current.paragraph.setAttribute("contenteditable", "true");
    current.select();
    expect(captureReadingSelection(window.getSelection(), current.container, requestScope)).toBeNull();
  });

  it("never mixes a summary and an embedded transcript in one selection", () => {
    const dom = sourceFixture();
    const transcript = document.createElement("p");
    transcript.dataset.readingSourceKind = "transcript";
    transcript.setAttribute("data-reading-text", "");
    transcript.textContent = "原文不是概括。";
    dom.source.appendChild(transcript);
    const range = document.createRange();
    range.setStart(dom.paragraph.firstChild, 0);
    range.setEnd(transcript.firstChild, transcript.textContent.length);
    window.getSelection().addRange(range);
    expect(captureReadingSelection(window.getSelection(), dom.container, requestScope)).toBeNull();
  });

  it("clears only its owned selection when a pane closes", () => {
    const current = sourceFixture();
    const other = sourceFixture();
    other.select();
    clearOwnedReadingSelection(current.container);
    expect(window.getSelection().toString()).toBe(other.paragraph.textContent);
    clearOwnedReadingSelection(other.container);
    expect(window.getSelection().isCollapsed).toBe(true);
  });

  it("rejects oversized selections without silently truncating the quotation", () => {
    const dom = sourceFixture({ quote: "字".repeat(4001) });
    dom.select();
    expect(() => captureReadingSelection(window.getSelection(), dom.container, requestScope)).toThrow(/4000/);
  });

  it("uses transcript paragraph text and exact original time as one verified source", () => {
    const dom = sourceFixture({ sourceKind: "transcript" });
    dom.source.dataset.readingStartSeconds = "5";
    dom.source.dataset.readingEndSeconds = "10";
    dom.select();
    expect(captureReadingSelection(window.getSelection(), dom.container, requestScope)).toMatchObject({ sourceKind: "transcript", anchor: null, startSeconds: 5, endSeconds: 10 });
  });
});

describe("pointer selection waits for a completed drag", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it.each(["mouse", "pen"])("defers %s drag candidates until the matching pointer releases outside the reading pane", async (pointerType) => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown", { pointerType });
    selectReadingRange(dom.paragraph, 0, 2);
    await advanceReadingSelection(260);
    expect(hook.result.current.selection).toBeNull();
    expect(hook.result.current.loading).toBe(false);
    expect(api.fetchJson).not.toHaveBeenCalled();
    dom.select();
    await advanceReadingSelection(260);
    expect(hook.result.current.selection).toBeNull();
    expect(api.fetchJson).not.toHaveBeenCalled();
    dispatchReadingPointer(document.body, "pointerup", { pointerType });
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: dom.paragraph.textContent, scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("cancels an earlier queued inspection when a new mouse drag starts", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dom.select();
    await advanceReadingSelection(50);
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    selectReadingRange(dom.paragraph, 0, 4);
    await advanceReadingSelection(260);
    expect(hook.result.current.selection).toBeNull();
    expect(api.fetchJson).not.toHaveBeenCalled();
    dispatchReadingPointer(document, "pointerup");
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: "发现节点", scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("ignores other pointer releases and cancellations while the original drag remains active", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    dom.select();
    dispatchReadingPointer(dom.paragraph, "pointerdown", { pointerId: 42, pointerType: "pen" });
    dispatchReadingPointer(document, "pointerup", { pointerId: 42, pointerType: "pen" });
    dispatchReadingPointer(document, "pointercancel", { pointerId: 42, pointerType: "pen" });
    await advanceReadingSelection(260);
    expect(hook.result.current.selection).toBeNull();
    expect(api.fetchJson).not.toHaveBeenCalled();
    dispatchReadingPointer(document, "pointerup");
    await advanceReadingSelection();
    expect(hook.result.current.selection?.scope).toEqual(scope);
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("cancels a drag without publishing it and allows later keyboard inspection", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    dom.select();
    dispatchReadingPointer(document, "pointercancel");
    await advanceReadingSelection(260);
    expect(hook.result.current.selection).toBeNull();
    expect(api.fetchJson).not.toHaveBeenCalled();
    fireEvent.keyUp(dom.paragraph, { key: "ArrowRight", shiftKey: true });
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: dom.paragraph.textContent, scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("captures the final range once when pointerup also bubbles through the reading container", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    selectReadingRange(dom.paragraph, 0, 2);
    await advanceReadingSelection(130);
    dom.select();
    dispatchReadingPointer(dom.paragraph, "pointerup");
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: dom.paragraph.textContent, scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("accepts a different selectionchange range after cancellation without requiring another pointer", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    dom.select();
    dispatchReadingPointer(document, "pointercancel");
    await advanceReadingSelection(260);
    expect(api.fetchJson).not.toHaveBeenCalled();
    selectReadingRange(dom.paragraph, 0, 4);
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: "发现节点", scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("keeps touch long-press selection and subsequent range changes usable before touch pointerup", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dispatchReadingPointer(dom.paragraph, "pointerdown", { pointerType: "touch" });
    selectReadingRange(dom.paragraph, 0, 4);
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: "发现节点", scope });
    dom.select();
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: dom.paragraph.textContent, scope });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("keeps keyboard selection inspection available without a pointer drag", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    selectReadingRange(dom.paragraph, 0, 4, false);
    fireEvent.keyUp(dom.paragraph, { key: "ArrowRight", shiftKey: true });
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: "发现节点", scope });
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it.each([
    ["disabled", false],
    ["disabled", true],
    ["unmounted", false],
    ["unmounted", true],
  ])("cleans pointer ownership, document listeners and queued capture when %s (already released: %s)", async (termination, released) => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const added = vi.spyOn(document, "addEventListener");
    const removed = vi.spyOn(document, "removeEventListener");
    const containerAdded = vi.spyOn(dom.container, "addEventListener");
    const containerRemoved = vi.spyOn(dom.container, "removeEventListener");
    const hook = renderHook(({ enabled }) => useReadingSelection({ api, containerRef, ...requestScope, enabled, sourceIdentity: "body-1" }),
      { initialProps: { enabled: true } });
    const pointerUp = added.mock.calls.find(([type]) => type === "pointerup")?.[1];
    const pointerCancel = added.mock.calls.find(([type]) => type === "pointercancel")?.[1];
    const pointerDown = containerAdded.mock.calls.find(([type]) => type === "pointerdown")?.[1];
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    dom.select();
    if (released) dispatchReadingPointer(document, "pointerup");
    if (termination === "disabled") hook.rerender({ enabled: false });
    else hook.unmount();
    expect(pointerUp).toBeTypeOf("function");
    expect(pointerCancel).toBeTypeOf("function");
    expect(pointerDown).toBeTypeOf("function");
    expect(removed).toHaveBeenCalledWith("pointerup", pointerUp);
    expect(removed).toHaveBeenCalledWith("pointercancel", pointerCancel);
    expect(containerRemoved).toHaveBeenCalledWith("pointerdown", pointerDown);
    dom.select();
    dispatchReadingPointer(document, "pointerup");
    dispatchReadingPointer(document, "pointercancel");
    await advanceReadingSelection(1000);
    expect(api.fetchJson).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    if (termination === "disabled") {
      hook.rerender({ enabled: true });
      dispatchReadingPointer(dom.paragraph, "pointerdown");
      dom.select();
      dispatchReadingPointer(document, "pointerup");
      await advanceReadingSelection();
      expect(hook.result.current.selection?.scope).toEqual(scope);
      expect(api.fetchJson).toHaveBeenCalledOnce();
    }
  });

  it.each(["toolbar", "button", "reading-ui"])("does not treat a %s pointerdown as a body selection drag", async (controlKind) => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    const control = document.createElement(controlKind === "reading-ui" ? "span" : "button");
    control.textContent = "选段操作";
    if (controlKind === "reading-ui") control.setAttribute("data-reading-ui", "");
    if (controlKind === "toolbar") document.body.appendChild(control);
    else dom.source.appendChild(control);
    dispatchReadingPointer(control, "pointerdown");
    dom.select();
    await advanceReadingSelection();
    expect(hook.result.current.selection?.scope).toEqual(scope);
    expect(api.fetchJson).toHaveBeenCalledOnce();
  });

  it("does not interrupt an existing save when pointer or keyboard selection events arrive", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dom.select();
    await advanceReadingSelection();
    const pending = deferred();
    api.fetchJson.mockImplementationOnce(() => pending.promise);
    let saveResult;
    act(() => { saveResult = hook.result.current.saveExcerpt(); });
    const request = JSON.parse(api.fetchJson.mock.calls[1][1].body);
    dispatchReadingPointer(dom.paragraph, "pointerdown");
    selectReadingRange(dom.paragraph, 0, 2);
    dispatchReadingPointer(document, "pointercancel");
    dispatchReadingPointer(document, "pointerup");
    fireEvent.keyUp(dom.paragraph, { key: "ArrowRight", shiftKey: true });
    await advanceReadingSelection();
    expect(hook.result.current.saving).toBe("excerpt");
    expect(hook.result.current.selection.quote).toBe(request.quote);
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    await act(async () => { pending.resolve({ scope, mark: markFrom(request) }); await saveResult; });
    expect(hook.result.current.selection).toBeNull();
    expect(hook.result.current.noticeKind).toBe("excerpt");
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
  });

  it("focuses the real toolbar with Alt+Enter without saving or starting a body pointer drag", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    selectReadingRange(dom.paragraph, 0, 4);
    await advanceReadingSelection();
    render(<WorkspaceReadingSelectionToolbar selectionState={hook.result.current} canPrepareQuestion={false} />);
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    const saveButton = screen.getByRole("button", { name: "保存摘录" });
    expect(saveButton).toHaveFocus();
    expect(api.fetchJson).toHaveBeenCalledOnce();
    dispatchReadingPointer(saveButton, "pointerdown");
    dom.select();
    await advanceReadingSelection();
    expect(hook.result.current.selection).toMatchObject({ quote: dom.paragraph.textContent, scope });
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    await act(async () => { fireEvent.click(saveButton); });
    expect(hook.result.current.noticeKind).toBe("excerpt");
    expect(api.fetchJson).toHaveBeenCalledTimes(3);
    expect(api.fetchJson.mock.calls[2][1].method).toBe("POST");
  });
});

describe("draft preparation and safe save recovery", () => {
  it("does nothing on mount, verifies a selection read-only, then prepares a draft only on request", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const onPrepareQuestion = vi.fn().mockResolvedValue(true);
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1", onPrepareQuestion }));
    expect(api.fetchJson).not.toHaveBeenCalled();
    dom.select();
    await inspectSelection();
    await waitFor(() => expect(hook.result.current.selection?.scope).toEqual(scope));
    expect(onPrepareQuestion).not.toHaveBeenCalled();
    expect(api.fetchJson.mock.calls.every(([, options]) => !options?.method)).toBe(true);
    await act(() => hook.result.current.prepareQuestion());
    expect(onPrepareQuestion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...requestScope, scope, sourceVersion: 3, contentVersion: version, quote: dom.paragraph.textContent }));
    expect(onPrepareQuestion.mock.calls[0][0]).not.toHaveProperty("range");
    expect(onPrepareQuestion.mock.calls[0][0]).not.toHaveProperty("sourceElement");
    expect(hook.result.current.notice).toMatch(/尚未发送/);
    expect(api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("keeps the quotation when the host refuses to replace an existing draft", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const onPrepareQuestion = vi.fn().mockResolvedValue(false);
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1", onPrepareQuestion }));
    dom.select();
    await inspectSelection();
    await act(() => hook.result.current.prepareQuestion());
    expect(hook.result.current.selection.quote).toBe(dom.paragraph.textContent);
    expect(hook.result.current.saving).toBeNull();
    expect(api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("retries a lost save response using the same immutable mutation and source pointer", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dom.select();
    await inspectSelection();
    api.fetchJson.mockRejectedValueOnce(new TypeError("offline"));
    await act(() => hook.result.current.saveExcerpt());
    const first = api.fetchJson.mock.calls[1];
    expect(hook.result.current.selection.quote).toBe(dom.paragraph.textContent);
    expect(hook.result.current.error).toMatch(/仍保留/);
    await act(() => hook.result.current.saveExcerpt());
    expect(api.fetchJson.mock.calls[2]).toEqual(first);
    expect(JSON.parse(first[1].body)).toMatchObject({ expected_workspace_id: "workspace-1", expected_actor_id: "student",
      reference: { source_kind: "ai_summary", source_version: 3, content_version: version, anchor: "ai-summary-outline-1" } });
    expect(hook.result.current.selection).toBeNull();
  });

  it("never attaches old displayed text to a newer server body hash", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    api.fetchJson.mockResolvedValueOnce(sourceEnvelope(requestScope, { content_version: `sha256:${"b".repeat(64)}` }));
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1", onPrepareQuestion: vi.fn() }));
    dom.select();
    await inspectSelection();
    expect(hook.result.current.error).toMatch(/不会把旧选段标为新来源/);
    expect(hook.result.current.selection.scope).toBeUndefined();
    await act(() => hook.result.current.saveBookmark());
    expect(api.fetchJson).toHaveBeenCalledTimes(1);
  });

  it("ignores a delayed source GET after a course or content change", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const pending = deferred();
    api.fetchJson.mockImplementationOnce(() => pending.promise);
    const containerRef = { current: dom.container };
    const hook = renderHook(({ resource, body }) => useReadingSelection({ api, containerRef, ...resource, sourceIdentity: body }),
      { initialProps: { resource: requestScope, body: "body-1" } });
    dom.select();
    await inspectSelection();
    hook.rerender({ resource: { seriesId: "series-b", videoId: "video-b" }, body: "body-2" });
    await act(async () => pending.resolve(sourceEnvelope()));
    expect(hook.result.current.selection).toBeNull();
    expect(hook.result.current.loading).toBe(false);
    expect(window.getSelection().isCollapsed).toBe(true);
  });

  it("allows new-course selection while an old save is pending and ignores the old acknowledgement", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(({ resource }) => useReadingSelection({ api, containerRef, ...resource, sourceIdentity: resource.videoId }), { initialProps: { resource: requestScope } });
    dom.select();
    await inspectSelection();
    const pending = deferred();
    api.fetchJson.mockImplementationOnce(() => pending.promise);
    let oldSave;
    act(() => { oldSave = hook.result.current.saveExcerpt(); });
    const oldRequest = JSON.parse(api.fetchJson.mock.calls[1][1].body);
    hook.rerender({ resource: { seriesId: "series-b", videoId: "video-b" } });
    dom.select();
    await inspectSelection();
    expect(hook.result.current.selection.seriesId).toBe("series-b");
    await act(async () => { pending.resolve({ scope, mark: markFrom(oldRequest) }); await oldSave; });
    expect(hook.result.current.selection.seriesId).toBe("series-b");
    expect(hook.result.current.notice).toBe("");
  });

  it("requires source revalidation after an account or source conflict without discarding the quote", async () => {
    const dom = sourceFixture();
    const api = transportFixture();
    const containerRef = { current: dom.container };
    const hook = renderHook(() => useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1" }));
    dom.select();
    await inspectSelection();
    api.fetchJson.mockRejectedValueOnce(Object.assign(new Error("当前账号变化"), { status: 403, code: "reading_scope_changed" }));
    await act(() => hook.result.current.saveExcerpt());
    expect(hook.result.current.selection.quote).toBe(dom.paragraph.textContent);
    expect(hook.result.current.selection.scope).toBeNull();
    await act(() => hook.result.current.saveExcerpt());
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
  });
});

describe("source versions, bookmark and pagination contracts", () => {
  it("clears private marks immediately when the same API changes its owner scope", async () => {
    const selection = { ...requestScope, scope, sourceKind: "ai_summary", sourceVersion: 3, contentVersion: version,
      quote: "原账号摘录", anchor: "document-start", anchorLabel: "DDS", title: "DDS", noteId: null, ordinal: 0, startSeconds: null, endSeconds: null };
    const mark = markFrom(readingSelectionRequest(selection, "excerpt", "private-mark"));
    const pending = deferred();
    const api = { fetchJson: vi.fn().mockResolvedValueOnce(pageFrom([mark])).mockImplementationOnce(() => pending.promise) };
    const hook = renderHook(({ scopeKey }) => useReadingMarks({ api, scopeKey }), { initialProps: { scopeKey: "workspace-1:student" } });
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    hook.rerender({ scopeKey: "workspace-1:other-student" });
    expect(hook.result.current.items).toEqual([]);
    await act(async () => pending.resolve(pageFrom([], { scope: { ...scope, actor_id: "other-student" } })));
    expect(hook.result.current.scope.actor_id).toBe("other-student");
    expect(api.fetchJson.mock.calls.every(([, options]) => !options?.method)).toBe(true);
  });

  it("binds full source hash to visible fields without counting attached transcript metadata", () => {
    const summary = { title: "DDS", core_problem: "发现", key_takeaways: ["要点"], chapters: [{ id: "c1", title: "节点", summary: "发现节点", key_points: ["通信"], transcript_segments: [{ text: "附加原文" }] }] };
    expect(readingSourceText("structured_summary", summary)).toBe("DDS\x1f\x1f发现\x1f要点\x1fc1\x1f节点\x1f发现节点\x1f通信");
    expect(readingSourceText("transcript", { segments: [{ start_seconds: 5.001, end_seconds: 10.2, text: "原文" }] })).toBe("5001\x1f10200\x1f原文");
  });

  it("rejects malformed source and reference versions before navigation", () => {
    const reference = { source_kind: "ai_summary", source_version: 3, content_version: version, anchor: "ai-summary-outline-1" };
    const mark = markFrom({ mutation_id: "mark", kind: "bookmark", title: "DDS", quote: "", reference });
    for (const value of [{ ...mark, reference: { ...reference, content_version: "invalid" } }, { ...mark, source_status: "trusted" },
      { ...mark, reference: { ...reference, start_seconds: 5, end_seconds: 1 } }]) expect(() => normalizeReadingMark(value)).toThrow();
    expect(() => normalizeReadingSource(sourceEnvelope(requestScope, { source_version: -1 }))).toThrow();
    expect(() => normalizeReadingMarksPage(pageFrom([mark], { page_size: 80 }))).toThrow();
  });

  it("maps saved bookmarks to one scope-specific reading request rather than sending anything", () => {
    const selection = { ...requestScope, scope, sourceKind: "ai_summary", sourceVersion: 3, contentVersion: version,
      quote: "原摘录", anchor: "ai-summary-outline-1", anchorLabel: "DDS", title: "DDS", noteId: null, ordinal: 0, startSeconds: null, endSeconds: null };
    const request = readingSelectionRequest(selection, "bookmark", "id");
    expect(readingMarkReference(markFrom(request))).toMatchObject({ ...requestScope, sourceKind: "ai_summary", contentVersion: version,
      anchor: "ai-summary-outline-1", matchedText: "原摘录" });
    expect(request).not.toHaveProperty("send");
  });

  it("pages across courses read-only and rejects deletion of records not in the current view", async () => {
    const api = transportFixture();
    const request = { mutation_id: "mark-1", kind: "bookmark", title: "DDS", quote: "", reference: { source_kind: "ai_summary", source_version: 3, content_version: version } };
    const mark = markFrom(request);
    const otherMark = markFrom({ ...request, mutation_id: "mark-2" }, { series_id: "series-b", video_id: "video-b" });
    api.fetchJson.mockResolvedValueOnce(pageFrom([mark], { total: 21, has_more: true }));
    api.fetchJson.mockResolvedValueOnce(pageFrom([otherMark], { total: 21, page: 2 }));
    const hook = renderHook(() => useReadingMarks({ api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    expect(api.fetchJson.mock.calls.every(([, options]) => !options?.method)).toBe(true);
    await act(() => hook.result.current.loadMore());
    expect(hook.result.current.items).toHaveLength(2);
    await act(() => hook.result.current.remove({ ...mark, id: "not-in-this-list" }));
    expect(api.fetchJson).toHaveBeenCalledTimes(2);
    api.fetchJson.mockResolvedValueOnce({ scope, deleted_id: mark.id }).mockResolvedValue(pageFrom([otherMark]));
    await act(() => hook.result.current.remove(mark));
    expect(api.fetchJson.mock.calls[2][1].method).toBe("DELETE");
    expect(api.fetchJson.mock.calls[2][0]).toMatch(/expected_actor_id=student/);
    expect(hook.result.current.items.map((entry) => entry.id)).toEqual(["mark-2"]);
  });

  it("keeps an unsaved selection title and full quote while deleting and rereading saved marks", async () => {
    const dom = sourceFixture();
    const containerRef = { current: dom.container };
    const savedMark = markFrom({ mutation_id: "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5", kind: "excerpt", title: "旧摘录", quote: "旧选段",
      reference: { source_kind: "ai_summary", source_version: 3, content_version: version } });
    let deleted = false;
    const api = { fetchJson: vi.fn(async (path, options = {}) => {
      if (path.includes("/reading-source?")) return sourceEnvelope();
      if (options.method === "DELETE") { deleted = true; return { scope, deleted_id: savedMark.id }; }
      return pageFrom(deleted ? [] : [savedMark]);
    }) };
    const onPrepareQuestion = vi.fn();
    const hook = renderHook(() => ({
      selection: useReadingSelection({ api, containerRef, ...requestScope, sourceIdentity: "body-1", onPrepareQuestion }),
      marks: useReadingMarks({ api }),
    }));
    await waitFor(() => expect(hook.result.current.marks.items).toHaveLength(1));
    dom.select();
    await inspectSelection();
    await waitFor(() => expect(hook.result.current.selection.selection?.scope).toEqual(scope));
    const draft = hook.result.current.selection.selection;
    expect(draft).toMatchObject({ title: "DDS", quote: dom.paragraph.textContent });

    await act(() => hook.result.current.marks.remove(savedMark));

    expect(hook.result.current.marks.items).toEqual([]);
    expect(hook.result.current.selection.selection).toBe(draft);
    expect(window.getSelection().toString()).toBe(draft.quote);
    expect(api.fetchJson.mock.calls.some(([, options]) => options.method === "POST")).toBe(false);
    expect(onPrepareQuestion).not.toHaveBeenCalled();
  });

  it("normalizes the API before accepting a wrong-course source response", async () => {
    const api = createReadingMarksApi({ fetchJson: vi.fn().mockResolvedValue(sourceEnvelope({ seriesId: "series-b", videoId: "video-b" })) });
    await expect(api.source("series-a", "video-a", "ai_summary")).rejects.toThrow(/课节/);
  });
});

describe("references resolve within the visible document", () => {
  it("uses verified text inside the requested chapter before a same-text hit elsewhere", () => {
    const root = document.createElement("article");
    root.innerHTML = '<section data-reading-anchor="one"><p>发现节点</p></section><section data-reading-anchor="two"><p>发现节点</p></section>';
    const result = resolveReadingTarget(root, { anchor: "two", matchedText: "发现节点" });
    expect(result.exactText).toBe(true);
    expect(result.element.closest("section").dataset.readingAnchor).toBe("two");
  });

  it("never trusts a reused old heading line after body changes and falls back by name", () => {
    const root = document.createElement("article");
    root.innerHTML = '<h2 id="ai-summary-outline-1">不相关新段</h2><h2 id="ai-summary-outline-8">DDS</h2>';
    const result = resolveReadingTarget(root, { anchor: "ai-summary-outline-1", anchorLabel: "DDS", sourceStatus: "changed", contentVersion: `sha256:${"c".repeat(64)}` }, { contentVersion: version });
    expect(result.element.id).toBe("ai-summary-outline-8");
    expect(result.fallback).toBe(true);
  });

  it("does not mistake literal multiplication or code characters for equal source text", () => {
    expect(normalizeReadingTargetText("2*3")).toBe("2*3");
    expect(normalizeReadingTargetText("`std::vector<T>`")).toBe("std::vector<T>");
    const root = document.createElement("article");
    root.textContent = "2*3";
    expect(resolveReadingTarget(root, { matchedText: "23" }).exactText).toBe(false);
  });

  it("never searches another course DOM even when it contains a matching heading ID", () => {
    const first = sourceFixture();
    const second = sourceFixture({ quote: "另一门课" });
    expect(resolveReadingTarget(second.container, { anchor: first.heading.id, matchedText: first.paragraph.textContent }).exactText).toBe(false);
  });
});
