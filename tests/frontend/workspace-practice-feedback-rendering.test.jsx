import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { normalizePracticeCitations } from "@workspace/workspace/model/practiceCitations";
import { PracticeFeedbackPoints } from "@workspace/workspace/ui/views/PracticeFeedbackPoints";

const rubric = Object.freeze([
  Object.freeze({ rubric_id: "point-1", description: "解释节点发现与数据传输的区别" }),
  Object.freeze({ rubric_id: "point-2", description: "说明通信成立的条件" }),
]);
const source = Object.freeze({
  id: "source-1", label: "课程原文", source_type: "transcript",
  slots: Object.freeze([Object.freeze({ target_type: "video", video_id: "lesson", chapter_id: "discovery",
    video_title: "发现与匹配", start_seconds: 65, end_seconds: 80, text: "发现成功仍需要检查通信条件。" })]),
});

function renderFeedback(children) {
  const host = {
    api: { resourceUrl: path => path, dispose: vi.fn(), fetchJson: vi.fn(() => { throw new Error("Rendering must not request application data"); }) },
    storage: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
  };
  return { ...render(<WorkspaceProvider host={host}>{children}</WorkspaceProvider>), host };
}

function panelFor(trigger) {
  const panel = document.getElementById(trigger.getAttribute("aria-controls"));
  expect(panel).toHaveAttribute("role", "region");
  expect(panel).toHaveAttribute("aria-labelledby", trigger.id);
  return panel;
}

