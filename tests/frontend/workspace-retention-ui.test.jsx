import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PracticeNextSteps } from "@workspace/workspace/ui/views/PracticeNextSteps";
import { PracticeRetentionActions } from "@workspace/workspace/ui/views/PracticeRetentionActions";
import { PracticeReviewActions } from "@workspace/workspace/ui/views/PracticeReviewActions";
import { ReviewScheduleControls } from "@workspace/workspace/ui/views/ReviewScheduleControls";
import { WorkspaceReviewQueue } from "@workspace/workspace/ui/views/WorkspaceReviewQueue";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { reviewRecallIdentity } from "@workspace/workspace/model/reviewRecall";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useVideoPractice", () => ({ useVideoPractice: vi.fn() }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <div>{content}</div> }));

const owner = { workspace_id: "retention-ui-synthetic-workspace", actor_id: "synthetic-student" };
const question = { id: "question", type: "short_answer", prompt: "解释反馈比较成立的条件，以及调节如何改变实际输出。", learning_objective: "解释适用条件和推理步骤", max_score: 10 };
const practiceSet = { id: "set", scope: owner, status: "succeeded", source_version: 1, questions: [question],
  attempts: [{ id: "attempt", status: "succeeded" }], title: "隔离工程夹具，不是真实学习评价" };
const attempt = { id: "attempt", attempt_id: "attempt", set_id: "set", scope: owner, status: "succeeded", score: 10, max_score: 10,
  answers: [{ question_id: "question", question_type: "short_answer", answer: "完整原始解释\n代码：target - output\n条件：具有可比较的量。", score: 10, max_score: 10, needs_review: false,
    feedback: "已保存的反馈，只用于界面夹具。", reference_answer: "参考解释保留全文。", citations: [] }] };
const savedItem = { id: "review", key: "set:question", version: 1, queued: true, due_at: "2026-12-01T01:00:00Z", is_due: false,
  set_id: "set", set_title: practiceSet.title, question_id: "question", series_id: "series", series_title: "控制课程", video_id: "video", video_title: "闭环控制",
  question, attempt_id: "attempt", assessment_status: "consolidated", weak_points: [], citations: [], purpose: "retention", origin_attempt_id: "attempt",
  source_version: 1, schedule_source_version: 1, schedule_active: true, retention_eligible: true };
const focus = { focus_id: "question:condition", question_id: "question", point_id: "condition", question_number: 1,
  description: "补充比较成立的条件", queued: false, queued_purpose: null, queued_origin_attempt_id: null };
const receipt = (item) => ({ scope: owner, id: item.id, version: item.version, set_id: item.set_id, question_id: item.question_id,
  due_at: item.due_at, purpose: item.purpose, origin_attempt_id: item.origin_attempt_id, source_version: item.schedule_source_version, schedule_active: item.schedule_active });
let values;
let rows;

beforeEach(() => {
  vi.clearAllMocks();
  values = new Map();
  rows = [{ ...savedItem }];
  runtime.readerPreferences = { scope: owner };
  runtime.host = { storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) } };
  runtime.api = {
    loadReviewQueue: vi.fn(async (filters = {}) => {
      const items = rows.filter((item) => (!filters.series_id || item.series_id === filters.series_id) && (!filters.set_id || item.set_id === filters.set_id)
        && (filters.view === "weak" ? item.assessment_status === "weak" : filters.view === "retention" ? item.retention_eligible || item.queued && item.purpose === "retention" : item.queued));
      return { scope: owner, items: items.map((item) => ({ ...item })), courses: [{ id: "series", title: "控制课程" }], total: items.length, has_more: false };
    }),
    addReviewItem: vi.fn(async (request) => {
      rows = rows.map((item) => ({ ...item, id: "review", version: 1, queued: true, purpose: request.purpose ?? "remediation",
        due_at: request.due_at ?? savedItem.due_at, origin_attempt_id: request.attempt_id, schedule_source_version: 1, schedule_active: true }));
      return receipt(rows[0]);
    }),
    scheduleReviewItem: vi.fn(async (_id, request) => {
      rows = rows.map((item) => ({ ...item, due_at: request.due_at, version: request.expected_version + 1,
        ...(request.purpose ? { purpose: request.purpose, origin_attempt_id: request.attempt_id, schedule_source_version: 1, schedule_active: true } : {}) }));
      return receipt(rows[0]);
    }),
    removeReviewItem: vi.fn(),
    loadPracticeSet: vi.fn().mockResolvedValue(practiceSet),
    loadPracticeAttempt: vi.fn().mockResolvedValue(attempt),
    loadPracticeReviewFocus: vi.fn().mockResolvedValue({ scope: owner, set_id: "set", attempt_id: "attempt", source_version: 1, points: [focus] }),
    generatePracticeVariants: vi.fn(),
  };
  useVideoPractice.mockReturnValue({ sets: [{ id: "set", question_count: 1 }], selectedSet: practiceSet, attempt, answers: {}, viewMode: "history",
    supportedQuestionTypes: ["short_answer"], busy: false, loading: false, practiceAgain: vi.fn(), generateVariant: vi.fn() });
});

