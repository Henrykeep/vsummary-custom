import {useWorkspaceRuntime} from "../../../runtime/WorkspaceProvider";
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import ReactMarkdown, {defaultUrlTransform} from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkRepairBoldDelimiterFlanking } from "../../model/markdownBoldCompat";
import { remarkHighlightMarks } from "../../model/markdownHighlightMarks";
import { remarkCitationLinks } from "../../model/markdownCitations";
import { createNoteImageMarkerPattern } from "../../model/noteImageMarkers";
import { remarkOmitImagePlaceholders } from "../../model/markdownImages";
import { Check, Copy, Maximize2 } from "lucide-react";
import { WorkspaceImagePreview } from "./WorkspaceImagePreview";
import { getFloatingPosition } from "../../../shared/lib/floatingPosition";

const CITATION_PREVIEW_TEXT_MAX_LENGTH = 300;
const CITATION_PREVIEW_WIDTH = 360;
const CITATION_PREVIEW_ESTIMATED_MAX_HEIGHT = 260;
const CITATION_PREVIEW_GAP = 8;
const CITATION_PREVIEW_VIEWPORT_PADDING = 16;
const THINK_BLOCK_PATTERN = /<think>([\s\S]*?)(?:<\/think>|$)/gi;
const MarkdownRenderContext = createContext(null);

function normalizeCitations(citations) {
  if (!Array.isArray(citations)) {
    return [];
  }
  return citations.filter((citation) => citation && typeof citation === "object" && typeof citation.id === "string");
}

function truncateCitationText(text) {
  if (typeof text !== "string") {
    return "";
  }
  const normalizedText = text.trim();
  if (normalizedText.length <= CITATION_PREVIEW_TEXT_MAX_LENGTH) {
    return normalizedText;
  }
  return `${normalizedText.slice(0, CITATION_PREVIEW_TEXT_MAX_LENGTH).trimEnd()}...`;
}

function normalizeMathDelimiters(content) {
  if (typeof content !== "string" || !content) {
    return "";
  }
  return content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_match, expression) => `\n\n$$\n${expression.trim()}\n$$\n\n`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expression) => `$${expression.trim()}$`)
    .replace(/^[ \t]*\[\s*([^\]\n]*(?:\\[A-Za-z]+|[A-Za-z]\([^)]*\)|[A-Za-z]\s*[=+\-*/^]|[=+\-*/^]\s*[A-Za-z]|[{}_^])[^\]\n]*)\s*\][ \t]*$/gm, (_match, expression) => `$$\n${expression.trim()}\n$$`);
}

function splitThinkBlocks(content) {
  if (typeof content !== "string" || !content) {
    return [];
  }
  const parts = [];
  let cursor = 0;
  let match;
  THINK_BLOCK_PATTERN.lastIndex = 0;
  while ((match = THINK_BLOCK_PATTERN.exec(content)) !== null) {
    if (match.index > cursor) {
      parts.push({ type: "answer", content: content.slice(cursor, match.index) });
    }
    parts.push({ type: "think", content: match[1] ?? "", isOpen: !match[0].toLowerCase().endsWith("</think>") });
    cursor = THINK_BLOCK_PATTERN.lastIndex;
  }
  if (cursor < content.length) {
    parts.push({ type: "answer", content: content.slice(cursor) });
  }
  return parts.filter((part) => part.content.trim());
}

function formatCitationSlot(slot) {
  if (!slot || typeof slot !== "object") {
    return "";
  }
  const parts = [];
  if (typeof slot.video_title === "string" && slot.video_title.trim()) {
    parts.push(slot.video_title.trim());
  } else if (typeof slot.video_id === "string" && slot.video_id.trim()) {
    parts.push(slot.video_id.trim());
  }
  if (typeof slot.chapter_id === "string" && slot.chapter_id.trim()) {
    parts.push(slot.chapter_id.trim());
  }
  if (typeof slot.start_seconds === "number") {
    const end = typeof slot.end_seconds === "number" ? `-${Math.round(slot.end_seconds)}s` : "";
    parts.push(`${Math.round(slot.start_seconds)}s${end}`);
  }
  if (typeof slot.url === "string" && slot.url.trim()) {
    parts.push(slot.url.trim());
  }
  return parts.join(" · ");
}

