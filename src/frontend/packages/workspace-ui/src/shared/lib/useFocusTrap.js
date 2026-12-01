import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const activeTraps = [];
const focusTrapSubscribers = new Set();
let focusTrapRevision = 0;
const DEFAULT_MODAL_LAYER = 80;
const FocusTrapContext = createContext(null);
let previousBodyOverflow = "";

function isDescendant(trap, ancestor) {
  let parent = trap.parent;
  while (parent) {
    if (parent === ancestor) return true;
    parent = parent.parent;
  }
  return false;
}

export function FocusTrapScope({ trapRef, children }) {
  return createElement(FocusTrapContext.Provider, { value: trapRef }, children);
}

function isAvailable(element) {
  return Boolean(element?.isConnected && typeof element.focus === "function"
    && !element.matches(':disabled,input[type="hidden"]')
    && !element.closest("[hidden],[inert]")
    && window.getComputedStyle(element).visibility !== "hidden"
    && (element.offsetParent !== null || element.getClientRects().length > 0 || element === document.activeElement));
}

function getFocusables(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter((element) => element.tabIndex >= 0 && isAvailable(element));
}

function focusContainer(container) {
  container.setAttribute("tabindex", "-1");
  container.focus();
}

function getReturnFocusTarget(trap, remaining) {
  let current = trap;
  while (current) {
    if (current.parent && !current.parent.active) {
      current = current.parent;
      continue;
    }
    const targets = [current.options.current.returnFocusRef?.current, current.previouslyFocused];
    const target = targets.find((element) => isAvailable(element)
      && (element.matches(FOCUSABLE_SELECTOR) || element.hasAttribute("tabindex"))
      && (!remaining || remaining.container.contains(element)));
    if (target) {
      return target;
    }
    current = current.parent;
  }
  return null;
}

function restoreFocus(trap) {
  const remaining = activeTraps.at(-1);
  const target = getReturnFocusTarget(trap, remaining);
  if (target) {
    target.focus();
    return;
  }
  if (remaining) {
    const first = getFocusables(remaining.container)[0];
    if (first) first.focus();
    else focusContainer(remaining.container);
  }
}

export function getFocusTrapLayer(element, fallback = 70) {
  const owner = activeTraps.findLast((trap) => trap.container.contains(element));
  return owner ? owner.layer + 10 : fallback;
}

function subscribeFocusTraps(listener) {
  focusTrapSubscribers.add(listener);
  return () => focusTrapSubscribers.delete(listener);
}

const getFocusTrapRevision = () => focusTrapRevision;
const getServerFocusTrapRevision = () => 0;

function notifyFocusTrapChange() {
  focusTrapRevision += 1;
  focusTrapSubscribers.forEach(listener => listener());
}

export function isFocusTrapInteractionAllowed(element) {
  const topmost = activeTraps.at(-1);
  return !topmost || Boolean(element?.isConnected && topmost.container.contains(element));
}

export function useFocusTrapInteraction(element) {
  useSyncExternalStore(subscribeFocusTraps, getFocusTrapRevision, getServerFocusTrapRevision);
  return { allowed: isFocusTrapInteractionAllowed(element), layer: getFocusTrapLayer(element) };
}

