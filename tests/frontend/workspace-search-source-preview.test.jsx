import { useRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceSearchApi } from "@workspace/workspace/model/workspaceSearchApi";
import { WorkspaceSearchSourceNotice, WorkspaceSearchSourcePreview } from "@workspace/workspace/ui/WorkspaceSearchSourcePreview";

function savedResult(id = "manual_note:note-1") {
  return { id, source_kind: "manual_note", title: "保存笔记", series_id: "series-1", series_title: "课程",
    video_id: "video-1", video_title: "第一节", source_version: 2, excerpt: "已保存命中片段",
    reference: { field: "content", ordinal: null, segment_id: null, part_id: "content", match_offset: 80, excerpt_offset: 16 } };
}

function preview(result = savedResult(), changes = {}) {
  const windowText = changes.window_text ?? "关键词附近的真实保存正文";
  return { id: result.id, query: "关键词", source_kind: result.source_kind, workspace_id: "workspace-1", actor_id: "student",
    title: result.title, series_title: "课程", video_title: "第一节", available: true, changed: false,
    notice: "该命中位于已保存原文的其他字段。以下是当前原文片段，不是完整全文。",
    match: result, window_text: windowText, window_offset: 0, field_length: Array.from(windowText).length,
    has_before: false, has_after: false, window_hash: "sha256:test-window-only", ...changes };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () { return this.parentElement; });
});
afterEach(() => vi.restoreAllMocks());

describe("readonly saved-source transport", () => {
  it("posts only an allowlisted result reference, prior version and excerpt with the cancellation signal", async () => {
    const result = savedResult();
    const controller = new AbortController();
    const fetchJson = vi.fn().mockResolvedValue(preview(result));
    await createWorkspaceSearchApi(fetchJson).loadWorkspaceSearchSourcePreview({ result, query: " 关键词 ", signal: controller.signal });
    const [url, options] = fetchJson.mock.calls[0];
    expect(url).toBe("/api/workspace/search/source-preview");
    expect(options.method).toBe("POST");
    expect(options.signal).toBe(controller.signal);
    expect(JSON.parse(options.body)).toEqual({ result_id: result.id, query: "关键词", source_version: 2,
      reference: result.reference, expected_excerpt: result.excerpt });
  });

  it("validates source/query echo, reference presence, kind and a Unicode character window limit", async () => {
    const result = savedResult();
    for (const payload of [preview(result, { id: "manual_note:other" }), preview(result, { query: "旧词" }),
      preview(result, { source_kind: "transcript" }), preview(result, { match: null }),
      preview(result, { window_text: "字".repeat(2501) })]) {
      const api = createWorkspaceSearchApi(vi.fn().mockResolvedValue(payload));
      await expect(api.loadWorkspaceSearchSourcePreview({ result, query: "关键词" })).rejects.toThrow("响应不一致");
    }
    const unicode = preview(result, { query: "😀", window_text: "😀".repeat(2500) });
    await expect(createWorkspaceSearchApi(vi.fn().mockResolvedValue(unicode))
      .loadWorkspaceSearchSourcePreview({ result, query: "😀" })).resolves.toBe(unicode);
  });

  it("refuses missing references and does not fall back to generation or cached old text", async () => {
    const fetchJson = vi.fn();
    const api = createWorkspaceSearchApi(fetchJson);
    await expect(api.loadWorkspaceSearchSourcePreview({ result: {}, query: "关键词" })).rejects.toThrow("引用不完整");
    expect(fetchJson).not.toHaveBeenCalled();
    fetchJson.mockRejectedValue(new Error("原文已删除"));
    await expect(api.loadWorkspaceSearchSourcePreview({ result: savedResult(), query: "关键词" })).rejects.toThrow("原文已删除");
    expect(fetchJson).toHaveBeenCalledOnce();
  });
});

