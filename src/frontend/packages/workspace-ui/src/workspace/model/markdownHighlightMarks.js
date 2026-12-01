const HIGHLIGHT_PATTERN = /==((?:(?!==)[^\r\n])+?)==/g;
const SKIP_PARENTS = new Set(["code", "inlineCode", "math", "inlineMath", "link", "linkReference", "definition"]);

function transformChildren(node) {
  if (!node || !Array.isArray(node.children) || SKIP_PARENTS.has(node.type)) {
    return;
  }
  const nextChildren = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("==")) {
      let cursor = 0;
      HIGHLIGHT_PATTERN.lastIndex = 0;
      let match;
      let matched = false;
      while ((match = HIGHLIGHT_PATTERN.exec(child.value)) !== null) {
        matched = true;
        if (match.index > cursor) {
          nextChildren.push({ type: "text", value: child.value.slice(cursor, match.index) });
        }
        nextChildren.push({
          type: "workspaceHighlight",
          data: {
            hName: "mark",
            hProperties: { className: ["workspace-md-highlight"] },
          },
          children: [{ type: "text", value: match[1] }],
        });
        cursor = match.index + match[0].length;
      }
      if (!matched) {
        nextChildren.push(child);
      } else if (cursor < child.value.length) {
        nextChildren.push({ type: "text", value: child.value.slice(cursor) });
      }
      continue;
    }
    transformChildren(child);
    nextChildren.push(child);
  }
  node.children = nextChildren;
}

export function remarkHighlightMarks() {
  return (tree) => {
    transformChildren(tree);
  };
}
