import { useId } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import "./practiceSourceReferences.css";

function stringValue(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

function referenceTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function sourceIdentity(slot) {
  const timeValue = (value) => [typeof value, typeof value === "number" && !Number.isFinite(value) ? String(value) : value];
  return JSON.stringify([
    slot.series_id ?? null, slot.video_id ?? null, slot.chapter_id ?? null,
    slot.target_type ?? null, timeValue(slot.start_seconds), timeValue(slot.end_seconds),
    slot.text ?? null, slot.url ?? null,
  ]);
}

function collectSources(citations) {
  const sources = new Map();
  for (const citation of Array.isArray(citations) ? citations : []) {
    if (!citation || typeof citation !== "object") continue;
    const slots = (Array.isArray(citation.slots) ? citation.slots : []).filter((slot) => slot && typeof slot === "object" && !Array.isArray(slot));
    for (const slot of slots) {
      const key = sourceIdentity(slot);
      const existing = sources.get(key);
      if (existing) {
        if (!existing.videoTitle) existing.videoTitle = stringValue(slot.video_title);
        continue;
      }
      const start = slot.start_seconds;
      const end = slot.end_seconds;
      const validStart = typeof start === "number" && Number.isFinite(start) && start >= 0;
      const validEnd = typeof end === "number" && Number.isFinite(end) && end >= start;
      const videoId = stringValue(slot.video_id);
      const videoTarget = slot.target_type == null || ["video", "transcript"].includes(slot.target_type);
      sources.set(key, {
        key,
        videoId,
        videoTitle: stringValue(slot.video_title),
        seriesId: stringValue(slot.series_id),
        chapterId: stringValue(slot.chapter_id),
        text: stringValue(slot.text),
        validStart,
        canLocate: validStart && Boolean(videoId) && videoTarget,
        start,
        end: validStart && validEnd ? end : null,
        label: stringValue(citation.label),
      });
    }
    if (!slots.length && (stringValue(citation.label) || stringValue(citation.id))) {
      const key = JSON.stringify(["unlocated", citation.id, citation.label]);
      if (!sources.has(key)) sources.set(key, { key, label: stringValue(citation.label), validStart: false, canLocate: false });
    }
  }
  return [...sources.values()];
}

export function PracticeSourceReferences({ citations, onOpenCitationReference }) {
  const identity = useId();
  const sources = collectSources(citations);
  const videoIdentities = new Map();
  for (const source of sources) {
    if (!source.videoId) continue;
    const videoKey = JSON.stringify([source.seriesId, source.videoId]);
    if (!videoIdentities.has(videoKey)) videoIdentities.set(videoKey, videoIdentities.size + 1);
  }
  const primary = onOpenCitationReference ? sources.find((source) => source.canLocate) : null;

  if (!sources.length) return null;

  function videoLabel(source) {
    if (!source.videoId) return source.label || "未标明视频的来源";
    const ordinal = videoIdentities.get(JSON.stringify([source.seriesId, source.videoId]));
    return source.videoTitle
      ? `${videoIdentities.size > 1 ? `视频 ${ordinal} · ` : ""}${source.videoTitle}`
      : `视频 ${ordinal}`;
  }

  function openSource(source) {
    if (!source.canLocate || !onOpenCitationReference) return;
    onOpenCitationReference({
      videoId: source.videoId,
      chapterId: source.chapterId ?? undefined,
      seconds: source.start,
      endSeconds: source.end,
      matchedText: source.text ?? "",
    });
  }

  return (
    <section className="practice-source-references" aria-label="课程出处" data-has-primary={Boolean(primary)}>
      {primary ? <button type="button" className="practice-source-primary"
        aria-label={`回看出处 · ${referenceTime(primary.start)}`} title={`${videoLabel(primary)} · ${referenceTime(primary.start)}`}
        onClick={() => openSource(primary)}>
        <BookOpen size={13} aria-hidden="true" />
        <span>回看出处 · {referenceTime(primary.start)}</span>
      </button> : null}
      <WorkspaceDisclosure label={`查看出处 · ${sources.length} 处`} className="practice-source-disclosure">
        <ol className="practice-source-list" aria-label="引用片段">
          {sources.map((source, index) => {
            const canOpen = source.canLocate && Boolean(onOpenCitationReference);
            const excerptId = `${identity}-excerpt-${index}`;
            const location = source.validStart
              ? `${referenceTime(source.start)}${source.end != null && source.end > source.start ? `–${referenceTime(source.end)}` : ""}`
              : "时间未提供";
            const label = videoLabel(source);
            const heading = <>
              <span className="practice-source-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span className="practice-source-heading-text"><span className="practice-source-video">{label}</span><span className="practice-source-time">{location}</span></span>
              {canOpen ? <ArrowUpRight size={14} className="practice-source-arrow" aria-hidden="true" /> : null}
            </>;
            return <li key={source.key}>
              {canOpen ? <button type="button" className="practice-source-heading" aria-label={`定位到 ${label} · ${location}`}
                aria-describedby={excerptId} onClick={() => openSource(source)}>{heading}</button>
                : <div className="practice-source-heading">{heading}</div>}
              <p id={excerptId} className="practice-source-excerpt">{source.text || "未提供原文摘录。"}</p>
              {!canOpen ? <p className="practice-source-unavailable">{!source.validStart ? "没有可核验的定位时间，暂不提供跳转。" : !source.canLocate ? "来源缺少可用的视频定位信息，暂不提供跳转。" : "当前页面未提供跳转操作，原文仍可核对。"}</p> : null}
            </li>;
          })}
        </ol>
      </WorkspaceDisclosure>
    </section>
  );
}
