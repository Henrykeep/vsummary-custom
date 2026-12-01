import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceKnowledgeCardsView, buildCardMarkdown } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";
import { useAiSummaryJob } from "@workspace/workspace/model/useAiSummaryJob";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }),
}));

const tools = { knowledgeCards: { available: true, generated: true } };
const citationId = "kc-source-1-0123456789abcdef01234567";
const card = {
  id: "original-card", title: "已经学到的可靠性取舍", kind: "insight", summary: "先理解条件，再比较结果。",
  details: `保留完整的旧版解释。\n\n**回看依据**：[原文 00:12–00:22](#citation-${citationId})`,
  citations: [{ id: citationId, label: "课程原文", source_type: "transcript", search_scope: "video", slots: [
    { slot: 1, target_type: "video", series_id: "series", video_id: "video", start_seconds: 12, end_seconds: 22 },
    { slot: 2, target_type: "transcript", text: "可核对的原文" },
  ] }],
};
const cards = { cards: [card] };
const job = { seriesId: "series", videoId: "video", jobId: "job" };

afterEach(cleanup);

describe("knowledge cards remain readable while refreshing", () => {
  it("preserves the previous cards and an expanded source while generation, reads and recovery change", () => {
    const generate = vi.fn();
    const retry = vi.fn();
    const openSource = vi.fn();
    const props = { tools, knowledgeCards: cards, onGenerateKnowledgeCards: generate, onRetryKnowledgeCards: retry, onOpenCitationReference: openSource };
    const mounted = render(<WorkspaceKnowledgeCardsView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /回看依据.*查看/ }));
    const source = screen.getByRole("link", { name: "原文 00:12–00:22" });
    mounted.rerender(<WorkspaceKnowledgeCardsView {...props} knowledgeCardsGenerating knowledgeCardsGenerationProgress={{ detail: "正在整理新的例子" }} />);
    expect(screen.getByRole("heading", { name: card.title })).toBeVisible();
    expect(screen.getByText("保留完整的旧版解释。")).toBeVisible();
    expect(screen.getByText(/下面仍是上一版/)).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("正在整理新的例子");
    expect(screen.getByRole("button", { name: "重新生成知识卡片" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "原文 00:12–00:22" })).toBe(source);
    fireEvent.click(source);
    expect(openSource).toHaveBeenCalledWith(expect.objectContaining({ seconds: 12 }));
    mounted.rerender(<WorkspaceKnowledgeCardsView {...props} knowledgeCardsLoading />);
    expect(screen.getByRole("heading", { name: card.title })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("正在读取最新卡片");
    mounted.rerender(<WorkspaceKnowledgeCardsView {...props} knowledgeCardsError="新卡片已完成，但读取暂时中断" knowledgeCardsRecoveryPending />);
    expect(screen.getByRole("heading", { name: card.title })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("新卡片已完成，但读取暂时中断");
    fireEvent.click(screen.getByRole("button", { name: "重新检查任务或读取结果" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "重新生成知识卡片" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "原文 00:12–00:22" })).toBe(source);
    mounted.rerender(<WorkspaceKnowledgeCardsView {...props} knowledgeCards={{ cards: [{ ...card, id: "new-card", title: "重新读取后的新版本" }] }} />);
    expect(screen.queryByRole("heading", { name: card.title })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "重新读取后的新版本" })).toBeVisible();
    expect(screen.queryByLabelText("知识卡片状态")).not.toBeInTheDocument();
  });

  it("keeps the prior version available after cancellation or stale tool metadata", () => {
    render(<WorkspaceKnowledgeCardsView tools={{ knowledgeCards: { available: false, generated: false } }} knowledgeCards={cards} knowledgeCardsError="知识卡片生成已取消" onGenerateKnowledgeCards={vi.fn()} />);
    expect(screen.getByRole("heading", { name: card.title })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("知识卡片生成已取消");
    expect(screen.getByRole("button", { name: "重新生成知识卡片" })).toBeEnabled();
    expect(screen.queryByText("需要先完成课程处理")).not.toBeInTheDocument();
  });

  it("uses readable kind labels for display and copy while retaining an unknown-kind fallback", () => {
    const kinds = ["concept", "method", "insight", "自定义分类", "__proto__", undefined];
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: kinds.map((kind, index) => ({ id: `card-${index}`, title: `卡片${index}`, kind })) }} />);
    const articles = screen.getAllByRole("article");
    ["概念", "方法", "辨析", "自定义分类", "__proto__", "知识卡片"].forEach((label, index) =>
      expect(within(articles[index]).getByText(label)).toBeVisible());
    expect(screen.queryByText("concept")).not.toBeInTheDocument();
    expect(buildCardMarkdown(card)).toContain("- 类型：辨析");
    expect(buildCardMarkdown({ ...card, kind: "自定义分类" })).toContain("- 类型：自定义分类");
    expect(buildCardMarkdown({ ...card, kind: undefined })).not.toContain("undefined");
  });
});

