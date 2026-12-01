import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, LoaderCircle, RotateCcw, Sparkles } from "lucide-react";

import { WorkspaceOverviewContent } from "./WorkspaceOverviewContent";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceVideoScopePicker } from "../shared/WorkspaceVideoScopePicker";
import { meaningfulSummaryTitle } from "../../model/summaryDisplayTitle";

export function WorkspaceSeriesOverviewView({
  activeSeries,
  ui,
  summariesByVideoId,
  loading,
  statusByVideoId = {},
  onRetry,
  citationFocus,
  onOpenVideoSummary,
}) {
  const [selectedVideoId, setSelectedVideoId] = useState("all");
  const [expandedVideoIds, setExpandedVideoIds] = useState(() => new Set());
  const seriesVideos = activeSeries?.videos ?? [];
  const showingAll = selectedVideoId === "all";
  const visibleVideos = showingAll
    ? seriesVideos
    : seriesVideos.filter((video) => video.id === selectedVideoId);

  useEffect(() => {
    if (!citationFocus?.videoId) {
      return;
    }
    setSelectedVideoId(citationFocus.videoId);
  }, [citationFocus]);

  useEffect(() => {
    if (!citationFocus?.videoId || loading || selectedVideoId !== citationFocus.videoId) {
      return;
    }
    document.getElementById(`series-overview-${citationFocus.videoId}`)?.scrollIntoView?.({
      behavior: "smooth",
      block: "center",
    });
  }, [citationFocus, loading, selectedVideoId]);

  if (!seriesVideos.length) {
    return (
      <WorkspaceStateBlock
        title="系列暂无视频"
        description="视频处理完后，这里会汇总每个视频的 AI 概括。"
        dashed
      />
    );
  }

  return (
    // Same width and right alignment as WorkspaceContentOutline's two-column grid (48rem text + outline + gap),
    // so each video's summary gets the single-video width instead of being squeezed into max-w-3xl.
    <div className="@container ml-auto flex w-full max-w-[calc(48rem+11rem+10rem)] flex-col gap-6 pb-12">
      <div className="flex border-b border-line/80 pb-5">
        <WorkspaceVideoScopePicker
          videos={seriesVideos}
          value={selectedVideoId}
          onChange={setSelectedVideoId}
        />
      </div>
      {loading ? <p role="status" className="flex items-center gap-2 text-xs text-subtle"><LoaderCircle size={14} className="animate-spin" />正在读取概括，已就绪的内容可先查看</p> : null}

      {visibleVideos.map((video) => {
        const summary = summariesByVideoId?.[video.id] ?? null;
        const loadState = statusByVideoId[video.id];
        const expanded = !showingAll || expandedVideoIds.has(video.id);

        if (!summary) {
          return (
            <article
              id={`series-overview-${video.id}`}
              key={video.id}
              className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-1 py-4"
            >
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-strong [overflow-wrap:anywhere]">{video.title}</h2>
                <p className="mt-1 text-sm text-subtle" role={loadState?.status === "failed" ? "alert" : undefined}>
                  {loadState?.status === "loading" ? "正在读取概括…" : loadState?.status === "failed" ? loadState.error || "读取失败，可单独重试" : "尚未生成 AI 概括"}
                </p>
              </div>
              {loadState?.status === "loading" ? <LoaderCircle size={16} className="animate-spin text-subtle" aria-label="正在读取" /> : loadState?.status === "failed" ? (
                <button type="button" onClick={() => onRetry?.(video.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-sm text-body hover:bg-soft"><RotateCcw size={14} />重试此视频</button>
              ) : (
              <button
                type="button"
                onClick={() => onOpenVideoSummary?.(video.id)}
                className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-accent/25 bg-accent/5 px-3 py-2 text-sm font-semibold text-accent transition-colors hover:bg-accent/10"
              >
                <Sparkles size={15} aria-hidden="true" />
                去生成概括
              </button>
              )}
            </article>
          );
        }

        const chapterIndex = seriesVideos.findIndex((item) => item.id === video.id);
        const title = video.title?.trim() || `第 ${chapterIndex + 1} 节`;
        const theme = meaningfulSummaryTitle(summary.title, title);

        return (
          <section
            id={`series-overview-${video.id}`}
            key={video.id}
            className={`flex flex-col gap-6 border-b border-line/80 pb-10 last:border-b-0 ${
              citationFocus?.videoId === video.id ? "rounded-2xl ring-2 ring-accent/20" : ""
            }`}
          >
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-2 ${
                showingAll
                  ? "sticky top-0 z-20 border-b border-line/70 bg-surface/85 py-3 backdrop-blur"
                  : ""
              }`}
            >
              <div className="flex min-w-0 basis-full items-baseline gap-3 @[600px]:basis-0 @[600px]:flex-1">
                <span className="shrink-0 text-xs font-medium tabular-nums text-faint" aria-hidden="true">{String(chapterIndex + 1).padStart(2, "0")}</span>
                <h2 className="min-w-0 flex-1 text-lg font-semibold text-strong [overflow-wrap:anywhere]" title={title}>{title}</h2>
              </div>
              {showingAll ? (
                <button type="button" aria-expanded={expanded} aria-controls={`series-summary-content-${video.id}`} onClick={() => setExpandedVideoIds((previous) => {
                  const next = new Set(previous);
                  if (next.has(video.id)) next.delete(video.id); else next.add(video.id);
                  return next;
                })} className="inline-flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-sm text-subtle hover:bg-soft">
                  {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}{expanded ? "收起" : "展开概括"}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onOpenVideoSummary?.(video.id)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-sm font-medium text-subtle transition-colors hover:bg-soft hover:text-strong"
              >
                进入视频概括
                <ExternalLink size={14} aria-hidden="true" />
              </button>
            </div>
            {theme ? <p className="text-sm font-medium text-body">{theme}</p> : null}
            {!expanded ? <p className="text-sm leading-relaxed text-subtle">{summary.one_sentence_summary || summary.core_problem || "展开查看章节、要点和逐字稿。"}</p> : (
            <div id={`series-summary-content-${video.id}`}><WorkspaceOverviewContent
              ui={ui}
              summary={summary}
              citationFocus={citationFocus?.videoId === video.id ? citationFocus : null}
              sectionHeadingLevel={3}
              contentScopeId={video.id}
            /></div>
            )}
          </section>
        );
      })}
    </div>
  );
}
