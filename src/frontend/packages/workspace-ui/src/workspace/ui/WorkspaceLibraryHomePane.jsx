import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  BookOpen,
  RefreshCw,
  Check,
  Layers,
  Link2,
  ListChecks,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { blurVariant, staggerContainer } from "../../lib/animations";
import { isBilibiliInboxSeries, isPlaygroundSeries } from "../model/workspaceControllerConstants";
import { useWorkspaceRuntime } from "../../runtime/WorkspaceProvider";
import { useActiveVideoJobs } from "../model/useActiveVideoJobs";
import { searchLibraryTitles } from "../model/libraryTitleSearch";
import { WorkspaceCover, formatDuration } from "./shared/WorkspaceCover";
import { WorkspaceSelectionBar } from "./shared/WorkspaceSelectionControls";
import { getCourseDisplayTitle } from "./shared/courseDisplayTitle";
import { formatTimestamp } from "../../shared/lib/time";
import "./libraryHome.css";

const QUEUED_JOB_STATUSES = new Set(["queued", "retrying"]);
const SORTS = [{ id: "recent", label: "最近更新" }, { id: "title", label: "名称" }];

function videoStage(video, jobState) {
  if (jobState) return jobState;
  if (video.processed) return "processed";
  if (video.status === "source_missing") return "missing";
  if (video.status === "linked" || video.isLinked) return "linked";
  return "pending";
}

const STAGE_LABELS = { running: "处理中", queued: "排队中", processed: "已生成", linked: "仅链接", missing: "链接丢失", pending: "待生成" };

function latestUpdate(series) {
  return series.videos.reduce((latest, video) => (video.updatedAt > latest ? video.updatedAt : latest), "");
}

function coverOf(series) {
  return series.videos.find((video) => video.coverUrl)?.coverUrl ?? "";
}

function updateLabel(series) {
  const value = latestUpdate(series);
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "long", day: "numeric",
  }).format(date);
}

function describeSeries(series, jobStates) {
  const total = series.videos.length;
  const processed = series.videos.filter((video) => video.processed).length;
  const active = series.videos.filter((video) => jobStates.has(video.id)).length;
  const linked = series.videos.filter((video) => !video.processed && (video.status === "linked" || video.isLinked)).length;
  return { total, processed, active, linked };
}

const LINK_PLACEHOLDER = "粘贴 B站、YouTube 或抖音链接，视频或合集链接皆可";

/** The link input with the upload button inside it, shared by the start screen and the library. */
function LinkField({ url, onChange, onUpload, large = false }) {
  return (
    <div className="relative min-w-0 flex-1">
      <Link2 size={17} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-faint" />
      <input
        // Share sheets paste "【标题】 https://…", which type="url" rejects before submit; the
        // server extracts the link from the text. inputMode keeps the URL keyboard on phones.
        type="text"
        inputMode="url"
        autoComplete="off"
        value={url}
        onChange={(event) => onChange(event.target.value)}
        placeholder={LINK_PLACEHOLDER}
        aria-label="视频链接"
        className={`w-full rounded-lg border border-line bg-surface pl-11 text-[16px] text-strong outline-none transition-colors placeholder:text-faint hover:border-line-strong focus:border-accent/45 focus:ring-2 focus:ring-accent/10 sm:text-[14px] ${onUpload ? "pr-14" : "pr-4"} ${large ? "h-12" : "h-11"}`}
      />
      {onUpload ? (
        <button
          type="button"
          onClick={onUpload}
          aria-label="上传本地视频或音频"
          className="group/upload absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-faint transition-colors hover:bg-muted hover:text-strong"
        >
          <Upload size={18} />
          <span role="tooltip" className="pointer-events-none absolute bottom-[calc(100%+8px)] right-0 whitespace-nowrap rounded-lg bg-inverse px-2.5 py-1 text-xs font-medium text-on-inverse opacity-0 transition-opacity group-hover/upload:opacity-100 group-focus-visible/upload:opacity-100">
            上传本地视频或音频
          </span>
        </button>
      ) : null}
    </div>
  );
}