/** The topmost active modal owns Tab navigation, scroll locking and focus restoration. */
export function useFocusTrap(containerRef, active, { focusFirstField = true, returnFocusRef = null } = {}) {
  const parentScopeRef = useContext(FocusTrapContext);
  const trapRef = useRef(null);
  const activationRef = useRef({ active: false, focus: null, owner: null });
  if (active && !activationRef.current.active) {
    activationRef.current.focus = typeof document === "undefined" ? null : document.activeElement;
    activationRef.current.owner = activeTraps.findLast((trap) => trap.container.contains(activationRef.current.focus)) ?? null;
  }
  activationRef.current.active = active;
  if (!trapRef.current) {
    trapRef.current = { active: false, layer: parentScopeRef?.current ? parentScopeRef.current.layer + 40 : DEFAULT_MODAL_LAYER };
  }
  const optionsRef = useRef(null);
  optionsRef.current = { focusFirstField, returnFocusRef };
  const [layer, setLayer] = useState(trapRef.current.layer);
  const isTopmost = useCallback(() => Boolean(trapRef.current?.active
    && activeTraps.at(-1) === trapRef.current), []);

  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const container = containerRef.current;
    if (!container) {
      return undefined;
    }

    const trap = trapRef.current;
    const descendantIndex = activeTraps.findIndex((entry) => isDescendant(entry, trap));
    const parent = parentScopeRef?.current ?? activeTraps.findLast((entry) => !isDescendant(entry, trap)) ?? null;
    const capturedOwner = activationRef.current.owner;
    // A lazy dialog can replace a focused loading trap during this commit; inherit its original return target.
    const inheritedFocus = capturedOwner && !capturedOwner.active
      ? getReturnFocusTarget(capturedOwner, activeTraps.at(-1)) : null;
    Object.assign(trap, { container, parent, active: true, options: optionsRef,
      previouslyFocused: inheritedFocus ?? activationRef.current.focus ?? (descendantIndex < 0 ? document.activeElement : activeTraps[descendantIndex].previouslyFocused),
      layer: parent ? parent.layer + 40 : DEFAULT_MODAL_LAYER });
    if (activeTraps.length === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    if (descendantIndex < 0) activeTraps.push(trap);
    else activeTraps.splice(descendantIndex, 0, trap);
    setLayer(trap.layer);
    notifyFocusTrapChange();

    const initial = getFocusables(container);
    const firstField = optionsRef.current.focusFirstField
      ? initial.find((element) => element.matches('input:not([type="checkbox"]):not([type="radio"]),textarea,select'))
      : null;
    if (isTopmost()) {
      if (!optionsRef.current.focusFirstField || initial.length === 0) {
        focusContainer(container);
      } else {
        (firstField ?? initial[0]).focus();
      }
    }

    let ownedFocus = container.contains(document.activeElement) ? document.activeElement : null;
    function trackOwnedFocus(event) {
      if (container.contains(event.target)) ownedFocus = event.target;
      else if (event.target !== document.body) ownedFocus = null;
    }
    const unavailableFocusObserver = new MutationObserver(() => {
      // Suspense can detach a trap before effect cleanup; only a visible, connected modal may recover focus.
      if (isTopmost() && isAvailable(container) && ownedFocus && !isAvailable(ownedFocus)
        && (document.activeElement === document.body || document.activeElement === ownedFocus)) {
        focusContainer(container);
      }
    });
    unavailableFocusObserver.observe(container, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["disabled", "hidden", "inert", "style", "class", "tabindex"] });
    document.addEventListener("focusin", trackOwnedFocus);

    let pendingTabDirection = null;
    const pendingFocusObserver = new MutationObserver(() => {
      if (pendingTabDirection === null) return;
      if (!isTopmost() || document.activeElement !== container) {
        clearPendingTab();
        return;
      }
      const items = getFocusables(container);
      if (items.length === 0) return;
      const target = pendingTabDirection ? items.at(-1) : items[0];
      clearPendingTab();
      target.focus();
    });

    function clearPendingTab() {
      pendingTabDirection = null;
      pendingFocusObserver.disconnect();
      document.removeEventListener("focusin", handlePendingFocusChange);
    }

    function handlePendingFocusChange(event) {
      if (event.target !== container) clearPendingTab();
    }

    function handleKeyDown(event) {
      if (event.key !== "Tab" || event.defaultPrevented || !isTopmost()) {
        return;
      }
      clearPendingTab();
      const items = getFocusables(container);
      if (items.length === 0) {
        event.preventDefault();
        focusContainer(container);
        // Preserve the user's direction until Suspense supplies controls, without moving focus on an idle load.
        pendingTabDirection = event.shiftKey;
        pendingFocusObserver.observe(container, { childList: true, subtree: true, attributes: true,
          attributeFilter: ["disabled", "hidden", "inert", "style", "class", "tabindex"] });
        document.addEventListener("focusin", handlePendingFocusChange);
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const focused = document.activeElement;
      if (!items.includes(focused)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && focused === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && focused === last) {
        event.preventDefault();
        first.focus();
      }
    }

    // Portaled selectors first return focus to their trigger, then this bubble listener owns the modal boundary.
    document.addEventListener("keydown", handleKeyDown);
    function cleanup() {
      clearPendingTab();
      unavailableFocusObserver.disconnect();
      document.removeEventListener("focusin", trackOwnedFocus);
      document.removeEventListener("keydown", handleKeyDown);
      const wasTopmost = activeTraps.at(-1) === trap;
      trap.active = false;
      const index = activeTraps.indexOf(trap);
      if (index >= 0) activeTraps.splice(index, 1);
      if (activeTraps.length === 0) {
        document.body.style.overflow = previousBodyOverflow;
      }
      if (wasTopmost) restoreFocus(trap);
      notifyFocusTrapChange();
    }
    return cleanup;
  }, [active, containerRef, isTopmost, parentScopeRef]);

  return { isTopmost, layer, scopeRef: trapRef };
}