function nextSteps(extra = {}) {
  const actions = { onInspectReview: vi.fn(), onPracticeAgain: vi.fn(), onNewSet: vi.fn(), onGenerateVariant: vi.fn().mockResolvedValue(true) };
  render(<PracticeNextSteps seriesId="series" videoId="video" practiceSet={practiceSet} attempt={attempt} reviewCount={0} weakCount={0} completeCount={1} {...actions} {...extra} />);
  return actions;
}

describe("one meaningful next step", () => {
  it("prioritizes evidence inspection over new AI work when a result needs review", () => {
    const actions = nextSteps({ reviewCount: 1, weakCount: 1 });
    fireEvent.click(screen.getByRole("button", { name: "先核对需要复核的题目" }));
    expect(actions.onInspectReview).toHaveBeenCalledOnce();
    expect(runtime.api.loadPracticeReviewFocus).not.toHaveBeenCalled();
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    expect(actions.onGenerateVariant).not.toHaveBeenCalled();
  });

  it("loads weakness only after opening and keeps the successful read across collapse", async () => {
    const actions = nextSteps({ weakCount: 1 });
    expect(runtime.api.loadPracticeReviewFocus).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "换个情景再解释", exact: true });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByLabelText(focus.description));
    expect(actions.onGenerateVariant).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(runtime.api.loadPracticeReviewFocus).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "生成所选薄弱点的变式练习（AI）" }));
    await waitFor(() => expect(actions.onGenerateVariant).toHaveBeenCalledOnce());
  });

  it("opens a precise-set retention read only when requested and does not repeat it on collapse", async () => {
    nextSteps();
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    const trigger = screen.getByRole("button", { name: "安排下次练习", exact: true });
    fireEvent.click(trigger);
    await screen.findByRole("button", { name: "第 1 题 · 调整下次练习时间" });
    expect(screen.getByRole("region", { name: "安排下次练习" })).toBeVisible();
    expect(screen.queryByText(/隔天检验|补弱复习|作答基线/)).not.toBeInTheDocument();
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledWith({ view: "retention", due: "all", series_id: "series", set_id: "set", offset: 0, limit: 100 });
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledOnce();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
  });

  it("offers an explicit next-practice conversion from the saved feedback without rewriting it", async () => {
    const originalAnswer = structuredClone(attempt);
    rows = [{ ...savedItem, purpose: "remediation", origin_attempt_id: "older-attempt", schedule_active: false }];
    render(<PracticeRetentionActions seriesId="series" videoId="video" practiceSet={practiceSet} attempt={attempt} />);
    fireEvent.click(await screen.findByRole("button", { name: "第 1 题 · 选择下次练习时间" }));
    expect(screen.getByText("这题原来安排的是巩固练习。确认后会改为这次作答的下次练习，不会重复添加安排，原作答仍保留。")).toBeVisible();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认安排下次练习" }));
    await waitFor(() => expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce());
    expect(runtime.api.scheduleReviewItem.mock.calls[0][1]).toMatchObject({ purpose: "retention", attempt_id: "attempt", expected_version: 1 });
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
    expect(attempt).toEqual(originalAnswer);
  });

  it("does not prioritize delayed recall while unanswered work remains", () => {
    const actions = nextSteps({ unansweredCount: 1 });
    fireEvent.click(screen.getByRole("button", { name: "再答一次", exact: true }));
    expect(actions.onPracticeAgain).toHaveBeenCalledOnce();
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "为已答完整的题安排下次练习" })).toBeVisible();
  });

  it("does not show a stale total as current reliable marks", () => {
    useVideoPractice.mockReturnValue({ ...useVideoPractice(), selectedSet: { ...practiceSet, stale: true }, attempt: { ...attempt, stale: true } });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(screen.queryByText(/参考得分 10/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "核对反馈", exact: true })).toBeVisible();
    expect(runtime.api.loadPracticeReviewFocus).not.toHaveBeenCalled();
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
  });

  it("does not fetch a broad candidate list when the saved set identity is incomplete", () => {
    render(<PracticeRetentionActions seriesId="series" videoId="video" practiceSet={{ scope: owner, source_version: 1 }} attempt={{ scope: owner }} />);
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("确认当前账号");
  });
});

