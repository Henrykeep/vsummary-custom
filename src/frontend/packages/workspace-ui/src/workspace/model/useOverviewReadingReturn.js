import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { findContentScrollContainer } from "../ui/shared/WorkspaceContentOutline";
import { overviewReturnElement, validOverviewReadingReturn } from "./overviewReadingReturn";

// This intent exists only for a trip from this document to its player. It is
// consumed once and never writes a persistent reading record of its own.
export function useOverviewReadingReturn({ intent, content, chapters, documentRef, listsRef, setExpanded, setSelected, onConsumed, onFollowChange }) {
  const [pending, setPending] = useState(null);
  const handled = useRef(null);
  const consumedRevision = useRef(null);
  const callbacks = useRef({ onConsumed, onFollowChange });
  callbacks.current = { onConsumed, onFollowChange };
  const restoring = useRef(false);
  const initiatingFocus = useRef(null);

  useLayoutEffect(() => {
    if (!intent || handled.current === intent) return;
    handled.current = intent;
    consumedRevision.current = { content, revision: intent.revision };
    if (!validOverviewReadingReturn(intent, content, chapters)) {
      callbacks.current.onConsumed?.(intent);
      return;
    }
    restoring.current = true;
    initiatingFocus.current = globalThis.document.activeElement;
    callbacks.current.onFollowChange?.(false);
    setSelected(intent.chapterId);
    const available = new Set(chapters.map(chapter => chapter.id));
    const expanded = new Set(intent.expandedChapterIds.filter(id => available.has(id)));
    if (Number.isInteger(intent.segmentIndex)) expanded.add(intent.chapterId);
    setExpanded(expanded);
    setPending(intent);
  }, [intent, content, chapters, setExpanded, setSelected]);

  useEffect(() => {
    const document = documentRef.current;
    if (!pending || pending !== intent || !document) return undefined;
    if (!validOverviewReadingReturn(pending, content, chapters)) {
      restoring.current = false;
      setPending(null);
      callbacks.current.onConsumed?.(pending);
      return undefined;
    }
    const container = findContentScrollContainer(document);
    let stopped = false;
    let frame = null;
    let focused = false;
    let ready = false;
    let resized = null;
    let mutated = null;
    let timeout = null;
    const finish = () => {
      if (stopped) return;
      stopped = true;
      restoring.current = false;
      window.cancelAnimationFrame(frame);
      clearTimeout(timeout);
      resized?.disconnect();
      mutated?.disconnect();
      setPending(null);
      callbacks.current.onConsumed?.(pending);
    };
    const restore = () => {
      frame = null;
      if (stopped || !document.isConnected) return;
      const targetList = listsRef.current.get(pending.chapterId);
      if (!ready) {
        if (Number.isInteger(pending.segmentIndex) && !targetList) return;
        ready = true;
        for (const [chapterId, scrollTop] of pending.transcriptScrollPositions) listsRef.current.get(chapterId)?.restoreScrollTop(scrollTop);
        if (container) container.scrollTop = pending.scrollTop;
        if (Number.isInteger(pending.segmentIndex)) targetList?.scrollToIndex(pending.segmentIndex);
      }
      const target = overviewReturnElement(document, pending.chapterId, pending.segmentIndex);
      if (!target) return;
      const viewportTop = container?.getBoundingClientRect().top ?? 0;
      const viewportHeight = container?.clientHeight ?? window.innerHeight;
      const savedOffset = Number.isFinite(pending.targetOffset) ? pending.targetOffset : viewportHeight / 3;
      const offset = Math.max(72, Math.min(savedOffset, Math.max(72, viewportHeight - Math.min(target.offsetHeight, 120))));
      if (container) container.scrollTop += target.getBoundingClientRect().top - viewportTop - offset;
      else target.scrollIntoView?.({ behavior: "instant", block: "center" });
      if (!focused) {
        const active = globalThis.document.activeElement;
        // A return click starts this operation. Do not take focus back if the
        // user has already moved into a different live control meanwhile.
        if (!active || active === globalThis.document.body || !active.isConnected
          || active === initiatingFocus.current && active.closest("[data-workspace-panel-header]")) {
          target.focus({ preventScroll: true });
        }
        focused = true;
      }
    };
    const schedule = () => { if (!stopped && frame === null) frame = window.requestAnimationFrame(restore); };
    resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resized?.observe(document);
    mutated = new MutationObserver(schedule);
    mutated.observe(document, { childList: true, subtree: true });
    const stopForInput = event => { if (event.isTrusted) finish(); };
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) document.ownerDocument.addEventListener(name, stopForInput, { capture: true, passive: true });
    document.addEventListener("load", schedule, true);
    schedule();
    timeout = setTimeout(finish, 1200);
    return () => {
      stopped = true;
      restoring.current = false;
      window.cancelAnimationFrame(frame);
      clearTimeout(timeout);
      resized?.disconnect();
      mutated?.disconnect();
      document.removeEventListener("load", schedule, true);
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) document.ownerDocument.removeEventListener(name, stopForInput, true);
    };
  }, [pending, intent, content, chapters, documentRef, listsRef]);

  return { restoring, navigationRevision: intent?.revision ?? (consumedRevision.current?.content === content ? consumedRevision.current.revision : null) };
}