/** Compact link field shown above a non-empty library (hosts that import by link). */
function LinkBar({ onStart, onUpload }) {
  const [url, setUrl] = useState("");
  const submit = (event) => {
    event.preventDefault();
    if (url.trim()) {
      onStart(url.trim());
      setUrl("");
    }
  };
  return (
    <form onSubmit={submit} className="bookshelf-link-form">
      <LinkField url={url} onChange={setUrl} onUpload={onUpload} />
      <button type="submit" disabled={!url.trim()} className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-sm font-semibold text-on-accent transition-colors hover:bg-accent/90 active:bg-accent/80 disabled:bg-softer disabled:text-ghost">
        添加 <ArrowRight size={15} />
      </button>
    </form>
  );
}

/** Hosts without link import (Local) open their own import panel from a field-shaped button. */
function AddBar({ onAdd, secondary = false }) {
  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label="添加系列：贴链接、选本地文件或导入课程"
      className={`bookshelf-import-button${secondary ? " is-secondary" : ""}`}
    >
      <Plus size={16} strokeWidth={1.6} aria-hidden="true" />
      导入课程
    </button>
  );
}

/**
 * First screen for hosts that import by link (Cloud): one input instead of a choice between
 * "video" and "series" — the import preview resolves either kind from the same URL.
 */
function StartFromLink({ onStart, onUpload, hint, extra }) {
  const [url, setUrl] = useState("");
  const submit = (event) => {
    event.preventDefault();
    if (url.trim()) onStart(url.trim());
  };
  return (
    <motion.section variants={blurVariant} className="bookshelf-empty">
      <BookOpen size={20} strokeWidth={1.6} className="bookshelf-empty-icon" aria-hidden="true" />
      <h2>添加第一门课程</h2>
      <p className="bookshelf-empty-description">粘贴视频或合集链接，预览并选择要导入的课节。</p>
      <form onSubmit={submit} className="mt-7 flex w-full flex-col gap-2.5 sm:flex-row">
        <LinkField url={url} onChange={setUrl} onUpload={onUpload} large />
        <button type="submit" disabled={!url.trim()} className="inline-flex h-12 items-center justify-center gap-1.5 rounded-xl bg-inverse px-6 text-sm font-semibold text-on-inverse transition-colors hover:opacity-90 disabled:bg-softer disabled:text-ghost">
          开始 <ArrowRight size={15} />
        </button>
      </form>
      {hint ? <p className="mt-3 text-sm text-faint">{hint}</p> : null}
      {extra ? <div className="mt-8 w-full">{extra}</div> : null}
    </motion.section>
  );
}

function StartWithoutLink({ onAdd }) {
  return (
    <motion.section variants={blurVariant} className="bookshelf-empty">
      <BookOpen size={20} strokeWidth={1.6} className="bookshelf-empty-icon" aria-hidden="true" />
      <h2>添加第一门课程</h2>
      <p className="bookshelf-empty-description">选择本地视频、音频，或粘贴课程链接。</p>
      <div className="mt-7"><AddBar onAdd={onAdd} /></div>
    </motion.section>
  );
}

function RunningStrip({ jobs, videoIndex, syncing, notice }) {
  const [expanded, setExpanded] = useState(false);
  const items = jobs.map((job) => ({ job, entry: videoIndex.get(job.resource.id) }));
  if (!items.length && !syncing && !notice) return null;
  return (
    <motion.section variants={blurVariant} className="flex flex-col gap-2 border-l-2 border-accent/40 py-1 pl-3" aria-label="正在处理">
      <span className="flex flex-wrap shrink-0 items-center gap-2 text-xs font-semibold text-strong">
        活动任务 {items.length}{syncing ? <span className="text-xs font-normal text-faint">正在同步全部分页…</span> : null}
      </span>
      <div className="grid min-w-0 gap-x-5 gap-y-1 sm:grid-cols-2">
        {(expanded ? items : items.slice(0, 4)).map(({ job, entry }) => {
          const queued = QUEUED_JOB_STATUSES.has(job.status);
          return (
            <div key={job.job_id} className="flex min-w-0 items-center gap-3 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs text-body">{entry?.video.title ?? `视频 ${job.resource.id}`}</p>
              </div>
              <span className="shrink-0 pr-1 text-xs font-medium text-faint">{job.verificationPending ? "待核验" : job.status === "cancelling" ? "正在取消" : queued ? "排队中" : "处理中"}</span>
            </div>
          );
        })}
      </div>
      {items.length > 4 ? <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} className="self-start py-1 text-xs text-accent">{expanded ? "收起任务" : `显示其余 ${items.length - 4} 项任务`}</button> : null}
      {notice ? <p role="status" className="text-xs leading-relaxed text-warning">{notice}</p> : null}
    </motion.section>
  );
}

