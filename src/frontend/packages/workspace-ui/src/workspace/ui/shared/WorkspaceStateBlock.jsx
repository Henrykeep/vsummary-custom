import { LoaderCircle } from "lucide-react";
import { twMerge } from "tailwind-merge";

export function WorkspaceStateBlock({
  title,
  description,
  children,
  tone = "default",
  loading = false,
  dashed = false,
  centered = true,
  actionLabel = "",
  actionIcon = null,
  actionDisabled = false,
  onAction = null,
  className,
}) {
  const toneClassName =
    tone === "accent"
      ? "workspace-accent-panel"
      : tone === "elevated"
        ? "workspace-elevated-panel"
        : "workspace-muted-panel";

  return (
    <div
      className={twMerge(`${toneClassName} flex min-h-40 rounded-lg border px-5 py-7 ${
        centered ? "items-center justify-center text-center" : ""
      } ${dashed ? "border-dashed" : ""}`,className)}
    >
      <div className={`${centered ? "max-w-md" : "w-full"}`}>
        {loading ? (
          <div className="mx-auto mb-3 inline-flex h-9 w-9 items-center justify-center rounded-lg bg-surface text-accent">
            <LoaderCircle size={20} strokeWidth={2.2} className="animate-spin" />
          </div>
        ) : null}
        <h3 className="text-lg font-semibold tracking-tight text-strong">{title}</h3>
        {description ? (
          <p className="mt-2 text-sm leading-relaxed text-subtle">{description}</p>
        ) : null}
        {actionLabel && typeof onAction === "function" ? (
          <button
            type="button"
            onClick={onAction}
            disabled={actionDisabled}
            className="mt-4 inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {actionIcon}
            {actionLabel}
          </button>
        ) : null}
        {children ? <div className="mt-5">{children}</div> : null}
      </div>
    </div>
  );
}