function buildCitationPreview(citation) {
  if (!citation || typeof citation !== "object") {
    return null;
  }
  const slots = Array.isArray(citation.slots) ? citation.slots.filter((slot) => slot && typeof slot === "object") : [];
  const firstSlot = slots[0] ?? null;
  const textSlot = slots.find((slot) => typeof slot.text === "string" && slot.text.trim()) ?? firstSlot;
  const detail = formatCitationSlot(firstSlot);
  const text = truncateCitationText(textSlot?.text);
  const url = typeof firstSlot?.url === "string" ? firstSlot.url.trim() : "";
  return {
    title: `[${citation.id}] ${citation.label}`,
    sourceType: typeof citation.source_type === "string" ? citation.source_type : "",
    detail,
    text,
    url,
  };
}

function buildCitationReference(citation) {
  if (!citation || typeof citation !== "object") {
    return null;
  }
  const slots = Array.isArray(citation.slots) ? citation.slots.filter((slot) => slot && typeof slot === "object") : [];
  const videoSlot = slots.find((slot) => slot.target_type === "video" && Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0);
  const summarySlot = slots.find((slot) => slot.target_type === "summary");
  const locationSlot = videoSlot ?? summarySlot;
  if (!locationSlot) {
    return null;
  }
  const transcriptSlot = slots.find((slot) => slot.target_type === "transcript" && typeof slot.text === "string" && slot.text.trim());
  const matchedText = transcriptSlot?.text?.trim()
    || (citation.source_type === "transcript" && typeof locationSlot.text === "string" ? locationSlot.text.trim() : "");
  const seriesId = typeof locationSlot.series_id === "string" ? locationSlot.series_id.trim() : "";
  const videoId = typeof locationSlot.video_id === "string" ? locationSlot.video_id.trim() : "";
  const chapterId = typeof locationSlot.chapter_id === "string" ? locationSlot.chapter_id.trim() : "";
  return {
    ...(seriesId ? { seriesId } : {}),
    ...(videoId ? { videoId } : {}),
    ...(chapterId ? { chapterId } : {}),
    seconds: Number.isFinite(locationSlot.start_seconds) && locationSlot.start_seconds >= 0 ? locationSlot.start_seconds : null,
    endSeconds: Number.isFinite(locationSlot.end_seconds) ? locationSlot.end_seconds : null,
    matchedText,
    chapterTitle: typeof locationSlot.video_title === "string" ? locationSlot.video_title.trim() : "",
    query: "",
  };
}

function CitationPreviewCard({ preview, anchorRef, id }) {
  const cardRef = useRef(null);
  const [position, setPosition] = useState(null);

  useLayoutEffect(() => {
    const updatePosition = () => {
      const card = cardRef.current;
      const anchor = anchorRef.current;
      if (!card || !anchor) return;
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || CITATION_PREVIEW_WIDTH;
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || CITATION_PREVIEW_ESTIMATED_MAX_HEIGHT;
      const bounds = card.getBoundingClientRect();
      const next = getFloatingPosition({ triggerBounds: anchor.getBoundingClientRect(),
        menuWidth: bounds.width || Math.min(CITATION_PREVIEW_WIDTH, viewportWidth - CITATION_PREVIEW_VIEWPORT_PADDING * 2),
        menuHeight: Math.max(bounds.height, card.scrollHeight) || CITATION_PREVIEW_ESTIMATED_MAX_HEIGHT,
        viewportWidth, viewportHeight, edge: CITATION_PREVIEW_VIEWPORT_PADDING, gap: CITATION_PREVIEW_GAP });
      setPosition(current => current?.left === next.left && current?.top === next.top && current?.maxHeight === next.maxHeight ? current : next);
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updatePosition) : null;
    if (cardRef.current) observer?.observe(cardRef.current);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      observer?.disconnect();
    };
  }, [anchorRef, preview]);

  return createPortal(
    <span
      ref={cardRef}
      id={id}
      role="tooltip"
      className="pointer-events-none fixed z-50 overflow-hidden rounded-xl border border-line/90 bg-surface/95 px-4 py-3 text-left text-xs text-subtle shadow-xl shadow-stone-900/10 backdrop-blur [overflow-wrap:anywhere] dark:shadow-black/30"
      style={{ width: `min(${CITATION_PREVIEW_WIDTH}px, calc(100vw - ${CITATION_PREVIEW_VIEWPORT_PADDING * 2}px))`,
        left: position?.left ?? CITATION_PREVIEW_VIEWPORT_PADDING, top: position?.top ?? CITATION_PREVIEW_VIEWPORT_PADDING,
        maxHeight: position?.maxHeight, visibility: position ? "visible" : "hidden" }}
    >
      <span className="block font-semibold text-strong">{preview.title}</span>
      {preview.sourceType ? (
        <span className="mt-1 block text-xs uppercase tracking-wide text-faint">{preview.sourceType}</span>
      ) : null}
      {preview.detail ? (
        <span className="mt-2 block text-xs text-subtle">{preview.detail}</span>
      ) : null}
      {preview.text ? (
        <span className="mt-2 block leading-relaxed text-subtle">{preview.text}</span>
      ) : null}
      {preview.url ? (
        <span className="mt-2 block break-all text-xs text-accent">{preview.url}</span>
      ) : null}
    </span>,
    document.body,
  );
}

