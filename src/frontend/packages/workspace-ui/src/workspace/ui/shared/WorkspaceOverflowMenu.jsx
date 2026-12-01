import { createPortal } from "react-dom";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";

import { useOutsidePointerUp } from "../../../shared/lib/useOutsidePointerUp";
import { getFloatingPosition } from "../../../shared/lib/floatingPosition";
import { getFocusTrapLayer } from "../../../shared/lib/useFocusTrap";

/** A shared overflow menu that escapes scroll containers through a portal. */
export function WorkspaceOverflowMenu({
  open,
  onOpenChange,
  disabled = false,
  label = "更多操作",
  menuLabel = label,
  placement = "top",
  menuClassName = "min-w-[148px]",
  triggerContent = null,
  triggerClassName = "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-faint transition-colors hover:bg-soft hover:text-body disabled:cursor-not-allowed disabled:opacity-50",
  triggerRef: externalTriggerRef = null,
  children,
}) {
  const internalTriggerRef = useRef(null);
  const triggerRef = externalTriggerRef ?? internalTriggerRef;
  const menuRef = useRef(null);
  const focusedOnOpenRef = useRef(false);
  const focusLastOnOpenRef = useRef(false);
  const menuId = useId();
  const [position, setPosition] = useState(null);

  const getMenuItems = () => Array.from(
    menuRef.current?.querySelectorAll('a[href],button:not([disabled]),[tabindex]:not([tabindex="-1"])') ?? [],
  ).filter((item) => item.getAttribute("aria-disabled") !== "true");

  const updatePosition = () => {
    const bounds = triggerRef.current?.getBoundingClientRect();
    const menuBounds = menuRef.current?.getBoundingClientRect();
    if (!bounds || !menuBounds) {
      return;
    }
    const menuWidth = menuRef.current.offsetWidth || menuBounds.width;
    const menuHeight = Math.max(menuRef.current.offsetHeight || menuBounds.height,
      menuRef.current.scrollHeight + menuRef.current.offsetHeight - menuRef.current.clientHeight);
    setPosition({
      ...getFloatingPosition({ triggerBounds: bounds, menuWidth, menuHeight,
        viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, placement, align: "end" }),
      zIndex: getFocusTrapLayer(triggerRef.current),
    });
  };

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, placement, children]);

  useLayoutEffect(() => {
    if (!open) {
      focusedOnOpenRef.current = false;
      return;
    }
    if (!position || focusedOnOpenRef.current) {
      return;
    }
    const items = getMenuItems();
    items.forEach((item) => {
      if (!item.hasAttribute("role")) {
        item.setAttribute("role", "menuitem");
      }
    });
    const target = focusLastOnOpenRef.current ? items.at(-1) : items[0];
    const focusInitialItem = () => {
      if (!target || !menuRef.current?.contains(target)) return;
      target.focus();
      focusedOnOpenRef.current = document.activeElement === target;
    };
    focusInitialItem();
    if (target && !focusedOnOpenRef.current) {
      const frame = requestAnimationFrame(focusInitialItem);
      return () => cancelAnimationFrame(frame);
    }
  }, [open, position]);

  function handleTriggerKeyDown(event) {
    if (disabled || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) {
      return;
    }
    event.preventDefault();
    focusLastOnOpenRef.current = event.key === "ArrowUp";
    if (open) {
      const items = getMenuItems();
      (focusLastOnOpenRef.current ? items.at(-1) : items[0])?.focus();
    } else {
      onOpenChange(true);
    }
  }

  function handleMenuKeyDown(event) {
    const items = getMenuItems();
    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex = currentIndex;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = items.length - 1;
    } else if (event.key === "Escape") {
      event.preventDefault();
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    } else if (event.key === "Tab") {
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    } else {
      return;
    }
    event.preventDefault();
    items[nextIndex]?.focus();
  }

  useOutsidePointerUp(open, [triggerRef, menuRef], () => onOpenChange(false));

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          focusLastOnOpenRef.current = false;
          onOpenChange(!open);
        }}
        onKeyDown={handleTriggerKeyDown}
        className={triggerClassName}
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
      >
        {triggerContent ?? <MoreHorizontal size={18} />}
      </button>
      {open ? createPortal(
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label={menuLabel}
          onKeyDown={handleMenuKeyDown}
          className={`fixed z-[70] overflow-y-auto overscroll-contain ${menuClassName} rounded-2xl border border-line bg-surface p-1 shadow-xl motion-fade-scale`}
          style={{ left: position?.left, top: position?.top, maxHeight: position?.maxHeight, zIndex: position?.zIndex,
            maxWidth: 'calc(100vw - 32px)',
            opacity: position ? undefined : 0, pointerEvents: position ? undefined : 'none' }}
        >
          {children}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
