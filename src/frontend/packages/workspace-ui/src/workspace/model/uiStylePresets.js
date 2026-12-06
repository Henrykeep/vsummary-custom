import { useSyncExternalStore } from "react";

export const UI_STYLE_STORAGE_KEY = "vsummary:ui-style";
export const DEFAULT_UI_STYLE = "claude";

export const UI_STYLE_PRESETS = [
  {
    id: "claude",
    name: "Claude 书房",
    english: "Editorial Paper",
    description: "温润纸感与陶土暖色，衬线标题沉静舒缓，适合长时间深度阅读与思考。",
    light: { canvas: "#F9F7F2", surface: "#FFFFFF", sunken: "#F0EDE5", accent: "#C25E3C", ink: "#1A1917", line: "#DFDAD0" },
    dark: { canvas: "#191816", surface: "#23221F", sunken: "#2D2B27", accent: "#D97757", ink: "#F1EEE8", line: "#3B3833" },
  },
  {
    id: "ios",
    name: "Apple iOS",
    english: "Liquid Glass",
    description: "通透毛玻璃层次、灵动大圆角与经典系统蓝，如原生苹果应用般清澈顺滑。",
    light: { canvas: "#F2F2F7", surface: "#FFFFFF", sunken: "#E5E5EA", accent: "#007AFF", ink: "#1C1C1E", line: "#DADAE0" },
    dark: { canvas: "#0A0A0C", surface: "#1C1C1E", sunken: "#2C2C2E", accent: "#0A84FF", ink: "#F5F5F7", line: "#36363A" },
  },
  {
    id: "openai",
    name: "OpenAI 极简",
    english: "Monochrome Air",
    description: "纯粹留白与墨黑高对比，去除多余装饰，让内容与对话成为唯一主角。",
    light: { canvas: "#F9F9F9", surface: "#FFFFFF", sunken: "#F4F4F4", accent: "#0D8A6A", ink: "#0D0D0D", line: "#E3E3E3" },
    dark: { canvas: "#171717", surface: "#212121", sunken: "#2F2F2F", accent: "#19C37D", ink: "#ECECEC", line: "#3A3A3A" },
  },
  {
    id: "studio",
    name: "Linear 靛蓝",
    english: "Precision Studio",
    description: "利落几何边界与深邃靛蓝微光，秩序井然的高效专业工作室质感。",
    light: { canvas: "#F6F7FB", surface: "#FFFFFF", sunken: "#EEF0F6", accent: "#4F5BD5", ink: "#12151E", line: "#DADFEA" },
    dark: { canvas: "#0D0E13", surface: "#14161D", sunken: "#1C1F29", accent: "#818CF8", ink: "#F2F4FA", line: "#2C313F" },
  },
];

const VALID_UI_STYLES = new Set(UI_STYLE_PRESETS.map((preset) => preset.id));
const listeners = new Set();

export function normalizeUiStyle(value) {
  return typeof value === "string" && VALID_UI_STYLES.has(value) ? value : DEFAULT_UI_STYLE;
}

export function loadUiStyle() {
  if (typeof window === "undefined") return DEFAULT_UI_STYLE;
  try {
    if (typeof window.localStorage?.getItem !== "function") return DEFAULT_UI_STYLE;
    return normalizeUiStyle(window.localStorage.getItem(UI_STYLE_STORAGE_KEY));
  } catch {
    return DEFAULT_UI_STYLE;
  }
}

export function applyUiStyle(styleId, { animate = false } = {}) {
  const normalized = normalizeUiStyle(styleId);
  if (typeof document === "undefined") return normalized;
  const root = document.documentElement;
  if (animate && root.dataset.uiStyle && root.dataset.uiStyle !== normalized) {
    root.classList.add("theme-transitioning");
    window.setTimeout(() => {
      root.classList.remove("theme-transitioning");
    }, 320);
  }
  root.dataset.uiStyle = normalized;
  return normalized;
}

export function setUiStyle(styleId) {
  const normalized = applyUiStyle(styleId, { animate: true });
  if (typeof window !== "undefined") {
    try {
      if (typeof window.localStorage?.setItem === "function") {
        window.localStorage.setItem(UI_STYLE_STORAGE_KEY, normalized);
      }
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }
  for (const listener of listeners) {
    listener();
  }
  return normalized;
}

function subscribeUiStyle(listener) {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => listeners.delete(listener);
  }
  const onStorage = (event) => {
    if (event.key === UI_STYLE_STORAGE_KEY) {
      applyUiStyle(event.newValue);
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getUiStyleSnapshot() {
  if (typeof document !== "undefined" && document.documentElement.dataset.uiStyle) {
    return normalizeUiStyle(document.documentElement.dataset.uiStyle);
  }
  return loadUiStyle();
}

export function useUiStyle() {
  const style = useSyncExternalStore(subscribeUiStyle, getUiStyleSnapshot, () => DEFAULT_UI_STYLE);
  return [style, setUiStyle];
}
