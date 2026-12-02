import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectSavedSourceSnapshot } from "@workspace/workspace/model/savedSourceProjection";
import { SavedSourceSnapshotProjection } from "@workspace/workspace/ui/views/SavedSourceSnapshotProjection";
import { PracticeIssuePanel } from "@workspace/workspace/ui/views/PracticeIssuePanel";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));

const OWNER = { workspace_id: "ws-projection", actor_id: "student-1" };
const SET_ID = "10000000-0000-4000-8000-000000000001";
const QUESTION_ID = "20000000-0000-4000-8000-000000000002";
const ATTEMPT_ID = "30000000-0000-4000-8000-000000000003";
const ISSUE_ID = "40000000-0000-4000-8000-000000000004";
const EVENT_ID = "50000000-0000-4000-8000-000000000005";
const CREATED_AT = "2026-12-02T08:00:00.000000Z";

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeRichSnapshot(overrides = {}) {
  return {
    title: "第一课 · 发现与匹配",
    series_title: "通信原理",
    series_id: "series-01",
    video_id: "video-01",
    source_version: 3,
    transcript_version: 3,
    range_includes_boundary_segments: true,
    custom_audit_marker: "AUDIT_TAG_PRESERVED_VERBATIM",
    segments: [
      {
        id: "seg-01",
        start_seconds: 12.5,
        end_seconds: 28.4,
        text: "发现成功只表示双方看到了彼此的元数据，并不代表任意 QoS 配置都能通信。",
      },
      {
        id: "seg-02",
        start_seconds: 45,
        end_seconds: 65.2,
        text: "端点的主题、消息类型与服务质量必须满足兼容条件，数据传输才会建立。",
      },
    ],
    ...overrides,
  };
}

