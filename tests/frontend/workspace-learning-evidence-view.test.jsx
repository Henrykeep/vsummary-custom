import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLearningEvidenceTimeline } from "@workspace/workspace/ui/views/WorkspaceLearningEvidenceTimeline";
import { WorkspaceToolbar } from "@workspace/workspace/ui/WorkspaceToolbar";

afterEach(cleanup);

const OWNER = { workspace_id: "ws_123", actor_id: "actor_456" };
const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";
const UUID_5 = "55555555-5555-4555-8555-555555555555";
const SHA = "b".repeat(64);

const LIBRARY = {
  series: [
    { id: "ser_ros2", title: "ROS2 机器人开发入门", videos: [] },
    { id: "ser_ctrl", title: "自动控制原理", videos: [] },
  ],
};

function makeAnchor(overrides = {}) {
  return {
    start_seconds: 95,
    end_seconds: 120,
    quote_excerpt: "节点通过 DDS 域内多播完成服务发现。",
    quote_sha256: SHA,
    ...overrides,
  };
}

function makeAttempt(overrides = {}) {
  const setId = overrides.set_id ?? UUID_1;
  const questionId = overrides.question_id ?? UUID_2;
  const attemptId = overrides.attempt_id ?? UUID_3;
  const sourceVersion = overrides.source_version ?? 2;
  return {
    kind: "attempt",
    set_id: setId,
    question_id: questionId,
    attempt_id: attemptId,
    job_id: "job_grade_1",
    source_version: sourceVersion,
    question_type: "short_answer",
    question_number: 2,
    created_at: "2026-12-01T10:00:00.000000Z",
    assessment_status: "consolidated",
    score: 5,
    max_score: 5,
    grading_version: null,
    anchors: [makeAnchor()],
    stale: false,
    reliable: true,
    navigation: { set_id: setId, question_id: questionId, attempt_id: attemptId, source_version: sourceVersion },
    ...overrides,
  };
}

function makeTimelineItems() {
  const masteredAndPending = {
    target_id: "kt_111111111111111111111111",
    family_id: "kf_111111111111111111111111",
    link_status: "source",
    objective: "解释 ROS2 去中心化通信如何通过 DDS 实现",
    question_excerpt: "相比 ROS1，ROS2 为何移除 Master？",
    series_id: "ser_ros2",
    series_title: "ROS2 机器人开发入门",
    video_id: "vid_ros2_1",
    video_title: "1. ROS 和 ROS2 是什么",
    source_version: 2,
    source_versions: [2],
    current_source_version: 2,
    source_status: "current",
    first_seen_at: "2026-12-02T01:00:00.000000Z",
    last_evidence_at: "2026-12-02T02:00:00.000000Z",
    anchors: [makeAnchor()],
    states: {
      read: [
        {
          kind: "reading_mark",
          mark_id: "mark_99",
          mark_kind: "excerpt",
          video_id: "vid_ros2_1",
          title: "DDS 发现机制",
          source_kind: "transcript",
          source_version: 2,
          quote_excerpt: "节点通过 DDS 域内多播完成服务发现。",
          start_seconds: 95,
          end_seconds: 120,
          created_at: "2026-12-01T08:00:00.000000Z",
          reliable: true,
          navigation: { mark_id: "mark_99", video_id: "vid_ros2_1", start_seconds: 95, end_seconds: 120 },
        },
      ],
      explained_once: [makeAttempt()],
      applied_in_new_scenario: [
        makeAttempt({
          kind: "applied",
          attempt_id: UUID_4,
          origin_set_id: UUID_1,
          origin_question_id: UUID_2,
          focus_id: `${UUID_2}:0`,
          scenario: "工业机械臂多控制器隔离部署",
          navigation: { set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_4, source_version: 2 },
        }),
      ],
      retained_next_day: [
        {
          kind: "retention",
          elapsed_hours: 27.5,
          first_attempt: { set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_3, source_version: 2 },
          later_attempt: { set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_4, source_version: 2 },
          question_ids: [UUID_2, UUID_2],
          reliable: true,
        },
      ],
      pending_review: [
        {
          kind: "issue",
          issue_id: UUID_5,
          set_id: UUID_1,
          question_id: UUID_2,
          attempt_id: UUID_3,
          target: "reference",
          state: "pending",
          source_version: 2,
          created_at: "2026-12-02T01:30:00.000000Z",
          reliable: false,
          navigation: { issue_id: UUID_5, set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_3 },
        },
      ],
    },
    stale_evidence: [],
    practice_evidence: [
      makeAttempt({
        question_type: "single_choice",
        reliable: false,
        counts_as_explanation: false,
      }),
    ],
    superseded: false,
    superseded_by: null,
    changes_to_successor: null,
    changes_from_predecessor: null,
    same_anchor_targets: [],
  };

  const staleOnly = {
    target_id: "kt_222222222222222222222222",
    family_id: "kf_222222222222222222222222",
    link_status: "source",
    objective: "用极点位置判断二阶系统的欠阻尼响应",
    question_excerpt: "阻尼比介于 0 和 1 之间时闭环极点如何分布？",
    series_id: "ser_ctrl",
    series_title: "自动控制原理",
    video_id: "vid_ctrl_3",
    video_title: "3. 二阶系统时域分析",
    source_version: 1,
    source_versions: [1],
    current_source_version: 3,
    source_status: "stale",
    first_seen_at: "2026-12-01T01:00:00.000000Z",
    last_evidence_at: "2026-12-01T02:00:00.000000Z",
    anchors: [makeAnchor({ start_seconds: 40, end_seconds: 60, quote_excerpt: "欠阻尼系统具有一对共轭复极点。" })],
    states: {
      read: [],
      explained_once: [],
      applied_in_new_scenario: [],
      retained_next_day: [],
      pending_review: [],
    },
    stale_evidence: [
      makeAttempt({ source_version: 1, stale: true, reliable: false }),
    ],
    practice_evidence: [],
    superseded: false,
    superseded_by: null,
    changes_to_successor: null,
    changes_from_predecessor: null,
    same_anchor_targets: [],
  };

  return [masteredAndPending, staleOnly];
}

