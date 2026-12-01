import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AI_SUMMARY_TEMPLATES, DEFAULT_AI_SUMMARY_TEMPLATE, getAiSummaryTemplate, isAiSummaryTemplateSelectable } from "@workspace/workspace/model/aiSummaryTemplates";
import { WorkspaceGenerationStylePicker } from "@workspace/workspace/ui/shared/WorkspaceGenerationStylePicker";
import { WorkspaceLibraryPanel } from "@workspace/workspace/ui/WorkspaceLibraryPanel";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { persistAiSummaryJobs } from "@workspace/workspace/model/aiSummaryJobs";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { fetchJson: vi.fn(), resourceUrl: (path) => path } }) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <p>{content}</p> }));

const video = { id: "lesson", title: "课程中的概念与原理", processed: true, hasTranscript: true };
const memoryStorage = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };
const requestId = "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5";
function stateFor() { return { ...createInitialWorkspaceState({ storage: memoryStorage() }), selectedSeriesId: "series", selectedVideoId: "video", selectedContextType: "video" }; }

describe("three learning modes", () => {
  it("offers full lecture notes, illustrated class notes, and quick revision, with detailed as the default", () => {
    expect(DEFAULT_AI_SUMMARY_TEMPLATE).toBe("detailed");
    expect(AI_SUMMARY_TEMPLATES.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "detailed", label: "课程讲义" },
      { id: "class_notes", label: "课堂笔记" },
      { id: "minimal", label: "快速回顾" },
    ]);
    expect(isAiSummaryTemplateSelectable("class_notes")).toBe(true);
    expect(isAiSummaryTemplateSelectable("tutorial")).toBe(false);
    expect(getAiSummaryTemplate("tutorial")).toMatchObject({ id: "tutorial", label: "操作教程", legacy: true });
    expect(getAiSummaryTemplate("external-legacy")).toMatchObject({ id: "external-legacy", legacy: true });
  });

  it("does not require a mode choice before submitting the default lecture", async () => {
    const onGenerate = vi.fn().mockResolvedValue(true);
    render(<WorkspaceAiSummaryView onGenerate={onGenerate} />);
    expect(screen.getByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("detailed");
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(onGenerate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    await waitFor(() => expect(onGenerate).toHaveBeenCalledExactlyOnceWith("detailed"));
  });

  it("keeps all three radio choices visible and keyboard-selectable without a recommendation or extra categories", async () => {
    const onChange = vi.fn();
    function Picker() { const [value, setValue] = useState("detailed"); return <WorkspaceGenerationStylePicker value={value} onChange={next => { setValue(next); onChange(next); }} />; }
    render(<Picker />);
    const lecture = screen.getByRole("radio", { name: /^课程讲义/ });
    expect(lecture).toHaveAttribute("aria-checked", "true");
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByRole("region", { name: "写法建议" })).not.toBeInTheDocument();
    expect(screen.queryByText(/更多写作场景|本地场景匹配/)).not.toBeInTheDocument();
    lecture.focus();fireEvent.keyDown(lecture, { key: "ArrowRight" });
    const classNotes = screen.getByRole("radio", { name: /^课堂笔记/ });
    await waitFor(() => expect(classNotes).toHaveFocus());
    expect(classNotes).toHaveAttribute("aria-checked", "true");
    expect(onChange).toHaveBeenCalledWith("class_notes");
    fireEvent.keyDown(classNotes, { key: "ArrowRight" });
    const revision = screen.getByRole("radio", { name: /^快速回顾/ });
    await waitFor(() => expect(revision).toHaveFocus());
    expect(revision).toHaveAttribute("aria-checked", "true");
    expect(onChange).toHaveBeenLastCalledWith("minimal");
  });

  it("shares the same three choices in the sidebar and sends only after generation is clicked", () => {
    const onGenerateVideo = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={{ id: "course", title: "课程", videos: [video] }} selectedVideo={video}
      selectedContextType="video" onGenerateVideo={onGenerateVideo} />);
    const trigger = screen.getByRole("button", { name: "选择 AI 概括模式（当前：课程讲义）" });
    fireEvent.click(trigger);const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(3);
    expect(within(menu).getByText(/用于完整学习/)).toBeVisible();
    const classNotes = within(menu).getByRole("menuitemradio", { name: "课堂笔记" });
    fireEvent.pointerEnter(classNotes);expect(within(menu).getByText(/面向人读的图文笔记/)).toBeVisible();
    const revision = within(menu).getByRole("menuitemradio", { name: "快速回顾" });
    fireEvent.pointerEnter(revision);expect(within(menu).getByText(/用于学完后复习/)).toBeVisible();
    expect(onGenerateVideo).not.toHaveBeenCalled();
    fireEvent.click(revision);expect(onGenerateVideo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新生成 AI 概括", exact: true }));
    expect(onGenerateVideo).toHaveBeenCalledExactlyOnceWith("minimal");
  });

  it("keeps sidebar keyboard movement and cancellation independent of generation", () => {
    const onGenerateVideo = vi.fn();
    render(<WorkspaceLibraryPanel activeSeries={{ id: "course", title: "课程", videos: [video] }} selectedVideo={video}
      selectedContextType="video" onGenerateVideo={onGenerateVideo} />);
    const trigger = screen.getByRole("button", { name: /选择 AI 概括模式/ });fireEvent.click(trigger);
    const lecture = screen.getByRole("menuitemradio", { name: "课程讲义" });lecture.focus();
    fireEvent.keyDown(lecture, { key: "ArrowRight" });expect(screen.getByRole("menuitemradio", { name: "课堂笔记" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });expect(trigger).toHaveFocus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();expect(onGenerateVideo).not.toHaveBeenCalled();
  });

  it.each(["general", "tutorial", "academic", "external-legacy"])("shows the frozen %s recovery mode without offering it for new requests", async (template) => {
    const onGenerate = vi.fn(), onResume = vi.fn().mockResolvedValue(true);
    render(<WorkspaceAiSummaryView operation={{ phase: "uncertain", template, requestId }} onGenerate={onGenerate} onResume={onResume} />);
    const picker = screen.getByRole("combobox", { name: "AI 概括生成模式" });
    expect(picker).toHaveValue(template);expect(picker).toBeDisabled();
    expect(screen.getByRole("region", { name: "AI 概括恢复" })).toHaveTextContent(getAiSummaryTemplate(template).label);
    expect(screen.getAllByRole("option").filter(option => !option.disabled).map(option => option.value)).toEqual(["detailed", "class_notes", "minimal"]);
    fireEvent.click(screen.getByRole("button", { name: "使用原请求恢复" }));
    await waitFor(() => expect(onResume).toHaveBeenCalledOnce());expect(onGenerate).not.toHaveBeenCalled();
  });
});