describe("real saved practice feedback rendering", () => {
  it("renders lists, multiline code, paragraphs, hard line breaks and math while retaining the exact saved Markdown", () => {
    const code = "const counts = [0, 1];\nconsole.log(counts[1]);";
    const original = `point-1：**发现：**不等于传输成功。\n\n- 核对主题名称\n- 检查 \`counts[1]\`\n\n\`\`\`javascript\n${code}\n\`\`\`\n\n第一行  \n第二行\n\n条件 $e=r-y$。`;
    const points = Object.freeze([original]);
    const before = JSON.stringify({ points, rubric });
    const { container, host } = renderFeedback(<PracticeFeedbackPoints points={points} rubric={rubric} />);
    const body = container.querySelector(".workspace-markdown-content");
    expect(body).toHaveClass("markdown-body", "min-w-0");
    expect(screen.getByText(rubric[0].description, { exact: true })).toBeVisible();
    expect(body.querySelector("strong")).toHaveTextContent("发现：");
    expect([...body.querySelectorAll("ul > li")].map(element => element.textContent)).toEqual(["核对主题名称", "检查 counts[1]"]);
    expect(body.querySelector("li code").textContent).toBe("counts[1]");
    expect(body.querySelector("pre code")).toHaveClass("language-javascript");
    expect(body.querySelector("pre code").textContent).toBe(`${code}\n`);
    expect(body.querySelectorAll("pre")).toHaveLength(1);
    expect(body.querySelector("br").parentElement.textContent).toBe("第一行\n第二行");
    expect(body.querySelector(".katex")).not.toBeNull();
    expect(body.textContent).not.toContain("point-1：");
    expect(body.querySelector("a")).toBeNull();
    const trigger = screen.getByRole("button", { name: "保存的原始反馈", exact: true });
    const raw = panelFor(trigger);
    expect(raw).not.toBeVisible();
    fireEvent.click(trigger);
    expect(raw).toBeVisible();
    expect(raw.querySelector("li").textContent).toBe(original);
    expect(raw.querySelector("pre, code, a, .katex")).toBeNull();
    expect(JSON.stringify({ points, rubric })).toBe(before);
    expect(host.api.fetchJson).not.toHaveBeenCalled();
    expect(host.storage.setItem).not.toHaveBeenCalled();
    expect(host.storage.removeItem).not.toHaveBeenCalled();
  });

  it("keeps numeric and legacy citations navigable without rewriting code, escaped markers or the saved source", () => {
    const original = "point-1：对照原文[1]，再核对[source-1]。\n\n`counts[1]` 与 `value[source-1]` 保持原样。\n\n```js\ncounts[1];\n```\n\n未知来源[source-2]与转义\\[source-1\\]不应变成引用。";
    const points = Object.freeze([original]);
    const { citations, aliases } = normalizePracticeCitations([source]);
    const before = JSON.stringify({ points, rubric, source, citations, aliases });
    const onOpenCitationReference = vi.fn();
    const { container, host } = renderFeedback(<PracticeFeedbackPoints points={points} rubric={rubric}
      citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} />);
    const body = container.querySelector(".workspace-markdown-content");
    const links = within(body).getAllByRole("link", { name: "1", exact: true });
    expect(links).toHaveLength(2);
    expect(within(body).getAllByRole("link")).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute("href", "#citation-1");
      fireEvent.click(link);
    }
    expect(onOpenCitationReference).toHaveBeenCalledTimes(2);
    for (const [reference] of onOpenCitationReference.mock.calls) {
      expect(reference).toEqual({ videoId: "lesson", chapterId: "discovery", seconds: 65, endSeconds: 80,
        matchedText: "发现成功仍需要检查通信条件。", chapterTitle: "发现与匹配", query: "" });
    }
    expect(body.querySelector("pre code").textContent).toBe("counts[1];\n");
    expect(body.querySelector("code a")).toBeNull();
    expect(body.textContent).toContain("未知来源[source-2]");
    const trigger = screen.getByRole("button", { name: "保存的原始反馈", exact: true });
    fireEvent.click(trigger);
    const raw = panelFor(trigger);
    expect(raw.querySelector("li").textContent).toBe(original);
    expect(within(raw).queryByRole("link")).not.toBeInTheDocument();
    expect(JSON.stringify({ points, rubric, source, citations, aliases })).toBe(before);
    expect(host.api.fetchJson).not.toHaveBeenCalled();
    expect(host.storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps the two original-feedback disclosures independent and returns focus only to the one collapsed", () => {
    const correct = Object.freeze(["point-1：已解释 **节点发现** 的作用。\n第二行原始反馈。"]);
    const missing = Object.freeze(["point-2: 补充 `QoS` 条件。\n\n- 不修改这一条"]);
    const before = JSON.stringify({ correct, missing, rubric });
    const { host } = renderFeedback(<>
      <section aria-label="已讲清的要点"><PracticeFeedbackPoints points={correct} rubric={rubric} /></section>
      <section aria-label="建议补充"><PracticeFeedbackPoints points={missing} rubric={rubric} /></section>
    </>);
    const correctTrigger = within(screen.getByRole("region", { name: "已讲清的要点", exact: true }))
      .getByRole("button", { name: "保存的原始反馈", exact: true });
    const missingTrigger = within(screen.getByRole("region", { name: "建议补充", exact: true }))
      .getByRole("button", { name: "保存的原始反馈", exact: true });
    const correctPanel = panelFor(correctTrigger);
    const missingPanel = panelFor(missingTrigger);
    expect(correctTrigger.id).not.toBe(missingTrigger.id);
    expect(correctPanel.id).not.toBe(missingPanel.id);
    expect(correctPanel).not.toBeVisible();
    expect(missingPanel).not.toBeVisible();
    fireEvent.click(correctTrigger);
    expect(correctPanel).toBeVisible();
    expect(missingPanel).not.toBeVisible();
    fireEvent.click(missingTrigger);
    expect(correctPanel).toBeVisible();
    expect(missingPanel).toBeVisible();
    expect(correctPanel.querySelector("li").textContent).toBe(correct[0]);
    expect(missingPanel.querySelector("li").textContent).toBe(missing[0]);
    fireEvent.keyDown(correctPanel, { key: "Escape" });
    expect(correctPanel).not.toBeVisible();
    expect(correctTrigger).toHaveFocus();
    expect(missingPanel).toBeVisible();
    expect(missingTrigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(correctTrigger);
    expect(correctPanel.querySelector("li").textContent).toBe(correct[0]);
    expect(JSON.stringify({ correct, missing, rubric })).toBe(before);
    expect(host.api.fetchJson).not.toHaveBeenCalled();
    expect(host.storage.setItem).not.toHaveBeenCalled();
    expect(host.storage.removeItem).not.toHaveBeenCalled();
  });

  it("keeps unmatched and duplicate identifiers as literal saved feedback instead of inventing descriptions", () => {
    const points = Object.freeze(["point-1：**保留这段**，不能任选一个描述。", "point-3: `node.start()` 保留未知编号。"]);
    const duplicateRubric = Object.freeze([
      Object.freeze({ rubric_id: "point-1", description: "第一个可能的解释" }),
      Object.freeze({ rubric_id: "point-1", description: "第二个可能的解释" }),
    ]);
    const before = JSON.stringify({ points, duplicateRubric });
    const { container, host } = renderFeedback(<PracticeFeedbackPoints points={points} rubric={duplicateRubric} />);
    const bodies = container.querySelectorAll(".workspace-markdown-content");
    expect(bodies).toHaveLength(2);
    expect(bodies[0].textContent).toBe("point-1：保留这段，不能任选一个描述。");
    expect(bodies[0].querySelector("strong").textContent).toBe("保留这段");
    expect(bodies[1].textContent).toBe("point-3: node.start() 保留未知编号。");
    expect(bodies[1].querySelector("code").textContent).toBe("node.start()");
    expect(screen.queryByText("第一个可能的解释")).not.toBeInTheDocument();
    expect(screen.queryByText("第二个可能的解释")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存的原始反馈", exact: true })).not.toBeInTheDocument();
    expect(JSON.stringify({ points, duplicateRubric })).toBe(before);
    expect(host.api.fetchJson).not.toHaveBeenCalled();
  });
});
