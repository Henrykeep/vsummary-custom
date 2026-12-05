import { BrainCircuit, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { CopyToClipboardButton } from "../shared/CopyToClipboardButton";
import { WorkspaceFeedbackBanner } from "../shared/WorkspaceFeedbackBanner";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceGenerationStatus } from "../shared/WorkspaceGenerationStatus";
import { WorkspacePipelineProgressBar } from "../shared/WorkspacePipelineProgressBar";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { WorkspaceProviderSelect } from "../shared/WorkspaceSettingsControls";
import { findContentScrollContainer } from "../shared/WorkspaceContentOutline";
import "./workspaceKnowledgeCards.css";

function knowledgeCardKindLabel(kind) {
  const labels = { concept: "概念", method: "方法", insight: "辨析" };
  const value = typeof kind === "string" ? kind.trim() : "";
  return Object.hasOwn(labels, value) ? labels[value] : value || "知识卡片";
}

function KnowledgeCardDirectory({ cards, gridRef }) {
  const directoryRef = useRef(null);
  const pendingJump = useRef(null);
  const selectedPosition = useRef(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [jumpVersion, setJumpVersion] = useState(0);
  const options = useMemo(() => cards.map((card, index) => ({ id: String(index),
    label: `${index + 1} / ${cards.length} · ${card.title || "未命名卡片"}` })), [cards]);

  function selectCard(value) {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 0 || index >= cards.length) return;
    pendingJump.current = index;
    setActiveIndex(index);
    setJumpVersion((version) => version + 1);
  }

  useLayoutEffect(() => {
    const index = pendingJump.current;
    if (index === null) return;
    pendingJump.current = null;
    const heading = gridRef.current?.querySelectorAll(".workspace-knowledge-title")[index];
    const directory = directoryRef.current;
    if (!heading || !directory) return;
    const scroller = findContentScrollContainer(directory);
    const paddingTop = scroller ? parseFloat(getComputedStyle(scroller).paddingTop) || 0 : 0;
    const top = heading.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0)
      + (scroller?.scrollTop ?? window.scrollY) - paddingTop - directory.getBoundingClientRect().height - 12;
    if (scroller) scroller.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    else window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
    selectedPosition.current = { index, top: scroller?.scrollTop ?? window.scrollY };
    heading.focus({ preventScroll: true });
  }, [jumpVersion, gridRef]);

  useEffect(() => {
    const directory = directoryRef.current, grid = gridRef.current;
    if (!directory || !grid) return;
    const scroller = findContentScrollContainer(directory);
    const scrollTarget = scroller ?? window;
    let frame = null;
    function updateCurrentCard() {
      frame = null;
      const explicitPosition = selectedPosition.current;
      if (explicitPosition && explicitPosition.index < cards.length
        && Math.abs((scroller?.scrollTop ?? window.scrollY) - explicitPosition.top) < 1) return;
      selectedPosition.current = null;
      const headings = [...grid.querySelectorAll(".workspace-knowledge-title")];
      const paddingTop = scroller ? parseFloat(getComputedStyle(scroller).paddingTop) || 0 : 0;
      const threshold = (scroller?.getBoundingClientRect().top ?? 0) + paddingTop + directory.getBoundingClientRect().height + 16;
      const positions = headings.map((heading) => heading.getBoundingClientRect().top);
      const passed = positions.filter((top) => top <= threshold);
      const currentRowTop = passed.length ? Math.max(...passed) : Math.min(...positions);
      const row = positions.flatMap((top, index) => Math.abs(top - currentRowTop) < 4 ? [index] : []);
      setActiveIndex((current) => row.includes(current) ? current : row[0] ?? 0);
    }
    function scheduleUpdate() {
      if (frame === null) frame = requestAnimationFrame(updateCurrentCard);
    }
    updateCurrentCard();
    scrollTarget.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleUpdate);
    observer?.observe(grid);
    if (scroller) observer?.observe(scroller);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      scrollTarget.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      observer?.disconnect();
    };
  }, [cards, gridRef]);

  return <nav ref={directoryRef} className="workspace-knowledge-directory" aria-label="卡片目录">
    <span className="workspace-knowledge-directory-label">定位卡片</span>
    <WorkspaceProviderSelect value={String(Math.min(activeIndex, cards.length - 1))} onChange={selectCard} options={options}
      ariaLabel="按标题定位卡片" hideGroupLabels className="workspace-knowledge-directory-select"
      menuClassName="workspace-knowledge-directory-menu" title={options[activeIndex]?.label} />
  </nav>;
}

