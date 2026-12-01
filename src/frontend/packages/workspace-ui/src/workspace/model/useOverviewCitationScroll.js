import { useEffect } from "react";
import { overviewReturnElement } from "./overviewReadingReturn";

// A source jump must follow the actual sentence as virtual rows and preceding
// images settle. Scrolling the whole disclosure before its list is measured
// can leave the cited sentence below the viewport.
export function useOverviewCitationScroll({ pending, documentRef, listsRef, setPending }) {
  useEffect(() => {
    const document = documentRef.current;
    if (!pending || !document) return undefined;
    const ownerDocument = document.ownerDocument;
    const initiatingFocus = ownerDocument.activeElement;
    let stopped = false;
    let frame = null;
    let focused = false;
    let positionedList = false;
    let targetObserver = null;
    let mutationObserver = null;
    let timeout = null;
    const finish = () => {
      if (stopped) return;
      stopped = true;
      window.cancelAnimationFrame(frame);
      clearTimeout(timeout);
      targetObserver?.disconnect();
      mutationObserver?.disconnect();
      setPending(current => current?.requestId === pending.requestId ? null : current);
    };
    const position = () => {
      frame = null;
      if (stopped || !document.isConnected) return;
      const { chapterId, segmentIndex } = pending.target;
      const list = listsRef.current.get(chapterId);
      if (Number.isInteger(segmentIndex) && !positionedList) {
        if (!list) { schedule(); return; }
        list.scrollToIndex(segmentIndex);
        positionedList = true;
      }
      const target = overviewReturnElement(document, chapterId, segmentIndex);
      if (!target) { schedule(); return; }
      target.scrollIntoView?.({ behavior: "instant", block: "center" });
      if (!focused) {
        const active = ownerDocument.activeElement;
        if (!active || active === ownerDocument.body || !active.isConnected
          || active === initiatingFocus || active.closest("[data-workspace-panel-header]")) {
          target.focus({ preventScroll: true });
        }
        focused = true;
      }
    };
    const schedule = () => {
      if (!stopped && frame === null) frame = window.requestAnimationFrame(position);
    };
    targetObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    targetObserver?.observe(document);
    mutationObserver = new MutationObserver(schedule);
    mutationObserver.observe(document, { childList: true, subtree: true });
    const stopForInput = event => { if (event.isTrusted) finish(); };
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      ownerDocument.addEventListener(name, stopForInput, { capture: true, passive: true });
    }
    document.addEventListener("load", schedule, true);
    schedule();
    timeout = setTimeout(finish, 2000);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(frame);
      clearTimeout(timeout);
      targetObserver?.disconnect();
      mutationObserver?.disconnect();
      document.removeEventListener("load", schedule, true);
      for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        ownerDocument.removeEventListener(name, stopForInput, true);
      }
    };
  }, [pending, documentRef, listsRef, setPending]);
}
