import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { buildPracticeQuestionPlan, DEFAULT_PRACTICE_QUESTION_TYPES, formatPracticeAnswer, normalizePracticeDraft, serializePracticeAnswer } from "@workspace/workspace/model/practiceQuestionTypes";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const OWNER = { workspace_id: "workspace", actor_id: "student" };
const endpoint = { resourceUrl: (path) => `http://choice.test${path}` };
const keys = getVideoPracticeStorageKeys(endpoint, OWNER, "series", "video");
const options = [{ id: "A", text: "依赖中心服务器" }, { id: "B", text: "由 DDS 分布式发现" }, { id: "C", text: "节点能够发布和订阅" }];
const questions = [
  { id: "single", type: "single_choice", prompt: "ROS 2 如何发现节点？", options, max_score: 10 },
  { id: "short", type: "short_answer", prompt: "请解释分布式发现", max_score: 10 },
  { id: "multiple", type: "multiple_choice", prompt: "请选择符合课程的描述", options, max_score: 10 },
];
const set = { id: "mixed-set", scope: OWNER, source_version: 1, status: "succeeded", title: "混合练习", questions, attempts: [] };
const graded = { id: "attempt-1", attempt_id: "attempt-1", set_id: set.id, scope: OWNER, status: "succeeded", score: 8, max_score: 30, answers: [
  { question_id: "single", question_type: "single_choice", answer: "A", score: 0, max_score: 10, selected_option_ids: ["A"], correct_option_ids: ["B"], options: options.map((option) => ({ ...option, explanation: `${option.id} 的历史解析` })) },
  { question_id: "short", answer: "DDS", score: 8, max_score: 10, feedback: "可以补充发现过程", reference_answer: "分布式发现" },
  { question_id: "multiple", question_type: "multiple_choice", answer: "A,B", score: 0, max_score: 10, selected_option_ids: ["A", "B"], correct_option_ids: ["B", "C"], options: options.map((option) => ({ ...option, explanation: `${option.id} 的多选解析` })) },
] };
let storage;

beforeEach(() => {
  const values = new Map();
  storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  runtime.api = {
    resourceUrl: endpoint.resourceUrl,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [{ id: set.id, title: set.title, source_version: set.source_version, question_count: 3 }], supported_question_types: DEFAULT_PRACTICE_QUESTION_TYPES }),
    loadPracticeSet: vi.fn().mockResolvedValue(set),
    loadPracticeAttempt: vi.fn().mockResolvedValue(graded),
    generateVideoPractice: vi.fn().mockResolvedValue({ job_id: "generated-job" }),
    submitPracticeAttempt: vi.fn().mockResolvedValue({ job_id: "grade-job", attempt_id: "attempt-1" }),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    loadJob: vi.fn().mockResolvedValue({ status: "running" }),
  };
});

describe("mixed practice question contracts", () => {
  it("plans selected types in stable rotation and keeps legacy short answers intact", () => {
    expect(buildPracticeQuestionPlan(DEFAULT_PRACTICE_QUESTION_TYPES, 5)).toEqual(["single_choice", "short_answer", "multiple_choice", "single_choice", "short_answer"]);
    expect(buildPracticeQuestionPlan(["multiple_choice", "single_choice"], 3)).toEqual(["single_choice", "multiple_choice", "single_choice"]);
    expect(buildPracticeQuestionPlan([], 5)).toEqual([]);
    expect(serializePracticeAnswer({ id: "old" }, "  旧的简答  ")).toBe("旧的简答");
  });

  it("serializes choice ids in option order and safely rejects malformed browser drafts", () => {
    expect(serializePracticeAnswer(questions[2], " C,A,C ")).toBe("A,C");
    expect(serializePracticeAnswer(questions[0], "B")).toBe("B");
    expect(serializePracticeAnswer(questions[0], "A,B")).toBe("");
    expect(serializePracticeAnswer(questions[2], "A,unexpected")).toBe("");
    for (const answer of [null, 2, true, {}, ["A", "C"]]) expect(serializePracticeAnswer(questions[2], answer)).toBe("");
    expect(normalizePracticeDraft(questions, { single: [], short: { text: "bad" }, multiple: "C,A", unrelated: "discard" })).toEqual({ multiple: "A,C" });
    expect(formatPracticeAnswer(questions[0], "B")).toBe("B. 由 DDS 分布式发现");
  });
});

