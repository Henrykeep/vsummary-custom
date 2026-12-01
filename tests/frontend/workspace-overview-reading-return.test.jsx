import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceOverviewContent } from "@workspace/workspace/ui/views/WorkspaceOverviewContent";
import { validOverviewReadingReturn } from "@workspace/workspace/model/overviewReadingReturn";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { resourceUrl: path => path } }) }));
const summary = { title: "源文档", key_takeaways: [], chapters: [
  { id: "one", title: "第一章", start_seconds: 0, end_seconds: 40, summary: "第一章原文", key_points: [],
    transcript_segments: [{ start_seconds: 0, end_seconds: 20, text: "第一句话。" }, { start_seconds: 20, end_seconds: 40, text: "准确返回第二句话。" }] },
  { id: "two", title: "第二章", start_seconds: 40, end_seconds: 60, summary: "第二章原文", key_points: [],
    transcript_segments: [{ start_seconds: 40, end_seconds: 60, text: "另外展开的一章。" }] },
] };
const intent = { kind: "overview-reading-return", content: JSON.stringify(summary), chapterId: "one", segmentIndex: 1,
  expandedChapterIds: ["one", "two"], transcriptScrollPositions: [], scrollTop: 260, targetOffset: 170, revision: 1 };

function Trip({ content = summary, consumed = () => {} }) {
  const [player, setPlayer] = useState(false), [saved, setSaved] = useState(null), [returning, setReturning] = useState(null);
  return <div style={{ height: 600, overflowY: "auto" }}>
    <input aria-label="另一个面板的输入" />
    {player ? <div data-workspace-panel-header="test"><button onClick={() => { setPlayer(false); setReturning({ ...saved, revision: 1 }); }}>返回原文</button></div>
      : <WorkspaceOverviewContent ui={{}} summary={content} onSeek={request => { setSaved(request.readingReturn); setPlayer(true); }}
        readingReturn={returning} onReadingReturnConsumed={value => { consumed(value); setReturning(null); }} />}
  </div>;
}
afterEach(() => vi.restoreAllMocks());

describe("temporary transcript return", () => {
  it("reopens all expanded source chapters after unmount and restores the clicked segment focus only once", async () => {
    const consumed = vi.fn();
    render(<Trip consumed={consumed} />);
    for (const disclosure of screen.getAllByRole("button", { name: /查看本章原文/ })) fireEvent.click(disclosure);
    const original = screen.getByRole("button", { name: /准确返回第二句话/ });
    original.focus(); fireEvent.click(original);
    expect(screen.queryByText("准确返回第二句话。")).not.toBeInTheDocument();
    const back = screen.getByRole("button", { name: "返回原文" }); back.focus(); fireEvent.click(back);
    await waitFor(() => expect(screen.getByRole("button", { name: /准确返回第二句话/ })).toHaveFocus());
    expect(screen.getAllByRole("button", { name: /查看本章原文/, expanded: true })).toHaveLength(2);
    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1), { timeout: 1800 });
    expect(consumed.mock.calls[0][0]).toMatchObject({ chapterId: "one", segmentIndex: 1, expandedChapterIds: ["one", "two"] });
    fireEvent.click(screen.getAllByRole("button", { name: "收起本章原文" })[0]);
    expect(screen.queryByText("准确返回第二句话。")).not.toBeInTheDocument();
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it("consumes obsolete content targets without expanding or focusing another document", () => {
    const consumed = vi.fn();
    render(<WorkspaceOverviewContent ui={{}} summary={{ ...summary, title: "新版本" }} readingReturn={intent} onReadingReturnConsumed={consumed} />);
    expect(screen.getAllByRole("button", { name: /查看本章原文/, expanded: false })).toHaveLength(2);
    expect(screen.queryByText("准确返回第二句话。")).not.toBeInTheDocument();
    expect(consumed).toHaveBeenCalledExactlyOnceWith(intent);
    expect(validOverviewReadingReturn({ ...intent, segmentIndex: 99 }, intent.content, summary.chapters)).toBe(false);
    expect(validOverviewReadingReturn({ ...intent, chapterId: "deleted" }, intent.content, summary.chapters)).toBe(false);
  });

  it("restores inside its own pane even when another overview has identical chapter ids", async () => {
    const { container } = render(<><section data-testid="other"><WorkspaceOverviewContent ui={{}} summary={summary} onSeek={() => {}} /></section>
      <section data-testid="return"><WorkspaceOverviewContent ui={{}} summary={summary} readingReturn={intent} onSeek={() => {}} /></section></>);
    const target = within(screen.getByTestId("return"));
    await waitFor(() => expect(target.getByRole("button", { name: /准确返回第二句话/ })).toHaveFocus());
    expect(within(screen.getByTestId("other")).queryByText("准确返回第二句话。")).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-overview-segment-index="1"]')).toHaveLength(1);
  });

  it("does not steal focus when another live control is focused before restoration", async () => {
    render(<Trip />);
    fireEvent.click(screen.getAllByRole("button", { name: /查看本章原文/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: /准确返回第二句话/ }));
    fireEvent.click(screen.getByRole("button", { name: "返回原文" }));
    const other = screen.getByRole("textbox", { name: "另一个面板的输入" });
    other.focus();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
    expect(other).toHaveFocus();
  });

  it("does not replay the old citation after returning and consuming the transient target", async () => {
    const consumed = vi.fn();
    const citation = { chapterId: "two", seconds: 45, requestId: "old" };
    const { rerender } = render(<WorkspaceOverviewContent ui={{}} summary={summary} readingReturn={intent} citationFocus={citation}
      onSeek={() => {}} onReadingReturnConsumed={consumed} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /准确返回第二句话/ })).toHaveFocus());
    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1), { timeout: 1800 });
    rerender(<WorkspaceOverviewContent ui={{}} summary={summary} citationFocus={citation} onSeek={() => {}} />);
    expect(screen.getByRole("button", { name: /准确返回第二句话/ })).toHaveFocus();
  });

  it("cancels delayed restoration when the current intent is withdrawn", async () => {
    const consumed = vi.fn();
    const { rerender } = render(<><input aria-label="新导航目标" /><WorkspaceOverviewContent ui={{}} summary={summary}
      readingReturn={intent} onSeek={() => {}} onReadingReturnConsumed={consumed} /></>);
    rerender(<><input aria-label="新导航目标" /><WorkspaceOverviewContent ui={{}} summary={summary}
      onSeek={() => {}} onReadingReturnConsumed={consumed} /></>);
    const control = screen.getByRole("textbox", { name: "新导航目标" }); control.focus();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
    expect(control).toHaveFocus();
    expect(consumed).not.toHaveBeenCalled();
  });
});
