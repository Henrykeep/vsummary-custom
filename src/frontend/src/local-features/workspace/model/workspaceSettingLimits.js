export const DEFAULT_VISUAL_INPUT_IMAGES = 10;
export const MAX_VISUAL_INPUT_IMAGES = 20;

export function clampVisualInputImages(value, fallback = DEFAULT_VISUAL_INPUT_IMAGES) {
  const parsed = typeof value === "string" ? Number.parseInt(value, 10) : value;
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(MAX_VISUAL_INPUT_IMAGES, Math.max(1, Math.trunc(parsed)));
}
