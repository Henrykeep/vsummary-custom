import { ArrowRight, BookOpen, RefreshCw } from "lucide-react";
import { formatTimestamp } from "../../../shared/lib/time";

export function WorkspaceResumeLearning({ resume, loading, error, onResume, onRetry }) {
  if (!resume && !loading && !error) return null;
  if (!resume) return <section className="bookshelf-resume-status" aria-label="继续学习">
    <p role={error ? "alert" : "status"}>{error || "正在找回上次学习位置…"}</p>
    {error ? <button type="button" onClick={onRetry} disabled={loading} className="workspace-learning-small-action"><RefreshCw size={12} aria-hidden="true" />重新读取</button> : null}
  </section>;
  const location = resume.last_tool === "preview" ? `上次看到 ${formatTimestamp(resume.position_seconds ?? 0)}`
    : resume.reading?.[resume.last_tool]?.anchor_label ? `上次读到 ${resume.reading[resume.last_tool].anchor_label}` : "回到上次学习的课节";
  return <section className="bookshelf-resume" aria-label="继续学习">
    <div className="bookshelf-resume-copy"><span className="bookshelf-resume-eyebrow"><BookOpen size={13} aria-hidden="true" />接着上次的内容</span>
      <strong>{resume.video_title}</strong><p>{resume.series_title} · {location}</p>
      {error ? <p role="alert" className="text-warning">{error}</p> : null}
    </div>
    <button type="button" onClick={() => onResume?.(resume)} className="bookshelf-resume-action">继续学习<ArrowRight size={14} aria-hidden="true" /></button>
  </section>;
}
