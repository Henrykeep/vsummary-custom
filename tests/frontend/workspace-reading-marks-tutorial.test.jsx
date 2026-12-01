import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReadingMarksTutorial } from "@workspace/workspace/ui/views/WorkspaceReadingMarksTutorial";

const forbiddenRuntime = vi.hoisted(() => vi.fn());
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: forbiddenRuntime }));

const EXAMPLE_TEXT = "把值得记住的一段留下来，复习时就能带着出处回看。";
let forbiddenFetch;
let storageSpies;
let externalNodes;

function installRange(range, eventName = "pointerup") {
  act(() => {
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (eventName) fireEvent(document, new Event(eventName, { bubbles: true }));
  });
}

function selectExampleText(startOffset = 0, endOffset = EXAMPLE_TEXT.length, eventName = "pointerup", example = screen.getByLabelText("示例正文")) {
  const range = document.createRange();
  range.setStart(example.firstChild, startOffset);
  range.setEnd(example.firstChild, endOffset);
  installRange(range, eventName);
  return range;
}

function externalText(text = "这不是教学示例正文") {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  document.body.append(paragraph);
  externalNodes.push(paragraph);
  return paragraph;
}

function moveToStep(step) {
  if (step === "select") return;
  fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
  if (step === "save") return;
  fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
  if (step === "review") return;
  fireEvent.click(screen.getByRole("button", { name: "回看示例原文" }));
}

beforeEach(() => {
  externalNodes = [];
  window.getSelection().removeAllRanges();
  forbiddenRuntime.mockReset().mockImplementation(() => { throw new Error("Tutorial must not use workspace API, AI or runtime state."); });
  forbiddenFetch = vi.fn(() => { throw new Error("Tutorial must not make a network request."); });
  vi.stubGlobal("fetch", forbiddenFetch);
  storageSpies = ["getItem", "setItem", "removeItem", "clear", "key"].map((method) =>
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error("Tutorial must not read or write storage."); }));
  storageSpies.push(vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Tutorial must not access localStorage."); }));
  storageSpies.push(vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("Tutorial must not access sessionStorage."); }));
});

