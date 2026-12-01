import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, Minus, Plus } from "lucide-react";
import "./workspaceFeatureGuide.css";

export function WorkspaceFeatureGuide({
  title,
  description,
  steps = [],
  actionLabel,
  onAction,
  defaultOpen = false,
  disabled = false,
}) {
  const identity = useId();
  const [open, setOpen] = useState(defaultOpen);
  const manuallyToggled = useRef(false);
  const automaticallyOpened = useRef(defaultOpen);
  const toggleRef = useRef(null);

  useEffect(() => {
    if (!defaultOpen || manuallyToggled.current || automaticallyOpened.current) return;
    automaticallyOpened.current = true;
    setOpen(true);
  }, [defaultOpen]);

  function changeOpen(nextOpen) {
    manuallyToggled.current = true;
    setOpen(nextOpen);
  }

  return (
    <div className="workspace-feature-guide">
      <div className="workspace-feature-guide-header">
        <h3 id={`${identity}-title`}>{title}</h3>
        <button ref={toggleRef} type="button" className="workspace-feature-guide-toggle"
          aria-expanded={open} aria-controls={`${identity}-steps`} onClick={() => changeOpen(!open)}>
          如何使用
          {open ? <Minus size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
        </button>
      </div>
      <div id={`${identity}-steps`} role="region" aria-labelledby={`${identity}-title`} hidden={!open}
        onKeyDown={event => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          changeOpen(false);
          toggleRef.current?.focus();
        }}>
        {description ? <p className="workspace-feature-guide-description">{description}</p> : null}
        <ol className="workspace-feature-guide-steps">
          {steps.map((step, index) => (
            <li key={`${index}-${step.title}`}>
              <span className="workspace-feature-guide-number" aria-hidden="true">{index + 1}</span>
              <div><p className="workspace-feature-guide-step-title">{step.title}</p><p>{step.description}</p></div>
            </li>
          ))}
        </ol>
        {onAction && actionLabel ? <button type="button" className="workspace-feature-guide-action"
          onClick={onAction} disabled={disabled}>{actionLabel}<ArrowUpRight size={14} aria-hidden="true" /></button> : null}
      </div>
    </div>
  );
}
