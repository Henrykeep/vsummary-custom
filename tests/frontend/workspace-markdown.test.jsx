import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { remarkRepairBoldDelimiterFlanking } from "@workspace/workspace/model/markdownBoldCompat";
import { remarkCitationLinks } from "@workspace/workspace/model/markdownCitations";

function collectNodes(node, type, matches = []) {
  if (node.type === type) {
    matches.push(node);
  }
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => collectNodes(child, type, matches));
  }
  return matches;
}

function textContent(node) {
  if (node.type === "text" || node.type === "inlineCode") {
    return node.value;
  }
  return Array.isArray(node.children) ? node.children.map(textContent).join("") : "";
}

function transformParagraph(children) {
  const tree = {
    type: "root",
    children: [{ type: "paragraph", children }],
  };
  remarkRepairBoldDelimiterFlanking()(tree);
  return tree;
}

describe("markdown bold compatibility", () => {
  function parse(source) {
    const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkRepairBoldDelimiterFlanking);
    return processor.runSync(processor.parse(source), { value: source });
  }

  it("repairs actual parser output while preserving explicitly escaped stars", () => {
    expect(collectNodes(parse("**应用层：**ROS1"), "strong")).toHaveLength(1);
    for (const source of [String.raw`\*\*应用层：\*\*ROS1`, "&#42;&#42;应用层：&#42;&#42;ROS1"]) {
      const tree = parse(source);
      expect(collectNodes(tree, "strong")).toHaveLength(0);
      expect(textContent(tree)).toBe("**应用层：**ROS1");
    }
  });

  it("keeps code, math, tables and incomplete streaming delimiters intact", () => {
    const tree = parse("`**代码：**ROS1`\n\n```js\n**应用层：**ROS1\n```\n\n$x^2$\n\n| 项目 | 内容 |\n| --- | --- |\n| **层：**ROS | 内容 |\n\n**还没完成");
    expect(collectNodes(tree, "inlineCode")[0].value).toBe("**代码：**ROS1");
    expect(collectNodes(tree, "code")[0].value).toBe("**应用层：**ROS1");
    expect(collectNodes(tree, "inlineMath")[0].value).toBe("x^2");
    expect(collectNodes(tree, "table")).toHaveLength(1);
    expect(collectNodes(tree, "strong")).toHaveLength(1);
    expect(textContent(tree)).toContain("**还没完成");
  });

  it("repairs Chinese punctuation directly followed by text", () => {
    const tree = transformParagraph([
      { type: "text", value: "**应用层：**ROS1 依赖 Master 管理节点；ROS2 不再设置 Master。" },
    ]);
    const strongNodes = collectNodes(tree, "strong");

    expect(strongNodes).toHaveLength(1);
    expect(textContent(strongNodes[0])).toBe("应用层：");
    expect(textContent(tree)).toBe("应用层：ROS1 依赖 Master 管理节点；ROS2 不再设置 Master。");
  });

  it("keeps valid bold syntax and code spans unchanged", () => {
    const boldNode = {
      type: "strong",
      children: [{ type: "text", value: "应用层：" }],
    };
    const codeNode = { type: "inlineCode", value: "**应用层：**ROS1" };
    const tree = transformParagraph([
      boldNode,
      { type: "text", value: " ROS1 依赖 Master。" },
      codeNode,
    ]);
    const strongNodes = collectNodes(tree, "strong");
    const codeNodes = collectNodes(tree, "inlineCode");

    expect(strongNodes).toHaveLength(1);
    expect(strongNodes[0]).toBe(boldNode);
    expect(textContent(strongNodes[0])).toBe("应用层：");
    expect(codeNodes).toHaveLength(1);
    expect(codeNodes[0]).toBe(codeNode);
  });
});

describe("Markdown citation links", () => {
  it("preserves plain ASCII indexing and nested brackets while linking prose citations", () => {
    const source = "arr[7] fn()[7] name_[7] [[7]] ![7] [7]suffix 文本[7]。 English sentence [7]. [7][8]";
    const processor = unified().use(remarkParse).use(remarkCitationLinks, { citationIds: ["7", "8"] });
    const tree = processor.runSync(processor.parse(source), { value: source });
    expect(collectNodes(tree, "link").map((node) => node.url)).toEqual(["#citation-7", "#citation-7", "#citation-7", "#citation-8"]);
    for (const literal of ["arr[7]", "fn()[7]", "name_[7]", "[[7]]", "![7]", "[7]suffix"]) expect(textContent(tree)).toContain(literal);
  });

  it("links citations without rewriting code, existing links, math or escaped literals", () => {
    const source = "文字[1]。`array[1]`。 [1](https://example.com)\n\n```js\narray[1]\n```\n\n$x[1]$\n\n\\[1\\]";
    const processor = unified().use(remarkParse).use(remarkMath).use(remarkCitationLinks, { citationIds: ["1"] });
    const tree = processor.runSync(processor.parse(source), { value: source });
    expect(collectNodes(tree, "link").map((node) => node.url)).toEqual(["#citation-1", "https://example.com"]);
    expect(collectNodes(tree, "inlineCode")[0].value).toBe("array[1]");
    expect(collectNodes(tree, "code")[0].value).toBe("array[1]");
    expect(collectNodes(tree, "inlineMath")[0].value).toBe("x[1]");
    expect(textContent(tree)).toContain("[1]");
  });

  it("drops unknown ids only from a contiguous citation cluster", () => {
    const source = "正文[7][220][221][222][223]。独立编号[9]保留。";
    const processor = unified().use(remarkParse).use(remarkCitationLinks, { citationIds: ["7"] });
    const tree = processor.runSync(processor.parse(source), { value: source });

    expect(collectNodes(tree, "link").map((node) => node.url)).toEqual(["#citation-7"]);
    expect(textContent(tree)).toContain("正文7。独立编号[9]保留。");
  });
});