afterEach(() => {
  try {
    cleanup();
    window.getSelection().removeAllRanges();
    externalNodes.forEach((element) => element.remove());
    expect(forbiddenFetch).not.toHaveBeenCalled();
    expect(forbiddenRuntime).not.toHaveBeenCalled();
    storageSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("reading marks tutorial memory sandbox", () => {
  it("starts with only the first next step and a persistent teaching-only label", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const tutorial = screen.getByRole("region", { name: "摘录与书签教学练习" });
    expect(tutorial).toHaveAttribute("data-reading-ui");
    expect(screen.getByText("教学示例 · 不会写入课程")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3 · 选中示例正文");
    expect(screen.getByLabelText("示例正文")).toHaveTextContent(EXAMPLE_TEXT);
    expect(screen.getByRole("button", { name: "选中这句示例" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "保存示例摘录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "回看示例原文" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
  });

  it("requires selection, explicit example save, and explicit source review before completion", () => {
    const onStartReading = vi.fn();
    const onClose = vi.fn();
    render(<WorkspaceReadingMarksTutorial onStartReading={onStartReading} startReadingLabel="去本课原文试试" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    expect(screen.getByRole("status")).toHaveTextContent("2 / 3 · 保存示例摘录");
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
    expect(screen.queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
    expect(screen.getByText("教学示例 · 不会写入课程")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    const card = screen.getByRole("region", { name: "示例收藏卡" });
    expect(card.querySelector("blockquote")).toHaveTextContent(EXAMPLE_TEXT);
    expect(within(card).getByText("仅本次练习")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("3 / 3 · 回看示例原文");
    expect(screen.getByRole("button", { name: "回看示例原文" })).toHaveFocus();
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去本课原文试试" })).not.toBeInTheDocument();
    expect(onStartReading).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "回看示例原文" }));
    expect(screen.getByRole("status")).toHaveTextContent("示例练习完成");
    expect(screen.getByText("回看的示例原文")).toBeVisible();
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toHaveTextContent(EXAMPLE_TEXT);
    expect(screen.queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    expect(screen.getByText("教学示例 · 不会写入课程")).toBeVisible();
    expect(screen.queryByText(/^摘录已保存$|^书签已保存$|^保存成功$/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "去本课原文试试" })).toHaveFocus();
    expect(onStartReading).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "去本课原文试试" }));
    expect(onStartReading).toHaveBeenCalledExactlyOnceWith();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("captures the actual partial native Range rather than substituting the whole sentence", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const quote = "值得记住的一段";
    const startOffset = EXAMPLE_TEXT.indexOf(quote);
    selectExampleText(startOffset, startOffset + quote.length);
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toHaveTextContent(quote);
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    expect(screen.getByLabelText("示例收藏卡").querySelector("blockquote").textContent).toBe(quote);
    fireEvent.click(screen.getByRole("button", { name: "回看示例原文" }));
    const example = screen.getByLabelText("示例正文");
    expect(example).toHaveTextContent(EXAMPLE_TEXT);
    expect(example.querySelector("mark").textContent).toBe(quote);
  });

  it("rehearses a bookmark using the real action labels and returns to its selected position", () => {
    const onStartReading = vi.fn();
    render(<WorkspaceReadingMarksTutorial onStartReading={onStartReading} startReadingLabel="去本课原文试试" />);
    expect(screen.getByRole("button", { name: "摘录 · 留原文" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "书签 · 记位置" }));
    expect(screen.getByRole("button", { name: "书签 · 记位置" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/书签记住想返回的位置，也要先选中文字/)).toBeVisible();
    expect(screen.getByRole("button", { name: "选中这句示例" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "存为书签" })).not.toBeInTheDocument();
    selectExampleText(1, 8);
    expect(screen.getByRole("button", { name: "存为书签" })).toHaveFocus();
    expect(screen.getByText(/会记录出处，并保留选中文字帮助定位/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "存为书签" }));
    const card = screen.getByRole("region", { name: "示例书签卡" });
    expect(within(card).getByText("仅本次练习")).toBeVisible();
    expect(card.querySelector("blockquote").textContent).toBe(EXAMPLE_TEXT.slice(1, 8));
    expect(within(card).getByText("真实保存后，点「查看已保存」，再在列表里点「回看来源」。")).toBeVisible();
    expect(screen.queryByText(/^书签已保存$|^保存成功$/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "回看来源" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "回看来源" }));
    expect(screen.getByRole("status")).toHaveTextContent("示例练习完成");
    expect(screen.getByText("书签返回的位置")).toBeVisible();
    expect(screen.getByLabelText("示例正文").querySelector("mark").textContent).toBe(EXAMPLE_TEXT.slice(1, 8));
    expect(screen.getByText(/以后也能从「摘录与书签」找到它/)).toBeVisible();
    expect(screen.getByRole("button", { name: "去本课原文试试" })).toHaveFocus();
    expect(onStartReading).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "去本课原文试试" }));
    expect(onStartReading).toHaveBeenCalledExactlyOnceWith();
  });

  it("resets the local rehearsal when switching types without retaining a captured selection", () => {
    render(<WorkspaceReadingMarksTutorial />);
    selectExampleText(1, 8);
    fireEvent.click(screen.getByRole("button", { name: "书签 · 记位置" }));
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(window.getSelection().toString()).toBe("");
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    fireEvent.click(screen.getByRole("button", { name: "存为书签" }));
    expect(screen.getByRole("region", { name: "示例书签卡" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "摘录 · 留原文" }));
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByRole("region", { name: "示例书签卡" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存示例摘录" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
  });

  it("replays the bookmark path rather than silently switching back to excerpts", () => {
    render(<WorkspaceReadingMarksTutorial />);
    fireEvent.click(screen.getByRole("button", { name: "书签 · 记位置" }));
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    fireEvent.click(screen.getByRole("button", { name: "存为书签" }));
    fireEvent.click(screen.getByRole("button", { name: "回看来源" }));
    fireEvent.click(screen.getByRole("button", { name: "再练一次" }));
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.getByRole("button", { name: "书签 · 记位置" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "选中这句示例" }));
    expect(screen.getByRole("button", { name: "存为书签" })).toHaveFocus();
  });

  it("blocks bookmark selection and every action while disabled", () => {
    const onStartReading = vi.fn();
    const mounted = render(<WorkspaceReadingMarksTutorial onStartReading={onStartReading} />);
    fireEvent.click(screen.getByRole("button", { name: "书签 · 记位置" }));
    mounted.rerender(<WorkspaceReadingMarksTutorial enabled={false} onStartReading={onStartReading} />);
    selectExampleText(1, 8);
    for (const button of screen.getAllByRole("button")) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByRole("button", { name: "存为书签" })).not.toBeInTheDocument();
    expect(onStartReading).not.toHaveBeenCalled();
  });

  it("waits for pointer release so a drag does not freeze at its first character", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const example = screen.getByLabelText("示例正文");
    fireEvent.pointerDown(example, { pointerType: "mouse" });
    selectExampleText(0, 1, "selectionchange", example);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByRole("button", { name: "保存示例摘录" })).not.toBeInTheDocument();
    selectExampleText(0, 12, "selectionchange", example);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    fireEvent.pointerUp(example, { pointerType: "mouse" });
    expect(screen.getByRole("status")).toHaveTextContent("2 / 3");
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    expect(screen.getByLabelText("示例收藏卡").querySelector("blockquote").textContent).toBe(EXAMPLE_TEXT.slice(0, 12));
  });

  it.each(["pointerup", "keyup"])("also detects a contained native Range on %s without a selectionchange event", (eventName) => {
    render(<WorkspaceReadingMarksTutorial />);
    selectExampleText(1, 8, null);
    fireEvent(document, new Event(eventName, { bubbles: true }));
    expect(screen.getByRole("status")).toHaveTextContent("2 / 3");
    expect(screen.getByLabelText("示例正文").querySelector("mark").textContent).toBe(EXAMPLE_TEXT.slice(1, 8));
  });

  it("does not confirm a keyboard selection until Shift is released", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const example = screen.getByLabelText("示例正文");
    selectExampleText(0, 1, "selectionchange", example);
    fireEvent.keyUp(example, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    selectExampleText(0, 9, "selectionchange", example);
    fireEvent.keyUp(example, { key: "Shift", shiftKey: false });
    expect(screen.getByRole("status")).toHaveTextContent("2 / 3");
    expect(screen.getByLabelText("示例正文").querySelector("mark").textContent).toBe(EXAMPLE_TEXT.slice(0, 9));
  });

  it("supports the explicit sentence fallback after a touch interaction", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const button = screen.getByRole("button", { name: "选中这句示例" });
    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.pointerUp(button, { pointerType: "touch" });
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
    expect(screen.getByLabelText("示例正文").querySelector("mark").textContent).toBe(EXAMPLE_TEXT);
  });

  it("keeps the fallback as a keyboard-focusable native button", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const button = screen.getByRole("button", { name: "选中这句示例" });
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveFocus();
    fireEvent.click(button, { detail: 0 });
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
  });

  it("does not advance for a collapsed selection", () => {
    render(<WorkspaceReadingMarksTutorial />);
    selectExampleText(4, 4);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByRole("button", { name: "保存示例摘录" })).not.toBeInTheDocument();
  });

  it("does not advance when there is no native range", () => {
    render(<WorkspaceReadingMarksTutorial />);
    fireEvent.pointerUp(document);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects whitespace-only text even inside the example", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const example = screen.getByLabelText("示例正文");
    const whitespace = document.createTextNode("   \t ");
    example.append(whitespace);
    const range = document.createRange();
    range.selectNodeContents(whitespace);
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByRole("button", { name: "保存示例摘录" })).not.toBeInTheDocument();
  });

  it("rejects an otherwise valid range outside the teaching example", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const outside = externalText();
    const range = document.createRange();
    range.selectNodeContents(outside);
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects a range entering the example from outside", () => {
    const before = externalText("外部文字");
    render(<WorkspaceReadingMarksTutorial />);
    const example = screen.getByLabelText("示例正文");
    const range = document.createRange();
    range.setStart(before.firstChild, 0);
    range.setEnd(example.firstChild, 5);
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects a range leaving the example into outside text", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const example = screen.getByLabelText("示例正文");
    const after = externalText("外部文字");
    const range = document.createRange();
    range.setStart(example.firstChild, 3);
    range.setEnd(after.firstChild, 3);
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects instructional text inside the tutorial but outside the example paragraph", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const heading = screen.getByText("先练一次，学会摘录与书签");
    const range = document.createRange();
    range.selectNodeContents(heading);
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects paragraph-node selection whose range boundaries are outside the example", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const range = document.createRange();
    range.selectNode(screen.getByLabelText("示例正文"));
    installRange(range);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("rejects multiple native ranges rather than combining unrelated selections", () => {
    render(<WorkspaceReadingMarksTutorial />);
    const selection = window.getSelection();
    vi.spyOn(selection, "rangeCount", "get").mockReturnValue(2);
    fireEvent.pointerUp(document);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it.each(["select", "save", "review", "completed"])("blocks every button and native progression when disabled in %s", (step) => {
    const onStartReading = vi.fn();
    const onClose = vi.fn();
    const mounted = render(<WorkspaceReadingMarksTutorial onStartReading={onStartReading} onClose={onClose} />);
    moveToStep(step);
    const previousStatus = screen.getByRole("status").textContent;
    mounted.rerender(<WorkspaceReadingMarksTutorial enabled={false} onStartReading={onStartReading} onClose={onClose} />);
    const buttons = screen.getAllByRole("button");
    buttons.forEach((button) => {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    });
    if (step === "select") selectExampleText(0, 8);
    expect(screen.getByRole("status").textContent).toBe(previousStatus);
    expect(onStartReading).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("preserves the in-memory step while disabled and focuses its next action when re-enabled", () => {
    const mounted = render(<WorkspaceReadingMarksTutorial />);
    moveToStep("save");
    mounted.rerender(<WorkspaceReadingMarksTutorial enabled={false} />);
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toBeDisabled();
    mounted.rerender(<WorkspaceReadingMarksTutorial enabled />);
    expect(screen.getByRole("status")).toHaveTextContent("2 / 3");
    expect(screen.getByRole("button", { name: "保存示例摘录" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    expect(screen.getByRole("status")).toHaveTextContent("3 / 3");
  });

  it("replays from an empty local state and can save a different partial quote", () => {
    render(<WorkspaceReadingMarksTutorial />);
    moveToStep("completed");
    fireEvent.click(screen.getByRole("button", { name: "再练一次" }));
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.getByRole("button", { name: "选中这句示例" })).toHaveFocus();
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toBeNull();
    expect(screen.queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
    selectExampleText(13, 19);
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    expect(screen.getByLabelText("示例收藏卡").querySelector("blockquote").textContent).toBe(EXAMPLE_TEXT.slice(13, 19));
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
  });

  it("does not restore an example collection after unmounting and remounting", () => {
    const mounted = render(<WorkspaceReadingMarksTutorial />);
    moveToStep("review");
    expect(screen.getByLabelText("示例收藏卡")).toBeVisible();
    mounted.unmount();
    render(<WorkspaceReadingMarksTutorial />);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
    expect(screen.queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    expect(screen.getByLabelText("示例正文").querySelector("mark")).toBeNull();
  });

  it.each(["select", "save", "review"])("offers an explicit skip from %s without closing or claiming completion", (step) => {
    const onStartReading = vi.fn(() => false);
    const onClose = vi.fn();
    render(<WorkspaceReadingMarksTutorial onStartReading={onStartReading} onClose={onClose} />);
    moveToStep(step);
    const previousStatus = screen.getByRole("status").textContent;
    expect(onStartReading).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "直接去课程" }));
    expect(onStartReading).toHaveBeenCalledExactlyOnceWith();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(previousStatus);
    expect(screen.queryByText("示例练习完成")).not.toBeInTheDocument();
  });

  it("calls only the explicit close callback when closing the exercise", () => {
    const onClose = vi.fn();
    const onStartReading = vi.fn();
    render(<WorkspaceReadingMarksTutorial onClose={onClose} onStartReading={onStartReading} />);
    fireEvent.click(screen.getByRole("button", { name: "关闭练习" }));
    expect(onClose).toHaveBeenCalledExactlyOnceWith();
    expect(onStartReading).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("1 / 3");
  });

  it("lets the outer surface handle Escape without consuming it or invoking callbacks", () => {
    const onClose = vi.fn();
    const onStartReading = vi.fn();
    const outerKeyDown = vi.fn();
    render(<div onKeyDown={outerKeyDown}><WorkspaceReadingMarksTutorial onClose={onClose} onStartReading={onStartReading} /></div>);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    fireEvent(screen.getByRole("button", { name: "选中这句示例" }), event);
    expect(outerKeyDown).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(onStartReading).not.toHaveBeenCalled();
  });

  it("hides unavailable navigation and close actions and focuses replay after completion", () => {
    render(<WorkspaceReadingMarksTutorial />);
    expect(screen.queryByRole("button", { name: "直接去课程" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关闭练习" })).not.toBeInTheDocument();
    moveToStep("completed");
    expect(screen.queryByRole("button", { name: "去课程里试试" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再练一次" })).toHaveFocus();
  });

  it("keeps two tutorial instances separate when a document-level selection changes", () => {
    render(<div><WorkspaceReadingMarksTutorial /><WorkspaceReadingMarksTutorial /></div>);
    const [firstTutorial, secondTutorial] = screen.getAllByRole("region", { name: "摘录与书签教学练习" });
    const firstExample = within(firstTutorial).getByLabelText("示例正文");
    selectExampleText(1, 8, "pointerup", firstExample);
    expect(within(firstTutorial).getByRole("status")).toHaveTextContent("2 / 3");
    expect(within(secondTutorial).getByRole("status")).toHaveTextContent("1 / 3");
    fireEvent.click(within(firstTutorial).getByRole("button", { name: "保存示例摘录" }));
    expect(within(firstTutorial).getByLabelText("示例收藏卡").querySelector("blockquote").textContent).toBe(EXAMPLE_TEXT.slice(1, 8));
    expect(within(secondTutorial).queryByLabelText("示例收藏卡")).not.toBeInTheDocument();
    fireEvent.click(within(secondTutorial).getByRole("button", { name: "选中这句示例" }));
    expect(within(firstTutorial).getByRole("status")).toHaveTextContent("3 / 3");
    expect(within(secondTutorial).getByRole("status")).toHaveTextContent("2 / 3");
  });

  it("does not replace the captured example quote with a later outside selection", () => {
    render(<WorkspaceReadingMarksTutorial />);
    selectExampleText(1, 8);
    const outside = externalText();
    const range = document.createRange();
    range.selectNodeContents(outside);
    installRange(range);
    fireEvent.click(screen.getByRole("button", { name: "保存示例摘录" }));
    expect(screen.getByLabelText("示例收藏卡").querySelector("blockquote").textContent).toBe(EXAMPLE_TEXT.slice(1, 8));
  });
});
