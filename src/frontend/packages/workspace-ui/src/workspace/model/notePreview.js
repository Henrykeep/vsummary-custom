import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { remarkRepairBoldDelimiterFlanking } from "./markdownBoldCompat";
import { createNoteImageMarkerPattern } from "./noteImageMarkers";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkRepairBoldDelimiterFlanking);
const BLOCK_CONTAINERS = new Set(["root", "blockquote", "list", "listItem", "table", "tableRow"]);

function previewText(node) {
  if (node.type === "break") {
    return " ";
  }
  if (Array.isArray(node.children)) {
    return node.children.map(previewText).join(BLOCK_CONTAINERS.has(node.type) ? " " : "");
  }
  return toString(node, { includeHtml: false });
}

export function buildNotePreview(content) {
  if (typeof content !== "string" || !content.trim()) {
    return "";
  }
  const tree = parser.runSync(parser.parse(content), { value: content });
  return previewText(tree)
    .replace(createNoteImageMarkerPattern(), " ")
    .replace(/\s+/g, " ")
    .trim();
}