function SeriesCard({ series, jobStates, selecting, selected, onOpen, onToggle, onSelectVideo }) {
  const counts = describeSeries(series, jobStates);
  const single = series.videos.length === 1 ? series.videos[0] : null;
  const stage = single ? videoStage(single, jobStates.get(single.id)) : null;
  const displayTitle = getCourseDisplayTitle(series);
  const updatedAt = updateLabel(series);
  const singleDuration = single ? formatDuration(single.durationSeconds) : "";
  const coverBadge = single ? singleDuration : counts.total > 0 ? `${counts.total} 节` : "";
  return <motion.article variants={blurVariant} aria-label={displayTitle.title} className={`collection-card ${single ? "is-single-course" : ""} ${selected ? "is-selected" : ""}`}>
    <div className="collection-book" aria-hidden="true">
      <WorkspaceCover url={coverOf(series)} seed={series.id} />
      {coverBadge ? <span className="collection-cover-badge">{coverBadge}</span> : null}
    </div>
    <div className="collection-card-body">
      <div className="collection-card-copy">
        {displayTitle.source ? <span className="collection-book-source">{displayTitle.source}</span> : null}
        <h3 className="collection-book-title" title={displayTitle.fullTitle}>{displayTitle.title}</h3>
        {displayTitle.subtitle ? <p className="collection-book-subtitle">{displayTitle.subtitle}</p> : null}
        <div className="collection-card-meta">
          <span>{single ? STAGE_LABELS[stage] : counts.total ? `已生成 ${counts.processed} / ${counts.total}` : "还没有视频"}</span>
          <span>{counts.total} 节内容</span>
          {singleDuration ? <span>{singleDuration}</span> : null}
          {counts.active ? <span className="collection-card-active">{counts.active} 个处理中</span> : null}
          {updatedAt ? <span className="collection-card-updated">更新于 {updatedAt}</span> : null}
        </div>
      </div>
      {!selecting && !single && series.videos.length > 0 ? <ol className="collection-card-chapters" aria-label={`${displayTitle.title} 的课节`}>
        {series.videos.slice(0, 2).map((video) => <li key={video.id}>
          <button type="button" onClick={() => onSelectVideo ? onSelectVideo(series.id, video.id) : onOpen(series.id)} aria-label={`打开章节 ${video.title}`}>
            <span className="collection-chapter-title">{video.title}</span>
            {formatDuration(video.durationSeconds) ? <span className="collection-chapter-duration">{formatDuration(video.durationSeconds)}</span> : null}
            <ArrowRight size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </li>)}
      </ol> : null}
      <div className="collection-card-actions">
        {!selecting && single ? <button type="button" onClick={() => onSelectVideo ? onSelectVideo(series.id, single.id) : onOpen(series.id)} aria-label={`进入课节 ${single.title}`} className="collection-open-lesson">开始学习<ArrowRight size={14} aria-hidden="true" /></button> : null}
        {selecting ? <button type="button" onClick={() => onToggle(series.id)} aria-label={`选择 ${series.title}`} aria-pressed={selected}
          className="collection-select-course"><Check size={14} aria-hidden="true" />{selected ? "已选择" : "选择课程"}</button>
          : <button type="button" onClick={() => onOpen(series.id)} aria-label={`打开 ${series.title}`} className="collection-open-course">{single ? "课程概览" : "打开课程"}{single ? null : <ArrowRight size={14} aria-hidden="true" />}</button>}
      </div>
    </div>
  </motion.article>;
}