function CitationLink({ href, children, preview, citationReference, onOpenCitationReference, onOpenCitationSeek, ...props }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const anchorRef = useRef(null);
  const previewId = useId();

  function showPreview() {
    if (!preview) {
      return;
    }
    setPreviewOpen(true);
  }

  function hidePreview() {
    setPreviewOpen(false);
  }

  useLayoutEffect(() => {
    if (!previewOpen) return undefined;
    const dismiss = (event) => {
      if (event.type === "keydown") {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
      } else if (event.type === "pointerdown" && anchorRef.current?.contains(event.target)) return;
      setPreviewOpen(false);
    };
    window.addEventListener("keydown", dismiss, true);
    window.addEventListener("pointerdown", dismiss, true);
    return () => {
      window.removeEventListener("keydown", dismiss, true);
      window.removeEventListener("pointerdown", dismiss, true);
    };
  }, [previewOpen]);

  function handleClick(event) {
    event.preventDefault();
    hidePreview();
    if (!citationReference) return;
    if (onOpenCitationSeek) {
      if (Number.isFinite(citationReference.seconds) && citationReference.seconds >= 0) {
        onOpenCitationSeek(citationReference);
      }
      return;
    }
    onOpenCitationReference?.(citationReference);
  }

  return (
    <span className="inline-flex align-baseline">
      <a
        {...props}
        ref={anchorRef}
        href={href}
        aria-describedby={preview && previewOpen ? previewId : undefined}
        onClick={handleClick}
        onMouseEnter={showPreview}
        onMouseLeave={hidePreview}
        onFocus={showPreview}
        onBlur={hidePreview}
        className="citation-marker ml-1 inline-flex h-[18px] min-w-[18px] -translate-y-[1px] items-center justify-center rounded-md bg-accent/10 px-1.5 text-[11px] font-semibold leading-none text-accent no-underline shadow-none transition-colors hover:bg-accent hover:text-on-accent focus:bg-accent focus:text-on-accent focus:outline-none"
      >
        {children}
      </a>
      {preview && previewOpen ? <CitationPreviewCard preview={preview} anchorRef={anchorRef} id={previewId} /> : null}
    </span>
  );
}

