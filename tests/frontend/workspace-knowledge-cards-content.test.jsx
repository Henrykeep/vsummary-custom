import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceKnowledgeCardsView, buildCardMarkdown } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";
import { toWorkspaceKnowledgeCards } from "@workspace/workspace/model/workspaceViewModel";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }),
}));

const marker = "kc-source-1-0123456789abcdef01234567";
const citation = { id: marker, label: "课程原文", source_type: "transcript", search_scope: "video", slots: [
  { slot: 1, target_type: "video", series_id: "series", video_id: "video", start_seconds: 12.5, end_seconds: 22 },
  { slot: 2, target_type: "transcript", text: "真实课程依据" },
] };
const card = { id: "card", title: "QoS 配置", kind: "method", summary: "**可靠性**和场景匹配。",
  details: `### 配置步骤\n\n1. 明确前提\n2. 验证连接\n\n\`\`\`bash\nros2 topic info /chatter --verbose\n\`\`\`\n\n$p=1-(1-r)^n$\n\n[原文 00:12–00:22](#citation-${marker})`, citations: [citation], tags: ["ROS2"] };
const tools = { knowledgeCards: { available: true, generated: true } };

afterEach(cleanup);

describe("knowledge cards teach with readable complete content", () => {
  it("renders Markdown lists, code, formulas and validated source navigation", () => {
    const open = vi.fn();
    const { container } = render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [card] }} onOpenCitationReference={open} />);
    expect(screen.getByRole("heading", { name: "配置步骤" })).toBeInTheDocument();
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
    expect(container.querySelector("pre code")).toHaveTextContent("ros2 topic info /chatter --verbose");
    expect(container.querySelector(".katex")).not.toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "原文 00:12–00:22" }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ videoId: "video", seconds: 12.5, matchedText: "真实课程依据" }));
  });

  it("does not make stale or fabricated source IDs clickable", () => {
    const open = vi.fn();
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [{ ...card, citations: [] }] }} onOpenCitationReference={open} />);
    expect(screen.queryByRole("link", { name: "原文 00:12–00:22" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("原文 00:12–00:22"));
    expect(open).not.toHaveBeenCalled();
  });

  it("preserves older plain-text cards and the full copied lecture", () => {
    const details = "完整原理与反例。".repeat(400);
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [{ ...card, details, citations: undefined }] }} />);
    expect(screen.getByText(details)).toBeInTheDocument();
    expect(buildCardMarkdown({ ...card, details })).toContain(details);
  });

  it("retains verified citations in the API view model and defaults legacy records", () => {
    const payload = { series_id: "series", video_id: "video", title: "课程", cards: [card] };
    expect(toWorkspaceKnowledgeCards(payload).cards[0].citations).toEqual([citation]);
    expect(toWorkspaceKnowledgeCards({ ...payload, cards: [{ ...card, citations: undefined }] }).cards[0].citations).toEqual([]);
  });

  it("keeps the lecture visible while grouping source links behind a clear textual control", () => {
    const open = vi.fn();
    const details = `完整解释、步骤与边界。\n\n**回看依据**：[原文 00:12–00:22](#citation-${marker})`;
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [{ ...card, details }] }} onOpenCitationReference={open} />);
    expect(screen.getByText("完整解释、步骤与边界。")).toBeVisible();
    expect(screen.queryByRole("link", { name: "原文 00:12–00:22" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /回看依据.*1 处.*查看/ }));
    fireEvent.click(screen.getByRole("link", { name: "原文 00:12–00:22" }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ seconds: 12.5 }));
    expect(buildCardMarkdown({ ...card, details })).toContain(details);
  });

  it("marks legacy cards without recorded sources instead of presenting them as verified", () => {
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [{ ...card, citations: [] }] }} />);
    expect(screen.getByText("来源待核验")).toBeVisible();
    expect(screen.getByText("生成时未记录可回看的原文位置")).toBeVisible();
  });
});
