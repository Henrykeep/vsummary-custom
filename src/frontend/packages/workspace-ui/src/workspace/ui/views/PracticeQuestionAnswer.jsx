import { useId } from "react";
import { Check } from "lucide-react";
import { getPracticeOptions, getPracticeQuestionType, getPracticeQuestionTypeLabel, getPracticeSelectedOptionIds } from "../../model/practiceQuestionTypes";

export function PracticeQuestionAnswer({ question, index, value, onChange, disabled, controlClass, mode = "practice" }) {
  const controlId = useId();
  const type = getPracticeQuestionType(question);
  const recall = mode === "recall";
  const label = recall ? "你现在的解释（回忆草稿）" : "你的回答";
  if (type === "short_answer") return <label className="mt-4 block text-[13px] font-medium text-subtle">{label}<textarea aria-label={recall ? "本次回忆的回答" : `第 ${index + 1} 题的回答`} rows={4} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} disabled={disabled} maxLength={10000} placeholder="用自己的话解释，也可以写出你的推理过程…" className={`${controlClass} mt-2 min-h-28 resize-y text-[15px] font-normal leading-relaxed placeholder:text-faint`} /></label>;
  const options = getPracticeOptions(question);
  const selected = getPracticeSelectedOptionIds(question, value);
  const multiple = type === "multiple_choice";
  const selectOption = (optionId, checked) => {
    if (!multiple) return onChange(optionId);
    const next = new Set(selected);
    if (checked) next.add(optionId);
    else next.delete(optionId);
    onChange(options.filter((option) => next.has(option.id)).map((option) => option.id).join(","));
  };
  return <fieldset className="mt-4 min-w-0" disabled={disabled} aria-describedby={`${controlId}-hint`}>
    <legend className="sr-only">{recall ? "本次回忆的回答" : `第 ${index + 1} 题的回答`}（{getPracticeQuestionTypeLabel(question)}）</legend>
    <p id={`${controlId}-hint`} className="text-[13px] leading-relaxed text-faint">{recall ? (multiple ? "选择你现在认为正确的选项，可多选。这次回忆只保存草稿，不评分。" : "选择你现在认为正确的一个选项。这次回忆只保存草稿，不评分。") : multiple ? "可选择多个选项。全部选对才得分，漏选或错选均为 0 分。" : "只选择一个答案。选对才得分；可使用方向键切换选项。"}</p>
    <div className="mt-3 space-y-2.5">{options.map((option) => {
      const isSelected = selected.includes(option.id);
      return <label key={option.id} className={`group relative flex min-h-14 cursor-pointer items-center gap-3.5 rounded-xl border px-4 py-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent/30 ${
        isSelected
          ? "border-accent/55 bg-accent/[0.06]"
          : "border-line/80 bg-sunken/35 hover:border-line-strong hover:bg-surface"
      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}>
        <input
          type={multiple ? "checkbox" : "radio"}
          name={controlId}
          value={option.id}
          checked={isSelected}
          onChange={(event) => selectOption(option.id, event.target.checked)}
          className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
        <span
          aria-hidden="true"
          className={`shrink-0 text-[13px] font-medium tabular-nums transition-colors duration-150 ${
            isSelected
              ? "text-accent"
              : "text-subtle group-hover:text-strong"
          }`}
        >
          {option.id}
        </span>
        <span className={`min-w-0 flex-1 break-words whitespace-pre-wrap text-[15px] leading-relaxed transition-colors ${isSelected ? "font-medium text-strong" : "text-body"}`}>
          <span className="sr-only">{option.id}.</span>{" "}{option.text}
        </span>
        <span
          aria-hidden="true"
          className={`flex h-4 w-4 shrink-0 items-center justify-center transition-opacity duration-150 ${
            isSelected ? "text-accent opacity-100" : "opacity-0"
          }`}
        >
          <Check size={15} strokeWidth={2} />
        </span>
      </label>;
    })}</div>
    {!options.length ? <p role="alert" className="mt-3 text-[13px] text-warning">此题选项未能完整读取，请刷新练习记录；不要猜测提交。</p> : null}
    <button type="button" onClick={() => onChange("")} disabled={disabled || !selected.length} className="mt-2 min-h-10 rounded-md px-1 py-1 text-xs text-faint transition hover:text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50">清除第 {index + 1} 题的选择</button>
  </fieldset>;
}
