import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { createPracticeApi } from "@workspace/workspace/model/practiceApi";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { isPanelAllowedForScope } from "@workspace/workspace/ui/workspaceLayout";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const OWNER = { workspace_id: "workspace", actor_id: "student" };
const endpoint = { resourceUrl: (path) => `http://practice.test${path}` };
const videoKeys = (videoId = "video") => getVideoPracticeStorageKeys(endpoint, OWNER, "series", videoId);
const keys = videoKeys();
const question = { id: "question-1", type: "short_answer", prompt: "为什么需要对照原文复习？", learning_objective: "解释复习方法", max_score: 5 };
const set = { id: "set-1", scope: OWNER, source_version: 1, status: "succeeded", title: "复习练习", questions: [question], attempts: [] };
let listeners;
let storage;

beforeEach(() => {
  const values = new Map();
  storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  listeners = new Map();
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  runtime.api = {
    resourceUrl: endpoint.resourceUrl,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [{ id: "set-1", title: "复习练习", source_version: set.source_version, question_count: 1 }] }),
    loadPracticeSet: vi.fn().mockResolvedValue(set),
    loadPracticeAttempt: vi.fn(),
    generateVideoPractice: vi.fn().mockResolvedValue({ job_id: "generate-job" }),
    submitPracticeAttempt: vi.fn().mockResolvedValue({ job_id: "grade-job", attempt_id: "attempt-1" }),
    deletePracticeSet: vi.fn().mockResolvedValue({ status: "deleted" }),
    subscribeDurableJobProgress: vi.fn((id, listener) => { listeners.set(id, listener); return vi.fn(); }),
    loadJob: vi.fn().mockResolvedValue({ status: "running" }),
  };
});

