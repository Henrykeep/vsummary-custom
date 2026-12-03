import { useEffect, useRef, useState } from "react";
import "./workspaceVideoPlayer.css";

function activeCueText(track) {
  return Array.from(track?.activeCues ?? [])
    .map((cue) => cue.text?.trim())
    .filter(Boolean)
    .join("\n");
}

export function WorkspaceSubtitleDisplay({ videoRef, subtitleTrackRef, subtitleSource, mediaSource, enabled, style }) {
  const [text, setText] = useState("");
  const [containerHeight, setContainerHeight] = useState(0);
  const dragOriginRef = useRef(null);
  const containerRef = useRef(null);

  useEffect(() => {
    const trackElement = subtitleTrackRef.current;
    const track = trackElement?.track;
    if (!track) {
      return undefined;
    }
    const sync = () => setText(activeCueText(track));
    const trackElementSync = () => sync();
    const video = videoRef?.current;
    track.addEventListener("cuechange", sync);
    trackElement.addEventListener("load", trackElementSync);
    video?.addEventListener("timeupdate", sync);
    video?.addEventListener("loadeddata", sync);
    sync();
    return () => {
      track.removeEventListener("cuechange", sync);
      trackElement.removeEventListener("load", trackElementSync);
      video?.removeEventListener("timeupdate", sync);
      video?.removeEventListener("loadeddata", sync);
    };
  }, [subtitleSource, subtitleTrackRef, videoRef, mediaSource]);

  useEffect(() => {
    const move = (event) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const position = Math.min(92, Math.max(8, origin.position + ((event.clientY - origin.clientY) / origin.height) * 100));
      style.onPositionChange?.(position);
    };
    const stop = () => { dragOriginRef.current = null; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [style]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return undefined;
    }
    const updateHeight = () => setContainerHeight(container.getBoundingClientRect().height);
    const observer = new ResizeObserver(updateHeight);
    observer.observe(container);
    updateHeight();
    return () => observer.disconnect();
  }, []);

  const compactFrame = containerHeight > 0 && containerHeight < 300;
  const minFontSize = compactFrame ? 11 : 14;
  const scaledFontSize = Math.max(minFontSize, containerHeight * ((style.fontScale ?? 4.2) / 100));

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 overflow-hidden" aria-live="off">
      {enabled && text ? <button
        type="button"
        aria-label="拖动调整字幕位置"
        title="拖动调整字幕位置"
        onPointerDown={(event) => {
          const height = event.currentTarget.parentElement?.getBoundingClientRect().height ?? 0;
          if (height) dragOriginRef.current = { clientY: event.clientY, height, position: style.position };
        }}
        className={`workspace-subtitle-drag-handle pointer-events-auto absolute left-1/2 inline-flex w-max -translate-x-1/2 -translate-y-1/2 cursor-ns-resize touch-none items-center justify-center rounded border-0 bg-transparent p-0 ${
          compactFrame ? "max-w-[88%]" : "max-w-[78%]"
        }`}
        style={{ "--subtitle-position": `${style.position ?? 82}%` }}
      >
        <span
          className={`workspace-subtitle-pill block max-w-full rounded text-center font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.65)] ${
            compactFrame ? "px-2 py-0.5 leading-snug" : "px-2.5 py-1 leading-relaxed"
          }`}
          style={{
            color: style.color,
            backgroundColor: style.backgroundColor,
            fontSize: `${scaledFontSize}px`,
            whiteSpace: "pre-wrap",
          }}
        >
          {text}
        </span>
      </button> : null}
    </div>
  );
}
