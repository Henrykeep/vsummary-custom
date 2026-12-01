export async function learningContentVersion(content) {
  if (!globalThis.crypto?.subtle) throw new Error("浏览器暂不能校验正文版本，阅读位置尚未保存；请使用本机安全地址打开课程。");
  const bytes = new TextEncoder().encode(typeof content === "string" ? content : JSON.stringify(content));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return `sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function resolveLearningReadingPosition(position, items, contentVersion, sourceVersion) {
  if (!position || !items.length || !contentVersion) return { item: null, changed: false, offsetRatio: 0 };
  const sameVersion = position.content_version === contentVersion && position.source_version === sourceVersion;
  const exact = sameVersion ? items.find((item) => item.id === position.anchor_id) : null;
  const named = items.find((item) => item.label === position.anchor_label);
  const item = exact ?? named ?? items[Math.min(Math.max(0, position.ordinal ?? 0), items.length - 1)];
  return { item, changed: !sameVersion || !exact, offsetRatio: sameVersion && exact ? position.offset_ratio ?? 0 : 0 };
}

export function createLearningReadingPosition(item, items, element, container, contentVersion, nextElement = null) {
  const containerTop = container?.getBoundingClientRect().top ?? 0;
  const offset = element ? Math.max(0, containerTop - element.getBoundingClientRect().top) : 0;
  return { anchor_id: item.id, anchor_label: item.label, ordinal: Math.max(0, items.findIndex((entry) => entry.id === item.id)),
    offset_ratio: Math.min(1, offset / sectionHeight(element, nextElement)), content_version: contentVersion };
}

export function restoreLearningReadingPosition(target, element, container, nextElement = null) {
  if (!target.item || !element) return;
  const height = sectionHeight(element, nextElement);
  element.scrollIntoView?.({ behavior: "instant", block: "start" });
  const offset = (target.offsetRatio ?? 0) * height;
  if (offset > 0) {
    if (container?.scrollBy) container.scrollBy({ top: offset, behavior: "instant" });
    else window.scrollBy?.({ top: offset, behavior: "instant" });
  }
}

function sectionHeight(element, nextElement) {
  if (!element) return 1;
  const bounds = element.getBoundingClientRect();
  const end = nextElement?.getBoundingClientRect().top
    ?? element.closest("[data-learning-document]")?.getBoundingClientRect().bottom ?? bounds.bottom;
  return Math.max(1, end - bounds.top);
}
