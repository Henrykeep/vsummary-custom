import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PracticeTransferComparison } from "@workspace/workspace/ui/views/PracticeTransferComparison";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { createPracticeTransferFixture } from "../fixtures/practiceTransferComparison";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: null }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useVideoPractice", () => ({ useVideoPractice: vi.fn() }));

function apiFor(fixture) {
  return {
    loadPracticeSet: vi.fn().mockResolvedValue(fixture.originSet),
    loadPracticeAttempt: vi.fn().mockResolvedValue(fixture.originAttempt),
    generateVideoPractice: vi.fn(), generatePracticeVariants: vi.fn(), submitPracticeAttempt: vi.fn(),
    addReviewFocus: vi.fn(), updateReviewFocus: vi.fn(), deleteReviewFocus: vi.fn(),
    saveReaderPreferences: vi.fn(), saveLearningProgress: vi.fn(), deletePracticeSet: vi.fn(),
    selectSet: vi.fn(), showAttempt: vi.fn(),
  };
}

function transferProps(fixture, extra = {}) {
  return { practiceSet: fixture.practiceSet, attempt: fixture.attempt, seriesId: fixture.seriesId, videoId: fixture.videoId, ...extra };
}

function mountTransfer(fixture = createPracticeTransferFixture(), extra = {}) {
  runtime.api = apiFor(fixture);
  runtime.readerPreferences = { scope: { ...fixture.owner } };
  const props = transferProps(fixture, extra);
  return { ...render(<PracticeTransferComparison {...props} />), fixture, props };
}

function transferCard() {
  return screen.getByRole("region", { name: "学习迁移对照", exact: true });
}

function transferTrigger(card = transferCard()) {
  return within(card).getByRole("button", { name: /^学习迁移对照/ });
}

async function openTransfer(card = transferCard()) {
  fireEvent.click(transferTrigger(card));
  await waitFor(() => expect(card).toHaveAttribute("data-transfer-state", expect.stringMatching(/^(ready|historical)$/)));
  return card;
}

function originalRegion(card = transferCard()) {
  return within(card).getByRole("region", { name: /^生成时的原作答 · 第/ });
}

function variantRegion(card = transferCard()) {
  return within(card).getByRole("region", { name: /^这次变式作答 · 第/ });
}

function openSavedReview(region) {
  fireEvent.click(within(region).getByRole("button", { name: "保存的评阅意见与条件", exact: true }));
}

function assertNoWrites(api = runtime.api) {
  for (const [method, operation] of Object.entries(api)) {
    if (!["loadPracticeSet", "loadPracticeAttempt"].includes(method)) expect(operation).not.toHaveBeenCalled();
  }
  expect(runtime.host.storage.setItem).not.toHaveBeenCalled();
  expect(runtime.host.storage.removeItem).not.toHaveBeenCalled();
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function choiceVariant(fixture, answer, type = "single_choice") {
  const question = fixture.practiceSet.questions[0];
  question.type = type;
  question.options = [{ id: "A", text: "在循环中立即返回" }, { id: "B", text: "在循环结束后返回" }, { id: "C", text: "先初始化为0" }];
  question.correct_option_ids = ["A"];
  const saved = fixture.attempt.answers.find((result) => result.question_id === question.id);
  saved.question_type = type;
  saved.answer = answer;
  saved.reference_answer = "PRIVATE_CHOICE_REFERENCE";
}

function mockPractice(fixture, overrides = {}) {
  const practice = {
    sets: [{ id: fixture.practiceSet.id, title: "保存的变式练习", question_count: 3 }, { id: fixture.originSet.id, title: "保存的原练习" }],
    selectedSet: fixture.practiceSet, attempt: fixture.attempt, viewMode: "history", answers: { "variant-question-1": "UNFINISHED_DRAFT_MUST_STAY_SEPARATE" },
    supportedQuestionTypes: ["short_answer", "single_choice", "multiple_choice"], questionTypesSupported: true,
    loading: false, busy: false, hasDraft: true,
    selectSet: vi.fn(), showAttempt: vi.fn(), continueDraft: vi.fn(), practiceAgain: vi.fn(), updateAnswer: vi.fn(),
    generate: vi.fn(), generateVariant: vi.fn(), submit: vi.fn(), deleteSelectedSet: vi.fn(),
    ...overrides,
  };
  useVideoPractice.mockReturnValue(practice);
  return practice;
}

beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map();
  runtime.host = { storage: { getItem: vi.fn((key) => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)), removeItem: vi.fn((key) => values.delete(key)) } };
  runtime.readerPreferences = null;
});

