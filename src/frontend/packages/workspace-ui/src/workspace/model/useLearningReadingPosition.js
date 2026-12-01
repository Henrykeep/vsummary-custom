import { useEffect, useRef, useState } from "react";
import { createLearningReadingPosition, learningContentVersion, resolveLearningReadingPosition, restoreLearningReadingPosition } from "./learningReadingPosition";

export function useLearningReadingPosition({ learning, tool, content, items, getElement, active = true, navigationRevision = null }) {
  const [versionState, setVersionState] = useState({ content: null, value: null });
  const version = versionState.content === content ? versionState.value : null;
  const [notice, setNotice] = useState("");
  const latest = useRef({ learning, items, getElement, active });
  latest.current = { learning, items, getElement, active };
  const restored = useRef(null);
  const restoring = useRef(false);
  const ready = Boolean(learning?.ready && active && version);
  const sourceVersion = learning?.progress?.current_source_version;
  const restoreRevision = learning?.restoreRevision ?? 0;
  const identity = `${learning?.scope?.workspace_id ?? ""}:${learning?.scope?.actor_id ?? ""}:${learning?.progress?.series_id ?? ""}/${learning?.progress?.video_id ?? ""}:${tool}:${sourceVersion}:${version}:${restoreRevision}`;

  useEffect(() => {
    let cancelled = false;
    setVersionState({ content, value: null });
    setNotice("");
    if (!learning?.enabled || !content) return;
    learningContentVersion(content).then((value) => {
      if (!cancelled) setVersionState({ content, value });
    }).catch((error) => { if (!cancelled) setNotice(error.message); });
    return () => { cancelled = true; };
  }, [content, learning?.enabled]);

  useEffect(() => {
    if (!ready || !items.length || restored.current === identity) return;
    if (navigationRevision !== null && navigationRevision !== undefined) {
      restored.current = identity;
      return;
    }
    const position = learning.progress.reading?.[tool];
    const target = resolveLearningReadingPosition(position, items, version, sourceVersion);
    const element = target.item ? getElement(target.item.id) : null;
    if (target.item && !element) return;
    restored.current = identity;
    if (!element) return;
    let frame = null;
    let release = null;
    restoring.current = true;
    frame = window.requestAnimationFrame(() => {
      const container = findScrollContainer(element);
      const ordinal = items.findIndex((item) => item.id === target.item.id);
      restoreLearningReadingPosition(target, element, container, items[ordinal + 1] ? getElement(items[ordinal + 1].id) : null);
      if (target.changed) setNotice("正文版本已变化，已回到同名小节或邻近位置；继续阅读后会保存新位置。");
      release = setTimeout(() => { restoring.current = false; }, 400);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      clearTimeout(release);
      restoring.current = false;
    };
  }, [ready, identity, sourceVersion, items, getElement, version, tool, navigationRevision]);

  function record(id, deliberate = false) {
    const current = latest.current;
    if (!current.learning?.ready || !current.active || !version || (restoring.current && !deliberate)) return;
    const item = current.items.find((entry) => entry.id === id);
    if (!item) return;
    const element = current.getElement(id);
    const container = findScrollContainer(element);
    const ordinal = current.items.findIndex((entry) => entry.id === id);
    const nextElement = current.items[ordinal + 1] ? current.getElement(current.items[ordinal + 1].id) : null;
    const position = createLearningReadingPosition(item, current.items, element, container, version, nextElement);
    if (deliberate) position.offset_ratio = 0;
    current.learning.trackReading(tool, position);
  }

  return { record, notice, restoring };
}

function findScrollContainer(element) {
  let current = element?.parentElement;
  while (current) {
    if (["auto", "scroll", "overlay"].includes(window.getComputedStyle(current).overflowY)) return current;
    current = current.parentElement;
  }
  return null;
}
