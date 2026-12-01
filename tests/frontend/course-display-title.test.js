import { describe, expect, it } from "vitest";
import { getCourseDisplayTitle } from "@workspace/workspace/ui/shared/courseDisplayTitle";

describe("course display title", () => {
  it("separates source and subtitle and removes only a verified first-video suffix", () => {
    const fullTitle = "【古月居】 古月·ROS2入门21讲 | 带你认识一个全新的机器人操作系统 p01 1.ROS和ROS2是什么";
    const series = { title: fullTitle, videos: [{ title: "1.ROS和ROS2是什么" }] };
    const snapshot = structuredClone(series);
    expect(getCourseDisplayTitle(series)).toEqual({
      title: "古月·ROS2入门21讲", subtitle: "带你认识一个全新的机器人操作系统", source: "古月居", fullTitle,
    });
    expect(series).toEqual(snapshot);
  });

  it.each(["p01", "P01", "Part 01", "EP01", "Episode 01", "第01课", "第一讲", "第1节", "第1集", "第一章"])("recognizes an explicit %s suffix only before the exact chapter title", (marker) => {
    const fullTitle = `控制课程 ${marker} 负反馈 [1] (入门)`;
    expect(getCourseDisplayTitle({ title: fullTitle, videos: [{ title: "负反馈 [1] (入门)" }] }))
      .toEqual({ title: "控制课程", subtitle: "", source: "", fullTitle });
  });

  it.each([
    ["控制课程 p01 负反馈详解", "负反馈"],
    ["控制课程 p01 负反馈", "负 反馈"],
    ["控制课程 p01 负反馈", "负反馈详解"],
    ["控制课程 p01 负反馈", "负反馈 "],
    ["控制课程P01 负反馈", "负反馈"],
    ["控制课程 01 负反馈", "负反馈"],
    ["控制课程 v01 负反馈", "负反馈"],
    ["p01 负反馈", "负反馈"],
  ])("preserves ambiguous or unverified suffix %s", (fullTitle, chapter) => {
    expect(getCourseDisplayTitle({ title: fullTitle, videos: [{ title: chapter }] }))
      .toEqual({ title: fullTitle, subtitle: "", source: "", fullTitle });
  });

  it("does not use later video titles or remove a chapter suffix without a first video", () => {
    const fullTitle = "控制课程 p01 负反馈";
    for (const videos of [undefined, [], [{ title: "其它章节" }, { title: "负反馈" }], [{ title: "" }], [{ title: " " }]]) {
      expect(getCourseDisplayTitle({ title: fullTitle, videos }).title).toBe(fullTitle);
    }
  });

  it("keeps technical separators and all subtitle text after the first spaced pipe", () => {
    expect(getCourseDisplayTitle({ title: "C|C++与管道" }).title).toBe("C|C++与管道");
    expect(getCourseDisplayTitle({ title: "课程 | 解释 | 应用" }))
      .toEqual({ title: "课程", subtitle: "解释 | 应用", source: "", fullTitle: "课程 | 解释 | 应用" });
    expect(getCourseDisplayTitle({ title: "课程 | " }).title).toBe("课程 |");
    expect(getCourseDisplayTitle({ title: "【来源】" }).title).toBe("【来源】");
    expect(getCourseDisplayTitle({ title: "【 】课程" }).source).toBe("");
  });

  it("keeps the exact full title for tooltips and never manufactures a missing name", () => {
    expect(getCourseDisplayTitle({ title: "  【来源】 课程 | 副标题  " }))
      .toEqual({ title: "课程", subtitle: "副标题", source: "来源", fullTitle: "  【来源】 课程 | 副标题  " });
    for (const series of [undefined, null, {}, { title: 123 }]) {
      expect(getCourseDisplayTitle(series)).toEqual({ title: "", subtitle: "", source: "", fullTitle: "" });
    }
  });
});
