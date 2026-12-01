import { BookOpen } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { useReviewRecall } from "../../model/useReviewRecall";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { PracticeQuestionAnswer } from "./PracticeQuestionAnswer";
import { PracticeSourceReferences } from "./PracticeSourceReferences";

const CONTROL = "w-full min-h-10 rounded-xl border border-line/85 bg-surface px-3.5 py-2 text-[15px] text-body outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/10 disabled:opacity-50";
const BUTTON = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-inverse px-4 py-2 text-sm text-on-inverse transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50";

export function ReviewRecallPanel({ item, owner, onOpenCitationReference }) {
  const { api, host } = useWorkspaceRuntime();
  const recall = useReviewRecall({ api, storage: host.storage, item, owner });
  if (!recall.available) return <p role="status" className="text-xs leading-relaxed text-warning">暂时无法确认这份安排对应的作答或账号，请重新读取后再回看。</p>;
  const comparison = recall.comparison;
  return <section aria-label="不看解释先回忆" className="min-w-0 border-t border-line-soft pt-3">
    <p className="text-[13px] leading-relaxed text-subtle">先用自己的话再答一次。这里只在当前浏览器保存回忆草稿，不覆盖普通练习草稿，也不会提交、评分或标记完成。</p>
    <PracticeQuestionAnswer question={item.question} index={0} value={recall.answer} onChange={recall.updateAnswer} controlClass={CONTROL} mode="recall" />
    {recall.storageError ? <p role="status" className="mt-2 text-xs leading-relaxed text-warning">{recall.storageError}</p> : null}
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button type="button" className={BUTTON} disabled={!recall.answer.trim() || recall.status === "loading"} onClick={recall.reveal}>{recall.status === "loading" ? "正在读取保存的解释…" : recall.status === "error" ? "重新读取保存的解释" : comparison ? "已展开保存的解释" : "写好了，查看保存的解释"}</button>
      <button type="button" disabled={!recall.answer || recall.status === "loading"} onClick={() => recall.updateAnswer("")} className="min-h-10 px-1 text-xs text-faint underline decoration-line-strong underline-offset-4 disabled:opacity-50">清空这次回忆草稿</button>
    </div>
    {recall.error ? <p role="alert" className="mt-3 text-xs leading-relaxed text-warning">{recall.error}</p> : null}
    {comparison ? <div className="mt-5 min-w-0 space-y-4 border-t border-line-soft pt-4">
      <p role="status" className={`text-xs leading-relaxed ${comparison.historical ? "text-warning" : "text-subtle"}`}>{comparison.notice}</p>
      <div className="border-l-2 border-line pl-3"><h3 className="text-[13px] font-medium text-faint">安排时提交的原始回答</h3><p className="mt-2 break-words whitespace-pre-wrap text-[15px] leading-relaxed text-body">{comparison.answer}</p></div>
      {comparison.feedback ? <div><h3 className="mb-2 text-[13px] font-medium text-faint">当时保存的反馈</h3><WorkspaceMarkdownMessage content={comparison.feedback} citations={comparison.citations} onOpenCitationReference={onOpenCitationReference} /></div> : null}
      {comparison.referenceAnswer ? <WorkspaceDisclosure label={comparison.historical ? "历史参考解释（不能作为当前判断）" : "对照参考解释"} icon={BookOpen} variant="reference"><WorkspaceMarkdownMessage content={comparison.referenceAnswer} citations={comparison.citations} onOpenCitationReference={onOpenCitationReference} /></WorkspaceDisclosure> : null}
      {comparison.citations.length ? <PracticeSourceReferences citations={comparison.citations} onOpenCitationReference={onOpenCitationReference} /> : null}
      <p className="text-xs leading-relaxed text-faint">来源版本 {comparison.sourceVersion} · 对照的是安排时的原作答。查看不会调用 AI 或改分；要获得新反馈，请回原练习提交。</p>
    </div> : null}
  </section>;
}
