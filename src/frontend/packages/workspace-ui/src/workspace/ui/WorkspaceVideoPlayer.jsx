import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, LoaderCircle, RefreshCw } from "lucide-react";

import { DEFAULT_SUBTITLE_STYLE } from "../model/subtitleStyle";
import { WorkspaceSubtitleDisplay } from "./WorkspaceSubtitleDisplay";
import { useNativeFullscreenSubtitles } from "./useNativeFullscreenSubtitles";
import { WorkspaceVideoControls } from "./shared/WorkspaceVideoControls";
import { useStableNativeVideoControls } from "./shared/useStableNativeVideoControls";
import "./workspaceVideoPlayer.css";

const MEDIA_ERROR_LABELS = {
  1: "视频加载被中断",
  2: "视频网络请求失败，请检查网络或刷新页面",
  3: "视频解码失败",
  4: "当前浏览器暂不支持该视频源或无权访问",
};

const LOADING_STATUS_LABELS = {
  loading: "正在加载视频…",
  buffering: "视频缓冲中…",
  slow: "当前网络较慢，视频仍在缓冲，请稍候…",
};

const LOADING_HINT_DELAY_MS = 500;
const SLOW_LOADING_DELAY_MS = 6000;

const VIDEO_EXTENSION_MIME_TYPES = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  ogg: "video/ogg",
  m3u8: "application/vnd.apple.mpegurl",
};

function inferVideoMimeType(source) {
  if (typeof source !== "string" || !source || /^(?:blob:|data:)/i.test(source)) {
    return undefined;
  }
  const cleanPath = source.split("#", 1)[0].split("?", 1)[0];
  const match = /\.([a-z0-9]+)$/i.exec(cleanPath);
  if (!match) return undefined;
  return VIDEO_EXTENSION_MIME_TYPES[match[1].toLowerCase()];
}

function buildReloadVideoSource(source, reloadToken) {
  if (typeof source !== "string" || !source || !reloadToken || /^(?:blob:|data:)/i.test(source)) {
    return source;
  }
  const [withoutHash, hash = ""] = source.split("#", 2);
  const [pathname, query = ""] = withoutHash.split("?", 2);
  const params = new URLSearchParams(query);
  params.set("reload", String(reloadToken));
  const nextQuery = params.toString();
  return `${pathname}${nextQuery ? `?${nextQuery}` : ""}${hash ? `#${hash}` : ""}`;
}

