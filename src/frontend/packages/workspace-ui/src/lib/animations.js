/**
 * Restrained motion variants.
 * Allows only:
 * - Page/section fade: 160ms ease-out
 * - Panel/popover expand: 200ms cubic-bezier(0.2, 0.8, 0.2, 1) with <= 6px travel
 * - Hover feedback: 120ms ease-out (handled in CSS; no scale bounce)
 */

export const springTransition = {
  duration: 0.2,
  ease: [0.2, 0.8, 0.2, 1],
};

export const bouncySpring = {
  duration: 0.12,
  ease: "easeOut",
};

export const staggerContainer = {
  initial: {},
  animate: {
    transition: {
      staggerChildren: 0.02,
      delayChildren: 0,
    },
  },
  exit: {
    transition: {
      duration: 0.14,
      ease: "easeOut",
    },
  },
};

export const fadeUpVariant = {
  initial: {
    opacity: 0,
    y: 6,
  },
  animate: {
    opacity: 1,
    y: 0,
    transition: springTransition,
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: { duration: 0.14, ease: "easeOut" },
  },
};

export const cardPopVariant = {
  hover: {},
  tap: {},
};

export const popScaleVariant = {
  initial: { opacity: 0, y: 4 },
  animate: {
    opacity: 1,
    y: 0,
    transition: springTransition,
  },
  exit: { opacity: 0, y: 4, transition: { duration: 0.14, ease: "easeOut" } },
};

export const blurVariant = {
  initial: { opacity: 0 },
  animate: {
    opacity: 1,
    transition: { duration: 0.16, ease: "easeOut" },
  },
  exit: {
    opacity: 0,
    transition: { duration: 0.14, ease: "easeOut" },
  },
};