function ResumeLearning({ resume, loading, error, onResume, onRetry, videoIndex, allSeries, jobStates }) {
  if (!resume && !loading && !error) return null;
  if (!resume) return <section className="bookshelf-resume-status" aria-label="继续学习">
    <p role={error ? "alert" : "status"}>{error || "正在找回上次学习位置…"}</p>
    {error ? <button type="button" onClick={onRetry} disabled={loading} className="workspace-learning-small-action"><RefreshCw size={13} aria-hidden="true" />重新读取</button> : null}
  </section>;
  const entry = resume.video_id ? videoIndex?.get(resume.video_id) : null;
  const course = entry?.series ?? (resume.series_id ? allSeries?.find((series) => series.id === resume.series_id) : null);
  const courseTitle = course ? getCourseDisplayTitle(course).title : (resume.series_title || "");
  const thumbUrl = entry?.video?.coverUrl || (course ? coverOf(course) : "");
  const duration = entry?.video ? formatDuration(entry.video.durationSeconds) : "";
  const counts = course && jobStates ? describeSeries(course, jobStates) : null;
  const location = resume.last_tool === "preview" ? `上次看到 ${formatTimestamp(resume.position_seconds ?? 0)}`
    : resume.reading?.[resume.last_tool]?.anchor_label ? `上次读到 ${resume.reading[resume.last_tool].anchor_label}` : "";
  const summaryMeta = [location, counts && counts.total > 1 ? `已生成 ${counts.processed} / ${counts.total} 节` : ""].filter(Boolean).join(" · ");
  return <section className={`bookshelf-resume${course || thumbUrl ? " has-cover" : ""}`} aria-label="继续学习">
    {course || thumbUrl ? <div className="bookshelf-resume-thumb" aria-hidden="true">
      <WorkspaceCover url={thumbUrl} seed={resume.video_id || resume.series_id || resume.video_title} iconSize={20} />
      {duration ? <span className="collection-cover-badge">{duration}</span> : null}
    </div> : null}
    <div className="bookshelf-resume-copy">
      <span className="bookshelf-resume-eyebrow"><BookOpen size={16} strokeWidth={1.6} aria-hidden="true" />上次学习{courseTitle ? ` · ${courseTitle}` : ""}</span>
      <strong title={resume.video_title}>{resume.video_title}</strong>
      {summaryMeta ? <p>{summaryMeta}</p> : null}
      {error ? <p role="alert" className="text-warning">{error}</p> : null}
    </div>
    <button type="button" onClick={() => onResume?.(resume)} className="bookshelf-resume-action">继续学习<ArrowRight size={14} aria-hidden="true" /></button>
  </section>;
}

function BasketCard({ series, label, jobStates, onOpen }) {
  const counts = describeSeries(series, jobStates);
  return <button type="button" onClick={() => onOpen(series.id)} aria-label={`打开${label}`} className="collection-basket">
    <span className="collection-basket-icon" aria-hidden="true"><Layers size={16} /></span>
    <span className="collection-basket-copy"><strong>{label}</strong><small>{counts.total} 个视频 · 已生成 {counts.processed} / {counts.total}
      {counts.active ? ` · ${counts.active} 个处理中` : ""}</small></span>
    <ArrowRight size={15} className="collection-basket-arrow" aria-hidden="true" />
  </button>;
}

