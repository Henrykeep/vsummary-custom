function normalizeImagePlaceholder(value) {
  let normalized = value.trim();
  for (let pass = 0; pass < 4; pass += 1) {
    try {
      const decoded = decodeURIComponent(normalized);
      if (decoded === normalized) break;
      normalized = decoded;
    } catch { break; }
  }
  const wrapper = /^(?:url\s*[:：]?\s*)?[（(]([\s\S]*)[）)]$/i.exec(normalized);
  if (wrapper) normalized = wrapper[1];
  if (normalized.startsWith("<") && normalized.endsWith(">")) normalized = normalized.slice(1, -1);
  return normalized.replace(/[\s_-]+/g, "").toLowerCase();
}

const IMAGE_PLACEHOLDERS = new Set([
  "此处不插入图片标记", "此处不插入图片", "这里不插入图片", "不插入图片标记",
  "此处插入图片", "这里插入图片", "图片占位符", "图片地址", "图片链接",
  "placeholder", "image_placeholder", "insert_image_here", "your_image_url",
].map(normalizeImagePlaceholder));

function isImagePlaceholder(url) {
  if (typeof url !== "string") return false;
  return IMAGE_PLACEHOLDERS.has(normalizeImagePlaceholder(url));
}

export function remarkOmitImagePlaceholders() {
  return (tree) => {
    const definitions = new Map();
    function collectDefinitions(node) {
      if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
      node.children?.forEach(collectDefinitions);
    }
    collectDefinitions(tree);
    function prune(node) {
      if (!Array.isArray(node.children)) return;
      node.children = node.children.filter((child) => {
        const url = child.type === "image" ? child.url : child.type === "imageReference" ? definitions.get(child.identifier) : null;
        if (isImagePlaceholder(url)) return false;
        prune(child);
        return child.type !== "paragraph" || child.children.length > 0;
      });
    }
    prune(tree);
  };
}