export function WorkspaceVideoPlayer({
  videoSource,
  subtitleSource = null,
  playerSeekRequest,
  videoSourceType = "video",
  onTimeUpdate,
  resumeSeconds = null,
  resumeRevision = 0,
  resumeScopeKey = "",
  onSeekApplied,
  onPlaybackEnded,
  playbackRate,
  onPlaybackRateChange,
  onUserSeek,
  subtitlesEnabled = Boolean(subtitleSource),
  onSubtitlesEnabledChange = () => {},
  subtitleStyle = DEFAULT_SUBTITLE_STYLE,
  onSubtitleStyleChange = () => {},
  onPlaybackStateChange = () => {},
}) {
  const videoRef = useRef(null);
  const stageRef = useRef(null);
  const subtitleTrackRef = useRef(null);
  const resumedVideoSourceRef = useRef(null);
  const lastKnownTimeRef = useRef(null);
  const retryResumeRef = useRef(null);
  const loadingTimersRef = useRef({ hint: 0, slow: 0 });
  const [reloadState, setReloadState] = useState(() => ({ source: videoSource, token: 0 }));
  const [mediaError, setMediaError] = useState(null);
  const [loadingPhase, setLoadingPhase] = useState("idle");
  const isAudioSource = videoSourceType === "audio";
  const reloadToken = reloadState.source === videoSource ? reloadState.token : 0;
  const effectiveVideoSource = useMemo(
    () => buildReloadVideoSource(videoSource, reloadToken),
    [videoSource, reloadToken],
  );
  const inferredMimeType = useMemo(() => inferVideoMimeType(videoSource), [videoSource]);
  const nativeControlsVisible = useStableNativeVideoControls(stageRef, {
    enabled: !isAudioSource && Boolean(videoSource),
    resetKey: effectiveVideoSource,
  });
  const resumeIdentity = `${resumeScopeKey}:${videoSource}:${resumeRevision}`;
  const playbackScopeKey = `${resumeScopeKey}:${videoSource}`;
  const nativeFullscreen = useNativeFullscreenSubtitles({
    videoRef,
    subtitleTrackRef,
    subtitleSource,
    subtitlesEnabled,
    mediaSource: effectiveVideoSource,
  });

  function clearLoadingTimers() {
    window.clearTimeout(loadingTimersRef.current.hint);
    window.clearTimeout(loadingTimersRef.current.slow);
    loadingTimersRef.current.hint = 0;
    loadingTimersRef.current.slow = 0;
  }

  useEffect(() => {
    setReloadState((current) => (current.source === videoSource ? current : { source: videoSource, token: 0 }));
    setMediaError(null);
    setLoadingPhase("idle");
    lastKnownTimeRef.current = null;
    retryResumeRef.current = null;
    onPlaybackStateChange(false);
  }, [videoSource]);

  useEffect(() => {
    lastKnownTimeRef.current = null;
    retryResumeRef.current = null;
  }, [resumeScopeKey]);

  useEffect(() => {
    clearLoadingTimers();
    if (isAudioSource || !effectiveVideoSource) {
      setLoadingPhase("idle");
      return undefined;
    }
    if ((videoRef.current?.readyState ?? 0) >= 2) {
      setLoadingPhase("idle");
      return undefined;
    }
    loadingTimersRef.current.hint = window.setTimeout(() => {
      if ((videoRef.current?.readyState ?? 0) < 1 && !videoRef.current?.error) {
        setLoadingPhase((current) => (current === "idle" ? "loading" : current));
      }
    }, LOADING_HINT_DELAY_MS);
    loadingTimersRef.current.slow = window.setTimeout(() => {
      if ((videoRef.current?.readyState ?? 0) < 2 && !videoRef.current?.error) {
        setLoadingPhase("slow");
      }
    }, SLOW_LOADING_DELAY_MS);
    return clearLoadingTimers;
  }, [isAudioSource, effectiveVideoSource]);

  function handleMediaReady() {
    clearLoadingTimers();
    setMediaError(null);
    setLoadingPhase("idle");
  }

  function handleMediaError() {
    clearLoadingTimers();
    setLoadingPhase("idle");
    const mediaErr = videoRef.current?.error;
    const code = mediaErr?.code;
    const message = MEDIA_ERROR_LABELS[code] || "视频暂时无法加载，请点击重试或刷新页面。";
    const nativeDetail = typeof mediaErr?.message === "string" ? mediaErr.message.trim() : "";
    const detail = Number.isInteger(code)
      ? `媒体错误码：${code}${nativeDetail ? `（${nativeDetail}）` : ""}`
      : "媒体来源加载失败（浏览器未返回媒体错误码）";
    setMediaError({ message, detail });
    onPlaybackStateChange(false);
  }

  function recordObservedTime(video) {
    if (!video || video.error || video.readyState < 1) return;
    const current = video.currentTime;
    if (Number.isFinite(current) && current >= 0) {
      lastKnownTimeRef.current = current;
    }
  }

  function retryMediaLoad() {
    clearLoadingTimers();
    const video = videoRef.current;
    const currentVideoTime = video?.currentTime;
    const candidateTime = video && video.readyState >= 1 && Number.isFinite(currentVideoTime) && currentVideoTime >= 0
      ? currentVideoTime
      : lastKnownTimeRef.current !== null
        ? lastKnownTimeRef.current
        : Number.isFinite(resumeSeconds) && resumeSeconds > 0
          ? resumeSeconds
          : null;
    retryResumeRef.current = candidateTime !== null
      ? { scope: playbackScopeKey, seconds: candidateTime }
      : null;
    setMediaError(null);
    setLoadingPhase("loading");
    setReloadState((current) => {
      const prevToken = current.source === videoSource ? current.token : 0;
      return { source: videoSource, token: Math.max(prevToken + 1, Date.now()) };
    });
  }

  useLayoutEffect(() => () => {
    videoRef.current?.pause();
  }, []);

  useEffect(() => {
    if (isAudioSource || !Number.isFinite(playerSeekRequest?.seconds) || !videoRef.current) {
      return;
    }

    const video = videoRef.current;
    const seekTo = () => {
      if (!Number.isFinite(playerSeekRequest.seconds)) {
        return;
      }
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const nextSeconds =
        duration == null
          ? Math.max(0, playerSeekRequest.seconds)
          : Math.min(Math.max(0, playerSeekRequest.seconds), duration);
      video.currentTime = nextSeconds;
      lastKnownTimeRef.current = nextSeconds;
      retryResumeRef.current = null;
      resumedVideoSourceRef.current = resumeIdentity;
      onSeekApplied?.(playerSeekRequest, nextSeconds);
      onTimeUpdate?.(nextSeconds);
      video.play().catch(() => { /* user-gesture rules; ignore failures (e.g., past-end) */ });
    };

    if (video.readyState >= 1) {
      seekTo();
      return;
    }

    video.addEventListener("loadedmetadata", seekTo, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", seekTo);
    };
  }, [isAudioSource, playerSeekRequest, effectiveVideoSource, resumeIdentity]);

  useEffect(() => {
    if (isAudioSource || Number.isFinite(playerSeekRequest?.seconds) || !videoRef.current) {
      return;
    }
    const pendingRetry = retryResumeRef.current?.scope === playbackScopeKey ? retryResumeRef.current : null;
    const targetSeconds = pendingRetry
      ? pendingRetry.seconds
      : Number.isFinite(resumeSeconds) && resumeSeconds > 0 && resumedVideoSourceRef.current !== resumeIdentity
        ? resumeSeconds
        : null;
    if (targetSeconds === null) {
      return;
    }
    const video = videoRef.current;
    const resume = () => {
      if (pendingRetry) {
        if (retryResumeRef.current !== pendingRetry) return;
      } else if (resumedVideoSourceRef.current === resumeIdentity) {
        return;
      }
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const clampedSeconds = duration == null
        ? targetSeconds
        : Math.min(targetSeconds, Math.max(0, duration - 0.1));
      video.currentTime = clampedSeconds;
      lastKnownTimeRef.current = clampedSeconds;
      if (pendingRetry) retryResumeRef.current = null;
      resumedVideoSourceRef.current = resumeIdentity;
    };

    if (video.readyState >= 1) {
      resume();
      return;
    }

    video.addEventListener("loadedmetadata", resume, { once: true });
    return () => video.removeEventListener("loadedmetadata", resume);
  }, [isAudioSource, playerSeekRequest, resumeSeconds, effectiveVideoSource, reloadToken, resumeIdentity, playbackScopeKey]);

  return (
    <div className="workspace-video-player flex h-full min-h-0 flex-col">
      {isAudioSource ? (
        <div className="workspace-elevated-panel rounded-3xl border p-8 text-center text-sm font-semibold text-subtle shadow-sm">
          音频文件暂不支持预览
        </div>
      ) : videoSource ? (
        <div ref={stageRef} className="workspace-video-stage flex min-h-0 items-center justify-center overflow-hidden">
          <div className="workspace-video-frame relative overflow-hidden bg-black">
            <video
              key={`${effectiveVideoSource}:${reloadToken}`}
              ref={videoRef}
              className="absolute inset-0 block h-full w-full bg-black object-contain"
              controls={nativeControlsVisible}
              controlsList="nodownload noremoteplayback"
              playsInline
              preload="metadata"
              onLoadedMetadata={handleMediaReady}
              onLoadedData={handleMediaReady}
              onCanPlay={handleMediaReady}
              onPlaying={handleMediaReady}
              onWaiting={() => {
                if (!mediaError) {
                  setLoadingPhase((current) => (current === "slow" ? "slow" : "buffering"));
                }
              }}
              onStalled={() => {
                if (!mediaError && (videoRef.current?.readyState ?? 0) < 3) {
                  setLoadingPhase("slow");
                }
              }}
              onError={handleMediaError}
              onPlay={() => onPlaybackStateChange(true)}
              onPause={() => onPlaybackStateChange(false)}
              onEnded={() => {
                onPlaybackStateChange(false);
                onPlaybackEnded?.();
              }}
              onSeeked={(event) => recordObservedTime(event.currentTarget)}
              onTimeUpdate={(event) => {
                recordObservedTime(event.currentTarget);
                onTimeUpdate?.(event.currentTarget.currentTime);
              }}
            >
              <source src={effectiveVideoSource} type={inferredMimeType} onError={handleMediaError} />
              {subtitleSource ? (
                <track
                  ref={subtitleTrackRef}
                  kind="subtitles"
                  src={subtitleSource}
                  srcLang="zh-CN"
                  label="中文字幕"
                />
              ) : null}
            </video>
            {!nativeFullscreen ? (
              <WorkspaceSubtitleDisplay
                videoRef={videoRef}
                mediaSource={effectiveVideoSource}
                subtitleTrackRef={subtitleTrackRef}
                subtitleSource={subtitleSource}
                enabled={subtitlesEnabled}
                style={{ ...subtitleStyle, onPositionChange: (position) => onSubtitleStyleChange({ ...subtitleStyle, position }) }}
              />
            ) : null}
          </div>
        </div>
      ) : (
        // 未下载的媒体没有可播放源：给一个和播放器等大的 16:9 占位，
        // 说明当前状态并指向左栏的下载入口，而不是留一条没有信息的黑条。
        <div className="workspace-elevated-panel flex min-h-0 flex-1 w-full flex-col items-center justify-center gap-3 overflow-hidden rounded-3xl border border-line-strong bg-inverse px-6 text-center shadow-sm">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 text-faint">
            <Download size={22} aria-hidden="true" />
          </span>
          <p className="text-sm font-semibold text-on-inverse">视频尚未下载</p>
          <p className="max-w-sm text-xs leading-relaxed text-faint">
            在左侧来源列表点击「下载视频」，下载完成后即可在这里预览。
          </p>
        </div>
      )}
      {!isAudioSource && videoSource ? <WorkspaceVideoControls videoRef={videoRef} mediaSource={effectiveVideoSource}
        playbackRate={playbackRate} onPlaybackRateChange={onPlaybackRateChange} onSeek={seconds => {
          if (Number.isFinite(seconds) && seconds >= 0) {
            lastKnownTimeRef.current = seconds;
          }
          retryResumeRef.current = null;
          resumedVideoSourceRef.current = resumeIdentity;
          onTimeUpdate?.(seconds);
          onUserSeek?.(seconds);
        }} /> : null}
      {!isAudioSource && videoSource && !mediaError && loadingPhase !== "idle" ? (
        <div role="status" aria-live="polite" className="workspace-video-status mt-2 flex w-full items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-subtle">
          <span className="inline-flex min-w-0 flex-1 items-center gap-2">
            <LoaderCircle size={14} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
            <span className="truncate">{LOADING_STATUS_LABELS[loadingPhase]}</span>
          </span>
          {loadingPhase === "slow" ? (
            <button type="button" onClick={retryMediaLoad} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-soft px-2.5 py-1 font-medium text-strong hover:bg-sunken">
              <RefreshCw size={12} aria-hidden="true" />
              重试加载
            </button>
          ) : null}
        </div>
      ) : null}
      {!isAudioSource && videoSource && mediaError ? (
        <div role="alert" className="workspace-video-error mt-2 flex w-full flex-col gap-1.5 rounded-lg border border-danger-border/70 bg-danger-subtle px-3 py-2 text-xs text-danger">
          <div className="flex w-full items-center justify-between gap-3">
            <span className="min-w-0 flex-1 break-words">{mediaError.message}</span>
            <button type="button" onClick={retryMediaLoad} className="shrink-0 rounded-md border border-danger/30 bg-surface px-2.5 py-1 font-medium text-danger hover:bg-soft">重试加载</button>
          </div>
          {mediaError.detail ? (
            <details className="text-[11px] text-danger/85">
              <summary className="cursor-pointer select-none font-medium">诊断详情</summary>
              <p className="mt-1 break-words">{mediaError.detail}</p>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