describe("learning practice", () => {
  it("retries an initial index failure in place without generating or grading anything", async () => {
    runtime.api.loadVideoPractice.mockRejectedValueOnce(new Error("练习列表暂时无法读取"))
      .mockResolvedValueOnce({ scope: OWNER, sets: [], supported_question_types: ["short_answer"] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("练习列表暂时无法读取");
    expect(screen.getByRole("button", { name: "生成练习题", exact: true })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新读取练习", exact: true }));
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题", exact: true })).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(runtime.api.loadVideoPractice).toHaveBeenCalledTimes(2);
    expect(runtime.api.loadVideoPractice).toHaveBeenLastCalledWith("series", "video", {
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id,
    });
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it.each(["throws", "drops"])("keeps next-set settings and the old draft when request storage %s before generation", async (failureMode) => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const originalAnswer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.change(originalAnswer, { target: { value: "保留旧题草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    fireEvent.change(screen.getByLabelText("题数"), { target: { value: "7" } });
    const originalWrite = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === keys.pending) { if (failureMode === "throws") throw new Error("quota"); return; }
      originalWrite(key, value);
    };
    fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
    await screen.findByRole("alert");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByLabelText("题数")).toHaveValue("7");
    expect(originalAnswer).not.toBeVisible();
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))[question.id]).toBe("保留旧题草稿");
  });

  it.each([422, undefined])("keeps settings beside recovery when next-set generation returns %s", async (status) => {
    runtime.api.generateVideoPractice.mockRejectedValueOnce(Object.assign(new Error("出题请求未确认"), status ? { status } : {}));
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    fireEvent.change(screen.getByLabelText("题数"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
    const recovery = await screen.findByRole("region", { name: "恢复原练习请求" });
    expect(recovery).toBeVisible();
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByLabelText("题数")).toHaveValue("7");
    expect(screen.getByRole("button", { name: "生成一组新题", exact: true })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    const pending = JSON.parse(storage.getItem(keys.pending));
    expect(pending.phase).toBe(status ? "rejected" : "uncertain");
    expect(pending.payload.question_count).toBe(7);
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("waits for the accepted next set to be read before leaving its settings", async () => {
    const newSet = { ...set, id: "generated-set", title: "新的一组题", questions: [{ ...question, id: "new-question", prompt: "请回答新的一组题。" }] };
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "generate-job", set_id: newSet.id });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
    await waitFor(() => expect(listeners.has("generate-job")).toBe(true));
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "生成一组新题", exact: true })).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [{ ...newSet, job_id: "generate-job" }, set] });
    runtime.api.loadPracticeSet.mockResolvedValue(newSet);
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("generate-job")({ status: "completed" }); });
    expect(await screen.findByText("请回答新的一组题。")).toBeVisible();
    expect(screen.queryByRole("region", { name: "出题设置", exact: true })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("article", { name: "第 1 题 · 简答题", exact: true })).toHaveFocus());
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toHaveValue(newSet.id);
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it.each(["index", "detail"])("keeps next-set settings and the old saved draft if completed generation %s cannot be read", async (failureStage) => {
    const newSet = { ...set, id: "generated-set", title: "新的一组题", questions: [{ ...question, id: "new-question", prompt: "恢复后显示的新题。" }] };
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "generate-job", set_id: newSet.id });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const oldAnswer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.change(oldAnswer, { target: { value: "即使新题读取失败，也要保留旧草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    fireEvent.change(screen.getByLabelText("题数"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
    await waitFor(() => expect(listeners.has("generate-job")).toBe(true));
    const completedIndex = { scope: OWNER, sets: [{ ...newSet, job_id: "generate-job" }, set] };
    runtime.api.loadVideoPractice.mockResolvedValue(completedIndex);
    runtime.api.loadPracticeSet.mockResolvedValue(newSet);
    if (failureStage === "index") runtime.api.loadVideoPractice.mockRejectedValueOnce(new Error("新题列表尚未读回"));
    else runtime.api.loadPracticeSet.mockRejectedValueOnce(new Error("新题内容尚未读回"));
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("generate-job")({ status: "completed" }); });
    expect(await screen.findByRole("alert")).toHaveTextContent(/新题.*尚未读回/);
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByLabelText("题数")).toHaveValue("7");
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    expect(screen.getByRole("status", { name: "恢复已提交结果", exact: true })).toBeVisible();
    const retry = screen.getByRole("button", { name: "重新读取反馈", exact: true });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))[question.id]).toBe("即使新题读取失败，也要保留旧草稿");
    const pendingBeforeRetry = JSON.parse(storage.getItem(keys.pending));
    fireEvent.click(retry);
    expect(await screen.findByText("恢复后显示的新题。")).toBeVisible();
    expect(screen.queryByRole("region", { name: "出题设置", exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "恢复已提交结果", exact: true })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("article", { name: "第 1 题 · 简答题", exact: true })).toHaveFocus());
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))[question.id]).toBe("即使新题读取失败，也要保留旧草稿");
    expect(storage.getItem(keys.pending)).toBeNull();
    expect(pendingBeforeRetry.id).toBe("generate-job");
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it.each([["failed", true], ["failed", false], ["cancelled", false]])("shows this generation's %s outcome (server error: %s) beside settings without exposing the old failure", async (status, hasServerError) => {
    const previousSet = { ...set, error: "旧练习的出题错误，不属于本次请求" };
    const stoppedSet = { ...set, id: "stopped-set", title: "未完成的新题", status, questions: [],
      ...(hasServerError ? { error: "本次出题失败：课程内容不足" } : {}) };
    runtime.api.loadPracticeSet.mockResolvedValue(previousSet);
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "generate-job", set_id: stoppedSet.id });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const oldAnswer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.change(oldAnswer, { target: { value: "原题的回答仍然保留" } });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    expect(screen.queryByText(previousSet.error)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("题数"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
    await waitFor(() => expect(listeners.has("generate-job")).toBe(true));
    expect(screen.queryByText(previousSet.error)).not.toBeInTheDocument();
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [{ ...stoppedSet, job_id: "generate-job" }, previousSet] });
    runtime.api.loadPracticeSet.mockResolvedValue(stoppedSet);
    runtime.api.loadJob.mockResolvedValue({ status });
    await act(async () => { listeners.get("generate-job")({ status }); });
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择练习记录" })).toHaveValue(stoppedSet.id));
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByLabelText("题数")).toHaveValue("7");
    if (status === "failed") expect(await screen.findByRole("alert")).toHaveTextContent(hasServerError ? stoppedSet.error : /出题.*未完成|出题.*失败/);
    else expect(await screen.findByText(/这次出题已取消/)).toBeVisible();
    expect(screen.queryByText(previousSet.error)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "生成一组新题", exact: true })).toBeEnabled());
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))[question.id]).toBe("原题的回答仍然保留");
    expect(storage.getItem(keys.pending)).toBeNull();
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not close newly opened settings when an old generation preparation resolves after A to B to A", async () => {
    let finishDigest;
    const delayedDigest = new Promise((resolve) => { finishDigest = resolve; });
    const digestSpy = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => delayedDigest);
    try {
      const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
      await screen.findByRole("textbox", { name: "第 1 题的回答" });
      fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
      fireEvent.click(screen.getByRole("button", { name: "生成一组新题", exact: true }));
      await waitFor(() => expect(digestSpy).toHaveBeenCalledOnce());
      mounted.rerender(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "other-video" }} />);
      await screen.findByRole("textbox", { name: "第 1 题的回答" });
      mounted.rerender(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
      await screen.findByRole("textbox", { name: "第 1 题的回答" });
      fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
      const setup = screen.getByRole("region", { name: "出题设置", exact: true });
      await act(async () => { finishDigest(new ArrayBuffer(32)); await delayedDigest; });
      expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBe(setup);
      expect(screen.getByRole("heading", { name: "创建新练习" })).toBeVisible();
      expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
      expect(storage.getItem(keys.pending)).toBeNull();
    } finally { digestSpy.mockRestore(); }
  });

  it("opens the selected practice record after a successful read from the next-set settings", async () => {
    const otherSet = { ...set, id: "set-2", title: "新选择的练习记录", questions: [{ ...question, id: "question-2", prompt: "新记录中需要回答的题目。" }] };
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [set, otherSet] });
    runtime.api.loadPracticeSet.mockImplementation(async (_series, _video, id) => id === otherSet.id ? otherSet : set);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    expect(screen.getByRole("heading", { name: "创建新练习" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: otherSet.id } });
    expect(await screen.findByText(otherSet.questions[0].prompt)).toBeVisible();
    expect(screen.getByRole("heading", { name: "试着讲清楚" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toHaveValue(otherSet.id);
    expect(screen.queryByRole("region", { name: "出题设置" })).not.toBeInTheDocument();
    expect(runtime.api.loadPracticeSet).toHaveBeenLastCalledWith("series", "video", otherSet.id);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps the next-set settings and reports a failed record read until the selected record can be retried", async () => {
    const otherSet = { ...set, id: "set-2", title: "暂时无法读取的练习" };
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [set, otherSet] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    runtime.api.loadPracticeSet.mockRejectedValueOnce(new Error("所选练习暂时读取失败，请重试。"));
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: otherSet.id } });
    expect(await screen.findByRole("alert")).toHaveTextContent("所选练习暂时读取失败，请重试。");
    expect(screen.getByRole("region", { name: "出题设置" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    runtime.api.loadPracticeSet.mockResolvedValueOnce(otherSet);
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: otherSet.id } });
    expect(await screen.findByRole("textbox", { name: "第 1 题的回答" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toHaveValue(otherSet.id);
    expect(screen.queryByRole("region", { name: "出题设置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not let an old record read close newly opened settings after video A to B to A navigation", async () => {
    const otherSet = { ...set, id: "set-2", title: "旧读取中的另一组题" };
    let finishOldRead;
    const oldRead = new Promise((resolve) => { finishOldRead = resolve; });
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [set, otherSet] });
    runtime.api.loadPracticeSet.mockImplementation(async (_series, videoId, id) => videoId === "video" && id === otherSet.id ? oldRead : set);
    const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: otherSet.id } });
    expect(runtime.api.loadPracticeSet).toHaveBeenLastCalledWith("series", "video", otherSet.id);
    mounted.rerender(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "other-video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    mounted.rerender(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    fireEvent.click(screen.getByRole("button", { name: "换题练习", exact: true }));
    const settings = screen.getByRole("region", { name: "出题设置" });
    await act(async () => { finishOldRead(otherSet); await oldRead; });
    expect(screen.getByRole("heading", { name: "创建新练习" })).toBeVisible();
    expect(screen.getByRole("region", { name: "出题设置" })).toBe(settings);
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toHaveValue(set.id);
    expect(screen.getByRole("button", { name: "返回当前练习", exact: true })).toHaveAttribute("aria-expanded", "true");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps navigation before the questions without a second course sidebar", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", title: "外层工作区中的课程标题" }} />);
    const answer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    const progress = screen.getByRole("region", { name: "练习导航" });
    const navigation = within(progress).getByRole("navigation", { name: "题号导航" });
    expect(navigation.closest("aside")).toBeNull();
    expect(screen.queryByText("外层工作区中的课程标题")).not.toBeInTheDocument();
    expect(progress.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(navigation).getByRole("button", { name: "跳到第 1 题" })).toHaveAccessibleDescription("未作答");
  });

  it("keeps all ten question targets and completion descriptions in the compact navigation", async () => {
    const questions = Array.from({ length: 10 }, (_, index) => ({ ...question, id: `question-${index + 1}`, prompt: `请解释第 ${index + 1} 个概念。` }));
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, questions });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const answer = await screen.findByRole("textbox", { name: "第 10 题的回答" });
    const navigation = screen.getByRole("navigation", { name: "题号导航" });
    expect(within(navigation).getAllByRole("button")).toHaveLength(10);
    const lastTarget = within(navigation).getByRole("button", { name: "跳到第 10 题" });
    expect(lastTarget).toHaveAccessibleDescription("未作答");
    fireEvent.click(lastTarget);
    await waitFor(() => expect(screen.getByRole("article", { name: "第 10 题 · 简答题" })).toHaveFocus());
    fireEvent.change(answer, { target: { value: "保留第十题的草稿。" } });
    expect(lastTarget).toHaveAccessibleDescription("已作答");
    expect(lastTarget).toHaveAttribute("title", "第 10 题 · 已作答");
    expect(screen.getByText("已作答 1 / 10 题")).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps the compact reading header optional without hiding paid-review and draft safeguards", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", title: "课程" }} />);
    const answer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    const instructions = screen.getByRole("button", { name: "练习说明与 AI 使用", expanded: false });
    const disclosure = document.getElementById(instructions.getAttribute("aria-controls"));
    expect(disclosure).not.toBeVisible();
    expect(instructions.closest("details")).toBeNull();
    expect(screen.getByText("简答评阅会调用已配置 AI 服务；选择题按规则评分。")).toBeVisible();
    expect(screen.getByText("草稿保存在当前浏览器；未作答计未完成。")).toBeVisible();
    expect(screen.getByRole("article", { name: "第 1 题 · 简答题" })).not.toHaveClass("workspace-elevated-panel");
    expect(answer.compareDocumentPosition(screen.getByRole("button", { name: "删除这组练习" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(instructions);
    expect(instructions).toHaveAttribute("aria-expanded", "true");
    expect(disclosure).toBeVisible();
    expect(screen.getByText(/练习反馈用于辅助复习/)).toBeVisible();
  });

  it("resets filtered feedback and the active question when switching historical attempts", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "complete-attempt", status: "succeeded" }, { id: "review-attempt", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockImplementation(async (_seriesId, _videoId, setId, attemptId) => ({ id: attemptId, attempt_id: attemptId, set_id: setId, scope: OWNER, status: "succeeded", score: attemptId === "complete-attempt" ? 5 : 2, max_score: 5,
      answers: [{ question_id: question.id, answer: "历史回答", score: attemptId === "complete-attempt" ? 5 : 2, max_score: 5 }] }));
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const completeFilter = await screen.findByRole("button", { name: /本次要点完整\s*1/ });
    fireEvent.click(screen.getByRole("button", { name: "跳到第 1 题" }));
    fireEvent.click(completeFilter);
    expect(completeFilter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "作答记录 · 2" }));
    fireEvent.change(screen.getByRole("combobox", { name: "选择作答记录" }), { target: { value: "review-attempt" } });
    expect(await screen.findByRole("article", { name: "第 1 题反馈 · 简答题" })).toBeVisible();
    expect(screen.getByRole("button", { name: /本次要点完整\s*0/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "跳到第 1 题" })).not.toHaveAttribute("aria-current");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("explains empty feedback categories and restores all questions without a new request", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 2, max_score: 5, answers: [{ question_id: question.id, answer: "回答", score: 2, max_score: 5 }] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    fireEvent.click(await screen.findByRole("button", { name: /本次要点完整\s*0/ }));
    expect(screen.getByRole("status")).toHaveTextContent("这一分类暂无题目");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(screen.getByRole("article", { name: "第 1 题反馈 · 简答题" })).toBeVisible();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledOnce();
  });

  it("keeps full-score feedback with missing points in the same practice category as its question navigation", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({
      id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 5, max_score: 5,
      answers: [{ question_id: question.id, answer: "对照原文能发现遗漏。", score: 5, max_score: 5, missing_points: ["还需要核对论证条件"] }],
    });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const summary = await screen.findByRole("region", { name: "评阅结果" });
    expect(within(summary).getByRole("heading", { name: "1 题值得再练一次" })).toBeVisible();
    const practiceFilter = screen.getByRole("button", { name: /^待巩固\s*1/ });
    expect(screen.getByRole("button", { name: /^本次要点完整\s*0/ })).toBeVisible();
    const navigation = screen.getByRole("button", { name: "跳到第 1 题" });
    expect(navigation).toHaveAccessibleDescription("已评阅 · 待巩固");
    expect(navigation).toHaveAttribute("title", "第 1 题 · 已评阅 · 待巩固");
    fireEvent.click(practiceFilter);
    expect(screen.getByRole("article", { name: "第 1 题反馈 · 简答题" })).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("describes complete feedback without claiming that the learner has read it", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({
      id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 5, max_score: 5,
      answers: [{ question_id: question.id, answer: "定位原文、核对论证条件，再补充遗漏的依据。", score: 5, max_score: 5, missing_points: [] }],
    });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const summary = await screen.findByRole("region", { name: "评阅结果" });
    expect(within(summary).getByRole("heading", { name: "本次要点完整" })).toBeVisible();
    expect(within(summary).queryByText("已看完本组反馈")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^本次要点完整\s*1/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "跳到第 1 题" })).toHaveAccessibleDescription("要点完整");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("describes question status to assistive technology and moves focus to the requested answer", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const answer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    const navigation = screen.getByRole("button", { name: "跳到第 1 题" });
    expect(navigation).toHaveAccessibleDescription("未作答");
    navigation.focus();
    fireEvent.click(navigation);
    await waitFor(() => expect(screen.getByRole("article", { name: "第 1 题 · 简答题" })).toHaveFocus());
    fireEvent.change(answer, { target: { value: "写出我的理解" } });
    expect(navigation).toHaveAccessibleDescription("已作答");
  });

  it("returns to an unfinished draft after history and keeps that mode after remount", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "old-attempt", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "old-attempt", attempt_id: "old-attempt", set_id: set.id, scope: OWNER, status: "succeeded", answers: [{ question_id: "question-1", answer: "历史回答" }] });
    const mounted = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(mounted.result.current.attempt?.id).toBe("old-attempt"));
    act(() => mounted.result.current.practiceAgain());
    act(() => mounted.result.current.updateAnswer("question-1", "写到一半的新草稿"));
    await act(async () => { await mounted.result.current.showAttempt("old-attempt"); });
    act(() => mounted.result.current.continueDraft());
    expect(mounted.result.current.answers["question-1"]).toBe("写到一半的新草稿");
    expect(mounted.result.current.viewMode).toBe("draft");
    mounted.unmount();
    const resumed = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(resumed.result.current.loading).toBe(false));
    expect(resumed.result.current.viewMode).toBe("draft");
    expect(resumed.result.current.answers["question-1"]).toBe("写到一半的新草稿");
    expect(resumed.result.current.attempt).toBeNull();
  });

  it("locks a completed but unread attempt and retries reads without a second paid submission", async () => {
    let failRead = true;
    runtime.api.loadPracticeAttempt.mockImplementation(async () => {
      if (failRead) throw new Error("暂时无法读取反馈");
      return { id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", answers: [{ question_id: "question-1", answer: "我的回答" }] };
    });
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateAnswer("question-1", "我的回答"));
    await act(async () => { await result.current.submit(); });
    await waitFor(() => expect(listeners.has("grade-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("grade-job")({ status: "completed" }); });
    await waitFor(() => expect(result.current.resultRecovery?.attemptId).toBe("attempt-1"));
    expect(result.current.answers["question-1"]).toBe("我的回答");
    await act(async () => { await result.current.submit(); });
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
    failRead = false;
    await act(async () => { await result.current.retryResult(); });
    expect(result.current.resultRecovery).toBeNull();
    expect(result.current.attempt?.id).toBe("attempt-1");
    expect(result.current.viewMode).toBe("history");
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
  });

  it("shows a failed historical answer read-only while keeping the separate editable draft", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "failed-attempt", status: "failed" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "failed-attempt", attempt_id: "failed-attempt", set_id: set.id, scope: OWNER, status: "failed", error: "网络错误", answers: [{ question_id: "question-1", answer: "失败那次的原始答案" }] });
    storage.setItem(keys.draft(set.id), JSON.stringify({ "question-1": "新一轮草稿" }));
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByText("失败那次的原始答案", { exact: true })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续草稿", exact: true }));
    expect(screen.getByRole("textbox", { name: "第 1 题的回答" })).toHaveValue("新一轮草稿");
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("offers only read recovery after remounting an already accepted completed submission", async () => {
    storage.setItem(keys.pending, JSON.stringify({ id: "grade-job", kind: "grade", scope: keys.scope, setId: "set-1", attemptId: "attempt-1", phase: "result", status: "completed" }));
    storage.setItem(keys.draft(set.id), JSON.stringify({ "question-1": "已提交的草稿" }));
    runtime.api.loadPracticeAttempt.mockRejectedValue(new Error("反馈接口暂不可用"));
    const first = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const retry = await screen.findByRole("button", { name: "重新读取反馈", exact: true });
    expect(screen.getByRole("button", { name: "生成练习题", exact: true })).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2));
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    first.unmount();
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", answers: [] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByRole("region", { name: "评阅结果" })).toBeVisible();
    expect(storage.getItem(keys.pending)).toBeNull();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps another video's same-named set untouched when recovery or deletion returns late", async () => {
    let resolveOldAttempt;
    runtime.api.loadPracticeSet.mockImplementation(async (_series, videoId) => ({ ...set, title: videoId }));
    storage.setItem(videoKeys("old").pending, JSON.stringify({ id: "old-job", kind: "grade", scope: videoKeys("old").scope, setId: "set-1", attemptId: "old-attempt", phase: "result" }));
    runtime.api.loadPracticeAttempt.mockImplementation(() => new Promise((resolve) => { resolveOldAttempt = resolve; }));
    const mounted = renderHook(({ videoId }) => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId }), { initialProps: { videoId: "old" } });
    await waitFor(() => expect(runtime.api.loadPracticeAttempt).toHaveBeenCalled());
    mounted.rerender({ videoId: "new" });
    await waitFor(() => expect(mounted.result.current.selectedSet?.title).toBe("new"));
    act(() => mounted.result.current.updateAnswer("question-1", "新视频草稿"));
    await act(async () => { resolveOldAttempt({ id: "old-attempt", attempt_id: "old-attempt", set_id: set.id, scope: OWNER, status: "succeeded", answers: [] }); });
    expect(mounted.result.current.selectedSet.title).toBe("new");
    expect(mounted.result.current.answers["question-1"]).toBe("新视频草稿");
    expect(mounted.result.current.attempt).toBeNull();
    expect(mounted.result.current.resultRecovery).toBeNull();
    let resolveDelete;
    runtime.api.deletePracticeSet.mockImplementation(() => new Promise((resolve) => { resolveDelete = resolve; }));
    let deletion;
    act(() => { deletion = mounted.result.current.deleteSelectedSet(); });
    mounted.rerender({ videoId: "third" });
    await waitFor(() => expect(mounted.result.current.selectedSet?.title).toBe("third"));
    act(() => mounted.result.current.updateAnswer("question-1", "第三视频草稿"));
    await act(async () => { resolveDelete(null); await deletion; });
    expect(mounted.result.current.selectedSet.title).toBe("third");
    expect(mounted.result.current.answers["question-1"]).toBe("第三视频草稿");
    expect(JSON.parse(storage.getItem(videoKeys("third").draft(set.id)))["question-1"]).toBe("第三视频草稿");
  });

  it("removes only the submitted draft after successful grading and keeps new drafts separate", async () => {
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", answers: [{ question_id: "question-1", answer: "本次提交" }] });
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateAnswer("question-1", "本次提交"));
    await act(async () => { await result.current.submit(); });
    await waitFor(() => expect(listeners.has("grade-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("grade-job")({ status: "completed" }); });
    await waitFor(() => expect(result.current.attempt?.id).toBe("attempt-1"));
    act(() => result.current.practiceAgain());
    expect(result.current.answers).toEqual({});
    expect(result.current.viewMode).toBe("draft");
    expect(result.current.hasDraft).toBe(false);
  });


  it("preserves stale-set drafts while preventing another paid evaluation", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, stale: true });
    storage.setItem(keys.draft(set.id), JSON.stringify({ "question-1": "保留原来的作答" }));
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByRole("textbox", { name: "第 1 题的回答" })).toHaveValue("保留原来的作答");
    expect(screen.getByRole("button", { name: "提交并查看反馈" })).toBeDisabled();
    expect(screen.getByText(/旧题已停止评阅/)).toBeVisible();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "第 1 题的回答" }), { target: { value: "仍可以保留补充笔记" } });
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))["question-1"]).toBe("仍可以保留补充笔记");
  });

  it("guards stale submissions at the hook boundary even without the disabled button", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, stale: true });
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.selectedSet?.stale).toBe(true));
    act(() => result.current.updateAnswer("question-1", "已写出的回答"));
    await act(async () => { await result.current.submit(); });
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(result.current.answers["question-1"]).toBe("已写出的回答");
    expect(result.current.error).toContain("旧题已停止评阅");
  });

  it("ignores slow prior-video reads after a fast scope change without remount", async () => {
    let resolveOld;
    runtime.api.loadVideoPractice.mockImplementation((_series, videoId) => videoId === "old" ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve({ scope: OWNER, sets: [{ id: "new-set", source_version: set.source_version }] }));
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, id: "new-set", title: "新视频" });
    const { result, rerender } = renderHook(({ videoId }) => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId }), { initialProps: { videoId: "old" } });
    rerender({ videoId: "new" });
    await waitFor(() => expect(result.current.selectedSet?.id).toBe("new-set"));
    await act(async () => { resolveOld({ scope: OWNER, sets: [{ id: "old-set", source_version: set.source_version }], active_job_id: "old-job" }); });
    expect(result.current.selectedSet.id).toBe("new-set");
    expect(result.current.sets[0].id).toBe("new-set");
    expect(result.current.job).toBeNull();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalledWith("series", "old", "old-set");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("uses distinct scoped idempotency ids and ignores a prior-video submission result", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    let resolveOld;
    runtime.api.generateVideoPractice.mockImplementation((_series, videoId) => videoId === "old" ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve({ job_id: "new-job" }));
    const { result, rerender } = renderHook(({ videoId }) => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId }), { initialProps: { videoId: "old" } });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let oldSubmission;
    act(() => { oldSubmission = result.current.generate({ question_count: 5 }); });
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledTimes(1));
    rerender({ videoId: "new" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.generate({ question_count: 5 }); });
    expect(result.current.job.id).toBe("new-job");
    await act(async () => { resolveOld({ job_id: "old-job" }); await oldSubmission; });
    expect(result.current.job.id).toBe("new-job");
    expect(runtime.api.generateVideoPractice.mock.calls[0][2].request_id).not.toBe(runtime.api.generateVideoPractice.mock.calls[1][2].request_id);
  });

  it("finishes a recovered generation once without reattaching the same completed job", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [{ id: "set-1", source_version: set.source_version }], active_job_id: "existing-job" });
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(listeners.has("existing-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("existing-job")({ status: "completed" }); });
    await waitFor(() => expect(result.current.job).toBeNull());
    expect(result.current.selectedSet.id).toBe("set-1");
    expect(runtime.api.subscribeDurableJobProgress).toHaveBeenCalledTimes(1);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });
  it("registers the practice tool in both scopes and accepts empty deletion responses", async () => {
    expect(isPanelAllowedForScope("practice", "video")).toBe(true);
    expect(isPanelAllowedForScope("practice", "series")).toBe(true);
    const json = vi.fn().mockRejectedValue(new Error("No JSON body"));
    const api = createWorkspaceApi({ fetch: vi.fn().mockResolvedValue({ ok: true, status: 204, json }) });
    expect(await api.deletePracticeSet("series", "video", "set")).toBeNull();
    expect(json).not.toHaveBeenCalled();
  });
  it("encodes scoped API paths and preserves request ids", async () => {
    const fetchJson = vi.fn().mockResolvedValue({});
    const api = createPracticeApi(fetchJson);
    await api.generateVideoPractice("series/a", "video b", { request_id: "request-1", question_count: 5 });
    expect(fetchJson).toHaveBeenCalledWith("/api/videos/series%2Fa/video%20b/practice/generate", expect.objectContaining({ method: "POST", body: JSON.stringify({ request_id: "request-1", question_count: 5 }) }));
  });

  it("never generates on entry, saves draft and reveals answers only after grading", async () => {
    const onOpenCitationReference = vi.fn();
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", title: "课程" }} onOpenCitationReference={onOpenCitationReference} />);
    const answer = await screen.findByRole("textbox", { name: "第 1 题的回答" });
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(screen.queryByText("参考回答")).not.toBeInTheDocument();
    fireEvent.change(answer, { target: { value: "对照原文可以找出自己遗漏的论据" } });
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))["question-1"]).toContain("遗漏");
    fireEvent.click(screen.getByRole("button", { name: "提交并查看反馈" }));
    await waitFor(() => expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1));
    expect(runtime.api.submitPracticeAttempt.mock.calls[0][3]).toEqual(expect.objectContaining({ request_id: expect.any(String), answers: [{ question_id: "question-1", answer: "对照原文可以找出自己遗漏的论据" }] }));
    await waitFor(() => expect(listeners.has("grade-job")).toBe(true));
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 4, max_score: 5, answers: [{ question_id: "question-1", answer: "对照原文可以找出自己遗漏的论据", score: 4, max_score: 5, feedback: "回答抓住了核心思路", correct_points: ["能指出遗漏"], missing_points: ["还要核对论证条件"], reference_answer: "定位出处并检查理解与条件", citations: [{ id: "1", slots: [{ video_id: "video", start_seconds: 42, end_seconds: 55, text: "原文" }] }] }] });
    runtime.api.loadJob.mockResolvedValue({ status: "succeeded" });
    await act(async () => { listeners.get("grade-job")({ status: "completed" }); });
    expect(await screen.findByText("回答抓住了核心思路")).toBeInTheDocument();
    const reference = screen.getByRole("button", { name: "参考回答", expanded: false });
    expect(screen.getByText("定位出处并检查理解与条件")).not.toBeVisible();
    fireEvent.click(reference);
    expect(screen.getByRole("region", { name: "参考回答" })).toBeVisible();
    expect(screen.getByText("定位出处并检查理解与条件")).toBeVisible();
    fireEvent.keyDown(reference, { key: "Escape" });
    expect(reference).toHaveFocus();
    expect(reference).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: /回看出处/ }));
    expect(onOpenCitationReference).toHaveBeenCalledWith(expect.objectContaining({ videoId: "video", seconds: 42 }));
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
  });

  it("recovers an active generation without submitting a second request", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [], active_job_id: "existing-job" });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(listeners.has("existing-job")).toBe(true));
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeDisabled();
    expect(screen.getByText(/可以离开页面/)).toBeInTheDocument();
  });

  it("reuses an uncertain paid request id after remount instead of duplicating it", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    runtime.api.generateVideoPractice.mockRejectedValueOnce(new Error("响应连接中断"));
    const first = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await screen.findByRole("region", { name: "恢复原练习请求" });
    const originalId = runtime.api.generateVideoPractice.mock.calls[0][2].request_id;
    first.unmount();
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "使用原请求恢复" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "使用原请求恢复" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledTimes(2));
    expect(runtime.api.generateVideoPractice.mock.calls[1][2].request_id).toBe(originalId);
  });

  it("restores a grading attempt and its answers without a new paid call", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-active", status: "running", job_id: "grade-active" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ id: "attempt-active", attempt_id: "attempt-active", set_id: set.id, scope: OWNER, status: "running", job_id: "grade-active", answers: [{ question_id: "question-1", answer: "已提交的内容" }] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(listeners.has("grade-active")).toBe(true));
    expect(screen.getByText("已提交的内容", { exact: true })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "第 1 题的回答" })).not.toBeInTheDocument();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("validates a segment range before a paid request and sends difficulty", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(runtime.api.loadVideoPractice).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("checkbox", { name: "只练习一段视频" }));
    fireEvent.change(screen.getByLabelText("开始时间（秒）"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "50" } });
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "200" } });
    fireEvent.change(screen.getByLabelText("难度"), { target: { value: "advanced" } });
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledWith("series", "video", expect.objectContaining({ difficulty: "advanced", question_count: 5, start_seconds: 100, end_seconds: 200 })));
  });

  it("requires explicit confirmation before deleting practice history", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "删除这组练习" }));
    expect(runtime.api.deletePracticeSet).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "删除练习" }));
    await waitFor(() => expect(runtime.api.deletePracticeSet).toHaveBeenCalledWith("series", "video", "set-1"));
  });

  it("offers video selection at series scope instead of mixing scores", () => {
    const onOpenVideo = vi.fn();
    render(<WorkspacePracticeView seriesId="series" videos={[{ id: "video", title: "课程第一集" }]} onOpenVideo={onOpenVideo} />);
    fireEvent.click(screen.getByRole("button", { name: "课程第一集" }));
    expect(onOpenVideo).toHaveBeenCalledWith("video");
    expect(runtime.api.loadVideoPractice).not.toHaveBeenCalled();
  });

  it.each([
    ["failed", "出题未完成", "学习检验 · 出题未完成", "这组练习未能成功生成题目"],
    ["cancelled", "出题已取消", "学习检验 · 已取消", "这组出题任务已取消"],
  ])("renders %s 0-question sets cleanly without 0/0 progress and offers setup retry", async (status, heading, optionLabel, cardTitle) => {
    const emptySet = { ...set, id: `set-${status}`, title: "学习检验", status, questions: [], attempts: [], error: status === "failed" ? "选择题独立复核未通过" : "" };
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [{ id: emptySet.id, title: emptySet.title, status, question_count: 0, source_version: 1 }], supported_question_types: ["short_answer"] });
    runtime.api.loadPracticeSet.mockResolvedValue(emptySet);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "试着讲清楚" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "练习导航" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: optionLabel })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: cardTitle })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "调整设置并重新出题" }));
    expect(screen.getByRole("region", { name: "出题设置" })).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("keeps first-time empty setup visible when generation ends in a failed 0-question set", async () => {
    const failedSet = { ...set, id: "failed-first", title: "首次出题失败", status: "failed", questions: [], error: "本次出题校验未通过" };
    runtime.api.loadVideoPractice.mockResolvedValueOnce({ scope: OWNER, sets: [], supported_question_types: ["short_answer"] });
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "generate-job", set_id: failedSet.id });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const generateBtn = await screen.findByRole("button", { name: "生成练习题", exact: true });
    fireEvent.change(screen.getByLabelText("题数"), { target: { value: "8" } });
    fireEvent.click(generateBtn);
    await waitFor(() => expect(listeners.has("generate-job")).toBe(true));
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [{ ...failedSet, job_id: "generate-job", question_count: 0 }], supported_question_types: ["short_answer"] });
    runtime.api.loadPracticeSet.mockResolvedValue(failedSet);
    runtime.api.loadJob.mockResolvedValue({ status: "failed", failure_detail: failedSet.error });
    await act(async () => { listeners.get("generate-job")({ status: "failed" }); });
    expect(await screen.findByRole("alert")).toHaveTextContent(failedSet.error);
    expect(screen.getByRole("region", { name: "出题设置", exact: true })).toBeVisible();
    expect(screen.getByLabelText("题数")).toHaveValue("8");
    expect(screen.getByRole("button", { name: "生成一组新题", exact: true })).toBeEnabled();
    expect(storage.getItem(keys.pending)).toBeNull();
  });

  it("explains disabled submission for empty drafts and offers direct new-set navigation on stale drafts", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("textbox", { name: "第 1 题的回答" });
    expect(screen.getByText("请至少完成 1 题后再提交查看反馈。")).toBeVisible();
    expect(screen.getByRole("button", { name: "提交并查看反馈" })).toBeDisabled();

    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, stale: true });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video-stale" }} />);
    const regenerateButtons = await screen.findAllByRole("button", { name: "去生成新题" });
    fireEvent.click(regenerateButtons[0]);
    expect(screen.getByRole("region", { name: "出题设置" })).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("shows formatted mm:ss and h:mm:ss preview for valid segment ranges", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [], supported_question_types: ["short_answer"] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", durationSeconds: 4000 }} />);
    await waitFor(() => expect(runtime.api.loadVideoPractice).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("checkbox", { name: "只练习一段视频" }));
    expect(screen.getByText("已选片段：00:00 – 05:00（总长 1:06:40）")).toBeVisible();
    fireEvent.change(screen.getByLabelText("开始时间（秒）"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "3665" } });
    expect(screen.getByText("已选片段：01:40 – 1:01:05（总长 1:06:40）")).toBeVisible();
    fireEvent.change(screen.getByLabelText("结束时间（秒）"), { target: { value: "50" } });
    expect(screen.queryByText(/已选片段/)).not.toBeInTheDocument();
  });

  it("marks distinct result states on review question navigation buttons", async () => {
    const questions = [
      { ...question, id: "q-complete", prompt: "第一题" },
      { ...question, id: "q-practice", prompt: "第二题" },
      { ...question, id: "q-review", prompt: "第三题" },
      { ...question, id: "q-unanswered", prompt: "第四题" },
    ];
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, questions, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({
      id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 7, max_score: 20,
      answers: [
        { question_id: "q-complete", answer: "完整答案", score: 5, max_score: 5, missing_points: [] },
        { question_id: "q-practice", answer: "部分答案", score: 2, max_score: 5, missing_points: ["缺少边界条件"] },
        { question_id: "q-review", answer: "争议答案", score: null, max_score: 5, needs_review: true },
        { question_id: "q-unanswered", answer: "", score: 0, max_score: 5 },
      ],
    });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("region", { name: "评阅结果" });
    expect(screen.getByRole("button", { name: "跳到第 1 题" })).toHaveAttribute("data-result-state", "complete");
    expect(screen.getByRole("button", { name: "跳到第 2 题" })).toHaveAttribute("data-result-state", "practice");
    expect(screen.getByRole("button", { name: "跳到第 3 题" })).toHaveAttribute("data-result-state", "review");
    expect(screen.getByRole("button", { name: "跳到第 4 题" })).toHaveAttribute("data-result-state", "unanswered");
  });
});
