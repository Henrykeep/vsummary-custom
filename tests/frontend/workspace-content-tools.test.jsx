import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import tailwindConfig from "../../src/frontend/tailwind.config.js";
import { WorkspaceKnowledgeCardsView, buildCardMarkdown } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";
import { copyText } from "@workspace/workspace/ui/shared/clipboard";
import { buildNotePreview } from "@workspace/workspace/model/notePreview";
import { createNoteImageMarkerPattern } from "@workspace/workspace/model/noteImageMarkers";

const requireFrontend = createRequire(new NodeURL("../../src/frontend/package.json", import.meta.url));
const postcss = requireFrontend("postcss");
const tailwindcss = requireFrontend("tailwindcss");

vi.mock("@workspace/workspace/ui/shared/clipboard", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content }) => <div data-testid="note-markdown">{content}</div>,
}));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (path) => path } }),
}));

const card = {
  id: "sampling-card",
  kind: "concept",
  title: "采样率与可恢复性 NyquistShannonSamplingTheoremForBandLimitedSignals",
  summary: "采样频率需要高于信号最高频率的两倍，才能避免不同频率产生相同的离散采样结果。",
  details: "重建的前提是信号带限且采样过程满足约束。实际采集还需要在采样之前使用抗混叠滤波器限制输入带宽，不能只把采样频率调高就忽略输入噪声。".repeat(3),
  tags: ["采样", "信号处理"],
  keywords: ["奈奎斯特频率", "抗混叠滤波器"],
};
const tools = { knowledgeCards: { available: true, generated: true } };
const savedNote = {
  id: "sampling-note",
  title: "采样课程笔记",
  content: "原始采样笔记正文。",
  source: "agent",
  createdAt: "2026-11-20T01:00:00Z",
  version: 1,
};

function renderCards() {
  return render(
    <div style={{ width: "320px" }}>
      <WorkspaceKnowledgeCardsView tools={tools} knowledgeCards={{ cards: [card] }} />
    </div>,
  );
}

function renderNotes(content = savedNote.content, props = {}) {
  return render(<WorkspaceNotesView notes={{ notes: [{ ...savedNote, content }] }} {...props} />);
}

function notePreview() {
  const button = screen.getByRole("button", { name: /采样课程笔记/ });
  return button.querySelector(".workspace-note-preview");
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("knowledge cards in variable-width hosts", () => {
  it("owns a container and only uses its width to enable two columns", () => {
    renderCards();
    const article = screen.getByRole("article");
    const grid = article.parentElement;
    expect(grid.parentElement).toHaveClass("@container");
    expect(grid).toHaveClass("grid-cols-1", "@[760px]:grid-cols-2", "items-start");
    expect(grid).not.toHaveClass("xl:grid-cols-2");
  });

  it("allows long titles and card content to wrap without truncating the lecture", () => {
    renderCards();
    const title = screen.getByRole("heading", { name: card.title });
    expect(title.parentElement).toHaveClass("min-w-0");
    expect(screen.getByRole("article")).toHaveClass("[overflow-wrap:anywhere]");
    expect(screen.getByText(card.summary)).toBeInTheDocument();
    expect(screen.getByText(card.details)).toHaveTextContent(card.details);
    expect(title).not.toHaveClass("truncate", "line-clamp-1");
  });

  it("still copies the complete lecture, tags and keywords", async () => {
    renderCards();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith(buildCardMarkdown(card)));
    const copied = copyText.mock.calls[0][0];
    expect(copied).toContain(card.title);
    expect(copied).toContain(card.summary);
    expect(copied).toContain(card.details);
    expect(copied).toContain("- 标签：采样、信号处理");
    expect(copied).toContain("- 关键词：奈奎斯特频率、抗混叠滤波器");
  });
});

