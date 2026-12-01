import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PracticeSourceReferences } from "@workspace/workspace/ui/views/PracticeSourceReferences";

const source = { video_id: "video-one", video_title: "控制入门", chapter_id: "chapter-one", start_seconds: 200, end_seconds: 210, text: "以反馈组织控制系统。" };
const citation = (slots) => [{ id: "1", label: "原字幕", slots }];

describe("practice source references", () => {
  it("keeps one exact-compatible primary action and folds all detailed evidence behind one entry", () => {
    const onOpenCitationReference = vi.fn();
    const { container } = render(<PracticeSourceReferences citations={citation([source, { ...source, start_seconds: 214, end_seconds: 219, text: "后续说明。" }])} onOpenCitationReference={onOpenCitationReference} />);
    expect(container.querySelector("details, summary")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(2);
    const primary = screen.getByRole("button", { name: "回看出处 · 3:20", exact: true });
    fireEvent.click(primary);
    expect(onOpenCitationReference).toHaveBeenCalledExactlyOnceWith({ videoId: "video-one", chapterId: "chapter-one", seconds: 200, endSeconds: 210, matchedText: source.text });
    const disclosure = screen.getByRole("button", { name: "查看出处 · 2 处", expanded: false });
    expect(screen.getByText(source.text)).not.toBeVisible();
    fireEvent.click(disclosure);
    expect(screen.getByRole("list", { name: "引用片段" })).toBeVisible();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(source.text)).toBeVisible();
    expect(screen.getByText("后续说明。")).toBeVisible();
  });

  it("deduplicates only identical slots and never merges nearby times, different text or video identities", () => {
    const citations = [
      ...citation([source, { ...source }, { ...source, start_seconds: 201 }]),
      { id: "2", label: "再次引用", slots: [{ ...source }, { ...source, text: "同一时间另一段话。" }, { ...source, video_id: "video-two" }, { ...source, series_id: "other-series" }, { ...source, chapter_id: "chapter-two" }] },
    ];
    const original = JSON.stringify(citations);
    render(<PracticeSourceReferences citations={citations} onOpenCitationReference={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 6 处" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByText("3:21–3:30")).toBeVisible();
    expect(screen.getByText("同一时间另一段话。")).toBeVisible();
    expect(screen.getAllByText("视频 1 · 控制入门")).toHaveLength(4);
    expect(screen.getByText("视频 2 · 控制入门")).toBeVisible();
    expect(screen.getByText("视频 3 · 控制入门")).toBeVisible();
    expect(JSON.stringify(citations)).toBe(original);
  });

  it.each([undefined, null, -1, "200", Number.NaN, Number.POSITIVE_INFINITY])("retains unknown-time evidence without inventing a jump at %s", (startSeconds) => {
    const onOpenCitationReference = vi.fn();
    render(<PracticeSourceReferences citations={citation([{ ...source, start_seconds: startSeconds }])} onOpenCitationReference={onOpenCitationReference} />);
    expect(screen.queryByRole("button", { name: /回看出处/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 1 处" }));
    expect(screen.getByText(source.text)).toBeVisible();
    expect(screen.getByText("时间未提供")).toBeVisible();
    expect(screen.getByText("没有可核验的定位时间，暂不提供跳转。")).toBeVisible();
    expect(screen.queryByRole("button", { name: /定位到/ })).not.toBeInTheDocument();
    expect(onOpenCitationReference).not.toHaveBeenCalled();
  });

  it("keeps zero and fractional time exact while refusing malformed end times", () => {
    const onOpenCitationReference = vi.fn();
    render(<PracticeSourceReferences citations={citation([{ ...source, start_seconds: 0, end_seconds: null }, { ...source, start_seconds: 200.25, end_seconds: 100 }])} onOpenCitationReference={onOpenCitationReference} />);
    fireEvent.click(screen.getByRole("button", { name: "回看出处 · 0:00", exact: true }));
    expect(onOpenCitationReference).toHaveBeenLastCalledWith({ videoId: "video-one", chapterId: "chapter-one", seconds: 0, endSeconds: null, matchedText: source.text });
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 2 处" }));
    fireEvent.click(screen.getByRole("button", { name: "定位到 控制入门 · 3:20", exact: true }));
    expect(onOpenCitationReference).toHaveBeenLastCalledWith({ videoId: "video-one", chapterId: "chapter-one", seconds: 200.25, endSeconds: null, matchedText: source.text });
  });

  it("distinguishes same-time cross-video evidence and passes the selected reference unchanged", () => {
    const onOpenCitationReference = vi.fn();
    const second = { ...source, video_id: "video-two", video_title: "进阶课", chapter_id: "chapter-two", text: "另一个视频中的片段。" };
    render(<PracticeSourceReferences citations={citation([source, second])} onOpenCitationReference={onOpenCitationReference} />);
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 2 处" }));
    const selected = screen.getByRole("button", { name: "定位到 视频 2 · 进阶课 · 3:20–3:30" });
    expect(selected).toHaveAccessibleDescription(second.text);
    expect(selected.parentElement.closest("button")).toBeNull();
    fireEvent.click(selected);
    expect(onOpenCitationReference).toHaveBeenCalledExactlyOnceWith({ videoId: "video-two", chapterId: "chapter-two", seconds: 200, endSeconds: 210, matchedText: second.text });
  });

  it("chooses the first valid primary source without discarding earlier unlocated text", () => {
    render(<PracticeSourceReferences citations={citation([{ ...source, start_seconds: null, text: "未定位原文" }, source])} onOpenCitationReference={vi.fn()} />);
    expect(screen.getByRole("button", { name: "回看出处 · 3:20", exact: true })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 2 处" }));
    expect(within(screen.getAllByRole("listitem")[0]).getByText("未定位原文")).toBeVisible();
  });

  it("keeps references readable without a navigation handler or a usable video id", () => {
    const { rerender } = render(<PracticeSourceReferences citations={citation([source])} />);
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 1 处" }));
    expect(screen.getByText(source.text)).toBeVisible();
    expect(screen.queryByRole("button", { name: /定位到|回看出处/ })).not.toBeInTheDocument();
    rerender(<PracticeSourceReferences citations={citation([{ ...source, video_id: null }])} onOpenCitationReference={vi.fn()} />);
    expect(screen.getByText("来源缺少可用的视频定位信息，暂不提供跳转。")).toBeVisible();
    expect(screen.queryByRole("button", { name: /定位到|回看出处/ })).not.toBeInTheDocument();
  });

  it("restores focus on Escape and preserves explicit keyboard state", () => {
    render(<PracticeSourceReferences citations={citation([source])} onOpenCitationReference={vi.fn()} />);
    const disclosure = screen.getByRole("button", { name: "查看出处 · 1 处", expanded: false });
    fireEvent.click(disclosure);
    const reference = screen.getByRole("button", { name: /定位到/ });
    reference.focus();
    fireEvent.keyDown(reference, { key: "Escape" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(disclosure).toHaveFocus();
    expect(document.getElementById(disclosure.getAttribute("aria-controls"))).not.toBeVisible();
  });

  it("retains labelled citations with no slots but renders nothing for absent sources", () => {
    const { container, rerender } = render(<PracticeSourceReferences citations={[null, { id: "1", label: "来源尚未定位", slots: [] }]} onOpenCitationReference={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "查看出处 · 1 处" }));
    expect(screen.getByText("来源尚未定位")).toBeVisible();
    expect(screen.queryByRole("button", { name: /定位到|回看出处/ })).not.toBeInTheDocument();
    rerender(<PracticeSourceReferences citations={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
