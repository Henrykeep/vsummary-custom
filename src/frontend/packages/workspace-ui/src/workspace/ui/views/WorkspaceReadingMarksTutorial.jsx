import { useEffect, useRef, useState } from "react";
import { ArrowRight, Bookmark, BookOpen, Check, RotateCcw, X } from "lucide-react";
import "./readingMarksTutorial.css";

const EXAMPLE_TEXT = "把值得记住的一段留下来，复习时就能带着出处回看。";
const STEP_LABELS = {
  select: "1 / 3 · 选中示例正文",
  save: "2 / 3 · 保存示例摘录",
  review: "3 / 3 · 回看示例原文",
  completed: "示例练习完成",
};

export function WorkspaceReadingMarksTutorial({ onStartReading, startReadingLabel = "去课程里试试", onClose, enabled = true }) {
  const [kind, setKind] = useState("excerpt");
  const [step, setStep] = useState("select");
  const [selectedQuote, setSelectedQuote] = useState("");
  const tutorialRef = useRef(null);
  const exampleRef = useRef(null);
  const nextActionRef = useRef(null);

  useEffect(() => {
    if (enabled) nextActionRef.current?.focus({ preventScroll: true });
  }, [step, kind, enabled]);

  useEffect(() => {
    const example = exampleRef.current;
    if (!enabled || step !== "select" || !example) return undefined;
    const ownerDocument = example.ownerDocument;
    const readSelection = () => {
      const selection = ownerDocument.getSelection();
      if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!example.contains(range.startContainer) || !example.contains(range.endContainer)) return;
      const quote = range.toString().trim();
      if (!quote) return;
      setSelectedQuote(quote);
      setStep("save");
    };
    const confirmKeyboardSelection = (event) => { if (!event.shiftKey && event.key !== "Escape") readSelection(); };
    ownerDocument.addEventListener("pointerup", readSelection);
    ownerDocument.addEventListener("keyup", confirmKeyboardSelection);
    return () => {
      ownerDocument.removeEventListener("pointerup", readSelection);
      ownerDocument.removeEventListener("keyup", confirmKeyboardSelection);
    };
  }, [enabled, step]);

  const selectExample = () => {
    if (!enabled || step !== "select") return;
    setSelectedQuote(EXAMPLE_TEXT);
    setStep("save");
  };
  const saveExample = () => {
    if (!enabled || step !== "save" || !selectedQuote) return;
    setStep("review");
  };
  const reviewExample = () => {
    if (!enabled || step !== "review" || !selectedQuote) return;
    setStep("completed");
  };
  const replay = () => {
    if (!enabled) return;
    const selection = tutorialRef.current?.ownerDocument.getSelection();
    if (selection?.rangeCount === 1) {
      const range = selection.getRangeAt(0);
      if (tutorialRef.current.contains(range.startContainer) && tutorialRef.current.contains(range.endContainer)) selection.removeAllRanges();
    }
    setSelectedQuote("");
    setStep("select");
  };
  const changeKind = (nextKind) => {
    if (!enabled || kind === nextKind) return;
    replay();
    setKind(nextKind);
  };
  const startReading = () => {
    if (enabled) onStartReading?.();
  };
  const quoteOffset = selectedQuote ? EXAMPLE_TEXT.indexOf(selectedQuote) : -1;
  const highlightQuote = quoteOffset >= 0 && (step === "save" || step === "completed");
  const bookmark = kind === "bookmark";
  const stepLabel = bookmark && step === "save" ? "2 / 3 · 存为示例书签"
    : bookmark && step === "review" ? "3 / 3 · 从书签回看来源" : STEP_LABELS[step];

  return <section ref={tutorialRef} data-reading-ui className="workspace-reading-tutorial" aria-label="摘录与书签教学练习">
    <header className="workspace-reading-tutorial-header">
      <div><p className="workspace-reading-tutorial-badge">教学示例 · 不会写入课程</p>
        <h4><BookOpen size={19} aria-hidden="true" />先练一次，学会摘录与书签</h4></div>
      {onClose ? <button type="button" className="workspace-reading-tutorial-close" aria-label="关闭练习" disabled={!enabled}
        onClick={() => { if (enabled) onClose(); }}><X size={17} aria-hidden="true" /></button> : null}
    </header>
    <div role="group" aria-label="选择练习类型" className="workspace-reading-tutorial-kinds">
      <button type="button" aria-pressed={!bookmark} disabled={!enabled} onClick={() => changeKind("excerpt")}>摘录 · 留原文</button>
      <button type="button" aria-pressed={bookmark} disabled={!enabled} onClick={() => changeKind("bookmark")}>书签 · 记位置</button>
    </div>
    <p role="status" aria-live="polite" aria-atomic="true" className="workspace-reading-tutorial-step">
      {step === "completed" ? <Check size={16} aria-hidden="true" /> : null}{stepLabel}
    </p>
    {step === "select" ? <p className="workspace-reading-tutorial-hint">{bookmark
      ? "书签记住想返回的位置，也要先选中文字。拖选下面的文字，或用按钮选中。"
      : "摘录保留选中的原文。拖选下面的文字，或用按钮选中。"}</p> : null}
    {step === "save" ? <p className="workspace-reading-tutorial-hint">{bookmark
      ? "在课程里点「存为书签」，会记录出处，并保留选中文字帮助定位。下面只做示范。"
      : "在课程里点「保存摘录」，会留下选中文字和出处。下面只做示范。"}</p> : null}
    {step !== "review" ? <div className="workspace-reading-tutorial-paper">
      <p className="workspace-reading-tutorial-source-label">{step === "completed" ? bookmark ? "书签返回的位置" : "回看的示例原文" : "示例原文"}</p>
      <p ref={exampleRef} data-reading-tutorial-text aria-label="示例正文" className="workspace-reading-tutorial-text">
        {highlightQuote ? <>{EXAMPLE_TEXT.slice(0, quoteOffset)}<mark>{selectedQuote}</mark>{EXAMPLE_TEXT.slice(quoteOffset + selectedQuote.length)}</> : EXAMPLE_TEXT}
      </p>
    </div> : <section className="workspace-reading-tutorial-card" aria-label={bookmark ? "示例书签卡" : "示例收藏卡"}>
      <div className="workspace-reading-tutorial-card-heading"><strong>{bookmark ? <><Bookmark size={14} aria-hidden="true" />示例书签</> : "示例收藏"}</strong><span>仅本次练习</span></div>
      {bookmark ? <p className="workspace-reading-tutorial-source-label">定位文字</p> : null}
      <blockquote>{selectedQuote}</blockquote>
      <p className="workspace-reading-tutorial-source-label">出处：示例原文</p>
      {bookmark ? <p className="workspace-reading-tutorial-hint">真实保存后，点「查看已保存」，再在列表里点「回看来源」。</p> : null}
      <button ref={nextActionRef} type="button" className="workspace-reading-tutorial-primary" disabled={!enabled} onClick={reviewExample}>
        {bookmark ? "回看来源" : "回看示例原文"}<ArrowRight size={15} aria-hidden="true" /></button>
    </section>}
    {step === "completed" ? <p className="workspace-reading-tutorial-hint">{bookmark ? "书签" : "摘录"}示范完成。课程里保存后点「查看已保存」→「回看来源」；以后也能从「摘录与书签」找到它。</p> : null}
    {step !== "review" ? <div className="workspace-reading-tutorial-actions">
      {step === "select" ? <button ref={nextActionRef} type="button" className="workspace-reading-tutorial-primary" disabled={!enabled} onClick={selectExample}>选中这句示例</button> : null}
      {step === "save" ? <button ref={nextActionRef} type="button" className="workspace-reading-tutorial-primary" disabled={!enabled} onClick={saveExample}>{bookmark ? "存为书签" : "保存示例摘录"}</button> : null}
      {step === "completed" && onStartReading ? <button ref={nextActionRef} type="button" className="workspace-reading-tutorial-primary" disabled={!enabled} onClick={startReading}>{startReadingLabel}<ArrowRight size={15} aria-hidden="true" /></button> : null}
      {step === "completed" ? <button ref={onStartReading ? null : nextActionRef} type="button" className="workspace-reading-tutorial-secondary" disabled={!enabled} onClick={replay}><RotateCcw size={14} aria-hidden="true" />再练一次</button> : null}
    </div> : null}
    {step !== "completed" && onStartReading ? <button type="button" className="workspace-reading-tutorial-skip" disabled={!enabled} onClick={startReading}>直接去课程<ArrowRight size={13} aria-hidden="true" /></button> : null}
  </section>;
}
