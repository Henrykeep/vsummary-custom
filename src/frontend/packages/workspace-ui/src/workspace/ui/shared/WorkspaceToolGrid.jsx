import { useId } from "react";
import { ArrowUpRight, Lock } from "lucide-react";

const STATUS_DOT = {
  blocked: "bg-warning",
  loading: "bg-accent animate-pulse",
};

const STATUS_PILL = {
  blocked: "border-warning-border/70 bg-warning-subtle/80 text-warning",
  loading: "border-accent/25 bg-accent/[0.07] text-accent",
};

function ToolStatus({ id, label, tone }) {
  const attentionStyle = STATUS_PILL[tone];
  return (
    <span
      id={id}
      className={`inline-flex max-w-full items-center gap-1.5 text-xs leading-5 ${attentionStyle
        ? `rounded-lg border px-2 py-0.5 font-medium ${attentionStyle}`
        : "text-subtle"}`}
    >
      {attentionStyle ? (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[tone]}`}
        />
      ) : null}
      <span>{label}</span>
    </span>
  );
}

function ToolIndexItem({ item, headingId, index, featured, onSelect }) {
  const { id, meta, status, description, disabled = false } = item;
  const Icon = meta.icon;
  const detailId = `${headingId}-${id}-detail`;
  const statusId = `${headingId}-${id}-status`;
  return (
    <li className="min-w-0">
      <button
        type="button"
        data-workspace-tool={id}
        data-workspace-tool-status={status?.tone ?? (disabled ? "blocked" : "ready")}
        data-workspace-tool-emphasis={featured ? "primary" : "secondary"}
        aria-label={meta.label}
        aria-describedby={status ? `${detailId} ${statusId}` : detailId}
        onClick={() => onSelect(id)}
        disabled={disabled}
        className={`workspace-tool-index-row motion-stagger group flex h-full w-full min-w-0 items-start gap-3.5 rounded-[var(--ui-radius-card,16px)] border border-line bg-surface p-4 text-left shadow-[var(--workspace-panel-shadow)] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/45 ${disabled ? "cursor-not-allowed opacity-70" : "hover:-translate-y-0.5 hover:border-line-strong hover:bg-raised hover:shadow-[var(--workspace-card-shadow)]"}`}
        style={{ "--stagger-index": index }}
      >
        <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--ui-radius-control,10px)] border border-line-soft bg-sunken text-subtle transition-colors duration-150 ${disabled ? "" : "group-hover:border-accent/25 group-hover:bg-accent/10 group-hover:text-accent"}`}>
          <Icon size={18} strokeWidth={1.65} aria-hidden="true" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className={`min-w-0 text-[15px] font-semibold leading-snug tracking-[-0.01em] ${disabled ? "text-subtle" : "text-strong"}`}>
              {meta.label}
            </span>
            {status ? <ToolStatus id={statusId} {...status} /> : null}
          </span>
          <span id={detailId} className="min-w-0 text-[13px] leading-relaxed text-subtle">
            {description ?? meta.description}
          </span>
        </span>
        {disabled ? <Lock size={14} aria-hidden="true" className="mt-1 shrink-0 text-faint" />
          : <ArrowUpRight size={15} aria-hidden="true" className="mt-1 shrink-0 text-faint transition-transform duration-150 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-accent" />}
      </button>
    </li>
  );
}

export function WorkspaceToolGrid({ title, contextTitle, items, onSelect, focusTarget = false }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="workspace-tool-index @container mx-auto w-full max-w-[860px] min-w-0 pb-12 pt-4">
      <div className="mb-5 flex flex-col gap-1.5 border-b border-line-soft pb-4">
        <h2
          id={headingId}
          tabIndex={focusTarget ? -1 : undefined}
          data-workspace-tool-index-heading={focusTarget ? "" : undefined}
          style={{ fontFamily: "var(--font-editorial)" }}
          className="text-[26px] font-semibold leading-tight tracking-[-0.02em] text-strong outline-none focus-visible:ring-2 focus-visible:ring-accent/40 @[460px]:text-[30px]"
        >
          {title}
        </h2>
        {contextTitle ? <p className="workspace-tool-index-context mt-0.5 line-clamp-2 text-[13.5px] leading-6 text-subtle [overflow-wrap:anywhere]" title={contextTitle}>{contextTitle}</p> : null}
      </div>
      <ul role="list" aria-label="学习工具" className="grid grid-cols-1 gap-3.5 @[560px]:grid-cols-2">
        {items.map((item, index) => <ToolIndexItem key={item.id} item={item} headingId={headingId} index={index} featured={item.meta.emphasis === "primary"} onSelect={onSelect} />)}
      </ul>
    </section>
  );
}
