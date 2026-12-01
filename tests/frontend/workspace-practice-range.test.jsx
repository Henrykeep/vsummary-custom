import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const OWNER = { workspace_id: "workspace", actor_id: "student" };
const endpoint = { resourceUrl: (path) => `http://range.test${path}` };
const pendingKey = getVideoPracticeStorageKeys(endpoint, OWNER, "series", "video").pending;
const generation = { question_count: 5, difficulty: "advanced", question_types: ["short_answer"] };
let storage;

beforeEach(() => {
  const values = new Map();
  storage = {
    getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn((key) => values.delete(key)),
  };
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  runtime.api = {
    resourceUrl: endpoint.resourceUrl,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [], supported_question_types: ["single_choice", "short_answer", "multiple_choice"] }),
    loadPracticeSet: vi.fn(),
    generateVideoPractice: vi.fn().mockResolvedValue({ job_id: "generate-job" }),
    loadJob: vi.fn().mockResolvedValue({ status: "running" }),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()),
  };
});

async function enableRange() {
  await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
  fireEvent.click(screen.getByRole("checkbox", { name: "只练习一段视频" }));
}

describe("practice range follows the selected video's duration", () => {
  it.each([[30, 30], [120, 120], [300, 300], [900, 300], [0.5, 0.5]])("defaults a %s-second video to an end of %s seconds", async (durationSeconds, expectedEnd) => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds }} />);
    await enableRange();
    expect(screen.getByLabelText("开始时间（秒）")).toHaveValue(0);
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(expectedEnd);
    expect(screen.getByLabelText("结束时间（秒）")).toHaveAttribute("max", String(durationSeconds));
    expect(screen.getByLabelText("结束时间（秒）")).toHaveAttribute("step", "any");
    expect(screen.getByText(`视频总时长：${durationSeconds} 秒。练习范围不能超出视频。`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledWith("series", "video", expect.objectContaining({ start_seconds: 0, end_seconds: expectedEnd })));
  });

  it("rejects an out-of-bounds end locally without preparing a request or recovery record", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 120 }} />);
    await enableRange();
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "121" } });
    expect(screen.getByRole("alert")).toHaveTextContent("结束时间不能超过视频总时长（120 秒）");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByLabelText("结束时间（秒）")).toBeVisible();
    expect(screen.getByLabelText("结束时间（秒）")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("结束时间（秒）")).toHaveAttribute("aria-describedby", screen.getByRole("alert").id);
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem(pendingKey)).toBeNull();
  });

  it("rejects a cleared numeric input instead of treating it as zero", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 120 }} />);
    await enableRange();
    fireEvent.change(screen.getByLabelText("开始时间（秒）"), { target: { value: "" } });
    expect(screen.getByRole("alert")).toHaveTextContent("请输入有效的开始和结束时间");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByLabelText("开始时间（秒）")).toBeVisible();
    expect(screen.getByLabelText("开始时间（秒）")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("开始时间（秒）")).toHaveAttribute("aria-describedby", screen.getByRole("alert").id);
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeDisabled();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 0, Number.NaN, Number.POSITIVE_INFINITY, -30])("explains unknown duration %s without inventing an upper bound", async (durationSeconds) => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds }} />);
    await enableRange();
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(300);
    expect(screen.getByLabelText("结束时间（秒）")).not.toHaveAttribute("max");
    expect(screen.getByText(/视频时长暂未知/)).toHaveTextContent("服务会在出题前按实际时长再次校验");
    fireEvent.change(screen.getByLabelText("开始时间（秒）"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledWith("series", "video", expect.objectContaining({ start_seconds: 20, end_seconds: 80 })));
  });

  it("resets the range when switching video or course and submits only for the new scope", async () => {
    const { rerender } = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 900 }} />);
    await enableRange();
    fireEvent.change(screen.getByLabelText("开始时间（秒）"), { target: { value: "400" } });
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "800" } });
    rerender(<WorkspacePracticeView seriesId="short-course" selectedVideo={{ id: "short-video", durationSeconds: 120 }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    expect(screen.getByLabelText("开始时间（秒）")).toHaveValue(0);
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(120);
    rerender(<WorkspacePracticeView seriesId="unknown-course" selectedVideo={{ id: "short-video" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    expect(screen.getByLabelText("开始时间（秒）")).toHaveValue(0);
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(300);
    expect(screen.getByText(/视频时长暂未知/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledExactlyOnceWith("unknown-course", "short-video", expect.objectContaining({ start_seconds: 0, end_seconds: 300 })));
  });

  it("refreshes an unknown default when the same video's duration becomes available", async () => {
    const { rerender } = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await enableRange();
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(300);
    rerender(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 30 }} />);
    expect(screen.getByLabelText("结束时间（秒）")).toHaveValue(30);
    expect(screen.queryByText(/视频时长暂未知/)).not.toBeInTheDocument();
  });

  it("does not include segment settings when practicing the whole video", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 30 }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledTimes(1));
    expect(runtime.api.generateVideoPractice.mock.calls[0][2]).not.toHaveProperty("start_seconds");
    expect(runtime.api.generateVideoPractice.mock.calls[0][2]).not.toHaveProperty("end_seconds");
  });
});

describe("practice submission range guard before durable request preparation", () => {
  it.each([
    [{ start_seconds: 0, end_seconds: 300 }, "结束时间不能超过视频总时长"],
    [{ start_seconds: 120 }, "开始时间必须小于视频总时长"],
    [{ start_seconds: -1, end_seconds: 20 }, "开始时间不能为负数"],
    [{ start_seconds: 20, end_seconds: 20 }, "结束时间需要大于开始时间"],
    [{ start_seconds: "", end_seconds: 20 }, "请输入有效的开始和结束时间"],
    [{ start_seconds: 0, end_seconds: Number.NaN }, "请输入有效的开始和结束时间"],
  ])("blocks invalid %j without a POST or local pending request", async (range, message) => {
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video", durationSeconds: 120 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate({ ...generation, ...range }));
    expect(result.current.error).toContain(message);
    expect(result.current.requestRecovery).toBeNull();
    expect(result.current.busy).toBe(false);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(storage.getItem(pendingKey)).toBeNull();
  });

  it.each([{ start_seconds: 20 }, { end_seconds: 80 }, { start_seconds: 0, end_seconds: 120 }])("preserves the server's valid open or bounded range %j", async (range) => {
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video", durationSeconds: 120 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate({ ...generation, ...range }));
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledWith("series", "video", expect.objectContaining({ ...generation, ...range }));
    expect(result.current.error).toBe("");
  });

  it("allows a corrected range without entering rejected-request recovery", async () => {
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video", durationSeconds: 30 }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate({ ...generation, start_seconds: 0, end_seconds: 300 }));
    expect(storage.getItem(pendingKey)).toBeNull();
    await act(async () => result.current.generate({ ...generation, start_seconds: 0, end_seconds: 30 }));
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledExactlyOnceWith("series", "video", expect.objectContaining({ ...generation, start_seconds: 0, end_seconds: 30 }));
    expect(result.current.requestRecovery).toBeNull();
    expect(result.current.error).toBe("");
    expect(result.current.job?.id).toBe("generate-job");
  });
});