describe("mixed practice interaction", () => {
  it("renders native choice inputs without leaking public answers, supports clearing and canonical submission", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, questions: questions.map((question) => ({ ...question, correct_option_ids: ["B"], options: question.options?.map((option) => ({ ...option, explanation: "不应提前出现的解析" })) })) });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const single = await screen.findByRole("group", { name: "第 1 题的回答（单选题）" });
    const multiple = screen.getByRole("group", { name: "第 3 题的回答（多选题）" });
    expect(screen.queryByText("不应提前出现的解析")).not.toBeInTheDocument();
    expect(screen.queryByText(/正确选项/)).not.toBeInTheDocument();
    expect(screen.getByText(/多选必须全部选对/)).toBeVisible();
    fireEvent.click(within(single).getByRole("radio", { name: /B\. 由 DDS/ }));
    expect(within(single).getByRole("radio", { name: /B\. 由 DDS/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "清除第 1 题的选择" }));
    expect(within(single).getAllByRole("radio").every((input) => !input.checked)).toBe(true);
    fireEvent.click(within(single).getByRole("radio", { name: /B\. 由 DDS/ }));
    fireEvent.click(within(multiple).getByRole("checkbox", { name: /C\. 节点/ }));
    fireEvent.click(within(multiple).getByRole("checkbox", { name: /A\. 依赖/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "第 2 题的回答" }), { target: { value: " 分布式发现机制 " } });
    expect(screen.getByText("已作答 3 / 3 题")).toBeVisible();
    expect(JSON.parse(storage.getItem(keys.draft(set.id)))).toEqual({ single: "B", multiple: "A,C", short: " 分布式发现机制 " });
    fireEvent.click(screen.getByRole("button", { name: "提交并查看反馈" }));
    await waitFor(() => expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledOnce());
    expect(runtime.api.submitPracticeAttempt.mock.calls[0][3].answers).toEqual([
      { question_id: "single", answer: "B" }, { question_id: "short", answer: "分布式发现机制" }, { question_id: "multiple", answer: "A,C" },
    ]);
  });

  it("restores mixed drafts after history and remount without exposing objective feedback in draft mode", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    const first = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("region", { name: "评阅结果" });
    fireEvent.click(screen.getByRole("button", { name: "再答一次", exact: true }));
    fireEvent.click(screen.getByRole("group", { name: "第 1 题的回答（单选题）" }).querySelector('input[value="B"]'));
    fireEvent.click(screen.getByRole("group", { name: "第 3 题的回答（多选题）" }).querySelector('input[value="C"]'));
    fireEvent.change(screen.getByRole("textbox", { name: "第 2 题的回答" }), { target: { value: "保留独立草稿" } });
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "作答记录 · 1" }));
    fireEvent.change(screen.getByRole("combobox", { name: "选择作答记录" }), { target: { value: "attempt-1" } });
    await screen.findByRole("region", { name: "评阅结果" });
    fireEvent.click(screen.getByRole("button", { name: "继续草稿", exact: true }));
    expect(screen.queryByRole("region", { name: "选项反馈" })).not.toBeInTheDocument();
    first.unmount();
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("group", { name: "第 1 题的回答（单选题）" });
    expect(screen.getByRole("group", { name: "第 1 题的回答（单选题）" }).querySelector('input[value="B"]')).toBeChecked();
    expect(screen.getByRole("group", { name: "第 3 题的回答（多选题）" }).querySelector('input[value="C"]')).toBeChecked();
    expect(screen.getByRole("textbox", { name: "第 2 题的回答" })).toHaveValue("保留独立草稿");
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("explains correct, incorrect and omitted options only in graded historical feedback", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const feedback = await screen.findAllByRole("region", { name: "选项反馈" });
    expect(within(feedback[1]).getByText("选对", { exact: true })).toBeVisible();
    expect(within(feedback[1]).getByText("选错", { exact: true })).toBeVisible();
    expect(within(feedback[1]).getByText("漏选", { exact: true })).toBeVisible();
    expect(within(feedback[1]).getByText(/正确选项：B、C/)).toBeVisible();
    expect(within(feedback[1]).getByText("C 的多选解析")).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it.each(["set-stale", "attempt-stale", "attempt-review", "answer-review"])("uses neutral option feedback for %s", async (condition) => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, stale: condition === "set-stale", attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ ...graded, stale: condition === "attempt-stale", needs_review: condition === "attempt-review", answers: graded.answers.map((answer) => ({ ...answer, needs_review: condition === "answer-review" ? true : undefined })) });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const feedback = await screen.findAllByRole("region", { name: "选项反馈" });
    for (const region of feedback) {
      expect(within(region).queryByText(/正确选项/)).not.toBeInTheDocument();
      for (const label of ["选对", "选错", "漏选"]) expect(within(region).queryByText(label, { exact: true })).not.toBeInTheDocument();
      expect(within(region).getByText(/判定待复核/)).toBeVisible();
    }
  });

  it("shows failed objective history as read-only submitted choices without revealing answers", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "failed" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ ...graded, status: "failed" });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(await screen.findByRole("region", { name: "已提交作答" })).toBeVisible();
    expect(screen.getByText("A. 依赖中心服务器", { exact: true })).toBeVisible();
    expect(screen.queryByText(/正确选项/)).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "选项反馈" })).not.toBeInTheDocument();
  });

  it("keeps independently verified choice feedback when only another answer needs review", async () => {
    runtime.api.loadPracticeSet.mockResolvedValue({ ...set, attempts: [{ id: "attempt-1", status: "succeeded" }] });
    runtime.api.loadPracticeAttempt.mockResolvedValue({ ...graded, needs_review: true, answers: graded.answers.map((answer) => ({ ...answer, needs_review: answer.question_id === "short" })) });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const feedback = await screen.findAllByRole("region", { name: "选项反馈" });
    for (const region of feedback) expect(within(region).getByText(/正确选项/)).toBeVisible();
    expect(screen.getByRole("article", { name: "第 2 题反馈 · 简答题" })).toHaveTextContent("需要复核");
  });

  it("defaults to all types, prevents deselecting the last and sends only an explicit selected combination", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [], supported_question_types: DEFAULT_PRACTICE_QUESTION_TYPES });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    expect(screen.getByLabelText("难度")).toBeVisible();
    expect(screen.getByLabelText("题数")).toBeVisible();
    for (const label of ["单选题", "简答题", "多选题"]) {
      expect(screen.getByRole("checkbox", { name: label, exact: true })).toBeVisible();
      expect(screen.getByRole("checkbox", { name: label, exact: true })).toBeChecked();
    }
    expect(screen.getByText("2 道单选题 · 2 道简答题 · 1 道多选题", { exact: true })).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "出题与评分说明", exact: true }));
    expect(screen.getByText("2 道单选题 · 2 道简答题 · 1 道多选题", { exact: true })).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "简答题", exact: true }));
    fireEvent.click(screen.getByRole("checkbox", { name: "多选题", exact: true }));
    expect(screen.getByRole("checkbox", { name: "单选题", exact: true })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce());
    expect(runtime.api.generateVideoPractice.mock.calls[0][2]).toMatchObject({ question_count: 5, question_types: ["single_choice"] });
  });

  it("sanitizes non-string storage before submitting and rejects an empty type list at the hook boundary", async () => {
    storage.setItem(keys.draft(set.id), JSON.stringify({ single: ["B"], short: "解释", multiple: { selected: "C" } }));
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.draftNotice).toContain("其他作答仍保留");
    await act(async () => result.current.generate({ question_count: 5, question_types: [] }));
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(result.current.error).toContain("至少选择一种题型");
    await act(async () => result.current.submit());
    expect(runtime.api.submitPracticeAttempt.mock.calls[0][3].answers).toEqual([{ question_id: "single", answer: "" }, { question_id: "short", answer: "解释" }, { question_id: "multiple", answer: "" }]);
  });

  it("keeps the new UI compatible with an old backend by disabling choices and omitting question_types", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled());
    expect(screen.getByText(/当前后端服务尚未启用混合题型/)).toBeVisible();
    for (const label of ["单选题", "多选题"]) {
      expect(screen.getByRole("checkbox", { name: label, exact: true })).toBeDisabled();
      expect(screen.getByRole("checkbox", { name: label, exact: true })).not.toBeChecked();
    }
    expect(screen.getByRole("checkbox", { name: "简答题", exact: true })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "出题与评分说明", exact: true }));
    expect(screen.getByText("5 道简答题", { exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "生成练习题" }));
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce());
    expect(runtime.api.generateVideoPractice.mock.calls[0][2]).toEqual({ question_count: 5, difficulty: "intermediate", request_id: expect.any(String) });
  });

  it("rejects unsupported choice types at the hook boundary rather than silently changing the request", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate({ question_count: 5, question_types: ["single_choice"] }));
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(result.current.error).toContain("当前服务尚未启用所选题型");
  });
});
