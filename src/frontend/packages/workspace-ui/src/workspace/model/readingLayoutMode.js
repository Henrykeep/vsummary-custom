import { useCallback, useSyncExternalStore } from "react";

export const READING_LAYOUT_STORAGE_KEY = "vsummary.readingLayout.v1";
export const DEFAULT_READING_LAYOUT = "compact";

export const READING_LAYOUT_MODES = [
  {
    id: "compact",
    label: "紧凑",
    fullLabel: "紧凑文档",
    description: "分组顶栏与右侧活跃目录，适合高效查阅",
  },
  {
    id: "immersive",
    label: "沉浸",
    fullLabel: "沉浸画布",
    description: "居中宽幅正文、右侧刻度轨与悬浮胶囊",
  },
  {
    id: "studio",
    label: "双栏",
    fullLabel: "工作室双栏",
    description: "顶栏聚焦阅读视图，右侧常驻工具箱与目录",
  },
];

const VALID_MODES = new Set(READING_LAYOUT_MODES.map((item) => item.id));
const listeners = new Set();
let storageModes = new WeakMap();
let unbackedMode = DEFAULT_READING_LAYOUT;

export function normalizeReadingLayoutMode(value) {
  return typeof value === "string" && VALID_MODES.has(value) ? value : DEFAULT_READING_LAYOUT;
}

export function loadReadingLayoutMode(storage = null) {
  if (!storage || typeof storage.getItem !== "function") return DEFAULT_READING_LAYOUT;
  try {
    return normalizeReadingLayoutMode(storage.getItem(READING_LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_READING_LAYOUT;
  }
}

export function persistReadingLayoutMode(mode, storage = null) {
  const normalized = normalizeReadingLayoutMode(mode);
  if (storage && typeof storage === "object") {
    storageModes.set(storage, normalized);
    if (typeof storage.setItem === "function") {
      try {
        storage.setItem(READING_LAYOUT_STORAGE_KEY, normalized);
      } catch {
        // Ignore unavailable storage (private mode / quota).
      }
    }
  } else {
    unbackedMode = normalized;
  }
  listeners.forEach((listener) => listener());
  return normalized;
}

function getSnapshotForStorage(storage) {
  if (storage && typeof storage === "object") {
    if (storageModes.has(storage)) {
      return storageModes.get(storage);
    }
    return loadReadingLayoutMode(storage);
  }
  return unbackedMode;
}

function getServerSnapshot() {
  return DEFAULT_READING_LAYOUT;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reset in-memory cache for tests. */
export function resetReadingLayoutMemoryForTest() {
  storageModes = new WeakMap();
  unbackedMode = DEFAULT_READING_LAYOUT;
}

export function useReadingLayoutMode(storage = null) {
  const getSnapshot = useCallback(() => getSnapshotForStorage(storage), [storage]);
  const mode = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setMode = useCallback((nextMode) => persistReadingLayoutMode(nextMode, storage), [storage]);
  return [mode, setMode];
}