function LibrarySearchResults({ results, query, jobStates, onSelectSeries, onSelectVideo, selecting, selectedIds, onToggle }) {
  if (!results.length) {
    return <p role="status" className="px-3 py-8 text-center text-sm text-faint">没有找到「{query.trim()}」相关的系列或视频。</p>;
  }
  const matchedVideoCount = results.reduce((total, result) => total + result.videos.length, 0);
  return <div className="min-w-0">
    <p role="status" className="mb-4 text-xs text-subtle">找到 {results.length} 个来源 · {matchedVideoCount} 个匹配视频</p>
    <ul aria-label="标题搜索结果" className="divide-y divide-line-soft">
      {results.map(({ series, label, videos }) => {
        const special = isBilibiliInboxSeries(series) || isPlaygroundSeries(series);
        const displayTitle = special ? { title: label } : getCourseDisplayTitle(series);
        return <li key={series.id} className="min-w-0 py-5 first:pt-0 last:pb-0">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={() => onSelectSeries?.(series.id)} aria-label={`打开 ${label}`} title={series.title}
              className="group flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25">
              <span className="min-w-0">
                <span className="block text-xs text-faint">{special ? "视频收纳" : displayTitle.source || "课程系列"}</span>
                <strong className="mt-1 block break-words text-base font-medium text-strong">{displayTitle.title}</strong>
                {displayTitle.subtitle ? <span className="mt-1 block text-xs leading-relaxed text-subtle">{displayTitle.subtitle}</span> : null}
              </span>
              <ArrowRight size={15} aria-hidden="true" className="shrink-0 text-faint group-hover:text-accent" />
            </button>
            {selecting && !special ? <button type="button" onClick={() => onToggle(series.id)} aria-label={`选择 ${series.title}`} aria-pressed={selectedIds.includes(series.id)}
              className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 ${selectedIds.includes(series.id) ? "border-accent/30 bg-accent/10 text-accent" : "border-line text-faint hover:bg-sunken"}`}>
              <Check size={16} aria-hidden="true" />
            </button> : null}
          </div>
          {videos.length ? <ol aria-label={`${label} 的匹配视频`} className="mt-2 space-y-1">
            {videos.map(({ video, ordinal }) => <li key={video.id}>
              <button type="button" onClick={() => onSelectVideo ? onSelectVideo(series.id, video.id) : onSelectSeries?.(series.id)} aria-label={`打开视频 ${video.title} · ${label}`}
                className="group flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25">
                <span className="w-7 shrink-0 text-xs tabular-nums text-faint">{String(ordinal).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1">
                  <strong className="block break-words text-sm font-medium text-body group-hover:text-strong">{video.title}</strong>
                  <span className="mt-1 block text-xs leading-relaxed text-faint">所属{special ? "收纳区" : "课程"}：{displayTitle.title}</span>
                  <span className="mt-1 flex flex-wrap gap-2 text-xs text-subtle"><span>{STAGE_LABELS[videoStage(video, jobStates.get(video.id))]}</span>{formatDuration(video.durationSeconds) ? <span>{formatDuration(video.durationSeconds)}</span> : null}</span>
                </span>
                <ArrowRight size={14} aria-hidden="true" className="shrink-0 text-faint group-hover:text-accent" />
              </button>
            </li>)}
          </ol> : <p className="mt-1 px-3 text-xs text-faint">系列名称匹配 · {series.videos.length} 个视频</p>}
        </li>;
      })}
    </ul>
  </div>;
}

/** Kept in the first slot before the browser extension has added anything, so users know it exists. */
function InboxPlaceholderCard({ comingSoon }) {
  return (
    <motion.div variants={blurVariant} className="collection-basket collection-basket--placeholder">
      <span className="collection-basket-icon" aria-hidden="true"><Layers size={16} /></span>
      <span className="collection-basket-copy">
        <strong>B站导入{comingSoon ? <span className="ml-2 text-xs font-normal text-faint">即将支持</span> : null}</strong>
        <small>浏览器扩展加入的视频会放在这里</small>
      </span>
    </motion.div>
  );
}

function SelectionBar({ selectedCount, totalCount, onSelectAll, onClear, onDelete }) {
  return (
    <AnimatePresence>
      {selectedCount > 0 ? (
        <motion.div
          initial={{ y: 6, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 6, opacity: 0 }}
          transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
          className="sticky bottom-4 z-20 mx-auto w-full max-w-md"
        >
          <WorkspaceSelectionBar
            surface="raised"
            label="批量选择系列"
            selectedCount={selectedCount}
            totalCount={totalCount}
            onSelectAll={onSelectAll}
            onClear={onClear}
            extra={
              <button type="button" onClick={onDelete} className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-danger-subtle px-3 py-1.5 text-xs font-semibold text-danger transition-colors hover:bg-danger/15">
                <Trash2 size={14} /> 删除
              </button>
            }
          />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function WorkspaceLibraryHomePane({
  library,
  onSelectSeries,
  onSelectVideo,
  onAddSeries,
  onRefreshLibrary,
  onRequestBulkDelete,
  linkStart = null,
  showPlayground = true,
  inboxComingSoon = false,
  learningResume = null,
  learningResumeLoading = false,
  learningResumeError = "",
  onResumeLearning,
  onRetryLearningResume,
  learningTools = null,
}) {
  const allSeries = library?.series ?? [];
  const inbox = allSeries.find(isBilibiliInboxSeries) ?? null;
  const playground = allSeries.find(isPlaygroundSeries) ?? null;
  const regularSeries = allSeries.filter((item) => !isBilibiliInboxSeries(item) && !isPlaygroundSeries(item));
  const totalVideos = allSeries.reduce((count, item) => count + item.videos.length, 0);
  const empty = totalVideos === 0 && regularSeries.length === 0;

  const { api } = useWorkspaceRuntime();
  const { jobs, syncing: jobsSyncing, notice: jobsNotice } = useActiveVideoJobs(api, !empty, onRefreshLibrary);
  const jobStates = useMemo(() => new Map(jobs.map((job) => [job.resource.id, QUEUED_JOB_STATUSES.has(job.status) ? "queued" : "running"])), [jobs]);
  const videoIndex = useMemo(() => {
    const index = new Map();
    for (const series of allSeries) for (const video of series.videos) index.set(video.id, { series, video });
    return index;
  }, [allSeries]);

  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("recent");
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const normalizedQuery = query.trim().toLowerCase();
  const searchResults = useMemo(() => searchLibraryTitles(allSeries, normalizedQuery).sort((first, second) => sort === "title"
    ? first.label.localeCompare(second.label, "zh-CN")
    : latestUpdate(second.series) > latestUpdate(first.series) ? 1 : latestUpdate(second.series) < latestUpdate(first.series) ? -1 : 0), [allSeries, normalizedQuery, sort]);
  const visibleSeries = useMemo(() => {
    const matches = normalizedQuery
      ? searchResults.filter(({ series }) => !isBilibiliInboxSeries(series) && !isPlaygroundSeries(series)).map(({ series }) => series)
      : regularSeries;
    return [...matches].sort(sort === "title"
      ? (a, b) => a.title.localeCompare(b.title, "zh-CN")
      : (a, b) => (latestUpdate(b) > latestUpdate(a) ? 1 : latestUpdate(b) < latestUpdate(a) ? -1 : 0));
  }, [regularSeries, normalizedQuery, sort, searchResults]);
  const seriesIdsKey = regularSeries.map((series) => series.id).join("\u0000");
  useEffect(() => {
    const available = new Set(regularSeries.map((series) => series.id));
    setSelectedIds((current) => current.filter((id) => available.has(id)));
  }, [seriesIdsKey]);
  const toggleSelected = (id) => setSelectedIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  const stopSelecting = () => {
    setSelecting(false);
    setSelectedIds([]);
  };

  // Dropping media anywhere on the home page opens the upload with those files already picked.
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const acceptsDrop = Boolean(linkStart?.onUploadFiles);
  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const dropHandlers = acceptsDrop ? {
    onDragEnter: (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver: (event) => {
      if (hasFiles(event)) event.preventDefault();
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.length) linkStart.onUploadFiles(files);
    },
  } : {};

  const showInboxCard = Boolean(inbox?.videos.length);
  const showPlaygroundCard = showPlayground && Boolean(playground?.videos.length);
  const showInboxPlaceholder = !showInboxCard && !normalizedQuery && !selecting;

  return (
    <div className="workspace-library-home bookshelf relative z-10 h-full min-w-0 flex-1" {...dropHandlers}>
    <motion.section
      key="library-home:pane"
      variants={blurVariant}
      initial={false}
      animate="animate"
      exit="exit"
      className="bookshelf-scroll h-full w-full overflow-y-auto"
    >
      <motion.div variants={staggerContainer} initial={false} animate="animate" className={`bookshelf-content${learningTools ? " has-library-tools" : ""}`}>
        <header className="bookshelf-header">
          <div className="bookshelf-header-copy">
            <h1>课程库</h1>
            {!empty ? <p>{regularSeries.length} 个系列 · {totalVideos} 个视频</p> : null}
          </div>
          {!empty ? <div className="bookshelf-header-action">
            {linkStart ? <LinkBar onStart={linkStart.onStart} onUpload={linkStart.onUpload} /> : <AddBar onAdd={onAddSeries} secondary={Boolean(learningResume)} />}
          </div> : null}
        </header>
        {learningTools ? <aside className="bookshelf-navigation" aria-label="课程库导航">
          <h2>学习工具</h2>
          {learningTools}
        </aside> : null}
        <div className="bookshelf-body">
        {empty ? (
          linkStart
            ? <StartFromLink onStart={linkStart.onStart} onUpload={linkStart.onUpload} hint={linkStart.hint} extra={linkStart.extra} />
            : <StartWithoutLink onAdd={onAddSeries} />
        ) : (
          <>
            <ResumeLearning resume={learningResume} loading={learningResumeLoading} error={learningResumeError}
              onResume={onResumeLearning} onRetry={onRetryLearningResume}
              videoIndex={videoIndex} allSeries={allSeries} jobStates={jobStates} />
            <RunningStrip jobs={jobs} videoIndex={videoIndex} syncing={jobsSyncing} notice={jobsNotice} />

            <section className="bookshelf-shelf" aria-label="课程书架">
            <div className="bookshelf-shelf-header">
              <div className="bookshelf-shelf-heading">
                <h2>{normalizedQuery ? "搜索结果" : selecting ? "管理课程" : "我的课程"}</h2>
              </div>
              <div className="bookshelf-toolbar">
                <div className="bookshelf-search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape" && query) {
                        event.preventDefault();
                        setQuery("");
                      }
                    }}
                    placeholder="搜索系列或视频"
                    aria-label="搜索系列或视频"
                    className="bookshelf-search-input"
                  />
                </div>
                <select value={sort} onChange={(event) => setSort(event.target.value)} aria-label="排序方式" className="bookshelf-mobile-sort">
                  {SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
                <div className="bookshelf-sort" role="group" aria-label="排序">
                  {SORTS.map((option) => (
                    <button key={option.id} type="button" onClick={() => setSort(option.id)} aria-pressed={sort === option.id}
                      className={sort === option.id ? "is-active" : ""}>
                      {option.label}
                    </button>
                  ))}
                </div>
                {onRequestBulkDelete && regularSeries.length ? (
                  <button type="button" onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
                    aria-label={selecting ? "完成批量管理" : "批量管理"} aria-pressed={selecting}
                    className={`bookshelf-manage ${selecting ? "is-active" : ""}`}>
                    {selecting ? <><X size={15} aria-hidden="true" /> 完成</> : <><ListChecks size={16} aria-hidden="true" /><span>管理</span></>}
                  </button>
                ) : null}
              </div>
            </div>
            {selecting ? <p className="bookshelf-selection-hint">选择要管理的课程。删除前仍会请你确认。</p> : null}
            {normalizedQuery ? <LibrarySearchResults results={searchResults} query={query} jobStates={jobStates}
              onSelectSeries={onSelectSeries} onSelectVideo={onSelectVideo} selecting={selecting} selectedIds={selectedIds} onToggle={toggleSelected} /> : <>
            <motion.div variants={staggerContainer} initial={false} animate="animate" className="bookshelf-grid" aria-label="系列列表">
              {visibleSeries.map((series) => (
                <SeriesCard
                  key={series.id}
                  series={series}
                  jobStates={jobStates}
                  selecting={selecting}
                  selected={selectedIds.includes(series.id)}
                  onOpen={onSelectSeries}
                  onSelectVideo={onSelectVideo}
                  onToggle={toggleSelected}
                />
              ))}
            </motion.div>
            </>}
            {!normalizedQuery && !selecting && (showInboxCard || showPlaygroundCard || showInboxPlaceholder) ? <div className="collection-baskets" aria-label="视频收纳">
              {showInboxCard ? <BasketCard series={inbox} label="B站导入" jobStates={jobStates} onOpen={onSelectSeries} /> : null}
              {showPlaygroundCard ? <BasketCard series={playground} label="单个视频" jobStates={jobStates} onOpen={onSelectSeries} /> : null}
              {showInboxPlaceholder ? <InboxPlaceholderCard comingSoon={inboxComingSoon} /> : null}
            </div> : null}
            </section>

            {selecting ? (
              <SelectionBar
                selectedCount={selectedIds.length}
                totalCount={visibleSeries.length}
                onSelectAll={() => setSelectedIds(visibleSeries.map((series) => series.id))}
                onClear={() => setSelectedIds([])}
                onDelete={() => onRequestBulkDelete?.(selectedIds)}
              />
            ) : null}
          </>
        )}
        </div>
      </motion.div>
    </motion.section>
    {/* Outside the scrolling section so it covers the visible page however far it is scrolled. */}
    <AnimatePresence>
      {dragging ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="pointer-events-none absolute inset-0 z-30 flex p-3"
        >
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-accent/60 bg-surface/95 text-center">
            <Upload size={26} className="text-accent" />
            <p className="text-base font-semibold text-accent">松手开始上传</p>
            <p className="text-sm text-accent/80">视频或音频文件，可以一次放多个</p>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
    </div>
  );
}