describe("independent recall before revealing explanations", () => {
  it("does not prefill an ordinary draft or fetch explanations merely by opening the queue", async () => {
    values.set("vsummary.practice.draft:series:video:set", JSON.stringify({ question: "普通练习草稿，不应抄到回忆" }));
    render(<WorkspaceReviewQueue />);
    const trigger = await screen.findByRole("button", { name: "不看解释，先回忆一次" });
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("");
    expect(screen.getByText(/只在当前浏览器保存回忆草稿，不覆盖普通练习草稿，也不会提交、评分或标记完成/)).toBeVisible();
    expect(screen.getByRole("button", { name: "写好了，查看保存的解释" })).toBeDisabled();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("preserves the complete new draft and reveals only the exact saved origin after explicit recall", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    const input = screen.getByRole("textbox", { name: "本次回忆的回答" });
    const fresh = "我的独立推理\n```python\nerror = target - output\n```\n保留换行与公式 $e=r-y$。";
    fireEvent.change(input, { target: { value: fresh } });
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
    const identity = reviewRecallIdentity(savedItem, owner);
    expect(JSON.parse(values.get(identity.storageKey)).answer).toBe(fresh);
    fireEvent.click(screen.getByRole("button", { name: "写好了，查看保存的解释" }));
    await screen.findByText(attempt.answers[0].answer, { exact: true, collapseWhitespace: false });
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledWith("series", "video", "set");
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledWith("series", "video", "set", "attempt");
    expect(input).toHaveValue(fresh);
    expect(screen.queryByText("10 / 10")).not.toBeInTheDocument();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it("retains a revealed comparison and its independent draft across keyboard collapse", async () => {
    render(<WorkspaceReviewQueue />);
    const trigger = await screen.findByRole("button", { name: "不看解释，先回忆一次" });
    fireEvent.click(trigger);
    fireEvent.change(screen.getByRole("textbox", { name: "本次回忆的回答" }), { target: { value: "我的新解释" } });
    fireEvent.click(screen.getByRole("button", { name: "写好了，查看保存的解释" }));
    await screen.findByText("安排时提交的原始回答");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "本次回忆的回答" }), { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("textbox", { name: "本次回忆的回答" })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("我的新解释");
    fireEvent.click(screen.getByRole("button", { name: "已展开保存的解释" }));
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledOnce();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledOnce();
  });

  it("keeps an open recall draft when only its confirmed date changes", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    fireEvent.change(screen.getByRole("textbox", { name: "本次回忆的回答" }), { target: { value: "同一原作答的独立回忆" } });
    rows = [{ ...savedItem, version: 2, due_at: "2026-12-02T01:00:00Z" }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "不看解释，先回忆一次", expanded: true })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("同一原作答的独立回忆");
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("resets expansion and comparison across origin A to B to A while keeping each local draft separate", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    fireEvent.change(screen.getByRole("textbox", { name: "本次回忆的回答" }), { target: { value: "原作答 A 的独立回忆" } });
    fireEvent.click(screen.getByRole("button", { name: "写好了，查看保存的解释" }));
    await screen.findByText("安排时提交的原始回答");

    rows = [{ ...savedItem, version: 2, origin_attempt_id: "attempt-b", attempt_id: "attempt-b" }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次", expanded: false }));
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("");
    fireEvent.change(screen.getByRole("textbox", { name: "本次回忆的回答" }), { target: { value: "原作答 B 的独立回忆" } });

    rows = [{ ...savedItem, version: 3 }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次", expanded: false }));
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("原作答 A 的独立回忆");
    expect(screen.queryByText("安排时提交的原始回答")).not.toBeInTheDocument();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "写好了，查看保存的解释" }));
    await screen.findByText("安排时提交的原始回答");
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
  });

  it("starts a separate closed recall panel when the course source changes", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    fireEvent.change(screen.getByRole("textbox", { name: "本次回忆的回答" }), { target: { value: "旧课程来源的回忆" } });
    rows = [{ ...savedItem, version: 2, source_version: 2, schedule_source_version: 2 }];
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次", expanded: false }));
    expect(screen.getByRole("textbox", { name: "本次回忆的回答" })).toHaveValue("");
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("clears only the separate recall draft on a deliberate click", async () => {
    const ordinary = JSON.stringify({ question: "普通草稿仍保留" });
    values.set("vsummary.practice.draft:series:video:set", ordinary);
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    const input = screen.getByRole("textbox", { name: "本次回忆的回答" });
    fireEvent.change(input, { target: { value: "新的回忆" } });
    fireEvent.click(screen.getByRole("button", { name: "清空这次回忆草稿" }));
    expect(input).toHaveValue("");
    expect(values.get("vsummary.practice.draft:series:video:set")).toBe(ordinary);
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not offer independent recall for a paused or uncertain latest result", async () => {
    rows = [{ ...savedItem, assessment_status: "pending", attempt_id: "new-attempt", retention_eligible: false, schedule_active: false }];
    render(<WorkspaceReviewQueue />);
    await screen.findByText("评阅尚未完成");
    expect(screen.queryByRole("button", { name: "不看解释，先回忆一次" })).not.toBeInTheDocument();
    const schedule = screen.getByLabelText("当前复习安排");
    expect(within(schedule).getByText("提醒已暂停")).toBeVisible();
    expect(schedule.querySelector("time")).toHaveAttribute("dateTime", savedItem.due_at);
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("shows a paused reminder without a valid latest attempt instead of rejecting the whole queue", async () => {
    rows = [{ ...savedItem, attempt_id: null, assessment_status: "pending", retention_eligible: false, schedule_active: false }];
    const open = vi.fn();
    render(<WorkspaceReviewQueue onOpenPractice={open} />);
    const schedule = await screen.findByLabelText("当前复习安排");
    expect(within(schedule).getByText("提醒已暂停")).toBeVisible();
    expect(schedule.querySelector("time")).toHaveAttribute("dateTime", savedItem.due_at);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "不看解释，先回忆一次" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看安排时的原作答" }));
    expect(open).toHaveBeenCalledWith({ seriesId: "series", videoId: "video", setId: "set", attemptId: "attempt", questionId: "question", mode: "history" });
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps recall local after a read failure and retries only two exact GETs", async () => {
    runtime.api.loadPracticeAttempt.mockRejectedValueOnce(Object.assign(new Error("permission"), { status: 403 }));
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "不看解释，先回忆一次" }));
    const input = screen.getByRole("textbox", { name: "本次回忆的回答" });
    fireEvent.change(input, { target: { value: "输入始终保留" } });
    fireEvent.click(screen.getByRole("button", { name: "写好了，查看保存的解释" }));
    await screen.findByText(/当前账号或权限暂时不能读取/);
    fireEvent.click(screen.getByRole("button", { name: "重新读取保存的解释" }));
    await screen.findByText("安排时提交的原始回答");
    expect(input).toHaveValue("输入始终保留");
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });
});

