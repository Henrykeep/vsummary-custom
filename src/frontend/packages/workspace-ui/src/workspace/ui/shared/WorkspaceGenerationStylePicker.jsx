import { useId, useRef } from "react";
import {
  BookOpen,
  Check,
  FileText,
  ListChecks,
} from "lucide-react";

import { AI_SUMMARY_TEMPLATES, DEFAULT_AI_SUMMARY_TEMPLATE } from "../../model/aiSummaryTemplates";

const STYLE_ICONS = {
  minimal: ListChecks,
  detailed: BookOpen,
};

export function WorkspaceGenerationStylePicker({
  value = DEFAULT_AI_SUMMARY_TEMPLATE,
  onChange,
  disabled = false,
  label = "生成模式",
  className = "",
}) {
  const labelId = useId();
  const descriptionId = useId();
  const optionRefs = useRef(new Map());

  function choose(nextValue) {
    if (disabled || nextValue === value) return;
    onChange?.(nextValue);
  }

  function moveSelection(currentId, direction) {
    const currentIndex = AI_SUMMARY_TEMPLATES.findIndex((item) => item.id === currentId);
    if (currentIndex < 0) return;
    const nextIndex = (currentIndex + direction + AI_SUMMARY_TEMPLATES.length) % AI_SUMMARY_TEMPLATES.length;
    const next = AI_SUMMARY_TEMPLATES[nextIndex];
    choose(next.id);
    window.requestAnimationFrame(() => optionRefs.current.get(next.id)?.focus());
  }

  function styleCard(item) {
    const Icon = STYLE_ICONS[item.id] ?? FileText;
    const selected = item.id === value;
    return (
      <button
        key={item.id}
        ref={(node) => {
          if (node) optionRefs.current.set(item.id, node);
          else optionRefs.current.delete(item.id);
        }}
        type="button"
        role="radio"
        aria-checked={selected}
        aria-describedby={descriptionId}
        disabled={disabled}
        tabIndex={selected ? 0 : -1}
        onClick={() => choose(item.id)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowDown") {
            event.preventDefault();
            moveSelection(item.id, 1);
          } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
            event.preventDefault();
            moveSelection(item.id, -1);
          } else if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            choose(item.id);
          }
        }}
        className={`group flex w-full cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-55 ${
          selected
            ? "border-accent/50 bg-accent/[0.04]"
            : "border-line bg-surface hover:border-line-strong hover:bg-muted/60"
        }`}
      >
        <span
          aria-hidden="true"
          className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors ${
            selected ? "bg-inverse text-on-inverse" : "bg-muted text-subtle group-hover:text-body"
          }`}
        >
          <Icon size={15} strokeWidth={1.8} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-strong">{item.label}</span>
            {selected ? <Check size={14} className="shrink-0 text-accent" aria-hidden="true" /> : null}
          </span>
          <span className="mt-1 block text-[11px] leading-relaxed text-subtle">{item.description}</span>
        </span>
      </button>
    );
  }

  return (
    <div className={`space-y-3 ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p id={labelId} className="text-xs font-semibold text-body">{label}</p>
      </div>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={descriptionId}
        className="grid gap-2 sm:grid-cols-2"
      >
        {AI_SUMMARY_TEMPLATES.map(styleCard)}
      </div>
      <p id={descriptionId} className="text-[11px] leading-relaxed text-faint">
        默认生成课程讲义。切换模式不会调用 AI；点击生成后才开始处理。
      </p>
    </div>
  );
}
