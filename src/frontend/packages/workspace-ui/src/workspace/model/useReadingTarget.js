import { useEffect, useState } from "react";
import { resolveReadingTarget } from "./readingTarget";

export function useReadingTarget({ containerRef, request, content, contentVersion = null, items = [], getElement = null, active = true }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    setNotice("");
    const container = containerRef.current;
    if (!active || !request || !container || !content) return undefined;
    let frame = null;
    let expiry = null;
    let fallbackTimer = null;
    let highlighted = null;
    let handled = false;
    const scroll = (allowFallback = false) => {
      if (handled) return;
      const result = resolveReadingTarget(container, request, { contentVersion, items, getElement });
      if (!result.element || request.matchedText && !result.exactText && !allowFallback) return;
      handled = true;
      result.element.scrollIntoView?.({ behavior: "instant", block: "center" });
      highlighted = result.element;
      highlighted.classList.add("workspace-reading-target");
      setNotice(result.exactText ? request.sourceStatus === "changed" ? "正文已改版，已在当前正文中找到保存的文字；原位置可能变化。" : "已在当前正文中找到引用文字。"
        : "未能核对完整引用文字，已回到同名小节或邻近位置；这不表示旧来源版本仍一致。");
      expiry = setTimeout(() => highlighted?.classList.remove("workspace-reading-target"), 5000);
    };
    frame = window.requestAnimationFrame(() => scroll(false));
    const observer = new MutationObserver(() => scroll(false));
    observer.observe(container, { childList: true, subtree: true });
    fallbackTimer = setTimeout(() => scroll(true), 1000);
    return () => {
      window.cancelAnimationFrame(frame);
      clearTimeout(expiry);
      clearTimeout(fallbackTimer);
      observer.disconnect();
      highlighted?.classList.remove("workspace-reading-target");
    };
  }, [containerRef, request, content, contentVersion, items, getElement, active]);
  return notice;
}
