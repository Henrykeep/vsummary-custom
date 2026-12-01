import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";

const runtime = vi.hoisted(() => ({ api: { resourceUrl: value => value }, host: { features: { mediaPreview: false } } }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useLearningProgress", () => ({ useLearningProgress: () => ({ enabled: false, current: null }) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));
vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({ WorkspaceChatPanel: () => null, WorkspaceChatSessionManager: () => null }));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({ ChatDrawer: () => null }));
vi.mock("react-mosaic-component", () => ({
  Mosaic: ({ value, renderTile }) => <>{(typeof value === "string" ? [value] : value?.first ? [value.first, value.second] : []).map((id) => <div key={id}>{renderTile(id, [])}</div>)}</>,
  MosaicWindow: ({ renderToolbar, children }) => <div>{renderToolbar()}{children}</div>,
}));

const values = new Map();
const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };

function pageFor({ videoId = "one", workspaceId = "workspace", seriesId = "course", operation = null, onGenerateVideo = vi.fn(), onGenerateAiSummary = vi.fn() } = {}) {
  const videos = [{ id: "one", title: "第一课", processed: true, hasTranscript: true }, { id: "two", title: "第二课", processed: true, hasTranscript: true }];
  const video = videos.find(item => item.id === videoId);
  const series = { id: seriesId, title: "测试课程", videos };
  return {
    shell: { state: { preferenceStorage: storage }, ui: {}, tools: { aiSummary: { available: true, generated: false } },
      library: { workspace: { id: workspaceId }, series: [series] }, activeSeries: series, selectedVideo: video,
      selectedContextType: "video", aiSummary: null, player: { seekToTime: vi.fn() } },
    generation: { aiSummaryOperation: operation },
    chat: { drawerOpen: false, messages: [], sessions: [] },
    actions: { generateVideo: onGenerateVideo, generateAiSummary: onGenerateAiSummary },
  };
}

async function chooseSidebar(label) {
  fireEvent.click(await screen.findByRole("button", { name: /选择 AI 概括模式/ }));
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitemradio", { name: new RegExp(label) }));
}

describe("video-scoped shared writing style", () => {
  it("shares manual choices in both directions and submits either entry with that exact style", async () => {
    const onGenerateVideo = vi.fn();
    const onGenerateAiSummary = vi.fn().mockResolvedValue(true);
    render(<WorkspacePage page={pageFor({ onGenerateVideo, onGenerateAiSummary })} />);
    const picker = await screen.findByRole("combobox", { name: "AI 概括生成模式" });
    await chooseSidebar("课程讲义");
    expect(picker).toHaveValue("detailed");
    expect(onGenerateVideo).not.toHaveBeenCalled();
    expect(onGenerateAiSummary).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括", exact: true }));
    await waitFor(() => expect(onGenerateAiSummary).toHaveBeenCalledExactlyOnceWith("detailed"));
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.change(picker, { target: { value: "minimal" } });
    expect(screen.getByRole("button", { name: "选择 AI 概括模式（当前：快速回顾）" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重新生成 AI 概括", exact: true }));
    expect(onGenerateVideo).toHaveBeenCalledExactlyOnceWith("minimal");
  });

  it("separates video and workspace choices and restores the prior manual value on return", async () => {
    const { rerender } = render(<WorkspacePage page={pageFor()} />);
    await chooseSidebar("快速回顾");
    expect(await screen.findByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("minimal");
    rerender(<WorkspacePage page={pageFor({ videoId: "two" })} />);
    expect(await screen.findByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("detailed");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "detailed" } });
    rerender(<WorkspacePage page={pageFor()} />);
    expect(await screen.findByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("minimal");
    rerender(<WorkspacePage page={pageFor({ workspaceId: "other-workspace" })} />);
    expect(await screen.findByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("detailed");
    rerender(<WorkspacePage page={pageFor()} />);
    expect(await screen.findByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("minimal");
  });

  it("does not replace a frozen recovery style when the next-generation choice changes", async () => {
    const operation = { phase: "uncertain", template: "academic", seriesId: "course", videoId: "one", requestId: "saved-request" };
    render(<WorkspacePage page={pageFor({ operation })} />);
    const picker = await screen.findByRole("combobox", { name: "AI 概括生成模式" });
    await chooseSidebar("课程讲义");
    expect(picker).toHaveValue("academic");
    expect(picker).toBeDisabled();
    expect(screen.getByRole("region", { name: "AI 概括恢复" })).toHaveTextContent("原生成模式：研究笔记");
    expect(screen.getByRole("button", { name: "选择 AI 概括模式（当前：课程讲义）" })).toBeVisible();
  });
});
