import { describePracticeFeedbackPoints } from "../../model/practiceFeedbackPoints";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";

export function PracticeFeedbackPoints({ points, rubric, citations, citationAliases, onOpenCitationReference, onOpenCitationSeek = null }) {
  const entries = describePracticeFeedbackPoints(points, rubric);
  if (!entries.length) return null;
  return <>
    <ul className="mt-2 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-subtle">
      {entries.map((entry, index) => <li key={index}>
        {entry.description ? <p className="text-[13px] font-medium text-body">{entry.description}</p> : null}
        <WorkspaceMarkdownMessage content={entry.text} citations={citations} citationAliases={citationAliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} />
      </li>)}
    </ul>
    {entries.some(entry => entry.resolved) ? <WorkspaceDisclosure label="保存的原始反馈" className="mt-2">
      <p className="text-xs leading-relaxed text-faint">正文将已识别的要点编号换成对应说明；原始反馈保留如下，未修改评阅记录。</p>
      <ul className="mt-2 list-disc space-y-2 pl-5 text-xs leading-relaxed text-subtle">{entries.map((entry, index) => <li key={index} className="whitespace-pre-wrap break-words">{entry.original}</li>)}</ul>
    </WorkspaceDisclosure> : null}
  </>;
}
