import { webcrypto } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningReadingPosition, learningContentVersion, resolveLearningReadingPosition, restoreLearningReadingPosition } from "@workspace/workspace/model/learningReadingPosition";
import { useLearningReadingPosition } from "@workspace/workspace/model/useLearningReadingPosition";

const items = [{ id: "chapter-1", label: "发现节点" }, { id: "chapter-2", label: "DDS" }];
const version = "sha256:original";
const pointer = (changes = {}) => ({ anchor_id: "chapter-2", anchor_label: "DDS", ordinal: 1,
  offset_ratio: 0.4, content_version: version, source_version: 3, ...changes });
const rect = (top, bottom) => ({ top, bottom, height: bottom - top, left: 0, right: 600, width: 600 });
let frames;

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
});
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function documentFixture() {
  const container = document.createElement("div");
  container.style.overflowY = "auto";
  container.getBoundingClientRect = () => rect(100, 600);
  container.scrollBy = vi.fn();
  const body = document.createElement("article");
  body.setAttribute("data-learning-document", "");
  body.getBoundingClientRect = () => rect(-200, 1000);
  const headings = items.map((item, index) => {
    const element = document.createElement("h2");
    element.id = item.id;
    element.textContent = item.label;
    element.getBoundingClientRect = () => rect(index ? 200 : -200, index ? 230 : -170);
    element.scrollIntoView = vi.fn();
    body.appendChild(element);
    return element;
  });
  container.appendChild(body);
  document.body.appendChild(container);
  return { container, body, headings, getElement: (id) => headings.find((element) => element.id === id) };
}

async function settleHash() {
  await act(async () => { await learningContentVersion("barrier"); });
}

function flushFrames() {
  act(() => { frames.splice(0).forEach((callback) => callback(0)); });
}

describe("stable reading anchors", () => {
  it("hashes the full content and detects changes beyond an unchanged heading", async () => {
    const first = await learningContentVersion("## DDS\n第一段\n最后一段");
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(await learningContentVersion("## DDS\n第一段\n最后一段")).toBe(first);
    expect(await learningContentVersion("## DDS\n第一段\n最后一段已改版")).not.toBe(first);
  });

  it("uses an exact anchor and section offset only for the same source and body", () => {
    expect(resolveLearningReadingPosition(pointer(), items, version, 3)).toEqual({ item: items[1], changed: false, offsetRatio: 0.4 });
    expect(resolveLearningReadingPosition(pointer(), items, version, 4)).toEqual({ item: items[1], changed: true, offsetRatio: 0 });
    expect(resolveLearningReadingPosition(pointer(), items, "sha256:new-body", 3)).toEqual({ item: items[1], changed: true, offsetRatio: 0 });
  });

  it("falls back by same section name, then a bounded neighboring ordinal", () => {
    const renamedId = [{ id: "new-dds", label: "DDS" }, { id: "last", label: "总结" }];
    expect(resolveLearningReadingPosition(pointer(), renamedId, "sha256:new", 3).item.id).toBe("new-dds");
    expect(resolveLearningReadingPosition(pointer({ anchor_label: "删除的小节", ordinal: 20 }), renamedId, "sha256:new", 3).item.id).toBe("last");
    expect(resolveLearningReadingPosition(null, renamedId, version, 3).item).toBeNull();
  });

  it("measures offset relative to the full section instead of the heading height", () => {
    const { container, headings } = documentFixture();
    const value = createLearningReadingPosition(items[0], items, headings[0], container, version, headings[1]);
    expect(value).toMatchObject({ anchor_id: "chapter-1", ordinal: 0, offset_ratio: 0.75 });
    restoreLearningReadingPosition({ item: items[0], offsetRatio: 0.75 }, headings[0], container, headings[1]);
    expect(headings[0].scrollIntoView).toHaveBeenCalledWith({ behavior: "instant", block: "start" });
    expect(container.scrollBy).toHaveBeenCalledWith({ top: 300, behavior: "instant" });
  });
});

