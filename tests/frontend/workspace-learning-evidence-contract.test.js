import { describe, expect, it, vi } from "vitest";
import {
  LEARNING_EVIDENCE_STATE_LABELS,
  compareLearningEvidencePositions,
  groupLearningEvidenceByCourse,
  learningEvidenceAnchorNavigation,
  learningEvidenceAttemptNavigation,
  learningEvidenceIssueNavigation,
  learningEvidenceReadNavigation,
  normalizeLearningEvidenceItem,
  normalizeLearningEvidencePage,
  normalizeLearningEvidenceQuery,
} from "@workspace/workspace/model/learningEvidenceTimeline";
import { createLearningEvidenceApi } from "@workspace/workspace/model/learningEvidenceApi";
import { readWorkspaceLocation, writeWorkspaceLocation } from "@workspace/workspace/model/workspaceLocation";

const SCOPE = { workspace_id: "ws_123", actor_id: "actor_456" };
const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";
const UUID_5 = "55555555-5555-4555-8555-555555555555";
const SHA = "a".repeat(64);

function makeAnchor(overrides = {}) {
  return {
    start_seconds: 12.5,
    end_seconds: 28.0,
    quote_excerpt: "ROS2 使用 DDS 作为底层通信中间件。",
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
    job_id: "job_1",
    source_version: sourceVersion,
    question_type: "short_answer",
    question_number: 1,
    created_at: "2026-12-01T10:00:00.000000+00:00",
    assessment_status: "consolidated",
    score: 5,
    max_score: 5,
    grading_version: null,
    anchors: [makeAnchor()],
    stale: false,
    reliable: true,
    navigation: {
      set_id: setId,
      question_id: questionId,
      attempt_id: attemptId,
      source_version: sourceVersion,
    },
    ...overrides,
  };
}

function makeItem(overrides = {}) {
  return {
    target_id: "kt_0123456789abcdef01234567",
    family_id: "kf_0123456789abcdef01234567",
    link_status: "source",
    objective: "说明 ROS2 节点通过 DDS 发现彼此的机制",
    question_excerpt: "为什么 ROS2 不再需要 roscore 中心节点？",
    series_id: "ser_ros2",
    series_title: "ROS2 机器人开发入门",
    video_id: "vid_ros2_1",
    video_title: "1. ROS 和 ROS2 是什么",
    source_version: 2,
    source_versions: [2],
    current_source_version: 2,
    source_status: "current",
    first_seen_at: "2026-12-01T09:00:00.000000+00:00",
    last_evidence_at: "2026-12-02T12:00:00.000000+00:00",
    anchors: [makeAnchor()],
    states: {
      read: [
        {
          kind: "reading_mark",
          mark_id: "mark_1",
          mark_kind: "excerpt",
          video_id: "vid_ros2_1",
          title: "去中心化发现",
          source_kind: "transcript",
          source_version: 2,
          quote_excerpt: "ROS2 使用 DDS 作为底层通信中间件。",
          start_seconds: 12,
          end_seconds: 28,
          created_at: "2026-12-01T08:30:00.000000+00:00",
          reliable: true,
          navigation: { mark_id: "mark_1", video_id: "vid_ros2_1", start_seconds: 12, end_seconds: 28 },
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
          scenario: "多机分布式无人机编队断网重连场景",
          navigation: { set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_4, source_version: 2 },
        }),
      ],
      retained_next_day: [
        {
          kind: "retention",
          elapsed_hours: 26.5,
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
          target: "grading",
          state: "pending",
          source_version: 2,
          created_at: "2026-12-01T11:00:00.000000+00:00",
          reliable: false,
          navigation: { issue_id: UUID_5, set_id: UUID_1, question_id: UUID_2, attempt_id: UUID_3 },
        },
      ],
    },
    stale_evidence: [],
    practice_evidence: [],
    superseded: false,
    superseded_by: null,
    changes_to_successor: null,
    changes_from_predecessor: null,
    same_anchor_targets: [],
    ...overrides,
  };
}

