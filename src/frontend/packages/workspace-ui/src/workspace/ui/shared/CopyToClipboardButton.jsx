import { useEffect, useRef, useState } from "react";
import { Check, Copy, CircleAlert } from "lucide-react";

import { copyText } from "./clipboard";

const REVERT_DELAY_MS = 1600;

export function CopyToClipboardButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  iconSize = 14,
  className = "",
}) {
  const [status, setStatus] = useState("idle");
  const timeoutRef = useRef(null);
  const activeRequest = useRef(null);

  useEffect(() => {
    setStatus("idle");
    return () => {
      activeRequest.current = null;
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    };
  }, [text]);

  async function handleClick() {
    if (activeRequest.current) return;
    const request = {};
    activeRequest.current = request;
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    setStatus("copying");
    try {
      await copyText(text);
      if (activeRequest.current !== request) return;
      setStatus("copied");
      timeoutRef.current = window.setTimeout(() => setStatus("idle"), REVERT_DELAY_MS);
    } catch {
      if (activeRequest.current === request) setStatus("error");
    } finally {
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }

  const Icon = status === "copied" ? Check : status === "error" ? CircleAlert : Copy;
  const displayLabel = status === "copied" ? copiedLabel : status === "error" ? "复制失败，重试" : label;

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={displayLabel}
      aria-busy={status === "copying"}
      title={status === "error" ? "复制失败，请重试。也可以选中内容手动复制。" : displayLabel}
      className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
        status === "copied"
          ? "bg-success-subtle text-success"
          : status === "error"
          ? "bg-danger-subtle text-danger"
          : "bg-soft text-subtle hover:bg-softer"
      } ${className}`}
    >
      <Icon size={iconSize} strokeWidth={2.2} aria-hidden="true" />
      <span aria-live="polite" aria-atomic="true">{displayLabel}</span>
    </button>
  );
}
