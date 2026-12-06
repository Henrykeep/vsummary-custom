export function normalizeReadingTargetText(value) {
  return String(value ?? "").replace(/^…|…$/g, "").replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/<\/?(?:p|br|div|span|strong|em|b|i|ul|ol|li|blockquote|h[1-6])\b[^>]*>/gi, " ")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/gm, "")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2").replace(/(^|[^\w])(\*|_)([^\n]+?)\2(?!\w)/g, "$1$3")
    .replace(/(`+)(.*?)\1/g, "$2").replace(/\[(\d+)\]/g, "$1").replace(/\s+/g, " ").trim();
}

function textMatch(root, text) {
  if (!root || !text) return null;
  const elements = [root, ...root.querySelectorAll("p,li,h1,h2,h3,h4,pre,blockquote,[data-reading-text]")];
  return elements.filter((element) => !element.closest("[data-reading-ui]")
    && normalizeReadingTargetText(element.textContent).includes(text))
    .sort((left, right) => left.textContent.length - right.textContent.length)[0] ?? null;
}

export function resolveReadingTarget(root, request, { contentVersion = null, items = [], getElement = null } = {}) {
  if (!root || !request) return { element: null, exactText: false, fallback: false };
  const field = request.field?.replace(/^payload\./, "");
  const fieldRoots = field ? [...root.querySelectorAll("[data-reading-field]")].filter((element) => element.dataset.readingField === field
    || field === "chapters.body" && element.dataset.readingField === "chapters.summary") : [];
  let anchor = request.anchor ? [...root.querySelectorAll("[id],[data-reading-anchor]")].find((element) => element.id === request.anchor
    || element.dataset.readingAnchor === request.anchor) : null;
  const exactVersion = Boolean(request.contentVersion && contentVersion === request.contentVersion);
  if (request.sourceStatus === "changed" || request.contentVersion && !exactVersion) anchor = null;
  const namedItem = request.anchorLabel ? items.find((item) => item.label === request.anchorLabel) : null;
  const named = namedItem && getElement ? getElement(namedItem.id) : request.anchorLabel
    ? [...root.querySelectorAll("h2,h3,[data-reading-anchor]")].find((element) => (element.dataset.readingAnchorLabel ?? element.textContent?.trim()) === request.anchorLabel) : null;
  const text = normalizeReadingTargetText(request.matchedText);
  const prioritized = [anchor, named, ...fieldRoots];
  const matched = prioritized.map((element) => textMatch(element, text)).find(Boolean) ?? textMatch(root, text);
  if (matched) return { element: matched, exactText: true, fallback: false };
  if (field === "title") {
    const title = fieldRoots[0] ?? root.querySelector("h1");
    if (title) return { element: title, exactText: false, fallback: true };
  }
  if (request.anchor === "document-start" && !text) return { element: root.querySelector("[data-learning-document]") ?? root, exactText: false, fallback: !exactVersion };
  const ordinalItem = Number.isSafeInteger(request.ordinal) && items.length ? items[Math.min(Math.max(0, request.ordinal), items.length - 1)] : null;
  const nearby = ordinalItem && getElement ? getElement(ordinalItem.id) : null;
  const fieldElement = Number.isSafeInteger(request.ordinal) ? fieldRoots[Math.min(request.ordinal, fieldRoots.length - 1)] : fieldRoots[0];
  return { element: anchor ?? named ?? nearby ?? fieldElement ?? root.querySelector("[data-learning-document]") ?? root,
    exactText: false, fallback: true };
}
