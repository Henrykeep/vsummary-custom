import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, List } from "lucide-react";

export function WorkspaceContentOutline({ label = "正文目录", items = [], activeItemId = null, progress = null, onSelect, children }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [menuMaxHeight, setMenuMaxHeight] = useState(null);
  const panelId = useId();
  const activeItem = items.find((item) => item.id === activeItemId) ?? items[0] ?? null;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event) {
      if (!menuRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const container = findContentScrollContainer(triggerRef.current);
    const measure = () => {
      const bounds = menuRef.current?.getBoundingClientRect();
      if (!bounds) return;
      const bottom = Math.min(window.innerHeight, container?.getBoundingClientRect().bottom ?? window.innerHeight);
      // Keep both the menu gap and its last item inside the actual reading pane.
      setMenuMaxHeight(Math.max(0, Math.min(288, bottom - bounds.bottom - 16)));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (container) observer?.observe(container);
    if (menuRef.current) observer?.observe(menuRef.current);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      observer?.disconnect();
    };
  }, [open]);

  if (!items.length) {
    return children;
  }

  function selectItem(item, fromPopover = false) {
    if (fromPopover) triggerRef.current?.focus({ preventScroll: true });
    onSelect?.(item.id);
    setOpen(false);
  }

  function closeOnEscape(event) {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  return (
    <div className="workspace-content-outline @container w-full">
      <div className="workspace-content-outline-layout flex flex-col @[820px]:mx-auto @[820px]:grid @[820px]:max-w-[60rem] @[820px]:grid-cols-[minmax(0,45rem)_12rem] @[820px]:items-start @[820px]:gap-x-12">
        <div ref={menuRef} onKeyDown={closeOnEscape} onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
        }} className="sticky top-0 z-20 mb-3 bg-surface/95 py-1 backdrop-blur @[820px]:hidden">
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen((current) => !current)}
            aria-label="打开正文目录"
            aria-expanded={open}
            aria-controls={panelId}
            className="flex min-h-10 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-3 text-left text-xs font-medium text-body transition-colors hover:bg-soft"
          >
            <List size={15} className="shrink-0 text-faint" aria-hidden="true" />
            <span className="truncate">{activeItem?.label ?? label}</span>
            <ChevronDown size={15} className={`ml-auto shrink-0 text-faint transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
          <AnimatePresence initial={false}>
            {open ? (
              <motion.div
                id={panelId}
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                style={{ maxHeight: menuMaxHeight ?? undefined }}
                className="workspace-elevated-panel absolute inset-x-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-xl border p-2 shadow-xl"
              >
                <OutlineList items={items} activeItemId={activeItemId} onSelect={(item) => selectItem(item, true)} />
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        <aside className="hidden @[820px]:sticky @[820px]:top-4 @[820px]:col-start-2 @[820px]:row-start-1 @[820px]:block @[820px]:max-h-[calc(100dvh-11rem)] @[820px]:overflow-y-auto @[820px]:pr-1">
          <OutlineList label={label} items={items} activeItemId={activeItemId} progress={progress} onSelect={selectItem} />
        </aside>

        <div className="workspace-content-outline-content min-w-0 w-full max-w-3xl @[820px]:col-start-1 @[820px]:row-start-1">{children}</div>
      </div>
    </div>
  );
}

export function findContentScrollContainer(element) {
  if (typeof window === "undefined") {
    return null;
  }
  let current = element?.parentElement ?? null;
  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function OutlineList({ label, items, activeItemId, progress = null, onSelect }) {
  const showProgress = typeof progress === "number" && progress > 0;
  return (
    <nav aria-label={label ?? "正文目录"} className="border-l border-line/85 pl-3.5">
      {label ? (
        <div className="px-2 pb-2.5 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10.5px] font-semibold tracking-[0.06em] text-faint">{label}</p>
            {showProgress ? <span className="font-mono text-[10px] font-medium tabular-nums text-faint">{progress}%</span> : null}
          </div>
          {showProgress ? (
            <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-soft" aria-hidden="true">
              <div className="h-full rounded-full bg-accent/85 transition-[width] duration-150" style={{ width: `${progress}%` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">
        {items.map((item) => {
          const active = item.id === activeItemId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item)}
              title={item.label}
              aria-current={active ? "location" : undefined}
              className={`relative flex min-h-8 w-full items-center rounded-lg px-2 py-1.5 text-left text-[12px] transition-all duration-150 ${
                active
                  ? "bg-accent/[0.06] font-medium text-accent before:absolute before:-left-[15px] before:bottom-1.5 before:top-1.5 before:w-[2px] before:rounded-full before:bg-accent"
                  : "text-subtle hover:translate-x-[1px] hover:bg-soft/55 hover:text-strong"
              } ${item.depth === 3 ? "pl-4 text-[11.5px]" : ""}`}
            >
              <span className="line-clamp-2 leading-relaxed">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