function KnowledgeCardDetails({ card, onOpenCitationReference, onOpenCitationSeek = null }) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesId = useId();
  const sourceMarker = "\n\n**回看依据**：";
  const sourceStart = card.details.indexOf(sourceMarker);
  const hasSources = sourceStart >= 0;
  const body = hasSources ? card.details.slice(0, sourceStart) : card.details;
  const sourceContent = hasSources ? card.details.slice(sourceStart + sourceMarker.length) : "";
  const sourceCount = Array.isArray(card.citations) ? card.citations.length : 0;
  const sourcesMissing = !hasSources && sourceCount === 0;
  return <>
    <WorkspaceMarkdownMessage content={body} citations={card.citations} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} />
    {hasSources ? <div className="workspace-knowledge-sources mt-4 border-t border-line-soft pt-2">
      <button type="button" aria-expanded={sourcesOpen} aria-controls={sourcesId} onClick={() => setSourcesOpen((open) => !open)} className="flex min-h-10 w-full items-center justify-between gap-3 rounded-md text-left text-xs text-subtle hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
        <span>回看依据{sourceCount ? ` · ${sourceCount} 处` : " · 来源待核验"}</span><span>{sourcesOpen ? "收起" : "查看"}</span>
      </button>
      <div id={sourcesId} hidden={!sourcesOpen} className="mt-2 text-xs"><WorkspaceMarkdownMessage content={sourceContent} citations={card.citations} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div>
    </div> : sourcesMissing ? <div className="workspace-knowledge-sources mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line-soft pt-2 text-xs text-subtle">
      <span className="font-medium text-warning">来源待核验</span>
      <span>生成时未记录可回看的原文位置</span>
    </div> : null}
  </>;
}