describe("learning-mode request defaults and legacy recovery", () => {
  it("sends detailed for default API generations while preserving explicitly provided legacy ids", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ job_id: "job", status: "queued" }) });
    const api = createWorkspaceApi({ fetch });
    await api.generateVideoAiSummary("series", "video", undefined, requestId);
    await api.generateVideoAiSummary("series", "video", "general", requestId);
    await api.generateVideoSummary("series", "video");
    await api.generateVideoSummary("series", "video", { aiSummaryTemplate: "tutorial" });
    expect(fetch.mock.calls.map(call => JSON.parse(call[1].body))).toEqual([
      { template: "detailed", request_id: requestId }, { template: "general", request_id: requestId },
      { processing_mode: "summary", ai_summary_template: "detailed" }, { processing_mode: "summary", ai_summary_template: "tutorial" },
    ]);
  });

  it.each(["summary", "imported", "video"])("uses explicit detailed for a new %s action without altering transcript settings", async (entry) => {
    let state = stateFor();
    const api = { generateVideoAiSummary: vi.fn().mockResolvedValue({ jobId: "job", status: "queued" }), generateVideoSummary: vi.fn().mockResolvedValue({ jobId: "job", status: "queued" }) };
    const actions = createWorkspaceContentActionFactory(api)({ state, dispatch: action => { state = workspaceReducer(state, action); } });
    if (entry === "summary") await actions.onGenerateAiSummary();
    if (entry === "imported") await actions.onGenerateImportedSummary({ seriesId: "series", videoId: "video" });
    if (entry === "video") {
      await actions.onGenerateVideo();
      expect(api.generateVideoSummary).toHaveBeenCalledWith("series", "video", expect.objectContaining({ aiSummaryTemplate: "detailed" }));
    } else expect(api.generateVideoAiSummary).toHaveBeenCalledWith("series", "video", "detailed", expect.any(String));
  });

  it("sends the lecture default through series, agent and replacement-transcript entry points", async () => {
    const fetch = vi.fn().mockImplementation(async url => ({ ok: true, json: async () => String(url).includes("/api/agent/")
      ? { jobs: [{ job_id: "job", status: "queued", resource: { type: "video", id: "video" } }] }
      : { job_id: "job", status: "queued" } }));
    const api = createWorkspaceApi({ fetch });
    await api.generateSeriesSummaries("series", { runId: "existing-run", processingMode: "transcript" });
    await api.processAgentVideo("series", "video");
    const file = new File(["1\n00:00:01,000 --> 00:00:02,000\n原文"], "lesson.srt");
    await api.uploadSrtAndGenerateVideoSummary("series", "video", file);
    await api.restoreAutomaticTranscriptAndGenerateVideoSummary("series", "video");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ run_id: "existing-run", processing_mode: "transcript", ai_summary_template: "detailed" });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ video_ids: ["video"], processing_mode: "summary", ai_summary_template: "detailed" });
    expect(fetch.mock.calls[2][0]).toBe("/api/videos/series/video/transcript/srt-and-generate?ai_summary_template=detailed");
    expect(fetch.mock.calls[2][1].body.get("file")).toBe(file);
    expect(fetch.mock.calls[3][0]).toBe("/api/videos/series/video/transcript/restore-auto-and-generate?ai_summary_template=detailed");
  });

  it("does not replace an explicit legacy template in batch or transcript API calls", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ job_id: "job", status: "queued" }) });
    const api = createWorkspaceApi({ fetch });
    await api.generateSeriesSummaries("series", { aiSummaryTemplate: "general" });
    await api.restoreAutomaticTranscriptAndGenerateVideoSummary("series", "video", { aiSummaryTemplate: "tutorial" });
    expect(JSON.parse(fetch.mock.calls[0][1].body).ai_summary_template).toBe("general");
    expect(fetch.mock.calls[1][0]).toContain("ai_summary_template=tutorial");
  });

  it.each(["general", "tutorial", "academic"])("retries persisted %s with the same request id rather than the new default", async (template) => {
    let state = stateFor();
    const operation = { seriesId: "series", videoId: "video", template, requestId, phase: "uncertain" };
    persistAiSummaryJobs(state.preferenceStorage, { "series/video": operation });
    state.aiSummaryJobsByKey = { "series/video": operation };
    const api = { generateVideoAiSummary: vi.fn().mockResolvedValue({ jobId: "original-job", status: "queued" }) };
    const actions = createWorkspaceContentActionFactory(api)({ state, dispatch: action => { state = workspaceReducer(state, action); } });
    await actions.onResumeAiSummary();
    expect(api.generateVideoAiSummary).toHaveBeenCalledExactlyOnceWith("series", "video", template, requestId);
  });
});