function makeIssueFixture({ referenceVisible = true, sourceSnapshot = makeRichSnapshot() } = {}) {
  const question = {
    id: QUESTION_ID,
    type: "short_answer",
    max_score: 5,
    prompt: "为什么发现成功不等于任意 QoS 配置都能通信？",
    learning_objective: "理解发现与端点匹配条件",
    ...(referenceVisible ? { reference_answer: "HIDDEN_REF_ANSWER_ONLY_WHEN_GRADED" } : {}),
  };
  const attempt = referenceVisible
    ? {
        id: ATTEMPT_ID,
        attempt_id: ATTEMPT_ID,
        set_id: SET_ID,
        scope: OWNER,
        status: "succeeded",
        source_version: 3,
        grading_version: "practice-v4",
        answers: [
          {
            question_id: QUESTION_ID,
            answer: "因为还需要匹配主题和 QoS。",
            score: 4,
            max_score: 5,
            feedback: "缺少消息类型说明。",
            reference_answer: "HIDDEN_REF_ANSWER_ONLY_WHEN_GRADED",
          },
        ],
      }
    : null;
  const practiceSet = {
    id: SET_ID,
    scope: OWNER,
    title: "第一课 · 理解检验",
    source_version: 3,
    stale: true,
    status: "succeeded",
    questions: [question],
    attempts: attempt ? [{ id: ATTEMPT_ID, status: "succeeded" }] : [],
  };
  const issue = {
    id: ISSUE_ID,
    set_id: SET_ID,
    question_id: QUESTION_ID,
    attempt_id: referenceVisible ? ATTEMPT_ID : null,
    series_id: "series-01",
    video_id: "video-01",
    source_version: 3,
    target: "question",
    state: "pending",
    version: 1,
    reason: "我想核对保存时原文里的成立条件。",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    resolution_authority: "self",
    reference_visible: referenceVisible,
    snapshot: {
      schema_version: 1,
      captured_at: CREATED_AT,
      reference_visible: referenceVisible,
      practice: { id: SET_ID, title: practiceSet.title, source_version: 3 },
      question,
      source_snapshot: referenceVisible ? sourceSnapshot : null,
      attempt: referenceVisible
        ? {
            id: ATTEMPT_ID,
            status: "succeeded",
            answer: "因为还需要匹配主题和 QoS。",
            result: structuredClone(attempt.answers[0]),
            grading_version: "practice-v4",
          }
        : null,
    },
    events: [
      {
        id: EVENT_ID,
        version: 1,
        action: "report",
        state: "pending",
        reason: "我想核对保存时原文里的成立条件。",
        actor_id: OWNER.actor_id,
        created_at: CREATED_AT,
      },
    ],
  };
  return { practiceSet, question, attempt, issue };
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("P2 saved-source reading projection — strict constraints", () => {
  it("constraint 1: never mutates original snapshot bytes and preserves exact JSON in layer 2", () => {
    const longTail = `${"保存时原段落内容。".repeat(600)}EXACT_END_MARKER`;
    const snapshot = deepFreeze(makeRichSnapshot({
      segments: [
        { id: "seg-1", start_seconds: 12, end_seconds: 28, text: "第一段保存原文。" },
        { id: "seg-2", start_seconds: 45, end_seconds: 65, text: longTail },
      ],
    }));
    const beforeBytes = JSON.stringify(snapshot, null, 2);

    const projected = projectSavedSourceSnapshot(snapshot, { referenceVisible: true });
    expect(projected).not.toBeNull();
    expect(projected.segments[1].text).toBe(longTail);
    expect(JSON.stringify(snapshot, null, 2)).toBe(beforeBytes);

    render(<SavedSourceSnapshotProjection sourceSnapshot={snapshot} referenceVisible practiceTitle="备用练习名" />);

    // Collapsed initially
    expect(screen.queryByTestId("saved-source-projection")).toBeNull();
    expect(screen.queryByTestId("saved-source-raw-json")).toBeNull();

    // Expand Layer 1: human-readable projection shown, machine JSON still hidden
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));
    expect(screen.getByTestId("saved-source-projection")).toBeVisible();
    expect(screen.getByTestId("saved-source-course-title")).toHaveTextContent("通信原理 · 第一课 · 发现与匹配");
    expect(screen.getByTestId("saved-source-version")).toHaveTextContent("来源版本 3");
    expect(screen.getByTestId("saved-source-time-range")).toHaveTextContent("00:12 - 01:05");
    expect(screen.getByText(/EXACT_END_MARKER/)).toBeVisible();
    expect(screen.queryByTestId("saved-source-raw-json")).toBeNull();
    expect(screen.queryByText(/AUDIT_TAG_PRESERVED_VERBATIM/)).toBeNull();

    // Expand Layer 2: exact byte-identical raw JSON
    fireEvent.click(screen.getByRole("button", { name: "查看原始记录" }));
    const rawPre = screen.getByTestId("saved-source-raw-json");
    expect(rawPre).toBeVisible();
    expect(rawPre.textContent).toBe(beforeBytes);
    expect(JSON.stringify(snapshot, null, 2)).toBe(beforeBytes);

    // Collapsing outer disclosure resets Layer 2 back to closed on next open
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));
    expect(screen.queryByTestId("saved-source-projection")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));
    expect(screen.getByTestId("saved-source-projection")).toBeVisible();
    expect(screen.queryByTestId("saved-source-raw-json")).toBeNull();
  });

  it("constraint 2: never jumps to latest content, renders zero links/seek triggers, and makes zero network reads", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("projection must never fetch latest content");
    });
    const pushStateSpy = vi.spyOn(window.history, "pushState");
    const snapshot = deepFreeze(makeRichSnapshot({ source_version: 3 }));

    render(<SavedSourceSnapshotProjection sourceSnapshot={snapshot} referenceVisible />);
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));

    const container = screen.getByTestId("saved-source-projection");
    expect(container.querySelectorAll("a")).toHaveLength(0);
    // Only interactive control inside the projection is the second-layer raw-JSON disclosure button
    const buttons = within(container).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName("查看原始记录");

    // Clicking timestamps or paragraph text does not navigate or fetch
    fireEvent.click(screen.getByTestId("saved-source-time-range"));
    fireEvent.click(screen.getAllByTestId("saved-source-segment")[0]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pushStateSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("saved-source-version")).toHaveTextContent("来源版本 3");
  });

  it("constraint 3: never breaks unanswered masking at model, component, or PracticeIssuePanel integration level", async () => {
    const secretSnapshot = deepFreeze(makeRichSnapshot({
      segments: [{ id: "seg-secret", start_seconds: 5, end_seconds: 10, text: "SECRET_UNANSWERED_SOURCE_TEXT" }],
    }));

    // Model refuses masked snapshot
    expect(projectSavedSourceSnapshot(secretSnapshot, { referenceVisible: false })).toBeNull();
    expect(projectSavedSourceSnapshot(secretSnapshot)).toBeNull();

    // Component renders nothing when referenceVisible is false
    const { container } = render(
      <SavedSourceSnapshotProjection sourceSnapshot={secretSnapshot} referenceVisible={false} />
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/SECRET_UNANSWERED_SOURCE_TEXT/)).toBeNull();

    // Full PracticeIssuePanel with unanswered issue (reference_visible: false) never leaks source or reference answer
    const { practiceSet, question, attempt, issue } = makeIssueFixture({ referenceVisible: false });
    const summaryItem = { ...issue };
    delete summaryItem.snapshot;
    delete summaryItem.events;
    const api = {
      resourceUrl: (path) => `http://projection.test${path}`,
      loadPracticeIssues: vi.fn().mockResolvedValue({ scope: OWNER, items: [summaryItem], total: 1, offset: 0, limit: 20, has_more: false }),
      loadPracticeIssue: vi.fn().mockResolvedValue({ scope: OWNER, issue }),
      createPracticeIssue: vi.fn(),
      appendPracticeIssueEvent: vi.fn(),
      lookupPracticeIssueRequest: vi.fn(),
    };
    const storage = createMemoryStorage();

    runtime.api = api;
    runtime.host = { storage };
    runtime.readerPreferences = { scope: OWNER };

    render(
      <PracticeIssuePanel
        seriesId="series-01"
        videoId="video-01"
        practiceSet={practiceSet}
        question={question}
        attempt={attempt}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 1 题" }));
    fireEvent.click(await screen.findByRole("button", { name: /查看核对记录 1/ }));
    fireEvent.click(await screen.findByRole("button", { name: "查看当时原题、作答与原始成绩" }));

    expect(screen.getByText("记录时本题尚未提交作答，只保留公开题面。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "完整来源快照" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看原始记录" })).toBeNull();
    expect(screen.queryByText(/HIDDEN_REF_ANSWER_ONLY_WHEN_GRADED/)).toBeNull();
    expect(screen.queryByText(/当时的参考回答/)).toBeNull();
  });

  it("degrades honestly when title, timestamps, or readable segments are missing while preserving raw JSON", () => {
    const minimalSnapshot = deepFreeze({
      series_id: "series-01",
      video_id: "video-01",
      source_version: 2,
      segments: [
        { id: "seg-ms", start_ms: 90_000, end_ms: 105_000, text: "毫秒时间段原文。" },
        { id: "seg-notime", text: "无时间戳原文段落。" },
        "non-object-entry",
      ],
    });
    const projected = projectSavedSourceSnapshot(minimalSnapshot, {
      referenceVisible: true,
      fallbackCourseTitle: "第二课 · 回退标题",
    });
    expect(projected.courseTitle).toBe("第二课 · 回退标题");
    expect(projected.courseTitleSource).toBe("practice_fallback");
    expect(projected.timeRange?.label).toBe("01:30 - 01:45");
    expect(projected.segments[0].timeLabel).toBe("01:30 - 01:45");
    expect(projected.segments[1].timeLabel).toBeNull();
    expect(projected.skippedSegmentCount).toBe(1);

    const noTimeNoText = deepFreeze({
      series_id: "series-01",
      video_id: "video-01",
      source_version: 5,
      segments: [],
    });
    render(<SavedSourceSnapshotProjection sourceSnapshot={noTimeNoText} referenceVisible />);
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));
    expect(screen.getByTestId("saved-source-course-title")).toHaveTextContent("未记录课名");
    expect(screen.getByTestId("saved-source-time-range")).toHaveTextContent("未记录时间定位");
    expect(screen.getByTestId("saved-source-degraded")).toBeVisible();
    expect(screen.queryByText(/NaN|00:00/)).toBeNull();

    // Layer 2 raw JSON remains intact even in degraded mode
    fireEvent.click(screen.getByRole("button", { name: "查看原始记录" }));
    expect(screen.getByTestId("saved-source-raw-json").textContent).toBe(JSON.stringify(noTimeNoText, null, 2));
  });

  it("integrates into PracticeIssuePanel for graded issues (collapsed -> layer 1 -> layer 2 JSON)", async () => {
    const { practiceSet, question, attempt, issue } = makeIssueFixture({ referenceVisible: true });
    const summaryItem = { ...issue };
    delete summaryItem.snapshot;
    delete summaryItem.events;
    const api = {
      resourceUrl: (path) => `http://projection.test${path}`,
      loadPracticeIssues: vi.fn().mockResolvedValue({ scope: OWNER, items: [summaryItem], total: 1, offset: 0, limit: 20, has_more: false }),
      loadPracticeIssue: vi.fn().mockResolvedValue({ scope: OWNER, issue }),
      createPracticeIssue: vi.fn(),
      appendPracticeIssueEvent: vi.fn(),
      lookupPracticeIssueRequest: vi.fn(),
    };
    const storage = createMemoryStorage();

    runtime.api = api;
    runtime.host = { storage };
    runtime.readerPreferences = { scope: OWNER };

    render(
      <PracticeIssuePanel
        seriesId="series-01"
        videoId="video-01"
        practiceSet={practiceSet}
        question={question}
        attempt={attempt}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 1 题" }));
    fireEvent.click(await screen.findByRole("button", { name: /查看核对记录 1/ }));
    fireEvent.click(await screen.findByRole("button", { name: "查看当时原题、作答与原始成绩" }));

    // Collapsed state
    const sourceToggle = screen.getByRole("button", { name: "完整来源快照" });
    expect(sourceToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("saved-source-projection")).toBeNull();

    // Expand Layer 1
    fireEvent.click(sourceToggle);
    expect(screen.getByTestId("saved-source-course-title")).toHaveTextContent("通信原理 · 第一课 · 发现与匹配");
    expect(screen.getByText(/发现成功只表示双方看到了彼此的元数据/)).toBeVisible();
    expect(screen.queryByTestId("saved-source-raw-json")).toBeNull();

    // Expand Layer 2
    fireEvent.click(screen.getByRole("button", { name: "查看原始记录" }));
    expect(screen.getByTestId("saved-source-raw-json").textContent).toBe(
      JSON.stringify(issue.snapshot.source_snapshot, null, 2)
    );
  });
});