export function buildCardMarkdown(card) {
  const lines = [];

  lines.push(`## ${card?.title ?? ""}`);
  lines.push("");

  const meta = [];
  if (card?.kind) {
    meta.push(`- 类型：${knowledgeCardKindLabel(card.kind)}`);
  }
  if (Array.isArray(card?.tags) && card.tags.length) {
    const validTags = card.tags.filter((t) => typeof t === "string");
    if (validTags.length) meta.push(`- 标签：${validTags.join("、")}`);
  }
  if (Array.isArray(card?.keywords) && card.keywords.length) {
    const validKeywords = card.keywords.filter((k) => typeof k === "string");
    if (validKeywords.length) meta.push(`- 关键词：${validKeywords.join("、")}`);
  }
  if (meta.length) {
    lines.push(...meta);
    lines.push("");
  }

  if (card?.summary) {
    lines.push("### 摘要");
    lines.push(card.summary);
    lines.push("");
  }

  if (card?.details) {
    lines.push("### 详情");
    lines.push(card.details);
  }

  while (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.join("\n");
}

export function WorkspaceKnowledgeCardsView({
  tools,
  knowledgeCards,
  knowledgeCardsGenerating,
  knowledgeCardsGenerationProgress,
  knowledgeCardsFeedback,
  knowledgeCardsLoading,
  knowledgeCardsError,
  knowledgeCardsRecoveryPending,
  onRetryKnowledgeCards,
  onGenerateKnowledgeCards,
  onClearKnowledgeCardsFeedback,
  onOpenCitationSeek = null,
  onOpenCitationReference,
  pipeline = null,
  onRetryPipelineStage = null,
}) {
  const cardsGridRef = useRef(null);
  const hasKnowledgeCards = Boolean(knowledgeCards?.cards?.length);
  const refreshing = Boolean(knowledgeCardsGenerating || knowledgeCardsLoading);

  if (knowledgeCardsError && !hasKnowledgeCards) {
    return (
      <WorkspaceStateBlock title="知识卡片需要处理" description={knowledgeCardsError}>
        {onRetryKnowledgeCards && (knowledgeCardsRecoveryPending || tools?.knowledgeCards.generated) ? <button type="button" onClick={onRetryKnowledgeCards} className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2 text-sm text-strong hover:bg-soft"><RefreshCw size={14} />{knowledgeCardsRecoveryPending ? "重新检查任务或读取结果" : "重新读取结果"}</button> : null}
        {onGenerateKnowledgeCards && !knowledgeCardsRecoveryPending ? <button type="button" onClick={onGenerateKnowledgeCards} className="ml-2 rounded-lg px-3 py-2 text-sm text-subtle hover:bg-soft">重新生成知识卡片</button> : null}
      </WorkspaceStateBlock>
    );
  }

  if (knowledgeCardsGenerating && !hasKnowledgeCards) {
    return (
      <WorkspaceStateBlock
        title="正在生成知识卡片"
      >
        <WorkspaceGenerationStatus snapshot={knowledgeCardsGenerationProgress} label="正在提炼知识卡片" />
      </WorkspaceStateBlock>
    );
  }

  if (!tools?.knowledgeCards.available && !hasKnowledgeCards) {
    return (
      <WorkspaceStateBlock
        title="需要先完成课程处理"
        description="请先完成课程处理。知识卡片会直接阅读完整原文，不只改写 AI 概括。"
      />
    );
  }

  if (!tools?.knowledgeCards.generated && !hasKnowledgeCards) {
    return (
      <WorkspaceStateBlock
        title="知识卡片尚未生成"
        description="从完整原文整理概念、方法和辨析，保留步骤、例子与适用条件，并支持回看依据。"
      >
        {pipeline ? (
          <div className="mb-3 w-full max-w-2xl">
            <WorkspacePipelineProgressBar pipeline={pipeline} onRetryStage={onRetryPipelineStage} />
          </div>
        ) : null}
        <button
          type="button"
          onClick={onGenerateKnowledgeCards}
          className="inline-flex items-center gap-2 rounded-lg bg-inverse px-5 py-3 text-sm font-semibold text-on-inverse transition-colors hover:bg-accent hover:text-on-accent"
        >
          <BrainCircuit size={16} strokeWidth={2.2} />
          生成知识卡片
        </button>
      </WorkspaceStateBlock>
    );
  }

  if (knowledgeCardsLoading && !hasKnowledgeCards) {
    return (
      <WorkspaceStateBlock
        title="载入知识卡片"
        description="正在读取已生成的知识卡片。"
        loading
      />
    );
  }

  if (!hasKnowledgeCards) {
    return (
      <div className="flex flex-col gap-4">
        <WorkspaceFeedbackBanner feedback={knowledgeCardsFeedback} onDismiss={onClearKnowledgeCardsFeedback} />
        <WorkspaceStateBlock
          title="还没有可展示的卡片"
          description="这个视频能提炼的要点太少，可以稍后重新生成试试。"
        >
          <button
            type="button"
            onClick={onGenerateKnowledgeCards}
            className="inline-flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/[0.08] px-4 py-2.5 text-sm font-semibold text-accent transition-colors hover:bg-accent/[0.14]"
          >
            <RefreshCw size={16} strokeWidth={2.2} />
            重新生成知识卡片
          </button>
        </WorkspaceStateBlock>
      </div>
    );
  }

  return (
    <div className="workspace-knowledge-view @container mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-5">
      <WorkspaceFeedbackBanner feedback={knowledgeCardsFeedback} onDismiss={onClearKnowledgeCardsFeedback} />
      <div className="workspace-knowledge-toolbar flex flex-wrap items-center justify-between gap-3 border-b border-line-soft pb-4">
        <h2 className="text-[22px] font-semibold text-strong">知识卡片 <span className="ml-2 text-sm font-normal text-subtle">{knowledgeCards.cards.length} 张</span></h2>
        {!knowledgeCardsRecoveryPending && onGenerateKnowledgeCards ? <button
          type="button"
          aria-label="重新生成知识卡片"
          onClick={onGenerateKnowledgeCards}
          disabled={refreshing}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-subtle transition-colors hover:border-line-strong hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw size={14} strokeWidth={2.2} />
          重新生成
        </button> : null}
      </div>
      {knowledgeCardsError || refreshing || knowledgeCardsRecoveryPending ? <section aria-label="知识卡片状态" className="rounded-xl border border-line bg-muted/50 px-4 py-3">
        <p role={knowledgeCardsError ? "alert" : "status"} className="flex items-start gap-2 text-sm leading-relaxed text-body">
          {!knowledgeCardsError && refreshing ? <LoaderCircle size={15} className="mt-0.5 shrink-0 animate-spin text-accent" aria-hidden="true" /> : null}
          <span>{knowledgeCardsError || (knowledgeCardsGenerating
            ? knowledgeCardsGenerationProgress?.detail || "正在生成新版知识卡片"
            : knowledgeCardsLoading ? "正在读取最新卡片" : "正在同步原知识卡片任务")}</span>
        </p>
        <p className="mt-1 text-xs leading-relaxed text-subtle">下面仍是上一版，可继续阅读与回看依据；新结果读取成功后才会替换。</p>
        {knowledgeCardsError && onRetryKnowledgeCards ? <button type="button" onClick={onRetryKnowledgeCards} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-strong transition hover:bg-soft">
          <RefreshCw size={13} aria-hidden="true" />{knowledgeCardsRecoveryPending ? "重新检查任务或读取结果" : "重新读取结果"}
        </button> : null}
      </section> : null}
      {knowledgeCards.cards.length > 1 ? <KnowledgeCardDirectory cards={knowledgeCards.cards} gridRef={cardsGridRef} /> : null}
      <div ref={cardsGridRef} className="grid grid-cols-1 items-start gap-4 @[760px]:grid-cols-2">
        {knowledgeCards.cards.map((card) => (
          <article
            key={card.id}
            className="workspace-knowledge-card group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-surface [overflow-wrap:anywhere]"
          >
            <div className="min-w-0">
              <div className="workspace-knowledge-meta flex items-center justify-between gap-3">
                <p className="text-xs font-medium text-subtle">{knowledgeCardKindLabel(card.kind)}</p>
                <CopyToClipboardButton text={buildCardMarkdown(card)} className="workspace-knowledge-copy shrink-0" />
              </div>
              <h3 tabIndex={-1} className="workspace-knowledge-title text-[17px] font-semibold leading-snug text-strong">{card.title}</h3>
            </div>
            {card.summary ? <div className="workspace-knowledge-summary"><WorkspaceMarkdownMessage content={card.summary} /></div> : null}
            {card.details ? <div className="workspace-knowledge-details text-sm text-body"><KnowledgeCardDetails card={card} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div> : null}
            {card.tags?.length ? (
              <ul aria-label="标签" className="workspace-knowledge-tags mt-auto flex flex-wrap gap-x-3 gap-y-1 pt-4">
                {card.tags.map((tag) => (
                  <li
                    key={`${card.id}-${tag}`}
                    className="text-xs font-normal text-subtle"
                  >
                    {tag}
                  </li>
                ))}
              </ul>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}
