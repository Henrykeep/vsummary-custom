import { Undo2 } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { readerScopeKey } from "../../model/readerPreferencesApi";
import { useReviewQueue } from "../../model/useReviewQueue";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceLazyMarkdownMessage";
import { canRetainReviewItem, ReviewScheduleControls } from "./ReviewScheduleControls";

function confirmedOwner(owner, practiceSet, attempt) {
  const key = readerScopeKey(owner);
  return key && readerScopeKey(practiceSet?.scope) === key && readerScopeKey(attempt?.scope) === key
    && typeof practiceSet?.id === "string" && Boolean(practiceSet.id.trim())
    && Number.isSafeInteger(practiceSet.source_version) && practiceSet.source_version > 0
    && typeof attempt?.id === "string" && Boolean(attempt.id.trim())
    && attempt?.id === attempt?.attempt_id && attempt?.set_id === practiceSet?.id;
}

export function PracticeRetentionActions({ seriesId, videoId, practiceSet, attempt }) {
  const runtime = useWorkspaceRuntime();
  const owner = runtime.readerPreferences?.scope;
  const confirmed = confirmedOwner(owner, practiceSet, attempt);
  const queue = useReviewQueue({ api: runtime.api, scope: confirmed ? owner : null, pageSize: 100,
    initialFilters: { view: "retention", series_id: seriesId, set_id: practiceSet?.id ?? "", due: "all", offset: 0 } });
  if (!queue.available) return null;
  if (!confirmed) return <p role="status" className="text-xs leading-relaxed text-faint">请先确认当前账号与这次作答，确认前不会读取题目或保存安排。</p>;
  const questions = practiceSet.questions ?? [];
  const candidates = queue.items.filter((item) => canRetainReviewItem(item) && item.attempt_id === attempt.id
    && item.source_version === practiceSet.source_version && item.video_id === videoId
    && questions.some((question) => question.id === item.question_id && question.prompt === item.question.prompt));
  return <section aria-label="安排下次练习" className="min-w-0 space-y-3 pt-3">
    <p className="text-[13px] leading-relaxed text-subtle">只列出这次反馈已确认答完整的题。选个时间，过几天再练；确认前不会保存安排。</p>
    {queue.loading ? <p role="status" className="text-xs text-faint">正在核对这组练习的当前作答…</p> : null}
    {queue.error ? <p role="alert" className="text-xs leading-relaxed text-warning">{queue.error}</p> : null}
    {queue.notice ? <p role="status" className="text-xs leading-relaxed text-subtle">{queue.notice}</p> : null}
    <button type="button" disabled={queue.loading || queue.pending.length > 0} onClick={queue.refresh} className="min-h-10 text-xs text-faint underline decoration-line-strong underline-offset-4 disabled:opacity-50">重新读取可安排的题目</button>
    {!queue.loading && !queue.error && !candidates.length ? <p role="status" className="text-xs leading-relaxed text-faint">暂无可安排的题目。请查看最新作答；旧作答、未作答或待复核的题不会被当作已答完整。</p> : null}
    {candidates.map((item) => <WorkspaceDisclosure key={item.key} label={`第 ${questions.findIndex((question) => question.id === item.question_id) + 1} 题 · ${item.queued && item.purpose === "retention" && item.schedule_active ? "调整下次练习时间" : "选择下次练习时间"}`} className="border-t border-line-soft pt-2">
      <div className="mb-3 text-[15px] leading-relaxed text-strong"><WorkspaceMarkdownMessage content={item.question.prompt} /></div>
      {item.queued && item.purpose === "remediation" ? <p className="mb-2 text-xs leading-relaxed text-warning">这题原来安排的是巩固练习。确认后会改为这次作答的下次练习，不会重复添加安排，原作答仍保留。</p> : null}
      <ReviewScheduleControls item={item} queue={queue} intent="retention" />
    </WorkspaceDisclosure>)}
    {queue.undo ? <button type="button" disabled={queue.pending.length > 0 || queue.scopeBlocked} onClick={queue.undoLastSchedule} className="inline-flex min-h-10 items-center gap-2 text-xs text-accent disabled:opacity-50"><Undo2 size={13} />撤销上次确认的改期</button> : null}
  </section>;
}
