import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, List } from "lucide-react";
import { useReadingLayoutOutlineContext } from "./WorkspaceReadingLayoutSwitcher";

const PANEL_EASE = [0.2, 0.8, 0.2, 1];

export function WorkspaceContentOutline({ label = "正文目录", items = [], activeItemId = null, progress = null, onSelect, children }) {
  const [open, setOpen] = useState(false);
  const [minimapHovered, setMinimapHovered] = useState(false);
  const [minimapPinned, setMinimapPinned] = useState(false);
  const [minimapHost, setMinimapHost] = useState(null);
  const minimapOpen = minimapHovered || minimapPinned;
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const minimapRef = useRef(null);
  const minimapTriggerRef = useRef(null);
  const minimapPopoverRef = useRef(null);
  const desktopAsideRef = useRef(null);
  const outlineRef = useRef(null);
  const [menuMaxHeight, setMenuMaxHeight] = useState(null);
  const panelId = useId();
  const minimapPanelId = useId();
  const activeItem = items.find((item) => item.id === activeItemId) ?? items[0] ?? null;
  const { layout, studioOutlineEl, setHasStudioOutline } = useReadingLayoutOutlineContext();
  const isImmersive = layout === "immersive";
  const isStudioPortal = layout === "studio" && Boolean(studioOutlineEl) && items.length > 0;

  useLayoutEffect(() => {
    const outline = outlineRef.current;
    // Keep the minimap attached to the visible reading pane while its document
    // scrolls. The learning dock and studio companion are sibling columns.
    setMinimapHost(isImmersive && outline ? outline.closest(".workspace-focus-content") ?? outline : null);
  }, [isImmersive, items.length > 0]);

  useEffect(() => {
    if (!setHasStudioOutline) return undefined;
    if (isStudioPortal) {
      setHasStudioOutline(true);
      return () => setHasStudioOutline(false);
    }
    setHasStudioOutline(false);
    return undefined;
  }, [isStudioPortal, setHasStudioOutline]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event) {
      if (!menuRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!minimapOpen) return;
    function onPointerDown(event) {
      if (!minimapRef.current?.contains(event.target)) {
        setMinimapHovered(false);
        setMinimapPinned(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [minimapOpen]);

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
    setMinimapHovered(false);
    setMinimapPinned(false);
  }

  function closeOnEscape(event) {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function closeMinimapOnEscape(event) {
    if (event.key !== "Escape" || !minimapOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setMinimapHovered(false);
    setMinimapPinned(false);
    minimapTriggerRef.current?.focus({ preventScroll: true });
  }

  const singleColumnDesktop = isImmersive || isStudioPortal;

  return (
    <div ref={outlineRef} className={`workspace-content-outline @container w-full${isImmersive ? " is-immersive" : ""}${isStudioPortal ? " is-studio-portaled" : ""}`}>
      <div className={`workspace-content-outline-layout flex flex-col ${
        singleColumnDesktop
          ? "@[820px]:mx-auto @[820px]:max-w-[68ch]"
          : "@[820px]:mx-auto @[820px]:grid @[820px]:max-w-[58rem] @[820px]:grid-cols-[minmax(0,68ch)_12.5rem] @[820px]:items-start @[820px]:justify-center @[820px]:gap-x-12"
      }`}>
        {!isStudioPortal ? (
          <div ref={menuRef} onKeyDown={closeOnEscape} onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
          }} className={`workspace-content-outline-sticky sticky top-0 z-20 mb-4 bg-surface py-1 ${isImmersive ? "lg:hidden" : "@[820px]:hidden"}`}>
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setOpen((current) => !current)}
              aria-label="打开正文目录"
              aria-expanded={open}
              aria-controls={panelId}
              className="flex min-h-9 w-full items-center gap-2 rounded-[8px] border border-line bg-raised px-3 text-left text-[13px] font-medium text-body transition-colors duration-[120ms] ease-out hover:border-line-strong"
            >
              <List size={16} strokeWidth={1.6} className="shrink-0 text-faint" aria-hidden="true" />
              <span className="truncate">{activeItem?.label ?? label}</span>
              <ChevronDown size={16} strokeWidth={1.6} className={`ml-auto shrink-0 text-faint transition-transform duration-[120ms] ease-out ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
            <AnimatePresence initial={false}>
              {open ? (
                <motion.div
                  id={panelId}
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.2, ease: PANEL_EASE }}
                  style={{ maxHeight: menuMaxHeight ?? undefined }}
                  className="workspace-elevated-panel absolute inset-x-0 top-full z-30 mt-2 max-h-72 overflow-y-auto rounded-[10px] border p-2"
                >
                  <OutlineList items={items} activeItemId={activeItemId} onSelect={(item) => selectItem(item, true)} />
                </motion.div>
              ) : null}
            </AnimatePresence>
          </div>
        ) : null}

        {!singleColumnDesktop ? (
          <aside ref={desktopAsideRef} className="workspace-outline-scroll-mask hidden @[820px]:sticky @[820px]:top-4 @[820px]:col-start-2 @[820px]:row-start-1 @[820px]:block @[820px]:max-h-[calc(100dvh-11rem)] @[820px]:overflow-y-auto @[820px]:pr-1">
            <OutlineList label={label} items={items} activeItemId={activeItemId} progress={progress} onSelect={selectItem} scrollContainerRef={desktopAsideRef} />
          </aside>
        ) : null}

        {isImmersive && minimapHost ? createPortal(
          <div
            ref={minimapRef}
            className="workspace-outline-minimap-wrap"
            onMouseEnter={() => setMinimapHovered(true)}
            onMouseLeave={() => setMinimapHovered(false)}
            onKeyDown={closeMinimapOnEscape}
          >
            <button
              ref={minimapTriggerRef}
              type="button"
              className="workspace-outline-minimap-trigger"
              aria-label={`展开${label}`}
              aria-expanded={minimapOpen}
              aria-controls={minimapPanelId}
              onClick={() => setMinimapPinned((current) => !current)}
            >
              {items.slice(0, 24).map((item) => {
                const active = item.id === activeItemId;
                return (
                  <span
                    key={item.id}
                    className={`workspace-outline-minimap-tick${item.depth === 3 ? " is-sub" : ""}${active ? " is-active" : ""}`}
                  />
                );
              })}
              {typeof progress === "number" && progress > 0 ? (
                <span className="workspace-outline-minimap-pct">{progress}%</span>
              ) : null}
            </button>
            <AnimatePresence initial={false}>
              {minimapOpen ? (
                <div className="workspace-outline-minimap-popover-anchor">
                  <motion.div
                    ref={minimapPopoverRef}
                    id={minimapPanelId}
                    initial={{ opacity: 0, x: 6 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 6 }}
                    transition={{ duration: 0.2, ease: PANEL_EASE }}
                    className="workspace-outline-minimap-popover"
                  >
                    <OutlineList label={label} items={items} activeItemId={activeItemId} progress={progress} onSelect={selectItem} scrollContainerRef={minimapPopoverRef} />
                  </motion.div>
                </div>
              ) : null}
            </AnimatePresence>
          </div>, minimapHost
        ) : null}

        {isStudioPortal
          ? createPortal(
            <OutlineList label={label} items={items} activeItemId={activeItemId} progress={progress} onSelect={selectItem} />,
            studioOutlineEl,
          )
          : null}

        <div className={`workspace-content-outline-content min-w-0 w-full max-w-[68ch] ${singleColumnDesktop ? "" : "@[820px]:col-start-1 @[820px]:row-start-1"}`}>{children}</div>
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

function OutlineList({ label, items, activeItemId, progress = null, onSelect, scrollContainerRef = null }) {
  const navRef = useRef(null);
  const headerRef = useRef(null);
  const showProgress = typeof progress === "number" && progress > 0;

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !activeItemId) return;
    const activeButton = nav.querySelector('[aria-current="location"]');
    if (!activeButton) return;
    const container = scrollContainerRef?.current ?? findContentScrollContainer(nav);
    if (!container || container.scrollHeight <= container.clientHeight + 4) return;
    const containerRect = container.getBoundingClientRect();
    const itemRect = activeButton.getBoundingClientRect();
    const headerHeight = headerRef.current?.getBoundingClientRect().height ?? 0;
    const topSafe = headerHeight + 16;
    const bottomSafe = 28;
    if (itemRect.top < containerRect.top + topSafe || itemRect.bottom > containerRect.bottom - bottomSafe) {
      const available = Math.max(40, container.clientHeight - headerHeight);
      const targetTop = container.scrollTop + (itemRect.top - containerRect.top) - headerHeight - available * 0.3;
      container.scrollTop = Math.max(0, targetTop);
    }
  }, [activeItemId, scrollContainerRef]);

  return (
    <nav ref={navRef} aria-label={label ?? "正文目录"} className="border-l border-line-soft pl-3.5 pb-4">
      {label ? (
        <div ref={headerRef} className="workspace-outline-sticky-head sticky top-0 z-10 mb-2 -ml-3.5 bg-surface pb-2.5 pl-4 pr-1 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium tracking-[0.04em] text-faint">{label}</p>
            {showProgress ? <span className="font-mono text-[11px] font-medium tabular-nums text-subtle">{progress}%</span> : null}
          </div>
          {showProgress ? (
            <div className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-softer" aria-hidden="true">
              <div className="h-full rounded-full bg-accent transition-[width] duration-[120ms] ease-out" style={{ width: `${progress}%` }} />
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
              className={`relative flex min-h-7 w-full items-center py-1 pr-1 text-left text-[13px] transition-colors duration-[120ms] ease-out ${
                active
                  ? "font-medium text-strong before:absolute before:-left-[15px] before:bottom-1 before:top-1 before:w-[2px] before:bg-accent"
                  : "text-faint hover:text-body"
              } ${item.depth === 3 ? "pl-3 text-[11px]" : "pl-0"}`}
            >
              <span className="line-clamp-2 leading-[1.55]">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
