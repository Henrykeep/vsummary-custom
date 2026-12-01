import { useEffect, useRef, useState } from "react";
import { ArrowDown, Check, X } from "lucide-react";
import "./workspaceReadingGuide.css";

function selectableText(container) {
  return [...(container?.querySelectorAll("[data-reading-text]") ?? [])].find(element => {
    const source = element.closest("[data-reading-source-kind]");
    return source && element.textContent.trim() && !element.matches("h1,h2,h3,h4,h5,h6")
      && !element.closest("[hidden], [inert], [data-reading-ui], textarea, input, [contenteditable='true']")
      && element.getClientRects().length > 0;
  });
}

function collapsedTranscript(container) {
  return [...(container?.querySelectorAll('[data-reading-transcript-disclosure] button[aria-expanded="false"]') ?? [])]
    .find(element => !element.disabled && !element.closest("[hidden], [inert], [data-reading-ui]") && element.getClientRects().length > 0);
}

export function WorkspaceReadingGuide({ containerRef, selectionState, onClose, onOpenReadingMarks, toolId, loading = false, readError = "" }) {
  const [available, setAvailable] = useState(false);
  const [hasCollapsedTranscript, setHasCollapsedTranscript] = useState(false);
  const [editing, setEditing] = useState(false);
  const hintRef = useRef(null);
  const highlightedRef = useRef(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const inspect = () => {
      setAvailable(Boolean(selectableText(container)));
      setHasCollapsedTranscript(Boolean(collapsedTranscript(container)));
      setEditing(Boolean(container.querySelector("textarea,[contenteditable='true']")));
    };
    inspect();
    const observer = new MutationObserver(inspect);
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["hidden", "inert", "data-reading-source-kind", "aria-expanded", "class"] });
    for (let ancestor = container.parentElement; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["hidden", "inert", "class", "style"] });
    }
    return () => { observer.disconnect(); highlightedRef.current?.removeAttribute("data-reading-guide-target"); };
  }, [containerRef, toolId]);
  useEffect(() => { hintRef.current?.focus({ preventScroll: true }); }, []);
  const saved = ["excerpt", "bookmark"].includes(selectionState.noticeKind) && Boolean(selectionState.notice);
  const selected = Boolean(selectionState.selection);
  const message = saved ? "已经保存。点「查看已保存」，再点记录上的「回看来源」就能找回这里。"
    : selected ? "文字已选中。点屏幕下方的「保存摘录」留下原文，或点「存为书签」记住位置。"
      : readError ? "正文暂时没有读取成功。先重试读取，保存的内容不会因此丢失。"
        : loading ? "正在读取本课正文，准备好后就可以选取文字。"
          : editing ? "这里是笔记编辑区。先保存笔记并回到阅读状态，再选取文字；引导不会替你保存草稿。"
            : available ? "在正文里拖选一句话，松开后可点「保存摘录」或「存为书签」。手机上长按文字，再调整选区。"
              : hasCollapsedTranscript ? "本课原文已准备好，尚未展开。点「展开一段原文」，再选中想保存的文字。"
                : toolId === "notes" ? "先打开一条已保存的手动笔记，进入正文后再选取文字。"
                : "本课还没有可摘录的正文。先准备本课的原文或概括，或换一节已有正文的课；不会自动生成。";
  function openTranscript() {
    const target = collapsedTranscript(containerRef.current);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.click();
    target.scrollIntoView({ block: "center", behavior: "auto" });
  }
  function locate() {
    const target = selectableText(containerRef.current);
    if (!target) return;
    highlightedRef.current?.removeAttribute("data-reading-guide-target");
    highlightedRef.current = target;
    target.setAttribute("data-reading-guide-target", "true");
    target.scrollIntoView({ block: "center", behavior: "auto" });
  }
  return <section data-reading-ui className="workspace-reading-guide" aria-label="本课摘录引导">
    <div className="workspace-reading-guide-heading"><strong>{saved ? <Check size={14} aria-hidden="true" /> : null}{saved ? "最后一步 · 找回保存的内容" : selected ? "第二步 · 保存选中的文字" : "第一步 · 在正文里选一句"}</strong>
      <button type="button" aria-label="结束本课摘录引导" onClick={onClose}><X size={15} aria-hidden="true" /></button></div>
    <p ref={hintRef} tabIndex={-1} role="status">{message}</p>
    {available && !selected && !saved ? <button type="button" className="workspace-reading-guide-action" onClick={locate}><ArrowDown size={13} aria-hidden="true" />指出可以选的正文</button> : null}
    {!available && hasCollapsedTranscript && !selected && !saved && !loading && !readError ? <button type="button" className="workspace-reading-guide-action" onClick={openTranscript}><ArrowDown size={13} aria-hidden="true" />展开一段原文</button> : null}
    {!saved && !selected ? <p className="workspace-reading-guide-tip">选中后没出现按钮？试着只选一小段正文，不要跨过图片、标题或操作按钮。</p> : null}
    {saved && onOpenReadingMarks ? <button type="button" className="workspace-reading-guide-action" onClick={onOpenReadingMarks}>查看已保存</button> : null}
  </section>;
}