describe("saved-source fallback window", () => {
  it.each([
    ["payload.chapters.body", "章节正文"],
    ["payload.key_takeaways", "核心要点"],
    ["future.custom_field", "future.custom_field"],
  ])("labels saved field %s without changing its reference", async (field, label) => {
    const original = savedResult();
    const result = { ...original, reference: { ...original.reference, field } };
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result)) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    expect(await screen.findByTitle(field)).toHaveTextContent(label);
    expect(api.loadWorkspaceSearchSourcePreview).toHaveBeenCalledWith(expect.objectContaining({ result }));
  });

  it("offers an explicit saved-field notice rather than pretending the current DOM was located", () => {
    const onOpen = vi.fn();
    render(<WorkspaceSearchSourceNotice onOpen={onOpen} />);
    expect(screen.getByRole("status")).toHaveTextContent("当前阅读视图未能精确定位");
    fireEvent.click(screen.getByRole("button", { name: "查看保存原文片段" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("renders an exact readonly window, its saved field and boundaries without calling AI", async () => {
    const result = savedResult();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result,
      { window_offset: 500, field_length: 10000, has_before: true, has_after: true })) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    await screen.findByText("关键词附近的真实保存正文");
    expect(screen.getByRole("dialog", { name: "保存原文片段" })).toHaveAccessibleDescription("查看关键词附近的已保存正文，完整内容请返回课程阅读。");
    expect(screen.getByTitle("content")).toHaveTextContent("正文");
    expect(screen.getByText("此前还有保存正文")).toBeInTheDocument();
    expect(screen.getByText("此后还有保存正文")).toBeInTheDocument();
    expect(screen.getByText(/该字段共 10000 个字符/)).toBeInTheDocument();
    expect(api.loadWorkspaceSearchSourcePreview).toHaveBeenCalledOnce();
  });

  it("shows source-change warnings and only current text, never the old result excerpt", async () => {
    const result = { ...savedResult(), excerpt: "禁止展示的旧保存全文" };
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result, { changed: true,
      notice: "来源版本或命中位置已变化。以下重新读取当前原文片段，不是旧版本或完整全文。",
      window_text: "新版本关键词当前原文" })) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    await screen.findByText("新版本关键词当前原文");
    expect(screen.getByText(/来源版本或命中位置已变化/)).toBeInTheDocument();
    expect(screen.queryByText("禁止展示的旧保存全文")).not.toBeInTheDocument();
  });

  it("does not claim an empty original document when the old query no longer matches", async () => {
    const result = savedResult();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result, { available: false,
      changed: true, window_text: "", match: null, notice: "该来源仍存在，但已不含全部原检索关键词。原命中片段已失效，请重新检索。" })) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    await screen.findByText(/原命中片段已失效/);
    expect(screen.queryByRole("region", { name: "当前保存原文窗口" })).not.toBeInTheDocument();
    expect(screen.queryByText(result.excerpt)).not.toBeInTheDocument();
  });

  it("retries an actual source-read failure without retaining a previously successful window", async () => {
    const result = savedResult();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockRejectedValueOnce(new Error("原文读取暂时失败"))
      .mockResolvedValueOnce(preview(result)) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("原文读取暂时失败");
    fireEvent.click(screen.getByRole("button", { name: "重新读取片段" }));
    await screen.findByText("关键词附近的真实保存正文");
    expect(api.loadWorkspaceSearchSourcePreview).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("cancels an old source read and ignores its late result when a later source wins", async () => {
    const earlier = deferred(), later = deferred();
    const result = savedResult(), nextResult = savedResult("manual_note:note-2");
    const api = { loadWorkspaceSearchSourcePreview: vi.fn(({ result: current }) => current.id === result.id ? earlier.promise : later.promise) };
    const view = render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    const earlierSignal = api.loadWorkspaceSearchSourcePreview.mock.calls[0][0].signal;
    view.rerender(<WorkspaceSearchSourcePreview api={api} result={nextResult} query="关键词" onClose={() => {}} />);
    expect(earlierSignal.aborted).toBe(true);
    await act(async () => later.resolve(preview(nextResult, { window_text: "最新窗口" })));
    await act(async () => earlier.resolve(preview(result, { window_text: "过期窗口" })));
    expect(screen.getByText("最新窗口")).toBeInTheDocument();
    expect(screen.queryByText("过期窗口")).not.toBeInTheDocument();
  });

  it("clears old source text immediately when the workspace or API changes", async () => {
    const result = savedResult();
    const request = deferred();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result, { window_text: "旧身份窗口" })) };
    const nextApi = { loadWorkspaceSearchSourcePreview: vi.fn().mockReturnValue(request.promise) };
    const view = render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" scopeKey="workspace-1" onClose={() => {}} />);
    await screen.findByText("旧身份窗口");
    view.rerender(<WorkspaceSearchSourcePreview api={nextApi} result={result} query="关键词" scopeKey="workspace-2" onClose={() => {}} />);
    expect(screen.queryByText("旧身份窗口")).not.toBeInTheDocument();
    await act(async () => request.resolve(preview(result, { window_text: "当前身份窗口" })));
    expect(screen.getByText("当前身份窗口")).toBeInTheDocument();
  });

  it("aborts on unmount and handles a malformed custom transport without crashing", async () => {
    const result = savedResult();
    const request = deferred();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockReturnValue(request.promise) };
    const view = render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    const signal = api.loadWorkspaceSearchSourcePreview.mock.calls[0][0].signal;
    view.unmount();
    await act(async () => request.resolve(preview(result)));
    expect(signal.aborted).toBe(true);
    const malformed = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result, { match: null })) };
    render(<WorkspaceSearchSourcePreview api={malformed} result={result} query="关键词" onClose={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("响应不一致");
  });

  it("renders saved Markdown and HTML literally, never injecting it into the page", async () => {
    const result = savedResult();
    const windowText = '<script>window.sourceWasExecuted=true</script>\n# 保存 Markdown';
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockResolvedValue(preview(result, { window_text: windowText })) };
    render(<WorkspaceSearchSourcePreview api={api} result={result} query="关键词" onClose={() => {}} />);
    await screen.findByText(/# 保存 Markdown/);
    expect(document.querySelector("script")).toBeNull();
    expect(window.sourceWasExecuted).toBeUndefined();
  });

  it("restores trigger focus on Escape and cancels the in-flight source request", async () => {
    const result = savedResult();
    const request = deferred();
    const api = { loadWorkspaceSearchSourcePreview: vi.fn().mockReturnValue(request.promise) };
    function Harness() {
      const [open, setOpen] = useState(false);
      const trigger = useRef(null);
      return <><button ref={trigger} onClick={() => setOpen(true)}>查看窗口入口</button>
        <WorkspaceSearchSourcePreview open={open} api={api} result={result} query="关键词" onClose={() => setOpen(false)} returnFocusRef={trigger} /></>;
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "查看窗口入口" });
    trigger.focus();
    fireEvent.click(trigger);
    const signal = api.loadWorkspaceSearchSourcePreview.mock.calls[0][0].signal;
    fireEvent.keyDown(screen.getByRole("dialog", { name: "保存原文片段" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(preview(result)));
  });
});