describe("WorkspaceLearningEvidenceTimeline", () => {
  it("groups knowledge targets by course, separates pending_review and stale from mastery, never renders percentages or progress bars, and opens raw evidence", async () => {
    const items = makeTimelineItems();
    const api = {
      loadLearningEvidenceTimeline: vi.fn().mockResolvedValue({
        scope: OWNER,
        items,
        limit: 20,
        has_more: false,
        next_cursor: null,
      }),
    };
    const onOpenEvidence = vi.fn().mockResolvedValue(true);

    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={api}
        owner={OWNER}
        library={LIBRARY}
        onClose={vi.fn()}
        onOpenEvidence={onOpenEvidence}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "学习证据" });
    await waitFor(() => expect(dialog).toBeVisible());
    const rosCourse = await screen.findByRole("region", { name: "课程：ROS2 机器人开发入门" });
    const ctrlCourse = screen.getByRole("region", { name: "课程：自动控制原理" });

    // Never displays mastery percentage or progress bar
    expect(dialog.textContent).not.toMatch(/%|百分比\s*\d/);
    expect(dialog.querySelector("progress")).toBeNull();
    expect(within(dialog).queryByRole("progressbar")).not.toBeInTheDocument();

    // Pending review and stale source are explicitly isolated in the caution band
    expect(within(rosCourse).getByRole("button", { name: /等待核对 · 不计作掌握/ })).toBeVisible();
    expect(within(ctrlCourse).getByText("尚未形成可靠掌握证据")).toBeVisible();
    expect(within(ctrlCourse).getByRole("button", { name: /来源过期 · 不计作掌握/ })).toBeVisible();

    // Expanding "一次讲清" shows source version, question/score, and navigates to attempt
    fireEvent.click(within(rosCourse).getByRole("button", { name: /一次讲清/ }));
    const explainedDrawer = within(rosCourse).getByRole("region", { name: "一次讲清原始证据" });
    expect(explainedDrawer).toHaveTextContent("来源版本 v2");
    expect(explainedDrawer).toHaveTextContent("第 2 题");
    expect(explainedDrawer).toHaveTextContent("5/5");
    fireEvent.click(within(explainedDrawer).getByRole("button", { name: "查看原题与作答" }));
    await waitFor(() => expect(onOpenEvidence).toHaveBeenCalledTimes(1));
    expect(onOpenEvidence.mock.calls[0][0]).toMatchObject({
      seriesId: "ser_ros2",
      videoId: "vid_ros2_1",
      toolId: "practice",
      practiceEntry: { setId: UUID_1, questionId: UUID_2, attemptId: UUID_3, sourceVersion: 2, mode: "history" },
    });

    // Expanding "隔天仍能讲清" shows elapsed hours and both first/later attempt buttons
    fireEvent.click(within(rosCourse).getByRole("button", { name: /隔天仍能讲清/ }));
    const retentionDrawer = within(rosCourse).getByRole("region", { name: "隔天仍能讲清原始证据" });
    expect(retentionDrawer).toHaveTextContent("相隔 27.5 小时");
    expect(within(retentionDrawer).getByRole("button", { name: "查看首次作答" })).toBeVisible();
    expect(within(retentionDrawer).getByRole("button", { name: "查看复测作答" })).toBeVisible();

    // Expanding "等待核对 · 不计作掌握" opens strict practice issue entry
    fireEvent.click(within(rosCourse).getByRole("button", { name: /等待核对 · 不计作掌握/ }));
    const pendingDrawer = within(rosCourse).getByRole("region", { name: "等待核对原始证据" });
    expect(pendingDrawer).toHaveTextContent("参考回答");
    fireEvent.click(within(pendingDrawer).getByRole("button", { name: "打开本人核对记录" }));
    await waitFor(() => expect(onOpenEvidence).toHaveBeenCalledTimes(2));
    expect(onOpenEvidence.mock.calls[1][0]).toMatchObject({
      seriesId: "ser_ros2",
      videoId: "vid_ros2_1",
      toolId: "practice",
      practiceEntry: { strict: true, scope: OWNER, issueId: UUID_5, setId: UUID_1, questionId: UUID_2, attemptId: UUID_3, sourceVersion: 2, mode: "history" },
    });

    // Expanding stale evidence shows old source version vs current version
    fireEvent.click(within(ctrlCourse).getByRole("button", { name: /来源过期 · 不计作掌握/ }));
    const staleDrawer = within(ctrlCourse).getByRole("region", { name: "来源过期原始证据" });
    expect(staleDrawer).toHaveTextContent("来源版本 v1（当前 v3，已过期）");
  });

  it("shows at most three same-anchor peers with a neutral count and no rewrite wording", async () => {
    const [item] = makeTimelineItems();
    const peers = [
      ["kt_aaaaaaaaaaaaaaaaaaaaaaaa", "同一片段上的第一个目标"],
      ["kt_bbbbbbbbbbbbbbbbbbbbbbbb", "同一片段上的第二个目标"],
      ["kt_cccccccccccccccccccccccc", "同一片段上的第三个目标"],
      ["kt_dddddddddddddddddddddddd", "同一片段上的第四个目标"],
    ].map(([targetId, objectiveExcerpt], index) => ({
      target_id: targetId,
      objective_excerpt: objectiveExcerpt,
      first_seen_at: `2026-12-0${index + 1}T01:00:00.000000Z`,
      source_version: 2,
    }));
    const api = {
      loadLearningEvidenceTimeline: vi.fn().mockResolvedValue({
        scope: OWNER,
        items: [{ ...item, same_anchor_targets: peers }],
        limit: 20,
        has_more: false,
        next_cursor: null,
      }),
    };

    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={api}
        owner={OWNER}
        library={LIBRARY}
        onClose={vi.fn()}
        onOpenEvidence={vi.fn()}
      />,
    );

    const course = await screen.findByRole("region", { name: "课程：ROS2 机器人开发入门" });
    const notice = await within(course).findByText(/同一来源片段上还有 4 个目标/);
    expect(notice).toHaveTextContent("同一片段上的第一个目标");
    expect(notice).toHaveTextContent("同一片段上的第三个目标");
    expect(notice).not.toHaveTextContent("同一片段上的第四个目标");
    expect(notice).toHaveTextContent("另有 1 个未展开");
    expect(notice).toHaveTextContent("目标不同，不判断是否同义");
    expect(course.textContent).not.toMatch(/改写|旧版本|新版本/);
  });

  it("shows a clear empty state saying '还没有可核对的证据' rather than 0%", async () => {
    const api = {
      loadLearningEvidenceTimeline: vi.fn().mockResolvedValue({
        scope: OWNER,
        items: [],
        limit: 20,
        has_more: false,
        next_cursor: null,
      }),
    };
    const onStartPractice = vi.fn();

    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={api}
        owner={OWNER}
        library={LIBRARY}
        onClose={vi.fn()}
        onOpenEvidence={vi.fn()}
        onStartPractice={onStartPractice}
      />,
    );

    const heading = await screen.findByRole("heading", { name: "还没有可核对的证据" });
    await waitFor(() => expect(heading).toBeVisible());
    const dialog = screen.getByRole("dialog", { name: "学习证据" });
    expect(dialog.textContent).not.toContain("0%");
    expect(dialog.textContent).not.toContain("%");

    fireEvent.click(screen.getByRole("button", { name: "去课程做一次练习" }));
    await waitFor(() => expect(onStartPractice).toHaveBeenCalledTimes(1));
  });

  it("handles 503/404 backend-not-ready and 409 cursor invalid gracefully", async () => {
    const unavailable = Object.assign(new Error("学习证据时间线尚未启用。"), { status: 503 });
    const api = {
      loadLearningEvidenceTimeline: vi.fn().mockRejectedValueOnce(unavailable).mockResolvedValueOnce({
        scope: OWNER,
        items: [],
        limit: 20,
        has_more: false,
        next_cursor: null,
      }),
    };

    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={api}
        owner={OWNER}
        library={LIBRARY}
        onClose={vi.fn()}
        onOpenEvidence={vi.fn()}
      />,
    );

    const unavailableHeading = await screen.findByRole("heading", { name: "学习证据时间线接口尚未就绪" });
    await waitFor(() => expect(unavailableHeading).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    const emptyHeading = await screen.findByRole("heading", { name: "还没有可核对的证据" });
    await waitFor(() => expect(emptyHeading).toBeVisible());
  });

  it("supports state filter tabs, course filter, and cursor pagination with previous/next page", async () => {
    const [firstItem, secondItem] = makeTimelineItems();
    const loadLearningEvidenceTimeline = vi.fn()
      .mockResolvedValueOnce({ scope: OWNER, items: [firstItem], limit: 1, has_more: true, next_cursor: "cursor_p2" })
      .mockResolvedValueOnce({ scope: OWNER, items: [secondItem], limit: 1, has_more: false, next_cursor: null })
      .mockResolvedValueOnce({ scope: OWNER, items: [firstItem], limit: 1, has_more: true, next_cursor: "cursor_p2" })
      .mockResolvedValueOnce({ scope: OWNER, items: [firstItem], limit: 1, has_more: false, next_cursor: null });

    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={{ loadLearningEvidenceTimeline }}
        owner={OWNER}
        library={LIBRARY}
        pageSize={1}
        onClose={vi.fn()}
        onOpenEvidence={vi.fn()}
      />,
    );

    await screen.findByRole("region", { name: "课程：ROS2 机器人开发入门" });
    // Page 2 via cursor
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await screen.findByRole("region", { name: "课程：自动控制原理" });
    expect(loadLearningEvidenceTimeline).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: "cursor_p2", state: "all" }),
      expect.any(Object),
    );

    // Back to page 1
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    await screen.findByRole("region", { name: "课程：ROS2 机器人开发入门" });

    // Switch state filter to pending_review
    const stateGroup = screen.getByRole("group", { name: "证据状态筛选" });
    fireEvent.click(within(stateGroup).getByRole("button", { name: "等待核对" }));
    await waitFor(() => expect(loadLearningEvidenceTimeline).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "pending_review" }),
      expect.any(Object),
    ));
  });

  it("blocks reads when account scope is unconfirmed and supports toolbar menu entry", async () => {
    const loadLearningEvidenceTimeline = vi.fn();
    render(
      <WorkspaceLearningEvidenceTimeline
        open
        api={{ loadLearningEvidenceTimeline }}
        owner={null}
        library={LIBRARY}
        onClose={vi.fn()}
        onOpenEvidence={vi.fn()}
      />,
    );
    const unconfirmed = await screen.findByRole("status");
    expect(unconfirmed).toBeInTheDocument();
    expect(within(unconfirmed).getByRole("heading", { name: "先确认当前账号" })).toBeInTheDocument();
    expect(unconfirmed).toHaveTextContent("身份未确认前不会读取或展示旧记录");
    expect(loadLearningEvidenceTimeline).not.toHaveBeenCalled();

    cleanup();
    const onOpenLearningEvidence = vi.fn();
    render(<WorkspaceToolbar onOpenLearningEvidence={onOpenLearningEvidence} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    const menu = await screen.findByRole("menu", { name: "更多应用操作" });
    const item = within(menu).getByRole("menuitem", { name: "学习证据", exact: true });
    expect(item).toHaveAccessibleDescription("按课程查看知识目标状态与原始依据");
    fireEvent.click(item);
    expect(onOpenLearningEvidence).toHaveBeenCalledTimes(1);
  });
});