describe("manual summary failures retain the real task explanation", () => {
  it.each([
    [{ status: "failed", failure_detail: "模型服务限流，请稍后重试", error: "旧错误", latest_event: { detail: "正在生成" } }, "模型服务限流，请稍后重试"],
    [{ status: "failed", failure_detail: "  ", latest_event: { detail: "模型返回内容为空，旧概括已保留" } }, "模型返回内容为空，旧概括已保留"],
    [{ status: "failed", failure_detail: null, error: "兼容旧任务错误" }, "兼容旧任务错误"],
    [{ status: "cancelled", failure_detail: null, latest_event: null }, "AI 概括已取消"],
    [{ status: "cancelled", failure_detail: null, latest_event: { stage: "generate_ai_summary", detail: "仍在生成的旧事件" } }, "AI 概括已取消"],
    [{ status: "cancelled", failure_detail: "当前用户已停止任务", latest_event: { stage: "generate_ai_summary", detail: "仍在生成的旧事件" } }, "当前用户已停止任务"],
    [{ status: "cancelled", failure_detail: null, latest_event: { stage: "cancelled", detail: "已取消并保留上一版概括" } }, "已取消并保留上一版概括"],
  ])("reads the failure shape without fetching or resubmitting a result", async (snapshot, expected) => {
    const dispatch = vi.fn();
    const api = { loadJob: vi.fn().mockResolvedValue(snapshot), loadVideoAiSummary: vi.fn(), generateVideoAiSummary: vi.fn() };
    renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => {});
    expect(dispatch).toHaveBeenCalledWith({ type: "ai_summary_generation_failed", seriesId: "series", videoId: "video", message: expected });
    expect(api.loadVideoAiSummary).not.toHaveBeenCalled();
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
  });

  it("reloads the committed note when an optional follow-up is cancelled", async () => {
    const dispatch = vi.fn();
    const published = { title: "已保存正文", content: "完整内容", citations: [] };
    const api = {
      loadJob: vi.fn().mockResolvedValue({
        status: "cancelled",
        result_content_version: 7,
        latest_event: { stage: "cancelled", detail: "附加内容已停止" },
      }),
      loadVideoAiSummary: vi.fn().mockResolvedValue(published),
      loadVideoTools: vi.fn().mockResolvedValue({ aiSummary: { generated: true } }),
      generateVideoAiSummary: vi.fn(),
    };

    renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => {});

    expect(api.loadVideoAiSummary).toHaveBeenCalledWith("series", "video");
    expect(dispatch).toHaveBeenCalledWith({
      type: "ai_summary_loaded",
      seriesId: "series",
      videoId: "video",
      summary: published,
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "ai_summary_generation_failed" }),
    );
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
  });

  it("does not surface an old task failure after the selected operation changes", async () => {
    let finishOld;
    const dispatch = vi.fn();
    const api = { loadJob: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; })).mockResolvedValue({ status: "running", latest_event: { detail: "新任务仍在生成" } }) };
    const mounted = renderHook(({ selectedJob }) => useAiSummaryJob({ api, dispatch, job: selectedJob }), { initialProps: { selectedJob: job } });
    mounted.rerender({ selectedJob: { ...job, jobId: "new-job", videoId: "new-video" } });
    await act(async () => {});
    await act(async () => finishOld({ status: "failed", failure_detail: "旧任务失败，不能覆盖新任务" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_generation_failed" }));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ videoId: "new-video", message: "新任务仍在生成" }));
  });
});
