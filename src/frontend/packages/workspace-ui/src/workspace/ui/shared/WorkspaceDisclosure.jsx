import { useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useOutsidePointerUp } from "../../../shared/lib/useOutsidePointerUp";
import "./workspaceDisclosure.css";

export function WorkspaceDisclosure({
  label,
  icon: Icon,
  children,
  variant = "inline",
  className = "",
  defaultOpen = false,
  open,
  onOpenChange,
  disabled = false,
}) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const identity = useId();
  const triggerId = `${identity}-trigger`;
  const panelId = `${identity}-panel`;
  const expanded = open ?? localOpen;
  const floating = variant === "popover";

  function changeOpen(nextOpen) {
    if (open === undefined) setLocalOpen(nextOpen);
    onOpenChange?.(nextOpen);
  }

  useOutsidePointerUp(expanded && floating, [rootRef], () => changeOpen(false));

  return (
    <div
      ref={rootRef}
      className={`workspace-disclosure workspace-disclosure--${variant} ${className}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        changeOpen(false);
        triggerRef.current?.focus();
      }}
      onBlur={(event) => {
        if (floating && expanded && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) changeOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        className="workspace-disclosure-trigger"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => changeOpen(!expanded)}
      >
        {Icon ? <Icon size={14} className="workspace-disclosure-icon" aria-hidden="true" /> : null}
        <span>{label}</span>
        <ChevronDown size={13} className="workspace-disclosure-chevron" aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!expanded} role="region" aria-labelledby={triggerId} className="workspace-disclosure-panel">
        {children}
      </div>
    </div>
  );
}