describe("learningEvidenceTimeline contract & normalizer", () => {
  it("normalizes valid query parameters and rejects unknown or out-of-range fields", () => {
    const query = normalizeLearningEvidenceQuery({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      state: "pending_review",
      series_id: "ser_ros2",
      created_from: "2026-12-01T00:00:00Z",
      created_to: "2026-12-02T00:00:00Z",
      limit: 25,
    });
    expect(query).toEqual({
      expected_workspace_id: "ws_123",
      expected_actor_id: "actor_456",
      state: "pending_review",
      series_id: "ser_ros2",
      created_from: "2026-12-01T00:00:00.000000Z",
      created_to: "2026-12-02T00:00:00.000000Z",
      limit: 25,
    });

    expect(() => normalizeLearningEvidenceQuery({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      state: "mastered_percent",
    })).toThrow();

    expect(() => normalizeLearningEvidenceQuery({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      extra_param: "1",
    })).toThrow();

    expect(() => normalizeLearningEvidenceQuery({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      limit: 51,
    })).toThrow();

    expect(() => normalizeLearningEvidenceQuery({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      created_from: "2026-12-02T00:00:00Z",
      created_to: "2026-12-01T00:00:00Z",
    })).toThrow();
  });

  it("normalizes full item and rejects invented mastery percentage fields or stale leakage", () => {
    const item = normalizeLearningEvidenceItem(makeItem());
    expect(item.target_id).toBe("kt_0123456789abcdef01234567");
    expect(item.same_anchor_targets).toEqual([]);
    expect(item.states.read).toHaveLength(1);
    expect(item.states.explained_once).toHaveLength(1);
    expect(item.states.applied_in_new_scenario).toHaveLength(1);
    expect(item.states.retained_next_day[0].elapsed_hours).toBe(26.5);
    expect(item.states.pending_review).toHaveLength(1);

    // Rejects invented percentage field
    expect(() => normalizeLearningEvidenceItem({ ...makeItem(), mastery_percent: 80 })).toThrow();

    // Rejects stale attempt leaking into explained_once
    expect(() => normalizeLearningEvidenceItem(makeItem({
      states: {
        ...makeItem().states,
        explained_once: [makeAttempt({ stale: true, reliable: true })],
      },
    }))).toThrow(/冲突/);

    // Rejects multiple-choice attempt leaking into explained_once
    expect(() => normalizeLearningEvidenceItem(makeItem({
      states: {
        ...makeItem().states,
        explained_once: [makeAttempt({ question_type: "single_choice" })],
      },
    }))).toThrow(/冲突/);
  });

  it("normalizes same-anchor peers and rejects unknown or incomplete peer fields", () => {
    const peer = {
      target_id: "kt_ffffffffffffffffffffffff",
      objective_excerpt: "同一片段上的另一个目标",
      first_seen_at: "2026-12-01T01:00:00.000000Z",
      source_version: 3,
    };
    const item = normalizeLearningEvidenceItem(makeItem({ same_anchor_targets: [peer] }));
    expect(item.same_anchor_targets).toEqual([peer]);

    const { same_anchor_targets: _omitted, ...withoutField } = makeItem();
    expect(() => normalizeLearningEvidenceItem(withoutField)).toThrow();
    expect(() => normalizeLearningEvidenceItem(makeItem({ same_anchor_targets: [{ ...peer, objective: "完整目标" }] }))).toThrow();
    expect(() => normalizeLearningEvidenceItem(makeItem({ same_anchor_targets: [{ ...peer, objective_excerpt: "" }] }))).toThrow();
    expect(() => normalizeLearningEvidenceItem(makeItem({ same_anchor_targets: [{ ...peer, target_id: "peer-1" }] }))).toThrow();
  });

  it("validates page ordering, scope binding, cursor invariants, and API client wiring", async () => {
    const newer = makeItem({ target_id: "kt_ffffffffffffffffffffffff", first_seen_at: "2026-12-02T01:00:00Z" });
    const older = makeItem({ target_id: "kt_000000000000000000000001", first_seen_at: "2026-12-01T01:00:00Z" });
    expect(compareLearningEvidencePositions(newer, older)).toBeLessThan(0);

    const fetchJson = vi.fn().mockResolvedValue({
      scope: SCOPE,
      items: [newer, older],
      limit: 2,
      has_more: true,
      next_cursor: "sig.cursor.page2",
    });
    const api = createLearningEvidenceApi(fetchJson);
    const page = await api.loadLearningEvidenceTimeline({
      expected_workspace_id: SCOPE.workspace_id,
      expected_actor_id: SCOPE.actor_id,
      limit: 2,
    });
    expect(fetchJson).toHaveBeenCalledWith(
      "/api/learning/evidence-timeline?expected_workspace_id=ws_123&expected_actor_id=actor_456&state=all&limit=2",
      { method: "GET" },
    );
    expect(page.items).toHaveLength(2);
    expect(page.has_more).toBe(true);
    expect(page.next_cursor).toBe("sig.cursor.page2");

    // Rejects wrong ordering
    expect(() => normalizeLearningEvidencePage(
      { scope: SCOPE, items: [older, newer], limit: 2, has_more: false, next_cursor: null },
      { expected_workspace_id: SCOPE.workspace_id, expected_actor_id: SCOPE.actor_id, limit: 2 },
    )).toThrow();

    // Rejects mismatched scope
    expect(() => normalizeLearningEvidencePage(
      { scope: { workspace_id: "ws_other", actor_id: SCOPE.actor_id }, items: [], limit: 20, has_more: false, next_cursor: null },
      { expected_workspace_id: SCOPE.workspace_id, expected_actor_id: SCOPE.actor_id },
    )).toThrow();
  });

  it("groups items by course preserving order and builds exact navigation targets", () => {
    const itemA1 = normalizeLearningEvidenceItem(makeItem({
      target_id: "kt_aaaaaaaaaaaaaaaaaaaaaaaa",
      series_id: "ser_1",
      series_title: "ROS2 基础",
      source_status: "current",
    }));
    const itemB1 = normalizeLearningEvidenceItem(makeItem({
      target_id: "kt_bbbbbbbbbbbbbbbbbbbbbbbb",
      series_id: "ser_2",
      series_title: "控制理论",
      source_status: "stale",
      source_version: 1,
      current_source_version: 2,
      states: { read: [], explained_once: [], applied_in_new_scenario: [], retained_next_day: [], pending_review: [] },
      stale_evidence: [makeAttempt({ source_version: 1, assessment_status: "stale", score: null, stale: true, reliable: false })],
    }));
    const itemA2 = normalizeLearningEvidenceItem(makeItem({
      target_id: "kt_cccccccccccccccccccccccc",
      series_id: "ser_1",
      series_title: "ROS2 基础",
      states: { read: [], explained_once: [], applied_in_new_scenario: [], retained_next_day: [], pending_review: [] },
    }));

    const groups = groupLearningEvidenceByCourse([itemA1, itemB1, itemA2]);
    expect(groups.map((g) => g.series_id)).toEqual(["ser_1", "ser_2"]);
    expect(groups[0].items).toHaveLength(2);
    expect(groups[0].pendingCount).toBe(1);
    expect(groups[1].staleCount).toBe(1);

    const attemptNav = learningEvidenceAttemptNavigation(itemA1, itemA1.states.explained_once[0]);
    expect(attemptNav).toMatchObject({
      seriesId: "ser_1",
      videoId: "vid_ros2_1",
      toolId: "practice",
      practiceRecordId: UUID_1,
      practiceEntry: { setId: UUID_1, questionId: UUID_2, attemptId: UUID_3, sourceVersion: 2, mode: "history" },
    });

    const issueNav = learningEvidenceIssueNavigation(itemA1, itemA1.states.pending_review[0], SCOPE);
    expect(issueNav).toMatchObject({
      seriesId: "ser_1",
      videoId: "vid_ros2_1",
      toolId: "practice",
      practiceEntry: { strict: true, scope: SCOPE, issueId: UUID_5, setId: UUID_1, questionId: UUID_2, attemptId: UUID_3, sourceVersion: 2, mode: "history" },
    });

    const readNav = learningEvidenceReadNavigation(itemA1, itemA1.states.read[0]);
    expect(readNav).toMatchObject({ seriesId: "ser_1", videoId: "vid_ros2_1", toolId: "overview" });

    const anchorNav = learningEvidenceAnchorNavigation(itemA1, itemA1.anchors[0]);
    expect(anchorNav).toMatchObject({
      seriesId: "ser_1",
      videoId: "vid_ros2_1",
      toolId: "overview",
      reference: { videoId: "vid_ros2_1", seconds: 12.5, endSeconds: 28 },
    });

    // Location URL round-trip for learning-evidence view
    const url = writeWorkspaceLocation("http://localhost/", { kind: "evidence" });
    expect(url.searchParams.get("view")).toBe("learning-evidence");
    expect(readWorkspaceLocation(url.href)).toEqual({ kind: "evidence" });
    expect(LEARNING_EVIDENCE_STATE_LABELS.pending_review).toBe("等待核对");
  });
});
