import { useRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReadingGuide } from "@workspace/workspace/ui/shared/WorkspaceReadingGuide";

function Harness({ content = "body", selectionState = {}, ...props }) {
  const containerRef = useRef(null);
  return <><WorkspaceReadingGuide containerRef={containerRef} selectionState={selectionState} toolId="overview" {...props} />
    <div ref={containerRef}>{content === "body" ? <article data-reading-source-kind="structured_summary"><p data-reading-text>这是可以选取的正文。</p></article>
      : content === "editing" ? <textarea aria-label="未保存笔记" defaultValue="保留这个草稿" /> : null}</div></>;
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}]);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("in-context reading onboarding", () => {
  it("points at actual readable text without selecting, saving or changing it", async () => {
    const saveExcerpt = vi.fn();
    render(<Harness selectionState={{ saveExcerpt }} />);
    fireEvent.click(await screen.findByRole("button", { name: "指出可以选的正文" }));
    expect(screen.getByText("这是可以选取的正文。")).toHaveAttribute("data-reading-guide-target", "true");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
    expect(saveExcerpt).not.toHaveBeenCalled();
  });

  it("tells users to read an empty lesson first instead of pretending there is selectable text", async () => {
    render(<Harness content="empty" />);
    expect(screen.getByRole("status")).toHaveTextContent("本课还没有可摘录的正文");
    expect(screen.queryByRole("button", { name: "指出可以选的正文" })).not.toBeInTheDocument();
  });

  it("preserves an unfinished note and explains why selecting its editor cannot save an excerpt", async () => {
    render(<Harness content="editing" toolId="notes" />);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("引导不会替你保存草稿"));
    expect(screen.getByRole("textbox", { name: "未保存笔记" })).toHaveValue("保留这个草稿");
  });

  it("distinguishes waiting and read failure from an empty lesson", () => {
    const mounted = render(<Harness content="empty" loading />);
    expect(screen.getByRole("status")).toHaveTextContent("正在读取本课正文");
    mounted.rerender(<Harness content="empty" readError="unavailable" />);
    expect(screen.getByRole("status")).toHaveTextContent("先重试读取");
  });

  it("advances instructions only with actual selection and acknowledged save state", () => {
    const onOpenReadingMarks = vi.fn();
    const mounted = render(<Harness selectionState={{ selection: { quote: "正文" } }} onOpenReadingMarks={onOpenReadingMarks} />);
    expect(screen.getByRole("status")).toHaveTextContent("点屏幕下方的「保存摘录」");
    expect(onOpenReadingMarks).not.toHaveBeenCalled();
    mounted.rerender(<Harness selectionState={{ notice: "已保存", noticeKind: "excerpt" }} onOpenReadingMarks={onOpenReadingMarks} />);
    fireEvent.click(screen.getByRole("button", { name: "查看已保存" }));
    expect(onOpenReadingMarks).toHaveBeenCalledTimes(1);
  });

  it("can be dismissed without changing the selected source", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "结束本课摘录引导" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByText("这是可以选取的正文。")).toBeVisible();
  });

  it("finds the body once an exiting dialog releases its inert ancestor", async () => {
    const mounted = render(<div inert><Harness /></div>);
    expect(screen.queryByRole("button", { name: "指出可以选的正文" })).not.toBeInTheDocument();
    mounted.rerender(<div><Harness /></div>);
    expect(await screen.findByRole("button", { name: "指出可以选的正文" })).toBeVisible();
  });
});
