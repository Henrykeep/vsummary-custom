import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceKnowledgeCardsView } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <p>{content}</p> }));

const cards = Array.from({ length: 20 }, (_, index) => ({ id: `card-${index}`, title: index === 1 || index === 2 ? "同名知识点" : `知识点 ${index + 1}`,
  kind: "concept", summary: `第 ${index + 1} 张卡片的摘要`, details: `第 ${index + 1} 张完整说明，不能被目录筛掉。`, tags: ["完整内容"] }));
const tools = { knowledgeCards: { available: true, generated: true } };
const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

function renderCards(entries = cards, props = {}) {
  return render(<div data-testid="reader" style={{ height: 400, overflowY: "auto" }}>
    <WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: entries }} {...props} />
  </div>);
}

function giveReadingGeometry({ twoColumns = false } = {}) {
  const reader = screen.getByTestId("reader");
  const bounds = (top, height) => ({ x: 0, y: top, top, bottom: top + height, left: 0, right: 390, width: 390, height, toJSON() {} });
  reader.getBoundingClientRect = () => bounds(100, 400);
  screen.getByRole("navigation", { name: "卡片目录" }).getBoundingClientRect = () => bounds(100, 48);
  screen.getAllByRole("heading", { level: 3 }).forEach((heading, index) => {
    const row = twoColumns ? Math.floor(index / 2) : index;
    heading.getBoundingClientRect = () => bounds(180 + row * 500 - reader.scrollTop, 26);
  });
  return reader;
}

async function openDirectory() {
  const trigger = screen.getByRole("button", { name: "按标题定位卡片" });
  trigger.focus();
  fireEvent.click(trigger);
  return screen.findByRole("listbox", { name: "按标题定位卡片" });
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn(function ({ top }) { this.scrollTop = top; }) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollDescriptor);
  else delete HTMLElement.prototype.scrollTo;
});

describe("knowledge card directory navigates without hiding complete content", () => {
  it("does not scroll or take focus on initial render and keeps all twenty cards visible", () => {
    const { container } = renderCards();
    expect(screen.getByRole("navigation", { name: "卡片目录" })).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(20);
    expect(screen.getByText(cards[19].details)).toBeVisible();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
    expect(container).not.toContainElement(document.activeElement);
  });

  it("exposes complete, numbered duplicate titles and jumps to only the selected heading", async () => {
    renderCards();
    const reader = giveReadingGeometry();
    const listbox = await openDirectory();
    expect(within(listbox).getAllByRole("option")).toHaveLength(20);
    expect(within(listbox).getByRole("option", { name: "2 / 20 · 同名知识点" })).toBeVisible();
    fireEvent.click(within(listbox).getByRole("option", { name: "3 / 20 · 同名知识点" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "同名知识点" })[1]).toHaveFocus();
    expect(reader.scrollTop).toBe(1020);
    expect(screen.getAllByRole("article")).toHaveLength(20);
    expect(screen.getByText(cards[0].details)).toBeVisible();
    expect(screen.getByText(cards[19].details)).toBeVisible();
  });

  it("lets keyboard readers reach the last option and returns focus on Escape without moving content", async () => {
    renderCards();
    giveReadingGeometry();
    const listbox = await openDirectory();
    fireEvent.keyDown(document.activeElement, { key: "End" });
    expect(within(listbox).getByRole("option", { name: "20 / 20 · 知识点 20" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(screen.getByRole("button", { name: "按标题定位卡片" })).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
  });

  it("updates the current card on manual scroll without moving focus or issuing a new jump", async () => {
    renderCards();
    const reader = giveReadingGeometry();
    const copy = within(screen.getAllByRole("article")[5]).getByRole("button", { name: "复制" });
    copy.focus();
    reader.scrollTop = 2520;
    fireEvent.scroll(reader);
    await waitFor(() => expect(screen.getByRole("button", { name: "按标题定位卡片" })).toHaveTextContent("6 / 20 · 知识点 6"));
    expect(copy).toHaveFocus();
    expect(reader.scrollTop).toBe(2520);
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the explicitly chosen right-hand card active when the two-column row is unchanged", async () => {
    renderCards();
    const reader = giveReadingGeometry({ twoColumns: true });
    const listbox = await openDirectory();
    fireEvent.click(within(listbox).getByRole("option", { name: "4 / 20 · 知识点 4" }));
    fireEvent.scroll(reader);
    await waitFor(() => expect(screen.getByRole("button", { name: "按标题定位卡片" })).toHaveTextContent("4 / 20 · 知识点 4"));
    expect(screen.getByRole("heading", { name: "知识点 4" })).toHaveFocus();
  });

  it("refreshes same-id titles and content without replaying the previous explicit jump", async () => {
    const view = renderCards();
    const reader = giveReadingGeometry();
    const listbox = await openDirectory();
    fireEvent.click(within(listbox).getByRole("option", { name: "3 / 20 · 同名知识点" }));
    HTMLElement.prototype.scrollTo.mockClear();
    const copy = within(screen.getAllByRole("article")[2]).getByRole("button", { name: "复制" });
    copy.focus();
    const updated = cards.map((card, index) => index === 2 ? { ...card, title: "更新后的完整标题", details: "保留当前阅读位置的新正文。" } : card);
    view.rerender(<div data-testid="reader" style={{ height: 400, overflowY: "auto" }}>
      <WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: updated }} />
    </div>);
    expect(screen.getByRole("button", { name: "按标题定位卡片" })).toHaveTextContent("3 / 20 · 更新后的完整标题");
    expect(screen.getByText("保留当前阅读位置的新正文。")).toBeVisible();
    expect(reader.scrollTop).toBe(1020);
    expect(copy).toHaveFocus();
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled();
  });

  it("does not add a redundant directory to a single-card or empty state", () => {
    const view = renderCards([cards[0]]);
    expect(screen.queryByRole("navigation", { name: "卡片目录" })).not.toBeInTheDocument();
    view.rerender(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [] }} />);
    expect(screen.queryByRole("navigation", { name: "卡片目录" })).not.toBeInTheDocument();
    expect(screen.getByText("还没有可展示的卡片")).toBeVisible();
  });
});