describe("saved learning-transfer comparison", () => {
  it("stays folded without mounting saved explanations or reading the origin", () => {
    const { container, fixture } = mountTransfer();
    const card = transferCard();
    const trigger = transferTrigger(card);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(within(card).getByText("原解释与新情景 · 展开只读，不调用 AI")).toBeVisible();
    expect(card).not.toHaveTextContent(fixture.originAttempt.answers[0].answer);
    expect(card).not.toHaveTextContent(fixture.attempt.answers[0].answer);
    expect(card.querySelector(".practice-transfer-pair")).toBeNull();
    expect(container.querySelector("details, summary")).toBeNull();
    const panel = document.getElementById(trigger.getAttribute("aria-controls"));
    expect(panel).toHaveAttribute("aria-labelledby", trigger.id);
    expect(panel).not.toBeVisible();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
    assertNoWrites();
  });

  it("loads the exact generation-time attempt once and reopens the in-memory comparison without GET", async () => {
    const { fixture } = mountTransfer();
    const card = await openTransfer();
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith("series", "video", "origin-set");
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("series", "video", "origin-set", "origin-attempt");
    expect(originalRegion(card)).toHaveTextContent(fixture.originAttempt.answers[0].answer);
    expect(card).toHaveTextContent("原回答固定为生成时选定的那次作答，不替换成最新作答");
    expect(card).toHaveTextContent("不等于你当前仍有这个薄弱点");
    expect(card).toHaveTextContent("不比较分数，也不自动判断已经掌握");
    fireEvent.click(transferTrigger(card));
    expect(card.querySelector(".practice-transfer-pair")).toBeNull();
    fireEvent.click(transferTrigger(card));
    expect(originalRegion(card)).toBeVisible();
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(1);
    assertNoWrites();
  });

  it("switches explicit scenarios one at a time without changing the original or requesting new content", async () => {
    const { fixture } = mountTransfer();
    fixture.attempt.answers.forEach((answer, index) => { answer.answer = `已提交情景解释 ${index + 1}`; });
    const card = await openTransfer();
    const original = originalRegion(card);
    const group = within(card).getByRole("group", { name: /^选择对照情景/ });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    expect(within(group).getByRole("button", { name: "情景 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(within(card).getAllByRole("region", { name: /^这次变式作答/ })).toHaveLength(1);
    expect(variantRegion(card)).toHaveTextContent("已提交情景解释 1");
    expect(card).not.toHaveTextContent("已提交情景解释 2");
    fireEvent.click(within(group).getByRole("button", { name: "情景 3", exact: true }));
    expect(variantRegion(card)).toHaveAccessibleName(`这次变式作答 · 第 3 题 · ${fixture.practiceSet.variant_origin.points[0].description}`);
    expect(variantRegion(card)).toHaveTextContent("已提交情景解释 3");
    expect(originalRegion(card)).toBe(original);
    expect(variantRegion(card)).toHaveTextContent("新情景中的题目");
    expect(within(variantRegion(card)).getAllByText(fixture.practiceSet.questions[2].prompt)).toHaveLength(1);
    expect(card).not.toHaveTextContent("生成记录中的新情景");
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    assertNoWrites();
  });

  it("associates saved answer IDs after question order changes rather than matching question numbers", async () => {
    const fixture = createPracticeTransferFixture();
    fixture.practiceSet.questions.reverse();
    fixture.attempt.answers.forEach((answer) => { answer.answer = `原始记录 ${answer.question_id}`; });
    mountTransfer(fixture);
    const card = await openTransfer();
    expect(variantRegion(card)).toHaveTextContent("原始记录 variant-question-3");
    expect(variantRegion(card)).toHaveAccessibleName(expect.stringContaining("第 1 题"));
    fireEvent.click(within(card).getByRole("button", { name: "情景 3", exact: true }));
    expect(variantRegion(card)).toHaveTextContent("原始记录 variant-question-1");
    expect(variantRegion(card)).toHaveAccessibleName(expect.stringContaining("第 3 题"));
  });

  it("keeps loading closed after a second click and never duplicates pending origin reads", async () => {
    const { fixture } = mountTransfer();
    const response = deferred();
    runtime.api.loadPracticeSet.mockReturnValue(response.promise);
    const card = transferCard();
    fireEvent.click(transferTrigger(card));
    expect(within(card).getByRole("status")).toHaveTextContent("正在读取生成时选定的原作答");
    fireEvent.click(transferTrigger(card));
    fireEvent.click(transferTrigger(card));
    fireEvent.click(transferTrigger(card));
    await act(async () => { response.resolve(fixture.originSet); });
    expect(transferTrigger(card)).toHaveAttribute("aria-expanded", "false");
    expect(card.querySelector(".practice-transfer-pair")).toBeNull();
    fireEvent.click(transferTrigger(card));
    expect(originalRegion(card)).toBeVisible();
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(1);
    assertNoWrites();
  });

  it.each([401, 403, 404, 500])("keeps %s origin failures explicit and retries only after a dedicated click", async (status) => {
    mountTransfer();
    runtime.api.loadPracticeSet.mockRejectedValueOnce({ status, message: "PRIVATE_SERVER_DETAILS" });
    const card = transferCard();
    fireEvent.click(transferTrigger(card));
    expect(await within(card).findByRole("alert")).not.toHaveTextContent("PRIVATE_SERVER_DETAILS");
    expect(card).not.toHaveTextContent("答错");
    fireEvent.click(transferTrigger(card));
    fireEvent.click(transferTrigger(card));
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    fireEvent.click(within(card).getByRole("button", { name: "重新读取原作答", exact: true }));
    await waitFor(() => expect(card).toHaveAttribute("data-transfer-state", "ready"));
    expect(originalRegion(card)).toBeVisible();
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(2);
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    assertNoWrites();
  });

  it("does not silently replace a mismatched origin response with the latest attempt", async () => {
    const { fixture } = mountTransfer();
    runtime.api.loadPracticeAttempt.mockResolvedValue({ ...fixture.originAttempt, id: "newer-origin-attempt", attempt_id: "newer-origin-attempt" });
    const card = transferCard();
    fireEvent.click(transferTrigger(card));
    expect(await within(card).findByRole("alert")).toHaveTextContent("不匹配");
    expect(card.querySelector(".practice-transfer-pair")).toBeNull();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("series", "video", "origin-set", "origin-attempt");
    assertNoWrites();
  });

  it.each(["api", "seriesId", "videoId", "practiceSet", "attempt", "owner"])("unmounts explanations and fences late responses when %s changes", async (key) => {
    const { fixture, props, rerender } = mountTransfer();
    const response = deferred();
    const oldApi = runtime.api;
    oldApi.loadPracticeSet.mockReturnValue(response.promise);
    fireEvent.click(transferTrigger());
    const next = { ...props };
    if (key === "api") runtime.api = apiFor(fixture);
    else if (key === "owner") runtime.readerPreferences = { scope: { ...fixture.owner, actor_id: "another-student" } };
    else next[key] = ["seriesId", "videoId"].includes(key) ? "another-scope" : structuredClone(props[key]);
    rerender(<PracticeTransferComparison {...next} />);
    expect(transferTrigger()).toHaveAttribute("aria-expanded", "false");
    await act(async () => { response.resolve(fixture.originSet); });
    expect(transferCard().querySelector(".practice-transfer-pair")).toBeNull();
    expect(transferCard()).not.toHaveTextContent(fixture.originAttempt.answers[0].answer);
    expect(transferTrigger()).toHaveAttribute("aria-expanded", "false");
    assertNoWrites(oldApi);
  });

  it.each(["api", "owner"])("does not revive A-to-B-to-A data for %s on a still-mounted component", async (key) => {
    const { fixture, props, rerender } = mountTransfer();
    const response = deferred();
    const originalApi = runtime.api;
    originalApi.loadPracticeSet.mockReturnValue(response.promise);
    fireEvent.click(transferTrigger());
    if (key === "api") runtime.api = apiFor(fixture);
    else runtime.readerPreferences = { scope: { ...fixture.owner, workspace_id: "another-workspace" } };
    rerender(<PracticeTransferComparison {...props} />);
    runtime.api = originalApi;
    runtime.readerPreferences = { scope: { ...fixture.owner } };
    rerender(<PracticeTransferComparison {...props} />);
    await act(async () => { response.resolve(fixture.originSet); });
    expect(transferCard().querySelector(".practice-transfer-pair")).toBeNull();
    expect(transferTrigger()).toHaveAttribute("aria-expanded", "false");
    expect(transferCard()).toHaveAttribute("data-transfer-state", "unavailable");
  });

  it("clears loaded answers and scenario selection on owner changes using the same API", async () => {
    const { fixture, props, rerender } = mountTransfer();
    const api = runtime.api;
    await openTransfer();
    fireEvent.click(within(transferCard()).getByRole("button", { name: "情景 3", exact: true }));
    runtime.readerPreferences = { scope: { ...fixture.owner, actor_id: "another-student" } };
    rerender(<PracticeTransferComparison {...props} />);
    expect(transferCard()).not.toHaveTextContent(fixture.originAttempt.answers[0].answer);
    fireEvent.click(transferTrigger());
    expect(transferCard()).toHaveTextContent("当前题目与作答缺少同一账号");
    expect(api.loadPracticeSet).toHaveBeenCalledTimes(1);
    runtime.readerPreferences = { scope: { ...fixture.owner } };
    rerender(<PracticeTransferComparison {...props} />);
    await openTransfer();
    expect(within(transferCard()).getByRole("button", { name: "情景 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(api.loadPracticeSet).toHaveBeenCalledTimes(2);
    assertNoWrites();
  });

  it.each(["question links", "current scope", "origin versions", "owner"])("explains unavailable %s without guessing matches or issuing GET", (kind) => {
    const fixture = createPracticeTransferFixture();
    if (kind === "question links") delete fixture.practiceSet.questions[0].variant;
    if (kind === "current scope") delete fixture.attempt.scope;
    if (kind === "origin versions") fixture.practiceSet.variant_origin.source_version = 4;
    const { props, rerender } = mountTransfer(fixture);
    if (kind === "owner") {
      runtime.readerPreferences = null;
      rerender(<PracticeTransferComparison {...props} />);
    }
    fireEvent.click(transferTrigger());
    expect(transferCard()).toHaveAttribute("data-transfer-state", "unavailable");
    expect(transferCard().querySelector(".practice-transfer-pair")).toBeNull();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    assertNoWrites();
  });

  it("names an unsupported API rather than promising a read that cannot occur", () => {
    const { props, rerender } = mountTransfer();
    delete runtime.api.loadPracticeAttempt;
    rerender(<PracticeTransferComparison {...props} />);
    fireEvent.click(transferTrigger());
    expect(transferCard()).toHaveTextContent("当前服务暂未提供可核对的只读原作答记录");
    expect(transferCard()).not.toHaveTextContent("展开后读取生成时选定的原作答");
    expect(within(transferCard()).queryByRole("button", { name: "重新读取原作答" })).not.toBeInTheDocument();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
  });

  it("omits ordinary sets without an explicit saved variant relationship", () => {
    const fixture = createPracticeTransferFixture();
    delete fixture.practiceSet.variant_origin;
    const { container } = mountTransfer(fixture);
    expect(container).toBeEmptyDOMElement();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
  });

  it.each(["missing", "unanswered"])("distinguishes %s saved rows without rendering poisoned answer keys or review details", async (status) => {
    const fixture = createPracticeTransferFixture();
    if (status === "missing") fixture.attempt.answers.splice(0, 1);
    else fixture.attempt.answers[0].answer = " \n ";
    fixture.practiceSet.questions[0].reference_answer = "PRIVATE_REFERENCE_ANSWER";
    fixture.practiceSet.questions[0].rubric = [{ description: "PRIVATE_HIDDEN_RUBRIC" }];
    for (const answer of fixture.attempt.answers) answer.reference_answer = "PRIVATE_SAVED_REFERENCE";
    mountTransfer(fixture);
    const card = await openTransfer();
    const current = variantRegion(card);
    expect(current).toHaveTextContent(status === "missing" ? "记录中缺少这题作答" : "这次未作答");
    expect(within(current).queryByText("当时提交的原话")).not.toBeInTheDocument();
    expect(within(current).queryByRole("button", { name: "保存的评阅意见与条件" })).not.toBeInTheDocument();
    expect(card.outerHTML).not.toMatch(/PRIVATE_REFERENCE|PRIVATE_HIDDEN|PRIVATE_SAVED/);
    expect(card).not.toHaveTextContent("答错");
  });

  it.each(["failed", "cancelled", "running"])("retains submitted explanations when grading is %s instead of calling the answer wrong", async (status) => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.status = status;
    mountTransfer(fixture);
    const card = await openTransfer();
    const current = variantRegion(card);
    expect(current).toHaveTextContent("答案已提交，评阅未完成");
    expect(current).toHaveTextContent(fixture.attempt.answers[0].answer);
    expect(within(current).queryByRole("button", { name: "保存的评阅意见与条件" })).not.toBeInTheDocument();
    expect(current).not.toHaveTextContent("答错");
    assertNoWrites();
  });

  it("labels uncertain saved feedback as needing review rather than proof of a wrong answer", async () => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.answers[0].needs_review = true;
    mountTransfer(fixture);
    const card = await openTransfer();
    expect(variantRegion(card)).toHaveTextContent("需要复核，不作确定判断");
    expect(variantRegion(card)).not.toHaveTextContent("答错");
  });

  it("preserves whitespace and markup in submitted words as plain text", async () => {
    const fixture = createPracticeTransferFixture();
    const rawAnswer = "  **这是我原来写的解释**\n\nreturn total\n  ";
    fixture.attempt.answers[0].answer = rawAnswer;
    mountTransfer(fixture);
    await openTransfer();
    const paragraph = within(variantRegion()).getByText("**这是我原来写的解释** return total");
    expect(paragraph.textContent).toBe(rawAnswer);
    expect(paragraph.querySelector("strong, code, a")).toBeNull();
  });

  it.each(["single_choice", "multiple_choice"])("shows %s selected option labels separately without replacing raw answer strings", async (type) => {
    const fixture = createPracticeTransferFixture();
    const rawAnswer = type === "single_choice" ? " B " : " C, B ";
    choiceVariant(fixture, rawAnswer, type);
    mountTransfer(fixture);
    await openTransfer();
    const current = variantRegion();
    expect(within(current).getByText(rawAnswer.trim()).textContent).toBe(rawAnswer);
    expect(current).toHaveTextContent("所选选项（对应记录）");
    expect(current).toHaveTextContent("B. 在循环结束后返回");
    if (type === "multiple_choice") expect(current).toHaveTextContent("C. 先初始化为0");
    expect(within(current).queryByRole("button", { name: "保存的评阅意见与条件" })).not.toBeInTheDocument();
    expect(current.outerHTML).not.toContain("PRIVATE_CHOICE_REFERENCE");
  });

  it.each([false, true])("does not turn a malformed choice into an unanswered row, historical=%s", async (historical) => {
    const fixture = createPracticeTransferFixture();
    choiceVariant(fixture, " Z ");
    fixture.practiceSet.stale = historical;
    mountTransfer(fixture);
    const card = await openTransfer();
    const current = variantRegion(card);
    expect(current).toHaveTextContent(historical ? "历史作答 · 来源已变化" : "选择格式待核对，不判断对错");
    expect(within(current).getByText("Z").textContent).toBe(" Z ");
    expect(current).toHaveTextContent("不当作未作答，也不据此判断对错");
    expect(current).not.toHaveTextContent("这次未作答");
    expect(current).not.toHaveTextContent("所选选项（对应记录）");
  });

  it("keeps saved conditions and source claims attributed and never displays numeric score candidates", async () => {
    const { fixture } = mountTransfer(undefined, { onOpenCitationReference: vi.fn() });
    const card = await openTransfer();
    openSavedReview(originalRegion(card));
    openSavedReview(variantRegion(card));
    expect(within(card).getAllByText("评阅提取的题面条件（含义仍需核对）")).toHaveLength(4);
    expect(within(card).getAllByText("该评阅使用的课程摘录")).toHaveLength(4);
    expect(within(card).getAllByText("仅作解释对照，不是最终结论。")).toHaveLength(2);
    expect(card).not.toHaveTextContent(/\d+\s*\/\s*10|分数提升|已补足条件|已掌握/);
    expect(card).toHaveTextContent(fixture.originAttempt.answers[0].answer);
    expect(card).not.toHaveTextContent("参考答案");
    assertNoWrites();
  });

  it("uses only bound saved source slots and does not manufacture jumps from quoted words", async () => {
    const fixture = createPracticeTransferFixture();
    const stages = [fixture.originAttempt.answers[0].grading_review.initial_validated_judgment,
      fixture.originAttempt.answers[0].grading_review.independent_validated_judgment];
    for (const stage of stages) {
      const citation = stage.rubric_scores[0].grounding.citations[0];
      const slot = citation.slots[0];
      citation.slots.push({ ...slot, video_id: "other-video" }, { ...slot, series_id: "other-series" }, { ...slot, text: "UNBOUND_SOURCE_POISON" },
        { ...slot, target_type: "document" }, { ...slot, start_seconds: "4" });
    }
    const open = vi.fn();
    mountTransfer(fixture, { onOpenCitationReference: open });
    const card = await openTransfer();
    const original = originalRegion(card);
    openSavedReview(original);
    const buttons = within(original).getAllByRole("button", { name: "保存记录出处 · 0:04", exact: true });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    expect(open).toHaveBeenCalledExactlyOnceWith({ videoId: "video", chapterId: undefined, seconds: 4, endSeconds: 10,
      matchedText: fixture.originAttempt.answers[0].grading_review.initial_judgment.rubric_scores[0].grounding.sources[0].quote });
    expect(card.outerHTML).not.toContain("UNBOUND_SOURCE_POISON");
    assertNoWrites();
  });

  it("retains a saved quote when time is missing without offering an invented source button", async () => {
    const fixture = createPracticeTransferFixture();
    for (const stage of [fixture.originAttempt.answers[0].grading_review.initial_validated_judgment,
      fixture.originAttempt.answers[0].grading_review.independent_validated_judgment]) delete stage.rubric_scores[0].grounding.citations[0].slots[0].start_seconds;
    mountTransfer(fixture, { onOpenCitationReference: vi.fn() });
    await openTransfer();
    const original = originalRegion();
    openSavedReview(original);
    expect(within(original).getAllByText("先把总和初始化为0，再逐项累加，循环结束后返回总和。")).toHaveLength(2);
    expect(within(original).queryByRole("button", { name: /保存记录出处/ })).not.toBeInTheDocument();
  });

  it("labels old source records as historical without implying that current navigation retrieves an old snapshot", async () => {
    const fixture = createPracticeTransferFixture();
    fixture.originSet.stale = true;
    mountTransfer(fixture, { onOpenCitationReference: vi.fn() });
    const card = await openTransfer();
    expect(card).toHaveAttribute("data-transfer-state", "historical");
    expect(originalRegion(card)).toHaveTextContent("历史作答 · 来源已变化");
    expect(variantRegion(card)).toHaveTextContent("历史作答 · 来源已变化");
    openSavedReview(originalRegion(card));
    expect(within(card).getAllByRole("button", { name: "历史记录定位（内容可能已更新） · 0:04", exact: true })).toHaveLength(2);
    expect(card).not.toHaveTextContent(/\d+\s*\/\s*10|确认成绩/);
  });

  it("renders long Markdown code and math in prompts without parsing submitted answers as Markdown", async () => {
    const fixture = createPracticeTransferFixture();
    const question = fixture.practiceSet.questions[0];
    question.prompt += `\n\n\`\`\`text\n${"AReallyLongUnbrokenCondition".repeat(18)}\n\`\`\`\n\n$$\n\\operatorname{Explain}(a_1,a_2,a_3,a_4,a_5,a_6,a_7,a_8) \\not\\Rightarrow \\operatorname{Mastery}(a_1,a_2,a_3,a_4)\n$$`;
    mountTransfer(fixture);
    await openTransfer();
    const current = variantRegion();
    expect(current.querySelector("pre code")).not.toBeNull();
    expect(current.querySelector(".katex-display .katex")).not.toBeNull();
    expect(current.querySelector(".katex-error")).toBeNull();
  });

  it("closes nested saved opinions before the outer comparison and restores focus without an extra read", async () => {
    mountTransfer();
    const card = await openTransfer();
    const original = originalRegion(card);
    const nestedTrigger = within(original).getByRole("button", { name: "保存的评阅意见与条件", exact: true });
    fireEvent.click(nestedTrigger);
    fireEvent.keyDown(nestedTrigger, { key: "Escape" });
    expect(nestedTrigger).toHaveAttribute("aria-expanded", "false");
    expect(nestedTrigger).toHaveFocus();
    expect(transferTrigger(card)).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(nestedTrigger, { key: "Escape" });
    expect(transferTrigger(card)).toHaveAttribute("aria-expanded", "false");
    expect(transferTrigger(card)).toHaveFocus();
    fireEvent.click(transferTrigger(card));
    expect(within(originalRegion(card)).getByRole("button", { name: "保存的评阅意见与条件", exact: true })).toHaveAttribute("aria-expanded", "false");
    expect(within(card).getByRole("button", { name: "情景 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(runtime.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    assertNoWrites();
  });
});

describe("practice-view learning-transfer integration", () => {
  it.each(["succeeded", "failed", "cancelled", "running"])("shows the folded card for a saved %s history without selecting another set or changing drafts", async (status) => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.status = status;
    runtime.api = apiFor(fixture);
    runtime.readerPreferences = { scope: fixture.owner };
    const practice = mockPractice(fixture);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(transferTrigger()).toHaveAttribute("aria-expanded", "false");
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    await openTransfer();
    expect(variantRegion()).toHaveTextContent(fixture.attempt.answers[0].answer);
    expect(practice.answers["variant-question-1"]).toBe("UNFINISHED_DRAFT_MUST_STAY_SEPARATE");
    expect(transferCard()).not.toHaveTextContent("UNFINISHED_DRAFT_MUST_STAY_SEPARATE");
    expect(practice.selectSet).not.toHaveBeenCalled();
    expect(practice.showAttempt).not.toHaveBeenCalled();
    expect(practice.continueDraft).not.toHaveBeenCalled();
    expect(practice.updateAnswer).not.toHaveBeenCalled();
    expect(practice.generateVariant).not.toHaveBeenCalled();
    expect(practice.submit).not.toHaveBeenCalled();
    assertNoWrites();
  });

  it.each(["ordinary", "draft", "no attempt"])("does not render a comparison for %s practice", (kind) => {
    const fixture = createPracticeTransferFixture();
    runtime.api = apiFor(fixture);
    runtime.readerPreferences = { scope: fixture.owner };
    if (kind === "ordinary") delete fixture.practiceSet.variant_origin;
    const practice = mockPractice(fixture, kind === "ordinary" ? {} : { attempt: null, viewMode: kind === "draft" ? "draft" : "history" });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(screen.queryByRole("region", { name: "学习迁移对照", exact: true })).not.toBeInTheDocument();
    expect(practice.updateAnswer).not.toHaveBeenCalled();
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    assertNoWrites();
  });

  it.each([undefined, null, "legacy-invalid"])("degrades malformed variant points=%s in the real view instead of crashing its old banner", (points) => {
    const fixture = createPracticeTransferFixture();
    fixture.practiceSet.variant_origin.points = points;
    runtime.api = apiFor(fixture);
    runtime.readerPreferences = { scope: fixture.owner };
    mockPractice(fixture);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    fireEvent.click(transferTrigger());
    expect(transferCard()).toHaveAttribute("data-transfer-state", "unavailable");
    expect(transferCard()).toHaveTextContent("生成记录缺少唯一、可对应的练习目标");
    expect(runtime.api.loadPracticeSet).not.toHaveBeenCalled();
    assertNoWrites();
  });
});
