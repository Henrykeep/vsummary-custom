import { describePracticeFeedbackPoints } from "@workspace/workspace/model/practiceFeedbackPoints";
import { describe, expect, it } from "vitest";

const rubric = [
  { rubric_id: "point-1", description: "说明模块化设计的作用" },
  { rubric_id: "point-2", description: "解释复用的适用条件" },
];

describe("saved practice feedback readability", () => {
  it("resolves only a known rubric prefix and keeps the full original record", () => {
    const original = "point-1：未说明 **模块化**。\n示例代码：`node.start()`";
    expect(describePracticeFeedbackPoints([original], rubric)).toEqual([
      { original, text: "未说明 **模块化**。\n示例代码：`node.start()`", description: "说明模块化设计的作用", resolved: true },
    ]);
    expect(rubric[0].rubric_id).toBe("point-1");
  });

  it.each([
    "point-3：未说明来源。", "point-1 is a variable name", "代码中的 point-1：不应删除",
    "https://example.test/point-1", "point-1：", "point-10：未说明条件。",
  ])("leaves unmatched or substantive text intact: %s", original => {
    expect(describePracticeFeedbackPoints([original], rubric)).toEqual([{ original, text: original, description: null, resolved: false }]);
  });

  it("does not guess between duplicate rubric identities or missing descriptions", () => {
    const entries = [{ rubric_id: "point-1", description: "一个解释" }, { rubric_id: "point-1", description: "另一个解释" }, { rubric_id: "point-2", description: " " }];
    expect(describePracticeFeedbackPoints(["point-1：保留", "point-2:保留"], entries).every(point => !point.resolved)).toBe(true);
    expect(describePracticeFeedbackPoints(["point-1：保留"], [...entries, rubric[0]])[0].resolved).toBe(false);
  });

  it("recognizes the exact ASCII colon form without altering feedback order or length", () => {
    const points = ["point-2: 条件 A", "普通建议", "point-1：条件 B"];
    const described = describePracticeFeedbackPoints(points, rubric);
    expect(described.map(point => point.text)).toEqual(["条件 A", "普通建议", "条件 B"]);
    expect(described.map(point => point.original)).toEqual(points);
  });
});
