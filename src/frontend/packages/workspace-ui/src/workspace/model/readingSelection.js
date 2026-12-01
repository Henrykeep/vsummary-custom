const SOURCE_KINDS = new Set(["transcript", "structured_summary", "ai_summary", "manual_note"]);
const elementAt = (node) => node?.nodeType === 1 ? node : node?.parentElement;
const numberAttribute = (element, name) => {
  const value = element?.getAttribute(name);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
};

export function readingSourceText(sourceKind, source) {
  if (sourceKind === "ai_summary" || sourceKind === "manual_note") return [source?.title ?? "", source?.content ?? ""].join("\x1f");
  if (sourceKind === "transcript") return (source?.segments ?? []).flatMap((segment) => [String(Math.round(segment.start_seconds * 1000)), String(Math.round(segment.end_seconds * 1000)), segment.text]).join("\x1f");
  const values = [source?.title ?? "", source?.one_sentence_summary ?? "", source?.core_problem ?? "", ...(source?.key_takeaways ?? []).filter((value) => typeof value === "string")];
  (source?.chapters ?? []).forEach((chapter) => {
    values.push(chapter?.id ?? "", chapter?.title ?? "", chapter?.summary ?? "", ...(chapter?.key_points ?? []).filter((value) => typeof value === "string"));
  });
  return values.map((value) => typeof value === "string" ? value : "").join("\x1f");
}

function anchorFor(element, source) {
  const anchored = element?.closest("[data-reading-anchor]");
  if (anchored && source.contains(anchored)) return { id: anchored.dataset.readingAnchor, label: anchored.dataset.readingAnchorLabel ?? "", ordinal: numberAttribute(anchored, "data-reading-ordinal") };
  const headings = [...source.querySelectorAll("h2[id],h3[id]")];
  const heading = [...headings].reverse().find((entry) => entry === element || entry.contains(element)
    || Boolean(entry.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
  return heading ? { id: heading.id, label: heading.textContent?.trim() ?? "", ordinal: headings.indexOf(heading) }
    : { id: "document-start", label: source.dataset.readingTitle ?? "正文", ordinal: 0 };
}

export function captureReadingSelection(selection, container, { seriesId, videoId }) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !container || !seriesId || !videoId) return null;
  const range = selection.getRangeAt(0);
  const start = elementAt(range.startContainer);
  const end = elementAt(range.endContainer);
  if (!start || !end || !container.contains(start) || !container.contains(end)
    || start.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-reading-ui]")
    || end.closest("input,textarea,select,[contenteditable]:not([contenteditable='false']),[data-reading-ui]")) return null;
  const startText = start.closest("[data-reading-text]");
  const endText = end.closest("[data-reading-text]");
  const source = start.closest("[data-reading-source-kind]");
  if (!startText || !endText || !source || source !== end.closest("[data-reading-source-kind]") || !container.contains(source)
    || !SOURCE_KINDS.has(source.dataset.readingSourceKind)) return null;
  const copied = range.cloneContents();
  if (copied.querySelector("input,textarea,select,button,nav,[contenteditable]:not([contenteditable='false']),[data-reading-ui]")) return null;
  if ([...source.querySelectorAll("[data-reading-source-kind]")].some((other) => range.intersectsNode(other))) return null;
  const quote = selection.toString();
  const matchedText = quote.replace(/\s+/g, " ").trim();
  if (!matchedText) return null;
  if (quote.length > 4000) throw new Error("一次最多摘录4000个字符，请只选中要讨论的一两段正文。");
  const startAnchor = anchorFor(start, source);
  const endAnchor = anchorFor(end, source);
  const anchor = startAnchor.id === endAnchor.id ? startAnchor : { id: "document-start", label: source.dataset.readingTitle ?? "正文", ordinal: 0 };
  const sourceKind = source.dataset.readingSourceKind;
  const startSeconds = numberAttribute(source, "data-reading-start-seconds");
  const endSeconds = numberAttribute(source, "data-reading-end-seconds");
  return { seriesId, videoId, sourceKind, noteId: source.dataset.readingNoteId || null, quote, matchedText,
    anchor: sourceKind === "transcript" ? null : anchor.id, anchorLabel: anchor.label, ordinal: anchor.ordinal,
    startSeconds, endSeconds, title: source.dataset.readingTitle ?? anchor.label,
    displayedContentVersion: source.dataset.readingContentVersion || null, sourceElement: source, range: range.cloneRange() };
}

export function selectionIdentity(selection) {
  return selection ? JSON.stringify([selection.seriesId, selection.videoId, selection.sourceKind, selection.noteId, selection.quote,
    selection.anchor, selection.startSeconds, selection.endSeconds, selection.displayedContentVersion]) : "";
}

export function clearOwnedReadingSelection(container) {
  const selection = window.getSelection?.();
  if (selection?.rangeCount && container?.contains(selection.getRangeAt(0).commonAncestorContainer)) selection.removeAllRanges();
}

export function readingSelectionRequest(selection, kind, mutationId) {
  if (!selection?.scope || !Number.isSafeInteger(selection.sourceVersion) || !selection.contentVersion) throw new Error("正文来源尚未核对，请重新读取。");
  return { mutation_id: mutationId, expected_workspace_id: selection.scope.workspace_id, expected_actor_id: selection.scope.actor_id,
    kind, title: (selection.anchorLabel || selection.title || "").slice(0, 256), quote: selection.quote,
    reference: { source_kind: selection.sourceKind, note_id: selection.noteId, source_version: selection.sourceVersion,
      content_version: selection.contentVersion, anchor: selection.anchor, anchor_label: selection.anchorLabel,
      ordinal: selection.ordinal, start_seconds: selection.startSeconds, end_seconds: selection.endSeconds } };
}

export function readingMarkReference(mark) {
  const reference = mark.reference;
  return { seriesId: mark.series_id, videoId: mark.video_id, sourceKind: reference.source_kind, noteId: reference.note_id,
    sourceVersion: reference.source_version, contentVersion: reference.content_version, sourceStatus: mark.source_status,
    anchor: reference.anchor, anchorLabel: reference.anchor_label, ordinal: reference.ordinal,
    startSeconds: reference.start_seconds, endSeconds: reference.end_seconds, matchedText: mark.quote,
    title: mark.title, revision: `mark-${mark.id}-${Date.now()}` };
}