describe("purpose-aware scheduling without silent rebinding", () => {
  it.each([
    ["latest answer", { attempt_id: "new-attempt" }],
    ["course source", { source_version: 2 }],
  ])("restores tomorrow without an epoch commit or automatic submission when an unsaved %s changes", async (_label, changes) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T22:15:00"));
    try {
      const candidate = { ...savedItem, id: null, version: null, queued: false, due_at: null,
        origin_attempt_id: null, schedule_source_version: null, schedule_active: false };
      const changed = { ...candidate, ...changes };
      const queue = { pending: [], uncertain: {}, conflicts: {}, resetDraftRevision: {}, scopeConfirmed: true, scopeBlocked: false, loading: false,
        schedule: vi.fn(), retain: vi.fn().mockResolvedValue(true), reapplyRetention: vi.fn(), reapply: vi.fn(), useCurrent: vi.fn().mockReturnValue(true), remove: vi.fn() };
      const committedDates = [];
      const captureDate = () => {
        const input = document.querySelector('input[type="datetime-local"]');
        if (input) committedDates.push(input.value);
      };
      const mounted = render(<Profiler id="candidate-schedule" onRender={captureDate}>
        <ReviewScheduleControls item={candidate} queue={queue} intent="retention" />
      </Profiler>);
      const input = screen.getByLabelText("下次复习时间（本地时区）");
      expect(input).toHaveValue("2027-01-01T09:00");
      fireEvent.change(input, { target: { value: "2027-01-08T09:00" } });
      mounted.rerender(<Profiler id="candidate-schedule" onRender={captureDate}>
        <ReviewScheduleControls item={changed} queue={queue} intent="retention" />
      </Profiler>);
      expect(input).toHaveValue("2027-01-08T09:00");
      committedDates.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "放弃本次时间输入" }));
      expect(committedDates.length).toBeGreaterThan(0);
      expect(committedDates).toEqual(Array(committedDates.length).fill("2027-01-01T09:00"));
      expect(input).toHaveValue("2027-01-01T09:00");
      expect(queue.retain).not.toHaveBeenCalled();
      expect(queue.schedule).not.toHaveBeenCalled();
      expect(queue.reapplyRetention).not.toHaveBeenCalled();
      expect(queue.remove).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "确认安排下次练习" })); });
      expect(queue.retain).toHaveBeenCalledOnce();
      expect(queue.retain).toHaveBeenCalledWith(expect.objectContaining({ attempt_id: changed.attempt_id, source_version: changed.source_version }),
        new Date("2027-01-01T09:00:00").toISOString());
      expect(queue.schedule).not.toHaveBeenCalled();
      expect(queue.reapplyRetention).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not claim an unsaved candidate has a saved arrangement after its answer changes", () => {
    const candidate = { ...savedItem, id: null, version: null, queued: false, due_at: null,
      origin_attempt_id: null, schedule_source_version: null, schedule_active: false };
    const queue = { pending: [], uncertain: {}, conflicts: {}, resetDraftRevision: {}, scopeConfirmed: true, scopeBlocked: false, loading: false,
      schedule: vi.fn(), retain: vi.fn(), reapplyRetention: vi.fn(), reapply: vi.fn(), useCurrent: vi.fn().mockReturnValue(true), remove: vi.fn() };
    const mounted = render(<ReviewScheduleControls item={candidate} queue={queue} intent="retention" />);
    const input = screen.getByLabelText("下次复习时间（本地时区）");
    fireEvent.change(input, { target: { value: "2026-12-08T09:00" } });
    mounted.rerender(<ReviewScheduleControls item={{ ...candidate, attempt_id: "new-attempt" }} queue={queue} intent="retention" />);
    const conflict = screen.getByRole("alert");
    expect(within(conflict).getByText("尚未保存复习安排。")).toBeVisible();
    expect(within(conflict).queryByText(/已保存：|1970/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保留已保存的安排" })).not.toBeInTheDocument();
    expect(within(conflict).getByText(/先放弃本次时间输入/)).toBeVisible();
    expect(screen.getByRole("button", { name: "确认采用这次作答和时间" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "放弃本次时间输入" }));
    expect(input.value).not.toBe("2026-12-08T09:00");
    expect(queue.schedule).not.toHaveBeenCalled();
    expect(queue.retain).not.toHaveBeenCalled();
    expect(queue.reapplyRetention).not.toHaveBeenCalled();
    expect(queue.remove).not.toHaveBeenCalled();
  });

  it("labels an unchanged-answer conflict as a date edit rather than a new answer selection", async () => {
    const newer = { ...savedItem, version: 2, due_at: "2026-12-05T01:00:00Z" };
    const queue = { pending: [], uncertain: {}, conflicts: { [savedItem.key]: {
      current: receipt(newer), operation: "schedule", message: "另一窗口已修改安排",
    } }, resetDraftRevision: {}, scopeConfirmed: true, scopeBlocked: false, loading: false,
    schedule: vi.fn(), retain: vi.fn(), reapplyRetention: vi.fn(), reapply: vi.fn().mockResolvedValue(true), useCurrent: vi.fn().mockReturnValue(true), remove: vi.fn() };
    render(<ReviewScheduleControls item={savedItem} queue={queue} intent="retention" />);
    expect(screen.getByText("只调整这次练习的时间，原作答和反馈不变。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "确认采用这次作答和时间" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("下次复习时间（本地时区）"), { target: { value: "2026-12-08T09:00" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "确认改为我填写的时间" })); });
    expect(queue.reapply).toHaveBeenCalledWith(savedItem, new Date("2026-12-08T09:00").toISOString());
    expect(queue.reapplyRetention).not.toHaveBeenCalled();
    expect(queue.retain).not.toHaveBeenCalled();
    expect(queue.schedule).not.toHaveBeenCalled();
  });

  it.each([
    ["latest attempt", { attempt_id: "new-complete-attempt", schedule_active: false }],
    ["course source", { source_version: 2, schedule_active: false }],
  ])("requires comparison when the %s changes while a retention date draft is dirty", (_label, changes) => {
    const queue = { pending: [], uncertain: {}, conflicts: {}, resetDraftRevision: {}, scopeConfirmed: true, scopeBlocked: false, loading: false,
      schedule: vi.fn().mockResolvedValue(true), retain: vi.fn().mockResolvedValue(true), reapplyRetention: vi.fn(),
      remediate: vi.fn(), reapplyRemediation: vi.fn(), reapply: vi.fn(), useCurrent: vi.fn().mockReturnValue(true), remove: vi.fn() };
    const mounted = render(<ReviewScheduleControls item={savedItem} queue={queue} intent="retention" />);
    fireEvent.change(screen.getByLabelText("下次复习时间（本地时区）"), { target: { value: "2026-12-08T09:00" } });
    const changed = { ...savedItem, ...changes };
    mounted.rerender(<ReviewScheduleControls item={changed} queue={queue} intent="retention" />);
    expect(screen.getByLabelText("下次复习时间（本地时区）")).toHaveValue("2026-12-08T09:00");
    expect(screen.getByRole("button", { name: "确认安排下次练习" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认采用这次作答和时间" })).toBeDisabled();
    expect(screen.getByText(/作答或课程内容已更新，不会自动改用其他作答/)).toBeVisible();
    expect(queue.schedule).not.toHaveBeenCalled();
    expect(queue.retain).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保留已保存的安排" }));
    expect(queue.retain).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认安排下次练习" }));
    expect(queue.retain).toHaveBeenCalledOnce();
    expect(queue.retain.mock.calls[0][0]).toMatchObject({ attempt_id: changed.attempt_id, source_version: changed.source_version, schedule_source_version: 1 });
    expect(queue.schedule).not.toHaveBeenCalled();
    expect(queue.reapplyRetention).not.toHaveBeenCalled();
  });

  it("disables open schedule controls during GET instead of allowing a failed POST to strand loading", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    let resolveRead;
    const pendingRead = new Promise((resolve) => { resolveRead = resolve; });
    runtime.api.loadReviewQueue.mockReturnValueOnce(pendingRead);
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    const save = screen.getByRole("button", { name: "保存安排" });
    expect(save).toBeDisabled();
    expect(screen.getByLabelText("下次复习时间（本地时区）")).toBeDisabled();
    fireEvent.click(save);
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    await act(async () => resolveRead({ scope: owner, items: rows, courses: [{ id: "series", title: "控制课程" }], total: 1, has_more: false }));
    expect(save).toBeEnabled();
    expect(screen.getByRole("button", { name: "重新读取", exact: true })).toBeEnabled();
  });

  it("keeps date controls collapsed until requested", async () => {
    render(<WorkspaceReviewQueue />);
    await screen.findByRole("article");
    expect(screen.queryByRole("button", { name: "保存安排" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "调整原复习安排" }));
    expect(screen.getByRole("button", { name: "保存安排" })).toBeVisible();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
  });

  it("changes an inactive date without changing its purpose or old attempt baseline", async () => {
    rows = [{ ...savedItem, assessment_status: "pending", attempt_id: "new-attempt", retention_eligible: false, schedule_active: false }];
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    expect(screen.getByText("提醒已暂停。这里只改原安排的时间，不恢复提醒，也不更换对应作答。")).toBeVisible();
    expect(screen.getByText(/点击快捷时间会立即保存；使用本机时区/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("下次复习时间（本地时区）"), { target: { value: "2026-12-02T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
    await waitFor(() => expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce());
    expect(runtime.api.scheduleReviewItem.mock.calls[0][1]).toEqual({ due_at: new Date("2026-12-02T09:00").toISOString(), expected_version: 1,
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(rows[0].origin_attempt_id).toBe("attempt");
    expect(rows[0].schedule_active).toBe(false);
  });

  it("converts remediation to retention only with explicit current attempt and row version", async () => {
    rows = [{ ...savedItem, purpose: "remediation", origin_attempt_id: "older-attempt", schedule_active: false }];
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "按这次作答重新安排" }));
    expect(screen.getByText("为这次已答完整的题选个时间再练。确认后采用这次作答，原作答不变。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认安排下次练习" }));
    await waitFor(() => expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce());
    expect(runtime.api.scheduleReviewItem.mock.calls[0][1]).toMatchObject({ purpose: "retention", attempt_id: "attempt", expected_version: 1,
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(screen.queryByRole("button", { name: "撤销上次改期" })).not.toBeInTheDocument();
    expect(await screen.findByText("已安排下次练习，原作答仍保留。可继续改期或移出安排。")).toBeVisible();
  });

  it("allows an explicit reverse conversion when a new reliable answer needs work", async () => {
    rows = [{ ...savedItem, assessment_status: "weak", attempt_id: "new-weak-attempt", retention_eligible: false,
      schedule_active: false, weak_points: [{ ...focus }] }];
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "按这次反馈安排巩固练习" }));
    expect(screen.getByText("根据这次反馈安排巩固练习。确认后采用这次作答，原作答不变。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认安排巩固练习" }));
    await waitFor(() => expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce());
    expect(runtime.api.scheduleReviewItem.mock.calls[0][1]).toMatchObject({ purpose: "remediation", attempt_id: "new-weak-attempt", expected_version: 1 });
    expect(screen.queryByRole("button", { name: "撤销上次改期" })).not.toBeInTheDocument();
    expect(await screen.findByText("已按这次反馈安排巩固练习，原作答仍保留。可继续改期或移出安排。")).toBeVisible();
  });

  it("does not claim a paused retention reminder is an active weakness schedule", async () => {
    rows = [{ ...savedItem, assessment_status: "weak", retention_eligible: false, attempt_id: "new-attempt", schedule_active: false, weak_points: [{ ...focus }] }];
    const open = vi.fn();
    render(<WorkspaceReviewQueue onOpenPractice={open} />);
    const article = await screen.findByRole("article");
    const schedule = within(article).getByLabelText("当前复习安排");
    expect(within(schedule).getByText("过几天再练")).toBeVisible();
    expect(within(schedule).getByText("提醒已暂停")).toBeVisible();
    expect(schedule.querySelector("time")).toHaveAttribute("dateTime", savedItem.due_at);
    expect(within(schedule).queryByText("巩固练习")).not.toBeInTheDocument();
    expect(screen.queryByText("已加入复习队列")).not.toBeInTheDocument();
  });

  it("does not send a second mutation when the first response is lost", async () => {
    rows = [{ ...savedItem, id: null, version: null, queued: false, origin_attempt_id: null, due_at: null, schedule_source_version: null, schedule_active: false }];
    runtime.api.addReviewItem.mockRejectedValueOnce(new Error("lost response"));
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "过几天再练", exact: true }));
    fireEvent.click(await screen.findByRole("button", { name: "选择下次练习时间" }));
    const save = screen.getByRole("button", { name: "确认安排下次练习" });
    fireEvent.click(save);
    await screen.findByText(/保存结果未确认/);
    fireEvent.click(save);
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
  });

  it.each([
    ["保留已保存的安排", false],
    ["确认改为我填写的时间", true],
  ])("describes the conflict choice %s without changing the original answer or resubmitting silently", async (label, overwrite) => {
    const originalAnswer = structuredClone(attempt);
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    const input = screen.getByLabelText("下次复习时间（本地时区）");
    const editedTime = "2026-12-08T09:00";
    fireEvent.change(input, { target: { value: editedTime } });
    const newer = { ...savedItem, version: 2, due_at: "2026-12-05T01:00:00Z" };
    rows = [newer];
    runtime.api.scheduleReviewItem.mockRejectedValueOnce(Object.assign(new Error("另一窗口已修改安排"), {
      status: 409, code: "review_version_conflict", detail: { current: receipt(newer) },
    }));
    fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
    const conflict = await screen.findByRole("alert");
    expect(input).toHaveValue(editedTime);
    expect(within(conflict).getByText(/已保存：过几天再练/)).toBeVisible();
    expect(within(conflict).getByText(/我填写的时间：2026-12-08 09:00/)).toBeVisible();
    expect(screen.getByRole("button", { name: "保存安排" })).toBeDisabled();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    fireEvent.click(within(conflict).getByRole("button", { name: label }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledTimes(overwrite ? 2 : 1);
    if (overwrite) {
      expect(runtime.api.scheduleReviewItem).toHaveBeenLastCalledWith("review", {
        due_at: new Date(editedTime).toISOString(), expected_version: 2,
        expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id,
      });
    } else {
      const expectedLocalDate = new Date(newer.due_at);
      expect(new Date(input.value).getTime()).toBe(expectedLocalDate.getTime());
      expect(screen.getByText("已恢复为保存的安排，没有提交修改。")).toBeVisible();
    }
    expect(rows[0]).toMatchObject({ purpose: "retention", origin_attempt_id: "attempt", schedule_source_version: 1 });
    expect(attempt).toEqual(originalAnswer);
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });
});

describe("remediation read and mutation ordering", () => {
  it("blocks an add during recovery GET so a late read cannot revert a confirmed schedule", async () => {
    const secondQuestion = { ...question, id: "second-question" };
    const secondFocus = { ...focus, question_id: secondQuestion.id, focus_id: `${secondQuestion.id}:condition`, question_number: 2, description: "第二题需要补充的条件" };
    const selectedSet = { ...practiceSet, questions: [question, secondQuestion] };
    const response = { scope: owner, set_id: "set", attempt_id: "attempt", source_version: 1, points: [focus, secondFocus] };
    let resolveRead;
    const pendingRead = new Promise((resolve) => { resolveRead = resolve; });
    runtime.api.loadPracticeReviewFocus.mockResolvedValueOnce(response).mockReturnValueOnce(pendingRead);
    runtime.api.addReviewItem.mockRejectedValueOnce(new Error("保存响应丢失"));
    const generate = vi.fn();
    render(<PracticeReviewActions seriesId="series" videoId="video" practiceSet={selectedSet} attempt={attempt} onGenerateVariant={generate} />);
    fireEvent.click(await screen.findByRole("button", { name: "加入第 2 题复习" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "重新读取薄弱点" }));
    const firstAdd = screen.getByRole("button", { name: "加入第 1 题复习" });
    expect(firstAdd).toBeDisabled();
    fireEvent.click(firstAdd);
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "生成所选薄弱点的变式练习（AI）" })).toBeDisabled();
    await act(async () => resolveRead(response));
    expect(firstAdd).toBeEnabled();
    fireEvent.click(firstAdd);
    await waitFor(() => expect(firstAdd).toHaveTextContent("已加入复习队列"));
    expect(firstAdd).toBeDisabled();
    fireEvent.click(firstAdd);
    expect(runtime.api.addReviewItem).toHaveBeenCalledTimes(2);
    expect(runtime.api.loadPracticeReviewFocus).toHaveBeenCalledTimes(2);
    expect(generate).not.toHaveBeenCalled();
  });
});
