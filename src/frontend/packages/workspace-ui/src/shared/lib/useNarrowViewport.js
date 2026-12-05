import { useEffect, useState } from "react";

// Tablets in portrait (and narrow split-screen windows) cannot fit the 320px
// library sidebar plus a useful two-pane studio. Use the one-pane shell until
// Tailwind's `lg` breakpoint.
const NARROW_QUERY = "(max-width: 1023px)";
const PHONE_QUERY = "(max-width: 639px)";
const COMPACT_SPLIT_QUERY = "(max-width: 1280px)";

function matchesQuery(query) {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => matchesQuery(query));
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, [query]);
  return matches;
}

// jsdom (tests) has no matchMedia; treat that as a wide screen.
export function matchesNarrowViewport() {
  return matchesQuery(NARROW_QUERY);
}

export function matchesPhoneViewport() {
  return matchesQuery(PHONE_QUERY);
}

/** True up to 1280px (tablets in landscape/portrait), where split-screen needs full width. */
export function matchesCompactSplitViewport() {
  return matchesQuery(COMPACT_SPLIT_QUERY);
}

/** True below Tailwind's `lg` breakpoint, where the workspace shows one pane at a time. */
export function useNarrowViewport() {
  return useMediaQuery(NARROW_QUERY);
}

/** True below Tailwind's `sm` breakpoint, where overlays and drawers take full width. */
export function usePhoneViewport() {
  return useMediaQuery(PHONE_QUERY);
}

/** Reactive counterpart to matchesCompactSplitViewport() for <= 1280px tablet split mode. */
export function useCompactSplitViewport() {
  return useMediaQuery(COMPACT_SPLIT_QUERY);
}