function MarkdownLink({ node, href, children, ...props }) {
  const { citationMap, onOpenCitationReference, onOpenCitationSeek } = useContext(MarkdownRenderContext);
  const containsImage = (element) => element?.tagName === "img" || element?.children?.some(containsImage);
  const imageLink = containsImage(node);
  if (typeof href === "string" && href.startsWith("#citation-")) {
    const citationId = href.replace("#citation-", "");
    const citation = citationMap.get(citationId);
    if (citationId.startsWith("kc-source-") && !buildCitationReference(citation)) {
      return <span title="原文已变化或来源未验证，暂不可定位" className="text-faint">{children}</span>;
    }
    const referenceLink = (
      <CitationLink
        {...props}
        href={href}
        preview={buildCitationPreview(citation)}
        citationReference={buildCitationReference(citation)}
        onOpenCitationReference={onOpenCitationReference}
        onOpenCitationSeek={onOpenCitationSeek}
      >
        {imageLink ? "查看图片出处" : children}
      </CitationLink>
    );
    return imageLink ? <span>{children}{referenceLink}</span> : referenceLink;
  }
  if (imageLink) return <span>{children}{href ? <a {...props} href={href} target="_blank" rel="noreferrer" className="workspace-markdown-image-link text-accent">打开图片附带链接</a> : null}</span>;
  return (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-accent hover:text-accent/80 hover:underline"
    >
      {children}
    </a>
  );
}

function ThinkBlock({ content, isThinking }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="rounded-2xl border border-line bg-muted/70 px-4 py-3 text-sm text-subtle">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center justify-between text-left text-xs font-bold uppercase tracking-wide text-subtle"
      >
        思考过程
        {isThinking ? <span className="ml-auto mr-3 font-normal text-faint">思考中</span> : null}
        <span aria-hidden="true">{expanded ? "收起" : "展开"}</span>
      </button>
      {expanded ? <div className="mt-3 whitespace-pre-wrap leading-6">{content.trim()}</div> : null}
    </section>
  );
}

function normalizeImageSeconds(value) {
  const parts = String(value).split(":");
  if (parts.length === 1) return Number(parts[0]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  return NaN;
}

function formatImageTimestamp(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const secondPart = whole % 60;
  const hours = Math.floor(minutes / 60);
  const minutePart = minutes % 60;
  return hours ? `${String(hours).padStart(2, "0")}:${String(minutePart).padStart(2, "0")}:${String(secondPart).padStart(2, "0")}` : `${String(minutes).padStart(2, "0")}:${String(secondPart).padStart(2, "0")}`;
}

function normalizeFrameKey(seconds) {
  return String(Math.round(seconds * 1000) / 1000).replace(/\.0+$/, "");
}

function NoteFrameImage({ src, alt, seconds, onSeek, onOpenTranscriptAtTime, ...props }) {
  const [failed, setFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const triggerRef = useRef(null);
  function openSource() {
    const request = { seconds };
    if (onOpenTranscriptAtTime) onOpenTranscriptAtTime(request);
    else onSeek?.(request);
  }
  return <>
    {failed ? <span className="my-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-line bg-muted px-3 py-2 text-sm text-subtle">
      <span>{formatImageTimestamp(seconds)} 的课程画面暂时无法加载</span>
      <button ref={triggerRef} type="button" onClick={() => setFailed(false)} className="rounded-md px-2 py-1 text-accent hover:bg-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">重试加载图片</button>
      {onSeek || onOpenTranscriptAtTime ? <button type="button" onClick={openSource} className="rounded-md px-2 py-1 text-accent hover:bg-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">回看对应片段</button> : null}
    </span> : <>
    <button
      ref={triggerRef}
      type="button"
      aria-label={`放大图片：${alt || "课程画面"}`}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); setPreviewOpen(true); }}
      className="note-frame-trigger workspace-markdown-image-trigger group w-full border border-line bg-muted text-left"
      title="点击放大图片"
    >
      <img {...props} src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} className="note-frame-image w-full object-contain" />
      <span className="workspace-markdown-image-hint" aria-hidden="true"><Maximize2 size={12} />放大</span>
    </button>
    <span className="workspace-markdown-image-source" data-reading-ui><span>{formatImageTimestamp(seconds)} · 课程画面</span>
      {onSeek || onOpenTranscriptAtTime ? <button type="button" onClick={openSource}>回看对应片段</button> : null}</span>
    </>}
    {previewOpen ? <WorkspaceImagePreview src={src} alt={alt} returnFocusRef={triggerRef} onClose={() => setPreviewOpen(false)}
      onOpenSource={onSeek || onOpenTranscriptAtTime ? openSource : null} sourceLabel={`回看 ${formatImageTimestamp(seconds)} 对应片段`} /> : null}
  </>;
}

