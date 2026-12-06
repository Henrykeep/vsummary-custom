import { getPracticeOptions, getPracticeQuestionType, getPracticeSelectedOptionIds } from "../../model/practiceQuestionTypes";
import { normalizePracticeCitations } from "../../model/practiceCitations";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";

export function PracticeChoiceFeedback({ question, result, reviewRequired, onOpenCitationReference, onOpenCitationSeek = null }) {
  const detail = { ...question, question_type: result?.question_type ?? question.type, options: Array.isArray(result?.options) && result.options.length ? result.options : question.options };
  if (getPracticeQuestionType(detail) === "short_answer") return null;
  const options = getPracticeOptions(detail);
  const selected = getPracticeSelectedOptionIds(detail, Array.isArray(result?.selected_option_ids) ? result.selected_option_ids.join(",") : result?.answer);
  const correct = getPracticeSelectedOptionIds(detail, Array.isArray(result?.correct_option_ids) ? result.correct_option_ids.join(",") : "");
  const verified = !reviewRequired && correct.length > 0;
  const { citations, aliases } = normalizePracticeCitations(result?.citations);
  return <section aria-label="选项反馈" className="mt-4 border-t border-line/70 pt-4">
    <h4 className="text-[13px] font-medium text-strong">选项回顾与解析</h4>
    <p className="mt-2 text-[13px] leading-relaxed text-subtle">你的选择：{selected.join("、") || "未作答"}{verified ? ` · 正确选项：${correct.join("、")}` : " · 判定待复核"}</p>
    {!verified ? <p className="mt-2 text-[13px] leading-relaxed text-warning">来源已更新、证据不足或结果需复核。仅保留历史作答与解析，不标记确定对错；请回看课程原文。</p> : null}
    <ul className="mt-3 divide-y divide-line/60">{options.map((option) => {
      const chosen = selected.includes(option.id);
      const expected = correct.includes(option.id);
      const label = verified ? chosen ? expected ? "选对" : "选错" : expected ? "漏选" : "未选" : chosen ? "已选" : "未选";
      const tone = !verified ? "bg-muted text-subtle" : expected && chosen ? "bg-accent/10 text-accent" : chosen || expected ? "bg-warning-subtle text-warning" : "bg-muted text-faint";
      const explanation = result?.options?.find((entry) => entry.id === option.id)?.explanation;
      return <li key={option.id} className="py-3 first:pt-0 last:pb-0">
        <div className="flex items-start gap-3"><p className="min-w-0 flex-1 break-words whitespace-pre-wrap text-[15px] leading-relaxed text-body"><span className="mr-1 font-medium text-subtle">{option.id}.</span> {option.text}</p><span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${tone}`}>{label}</span></div>
        {typeof explanation === "string" && explanation.trim() ? <div className="mt-2 pl-5"><p className="text-xs font-medium text-faint">{verified ? "选项解析" : "历史选项解析（待复核）"}</p><div className="mt-1.5 text-[15px] leading-relaxed text-subtle"><WorkspaceMarkdownMessage content={explanation} citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div></div> : null}
      </li>;
    })}</ul>
  </section>;
}
