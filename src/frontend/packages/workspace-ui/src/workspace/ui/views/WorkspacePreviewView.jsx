import { useEffect, useRef, useState } from "react";
import { DEFAULT_SUBTITLE_STYLE, WorkspaceNativeSubtitleSettings } from "../WorkspaceNativeSubtitleSettings";
import { WorkspaceSubtitleDisplay } from "../WorkspaceSubtitleDisplay";
import { useNativeFullscreenSubtitles } from "../useNativeFullscreenSubtitles";
import { WorkspaceVideoControls } from "../shared/WorkspaceVideoControls";
import "../workspaceVideoPlayer.css";

export function WorkspacePreviewView({ previewSource, previewSubtitleSource = null, previewSeekRequest }) {
  const previewVideoRef = useRef(null);
  const subtitleTrackRef = useRef(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(Boolean(previewSubtitleSource));
  const [subtitleStyle, setSubtitleStyle] = useState(DEFAULT_SUBTITLE_STYLE);
  const updateSubtitleStyle = (next) => setSubtitleStyle((current) => ({ ...current, ...next }));
  const nativeFullscreen = useNativeFullscreenSubtitles({
    videoRef: previewVideoRef,
    subtitleTrackRef,
    subtitleSource: previewSubtitleSource,
    subtitlesEnabled,
    mediaSource: previewSource,
  });

  useEffect(() => {
    setSubtitlesEnabled(Boolean(previewSubtitleSource));
  }, [previewSource, previewSubtitleSource]);

  useEffect(() => {
    if (!previewSeekRequest || !previewVideoRef.current) {
      return;
    }

    const video = previewVideoRef.current;
    const seekTo = () => {
      if (!Number.isFinite(previewSeekRequest.seconds)) {
        return;
      }
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const nextSeconds =
        duration == null
          ? Math.max(0, previewSeekRequest.seconds)
          : Math.min(Math.max(0, previewSeekRequest.seconds), duration);
      video.currentTime = nextSeconds;
    };

    if (video.readyState >= 1) {
      seekTo();
      return;
    }

    video.addEventListener("loadedmetadata", seekTo, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", seekTo);
    };
  }, [previewSeekRequest, previewSource]);

  return (
    <div className="workspace-preview-document">
      {previewSubtitleSource ? (
        <div className="mb-2 flex justify-end">
            <WorkspaceNativeSubtitleSettings
              subtitlesEnabled={subtitlesEnabled}
              onSubtitlesEnabledChange={setSubtitlesEnabled}
              style={subtitleStyle}
              onStyleChange={setSubtitleStyle}
            />
        </div>
      ) : null}
      <div className="relative overflow-hidden rounded-t-lg bg-black">
        <video
          key={previewSource}
          ref={previewVideoRef}
          className="h-full w-full max-h-[72dvh] bg-black"
          controls
          controlsList="nodownload noremoteplayback"
          playsInline
          preload="metadata"
        >
          <source src={previewSource} />
          {previewSubtitleSource ? (
            <track
              ref={subtitleTrackRef}
              kind="subtitles"
              src={previewSubtitleSource}
              srcLang="zh-CN"
              label="中文字幕"
            />
          ) : null}
        </video>
        {!nativeFullscreen ? (
          <WorkspaceSubtitleDisplay
            videoRef={previewVideoRef}
            mediaSource={previewSource}
            subtitleTrackRef={subtitleTrackRef}
            subtitleSource={previewSubtitleSource}
            enabled={subtitlesEnabled}
            style={{ ...subtitleStyle, onPositionChange: (position) => updateSubtitleStyle({ position }) }}
          />
        ) : null}
      </div>
      {previewSource ? <WorkspaceVideoControls videoRef={previewVideoRef} mediaSource={previewSource} /> : null}
    </div>
  );
}