function MarkdownAssetImage({ src, alt, ...props }) {
  const [failed, setFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const triggerRef = useRef(null);
  return <>
    {failed ? <span className="my-2 inline-flex flex-wrap items-center gap-2 rounded-lg border border-line bg-muted px-3 py-2 text-sm text-subtle">
        <span>插图暂时无法加载{alt ? `：${alt}` : ""}</span>
        <button ref={triggerRef} type="button" onClick={() => setFailed(false)} className="rounded-md px-2 py-1 text-accent hover:bg-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">重试加载图片</button>
      </span> : <button ref={triggerRef} type="button" className="workspace-markdown-image-trigger" aria-label={`放大图片：${alt || "正文插图"}`} title="点击放大图片"
    onClick={(event) => { event.preventDefault(); event.stopPropagation(); setPreviewOpen(true); }}>
    <img {...props} src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} />
    <span className="workspace-markdown-image-hint" aria-hidden="true"><Maximize2 size={12} />放大</span>
  </button>}
    {previewOpen ? <WorkspaceImagePreview src={src} alt={alt} returnFocusRef={triggerRef} onClose={() => setPreviewOpen(false)} /> : null}
  </>;
}

function MarkdownImage({ node: _node, src, alt, title, ...props }) {
  const { onSeek, onOpenTranscriptAtTime } = useContext(MarkdownRenderContext);
  const seconds = typeof title === "string" && title.startsWith("seek:")
    ? Number(title.slice("seek:".length))
    : NaN;
  if (Number.isFinite(seconds)) {
    return <NoteFrameImage key={src} {...props} src={src} alt={alt} seconds={seconds} onSeek={onSeek} onOpenTranscriptAtTime={onOpenTranscriptAtTime} />;
  }
  return <MarkdownAssetImage key={src} {...props} src={src} alt={alt} title={title} />;
}

function MarkdownHeading({ node, children, level, ...props }) {
  const { headingIds } = useContext(MarkdownRenderContext);
  const line = node?.position?.start?.line;
  const id = Number.isInteger(line) ? headingIds?.[line] : undefined;
  const Tag = `h${level}`;
  return <Tag {...props} id={id}>{children}</Tag>;
}

function MarkdownHeadingOne(props) {
  return <MarkdownHeading {...props} level={1} />;
}

function MarkdownHeadingTwo(props) {
  return <MarkdownHeading {...props} level={2} />;
}

function MarkdownHeadingThree(props) {
  return <MarkdownHeading {...props} level={3} />;
}

function MarkdownHeadingFour(props) {
  return <MarkdownHeading {...props} level={4} />;
}

const CODE_LANGUAGE_LABELS = {
  c: "C",
  cpp: "C++",
  cxx: "C++",
  h: "C/C++",
  hpp: "C++",
  py: "Python",
  python: "Python",
  js: "JavaScript",
  jsx: "JSX",
  ts: "TypeScript",
  tsx: "TSX",
  sh: "Shell",
  bash: "Bash",
  zsh: "Shell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  cmake: "CMake",
  ld: "Linker",
  sql: "SQL",
  html: "HTML",
  css: "CSS",
  xml: "XML",
  rust: "Rust",
  go: "Go",
  java: "Java",
  text: "Text",
};

function extractTextFromChildren(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromChildren).join("");
  if (node && typeof node === "object" && node.props) return extractTextFromChildren(node.props.children);
  return "";
}

function MarkdownCodeBlock({ node: _node, children, ...props }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);
  const child = Array.isArray(children) ? children[0] : children;
  const className = typeof child?.props?.className === "string" ? child.props.className : "";
  const langMatch = className.match(/language-([A-Za-z0-9_+-]+)/);
  const rawLang = langMatch ? langMatch[1].toLowerCase() : "";
  const langLabel = CODE_LANGUAGE_LABELS[rawLang] || (rawLang ? rawLang.toUpperCase() : "Code");

  async function handleCopy() {
    const rawText = extractTextFromChildren(children).replace(/\n$/, "");
    if (!rawText) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(rawText);
      }
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard denials in restricted contexts.
    }
  }

  return (
    <div className="workspace-code-block">
      <div className="workspace-code-block-header" data-reading-ui>
        <span className="workspace-code-block-lang">{langLabel}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "已复制代码" : "复制代码"}
          className={`workspace-code-block-copy${copied ? " is-copied" : ""}`}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre {...props}>{children}</pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS = {
  a: MarkdownLink,
  img: MarkdownImage,
  pre: MarkdownCodeBlock,
  h1: MarkdownHeadingOne,
  h2: MarkdownHeadingTwo,
  h3: MarkdownHeadingThree,
  h4: MarkdownHeadingFour,
};