describe("readable note list previews", () => {
  it("counts the same two notes that it displays without duplicating records", () => {
    render(
      <WorkspaceNotesView notes={{ notes: [savedNote, { ...savedNote, id: "manual-note", title: "实验补充", source: "manual" }] }} />,
    );
    expect(screen.getByText("共 2 条记录")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByText("共 4 条记录")).not.toBeInTheDocument();
  });

  it("extracts readable headings, emphasis, links, task lists and table cells", () => {
    const content = [
      "## 采样条件",
      "",
      "**采样频率**应高于信号最高频率的两倍。",
      "",
      "对照 [Nyquist–Shannon](https://example.com/sampling?source=course) 与 `f_s`。",
      "",
      "- [x] 确认抗混叠滤波",
      "- [ ] 记录两次实验",
      "",
      "| 条件 | 结论 |",
      "| --- | --- |",
      "| 满足约束 | 可以重建 |",
    ].join("\n");
    renderNotes(content);
    expect(notePreview().textContent).toBe("采样条件 采样频率应高于信号最高频率的两倍。 对照 Nyquist–Shannon 与 f_s。 确认抗混叠滤波 记录两次实验 条件 结论 满足约束 可以重建");
  });

  it("removes supported screenshot tokens and retains surrounding explanations and captions", () => {
    renderNotes([
      "先确认输入。",
      "",
      "[[IMG:02:41]]",
      "",
      "图注：观察采样点。",
      "",
      "[[IMG:1:02:03.5]]",
      "",
      "再比较输出。 [[IMG:51.0]] [[IMG:51]] [[IMG:00:51.25]]",
    ].join("\n"));
    expect(notePreview().textContent).toBe("先确认输入。 图注：观察采样点。 再比较输出。");
  });

  it("omits raw HTML and image URLs while retaining readable captions and link labels", () => {
    renderNotes([
      "<div hidden>",
      "内部处理记录，不属于学习正文。",
      "</div>",
      "",
      "<!-- 检索调试记录 -->",
      "",
      "## 实验观察",
      "",
      "![采样点示意图](https://example.com/private/frame.jpg \"模型内部标题\")",
      "",
      "图注：两个信号的采样点重合。",
      "",
      "参见 [课程说明][course]。",
      "",
      "[course]: https://example.com/internal/reference \"内部链接元数据\"",
    ].join("\n"));
    expect(notePreview().textContent).toBe("实验观察 采样点示意图 图注：两个信号的采样点重合。 参见 课程说明。");
  });

  it("does not erase text that merely resembles an unsupported screenshot token", () => {
    renderNotes("用户原文 [[IMG:稍后补图]] 和 [[IMG:01:2]] 必须保留。");
    expect(notePreview().textContent).toBe("用户原文 [[IMG:稍后补图]] 和 [[IMG:01:2]] 必须保留。");
  });

  it("matches the existing Chinese bold compatibility while preserving escaped literal stars", () => {
    renderNotes(["**应用层：**ROS1。", "", String.raw`\*\*文字示例：\*\*ROS2。`].join("\n"));
    expect(notePreview().textContent).toBe("应用层：ROS1。 **文字示例：**ROS2。");
  });

  it("preserves the complete Markdown in the detail renderer and editable draft", async () => {
    const content = "## 采样条件\n\n**完整讲义**：先检查输入。\n\n[[IMG:02:41]]\n\n图注：比较采样结果。";
    const onUpdateNote = vi.fn().mockResolvedValue(true);
    renderNotes(content, { onUpdateNote });
    fireEvent.click(screen.getByRole("button", { name: /采样课程笔记/ }));
    expect(screen.getByTestId("note-markdown").textContent).toBe(content);
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const editor = screen.getByRole("textbox", { name: "笔记正文" });
    expect(editor).toHaveValue(content);
    const amended = `${content}\n\n我补充的实验结论。`;
    fireEvent.change(editor, { target: { value: amended } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(onUpdateNote).toHaveBeenCalledExactlyOnceWith(savedNote.id, { title: savedNote.title, content: amended, expectedVersion: 1 }));
  });
});

describe("note preview and shared image token contracts", () => {
  it("returns an empty preview for missing or blank note content", () => {
    for (const content of [undefined, null, 42, "", " \n\t"]) {
      expect(buildNotePreview(content)).toBe("");
    }
  });

  it("preserves code examples, literal punctuation and meaningful line breaks", () => {
    expect(buildNotePreview("C# 与 C++，`x < y`。\n\n第一步。  \n第二步。\n\n```text\n<strong>字面代码</strong>\n```"))
      .toBe("C# 与 C++，x < y。 第一步。 第二步。 <strong>字面代码</strong>");
  });

  it("creates the unchanged global grammar without sharing lastIndex between callers", () => {
    const first = createNoteImageMarkerPattern();
    const second = createNoteImageMarkerPattern();
    expect(first).not.toBe(second);
    expect(first.source).toBe(/\[\[IMG:(\d+(?::\d{2}){1,2}(?:\.\d+)?|\d+(?:\.\d+)?)\]\]/g.source);
    expect(first.flags).toBe("g");
    expect(first.exec("[[IMG:02:41]]")[1]).toBe("02:41");
    expect(first.lastIndex).toBeGreaterThan(0);
    expect(second.lastIndex).toBe(0);
    expect(second.exec("[[IMG:02:41]]")[1]).toBe("02:41");
  });

  it("keeps repeated previews independent of image-renderer regex state", () => {
    const content = "正文。 [[IMG:02:41]] 图注。";
    createNoteImageMarkerPattern().exec(content);
    expect(buildNotePreview(content)).toBe("正文。 图注。");
    expect(buildNotePreview(content)).toBe("正文。 图注。");
  });
});

describe("note editor keyboard focus", () => {
  it("only activates reading controls in the saved detail, with visible edit and delete actions", () => {
    const onReadingModeChange = vi.fn();
    renderNotes(savedNote.content, { onReadingModeChange });
    expect(onReadingModeChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: /采样课程笔记/ }));
    expect(screen.getByRole("heading", { level: 2, name: savedNote.title })).toBeVisible();
    expect(onReadingModeChange).toHaveBeenLastCalledWith(true);
    const edit = screen.getByRole("button", { name: "编辑" });
    expect(edit).toHaveTextContent("编辑");
    expect(screen.getByRole("button", { name: "删除笔记" })).toHaveTextContent("删除");
    fireEvent.click(edit);
    expect(onReadingModeChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onReadingModeChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "返回列表" }));
    expect(onReadingModeChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    { mode: "create", title: "新笔记标题", body: "新笔记正文" },
    { mode: "edit", title: "笔记标题", body: "笔记正文" },
  ])("provides explicit visible focus for both $mode fields", async ({ mode, title, body }) => {
    renderNotes();
    if (mode === "create") {
      fireEvent.click(screen.getByRole("button", { name: "记笔记" }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: /采样课程笔记/ }));
      fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    }
    const fields = [title, body].map((label) => screen.getByRole("textbox", { name: label }));
    for (const field of fields) {
      field.focus();
      expect(field).toHaveFocus();
      expect(field).toHaveClass("focus-visible:ring-2", "focus-visible:ring-accent/30");
    }
    const compiled = await postcss([
      tailwindcss({
        ...tailwindConfig,
        content: [{ raw: fields.map((field) => `<input class="${field.className}">`).join("\n"), extension: "html" }],
      }),
    ]).process("@tailwind utilities;", { from: undefined });
    const keyboardOffsetColors = [];
    compiled.root.walkDecls("--tw-ring-offset-color", (declaration) => {
      if (declaration.parent.selector?.endsWith(":focus-visible")) {
        keyboardOffsetColors.push(declaration.value);
      }
    });
    expect(keyboardOffsetColors).toContain("rgb(var(--surface))");
    for (const field of fields) {
      expect(field).toHaveClass("focus-visible:ring-offset-[rgb(var(--surface))]");
    }
  });
});