describe("reading restoration does not create activity", () => {
  it("restores another actor in the same document without inheriting the first actor marker", async () => {
    const dom = documentFixture();
    const content = "the same shared course";
    const contentVersion = await learningContentVersion(content);
    const learning = { enabled: true, ready: true, scope: { workspace_id: "workspace", actor_id: "first" },
      progress: { series_id: "series", video_id: "video", current_source_version: 3,
        reading: { overview: pointer({ content_version: contentVersion }) } }, trackReading: vi.fn() };
    const hook = renderHook(({ value }) => useLearningReadingPosition({ learning: value, tool: "overview", content, items, getElement: dom.getElement }), { initialProps: { value: learning } });
    await waitFor(() => expect(frames.length).toBe(1));
    flushFrames();
    hook.rerender({ value: { ...learning, scope: { workspace_id: "workspace", actor_id: "second" },
      progress: { ...learning.progress, reading: { overview: pointer({ anchor_id: "chapter-1", anchor_label: "发现节点", ordinal: 0, content_version: contentVersion }) } } } });
    flushFrames();
    expect(dom.headings[0].scrollIntoView).toHaveBeenCalledTimes(1);
    expect(dom.headings[1].scrollIntoView).toHaveBeenCalledTimes(1);
    expect(learning.trackReading).not.toHaveBeenCalled();
  });

  it("restores a server pointer without saving and suppresses its automatic scroll", async () => {
    const dom = documentFixture();
    const content = "a saved document";
    const contentVersion = await learningContentVersion(content);
    const learning = { enabled: true, ready: true, progress: { series_id: "series", video_id: "video", current_source_version: 3,
      reading: { overview: pointer({ content_version: contentVersion }) } }, trackReading: vi.fn() };
    const hook = renderHook(() => useLearningReadingPosition({ learning, tool: "overview", content, items, getElement: dom.getElement }));
    await waitFor(() => expect(frames.length).toBe(1));
    flushFrames();
    expect(dom.headings[1].scrollIntoView).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.record("chapter-2"));
    expect(learning.trackReading).not.toHaveBeenCalled();
    act(() => hook.result.current.record("chapter-1", true));
    expect(learning.trackReading).toHaveBeenCalledExactlyOnceWith("overview", expect.objectContaining({ anchor_id: "chapter-1", offset_ratio: 0, content_version: contentVersion }));
  });

  it("records deliberate reading but never creates progress merely on mount", async () => {
    const dom = documentFixture();
    const learning = { enabled: true, ready: true, progress: { series_id: "series", video_id: "video", current_source_version: 3, reading: {} }, trackReading: vi.fn() };
    const hook = renderHook(() => useLearningReadingPosition({ learning, tool: "ai-summary", content: "new document", items, getElement: dom.getElement }));
    await settleHash();
    expect(learning.trackReading).not.toHaveBeenCalled();
    act(() => hook.result.current.record("chapter-1"));
    expect(learning.trackReading).toHaveBeenCalledExactlyOnceWith("ai-summary", expect.objectContaining({ anchor_id: "chapter-1", offset_ratio: 0.75 }));
  });

  it("reconsiders a changed source even when rendered content has the same hash", async () => {
    const dom = documentFixture();
    const content = "unchanged body";
    const contentVersion = await learningContentVersion(content);
    const learning = { enabled: true, ready: true, progress: { series_id: "series", video_id: "video", current_source_version: 3,
      reading: { overview: pointer({ content_version: contentVersion }) } }, trackReading: vi.fn() };
    const hook = renderHook(({ value }) => useLearningReadingPosition({ learning: value, tool: "overview", content, items, getElement: dom.getElement }), { initialProps: { value: learning } });
    await waitFor(() => expect(frames.length).toBe(1));
    flushFrames();
    hook.rerender({ value: { ...learning, progress: { ...learning.progress, current_source_version: 4 } } });
    flushFrames();
    expect(hook.result.current.notice).toMatch(/正文版本已变化/);
    expect(dom.headings[1].scrollIntoView).toHaveBeenCalledTimes(2);
    expect(learning.trackReading).not.toHaveBeenCalled();
  });

  it("never steals an explicit citation, search, or bookmark navigation", async () => {
    const dom = documentFixture();
    const content = "body with references";
    const contentVersion = await learningContentVersion(content);
    const learning = { enabled: true, ready: true, progress: { series_id: "series", video_id: "video", current_source_version: 3,
      reading: { overview: pointer({ content_version: contentVersion }) } }, trackReading: vi.fn() };
    const hook = renderHook(({ revision }) => useLearningReadingPosition({ learning, tool: "overview", content, items, getElement: dom.getElement, navigationRevision: revision }), { initialProps: { revision: "explicit-1" } });
    await settleHash();
    flushFrames();
    hook.rerender({ revision: null });
    flushFrames();
    expect(dom.headings[1].scrollIntoView).not.toHaveBeenCalled();
    expect(learning.trackReading).not.toHaveBeenCalled();
  });

  it("scopes DOM lookup to the active document, not another course with matching IDs", async () => {
    const other = documentFixture();
    const current = documentFixture();
    const content = "current course";
    const contentVersion = await learningContentVersion(content);
    const learning = { enabled: true, ready: true, progress: { series_id: "course-b", video_id: "video-b", current_source_version: 3,
      reading: { overview: pointer({ content_version: contentVersion }) } }, trackReading: vi.fn() };
    renderHook(() => useLearningReadingPosition({ learning, tool: "overview", content, items, getElement: current.getElement }));
    await waitFor(() => expect(frames.length).toBe(1));
    flushFrames();
    expect(current.headings[1].scrollIntoView).toHaveBeenCalledTimes(1);
    expect(other.headings[1].scrollIntoView).not.toHaveBeenCalled();
  });

  it("waits for the new content hash before saving a replaced document", async () => {
    const dom = documentFixture();
    const learning = { enabled: true, ready: true, progress: { series_id: "series", video_id: "video", current_source_version: 3, reading: {} }, trackReading: vi.fn() };
    const hook = renderHook(({ content }) => useLearningReadingPosition({ learning, tool: "overview", content, items, getElement: dom.getElement }), { initialProps: { content: "old" } });
    await settleHash();
    hook.rerender({ content: "replaced" });
    act(() => hook.result.current.record("chapter-1", true));
    expect(learning.trackReading).not.toHaveBeenCalled();
    await settleHash();
    act(() => hook.result.current.record("chapter-1", true));
    expect(learning.trackReading).toHaveBeenCalledExactlyOnceWith("overview", expect.objectContaining({ content_version: await learningContentVersion("replaced") }));
  });
});