function replaceNoteImageMarkers(content, noteImageContext) {
  if (!noteImageContext || typeof content !== "string") return content;
  return content.replace(createNoteImageMarkerPattern(), (raw, timestamp) => {
    const seconds = normalizeImageSeconds(timestamp);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > noteImageContext.durationSeconds) {
      return `> 此处插图不可用：${raw} 超出视频时长`;
    }
    const filename = `${normalizeFrameKey(seconds)}.jpg`;
    const src = `/api/videos/${encodeURIComponent(noteImageContext.seriesId)}/${encodeURIComponent(noteImageContext.videoId)}/frames/${encodeURIComponent(filename)}`;
    return `![视频画面（${formatImageTimestamp(seconds)}）](${src} "seek:${seconds}")`;
  });
}

function MarkdownSegment({ content, citations, citationAliases, headingIds, onOpenCitationReference, onOpenCitationSeek, noteImageContext, onSeek, onOpenTranscriptAtTime }) {
  const {api}=useWorkspaceRuntime();
  const normalizedCitations = useMemo(() => normalizeCitations(citations), [citations]);
  const renderedContent = useMemo(
    () => normalizeMathDelimiters(replaceNoteImageMarkers(content, noteImageContext)),
    [content, noteImageContext],
  );
  const remarkPlugins = useMemo(() => [remarkGfm, remarkMath, remarkRepairBoldDelimiterFlanking, remarkHighlightMarks, remarkOmitImagePlaceholders, [remarkCitationLinks, { citationIds: normalizedCitations.map((citation) => citation.id), citationAliases }]], [normalizedCitations, citationAliases]);
  const citationMap = useMemo(() => new Map(normalizedCitations.map((citation) => [citation.id, citation])), [normalizedCitations]);
  const renderContext = useMemo(
    () => ({ citationMap, headingIds, onOpenCitationReference, onOpenCitationSeek, onSeek, onOpenTranscriptAtTime }),
    [citationMap, headingIds, onOpenCitationReference, onOpenCitationSeek, onSeek, onOpenTranscriptAtTime],
  );
  return (
    <MarkdownRenderContext.Provider value={renderContext}>
      <ReactMarkdown urlTransform={url=>url.startsWith("/api/")?api.resourceUrl(url):defaultUrlTransform(url)}
        remarkPlugins={remarkPlugins}
        rehypePlugins={[rehypeKatex]}
        components={MARKDOWN_COMPONENTS}
      >
        {renderedContent}
      </ReactMarkdown>
    </MarkdownRenderContext.Provider>
  );
}

export function WorkspaceMarkdownMessage({ content, isStreaming = false, citations = null, citationAliases = null, headingIds = null, onOpenCitationReference, onOpenCitationSeek = null, noteImageContext = null, onSeek = null, onOpenTranscriptAtTime = null }) {
  const parts = splitThinkBlocks(content);
  return (
    <div className="markdown-body workspace-markdown-content flow-root min-w-0">
      {(parts.length ? parts : [{ type: "answer", content }]).map((part, index) => (
        part.type === "think" ? (
          <ThinkBlock key={`${part.type}-${index}`} content={part.content} isThinking={isStreaming && part.isOpen} />
        ) : (
          <MarkdownSegment
            key={`${part.type}-${index}`}
            content={part.content}
            citations={citations}
            citationAliases={citationAliases}
            headingIds={headingIds}
            onOpenCitationReference={onOpenCitationReference}
            onOpenCitationSeek={onOpenCitationSeek}
            noteImageContext={noteImageContext}
            onSeek={onSeek}
            onOpenTranscriptAtTime={onOpenTranscriptAtTime}
          />
        )
      ))}
    </div>
  );
}