describe("original Markdown screenshot rendering", () => {
  it("renders existing timestamp forms and seeks only through the explicit source action", async () => {
    const { WorkspaceMarkdownMessage } = await vi.importActual("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage");
    const onSeek = vi.fn();
    render(
      <WorkspaceMarkdownMessage
        content={"**完整正文**。\n\n[[IMG:02:41]]\n\n[[IMG:1:02:03.5]]\n\n[[IMG:51.0]]\n\n[[IMG:51]]\n\n[[IMG:00:51.25]]\n\n图注：对照原始采样。"}
        noteImageContext={{ seriesId: "series/1", videoId: "video 1", durationSeconds: 5000 }}
        onSeek={onSeek}
      />,
    );
    expect(screen.getByText("完整正文").tagName).toBe("STRONG");
    expect(screen.getByText("图注：对照原始采样。")).toBeInTheDocument();
    expect(screen.getAllByRole("img").map((image) => image.getAttribute("src"))).toEqual([
      "/api/videos/series%2F1/video%201/frames/161.jpg",
      "/api/videos/series%2F1/video%201/frames/3723.5.jpg",
      "/api/videos/series%2F1/video%201/frames/51.jpg",
      "/api/videos/series%2F1/video%201/frames/51.jpg",
      "/api/videos/series%2F1/video%201/frames/51.25.jpg",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "放大图片：视频画面（02:41）" }));
    expect(screen.getByRole("dialog", { name: "图片预览" })).toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭图片预览" }));
    fireEvent.click(screen.getAllByRole("button", { name: "回看对应片段" })[0]);
    expect(onSeek).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seconds: 161 }));
  });

  it("keeps the existing out-of-duration error instead of requesting an invalid image", async () => {
    const { WorkspaceMarkdownMessage } = await vi.importActual("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage");
    render(
      <WorkspaceMarkdownMessage
        content={"原始正文。\n\n[[IMG:00:51]]"}
        noteImageContext={{ seriesId: "series", videoId: "video", durationSeconds: 50 }}
      />,
    );
    expect(screen.getByText("原始正文。")).toBeInTheDocument();
    expect(screen.getByText(/此处插图不可用：\[\[IMG:00:51\]\] 超出视频时长/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
