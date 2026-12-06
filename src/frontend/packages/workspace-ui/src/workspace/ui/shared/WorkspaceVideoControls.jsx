import { useEffect, useRef, useState } from "react";
import { Check, Gauge, Pause, Play, RotateCcw, RotateCw } from "lucide-react";
import { WorkspaceOverflowMenu } from "./WorkspaceOverflowMenu";
import "./workspaceVideoControls.css";

const RATES = [.5, .75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const validRate = rate => Number.isFinite(rate) && rate >= .25 && rate <= 4;
const formatRate = rate => `${Number(rate.toFixed(2))}×`;

export function WorkspaceVideoControls({ videoRef, mediaSource, playbackRate, onPlaybackRateChange, onSeek }) {
  const [rate, setRate] = useState(validRate(playbackRate) ? playbackRate : 1);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const controlsRef = useRef(null);
  const preferredRate = useRef(rate);
  const applyingRate = useRef(false);
  const playAttemptRef = useRef(0);
  const callbacks = useRef({ onPlaybackRateChange, onSeek });
  callbacks.current = { onPlaybackRateChange, onSeek };

  function applyRate(video, nextRate) {
    if (!video || !validRate(nextRate)) return false;
    const previousRate = video.playbackRate;
    const previousDefaultRate = video.defaultPlaybackRate;
    applyingRate.current = true;
    try {
      video.playbackRate = nextRate;
      video.defaultPlaybackRate = video.playbackRate;
      if ("preservesPitch" in video) video.preservesPitch = true;
      preferredRate.current = video.playbackRate;
      setRate(video.playbackRate);
      setError("");
      return true;
    } catch {
      try { video.playbackRate = previousRate; } catch {}
      try { video.defaultPlaybackRate = previousDefaultRate; } catch {}
      if (validRate(video.playbackRate)) {
        preferredRate.current = video.playbackRate;
        setRate(video.playbackRate);
      }
      setError("当前浏览器未能应用这个倍速，请重选或使用视频的原生控制菜单。");
      return false;
    } finally {
      applyingRate.current = false;
    }
  }

  useEffect(() => {
    playAttemptRef.current += 1;
    const video = videoRef.current;
    setMenuOpen(false);
    setError("");
    if (!video) { setReady(false); setPlaying(false); return undefined; }
    const updateReady = () => setReady(video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0 && !video.error);
    const updatePlaying = () => setPlaying(Boolean(!video.paused && !video.ended));
    const syncRate = () => {
      if (applyingRate.current || video.readyState < 1 || !validRate(video.playbackRate)) return;
      preferredRate.current = video.playbackRate;
      setRate(video.playbackRate);
      callbacks.current.onPlaybackRateChange?.(video.playbackRate);
    };
    const loaded = () => { applyRate(video, preferredRate.current); updateReady(); updatePlaying(); };
    const handleEmptied = () => { updateReady(); updatePlaying(); };
    const handleError = () => { updateReady(); updatePlaying(); };
    applyRate(video, preferredRate.current);
    updateReady();
    updatePlaying();
    video.addEventListener("ratechange", syncRate);
    video.addEventListener("loadedmetadata", loaded);
    video.addEventListener("durationchange", updateReady);
    video.addEventListener("emptied", handleEmptied);
    video.addEventListener("error", handleError);
    video.addEventListener("play", updatePlaying);
    video.addEventListener("pause", updatePlaying);
    video.addEventListener("ended", updatePlaying);
    return () => {
      playAttemptRef.current += 1;
      video.removeEventListener("ratechange", syncRate);
      video.removeEventListener("loadedmetadata", loaded);
      video.removeEventListener("durationchange", updateReady);
      video.removeEventListener("emptied", handleEmptied);
      video.removeEventListener("error", handleError);
      video.removeEventListener("play", updatePlaying);
      video.removeEventListener("pause", updatePlaying);
      video.removeEventListener("ended", updatePlaying);
    };
  }, [videoRef, mediaSource]);

  useEffect(() => {
    if (validRate(playbackRate)) applyRate(videoRef.current, playbackRate);
  }, [playbackRate, videoRef, mediaSource]);

  function changeRate(nextRate) {
    if (applyRate(videoRef.current, nextRate)) callbacks.current.onPlaybackRateChange?.(nextRate);
    setMenuOpen(false);
    controlsRef.current?.querySelector(".workspace-video-rate-trigger")?.focus();
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    const attemptId = ++playAttemptRef.current;
    if (!video.paused && !video.ended) {
      video.pause();
      setPlaying(false);
      return;
    }
    setError("");
    try {
      const promise = video.play?.();
      if (promise && typeof promise.then === "function") {
        promise.then(
          () => {
            if (playAttemptRef.current !== attemptId || videoRef.current !== video) return;
            setPlaying(!video.paused && !video.ended);
          },
          (failure) => {
            if (playAttemptRef.current !== attemptId || videoRef.current !== video) return;
            if (failure?.name === "AbortError") return;
            setPlaying(false);
            setError(
              failure?.name === "NotAllowedError"
                ? "浏览器拦截了播放，请点击视频画面中的播放按钮。"
                : "当前视频暂时无法起播，请稍候或点击重试加载。",
            );
          },
        );
      } else {
        setPlaying(!video.paused && !video.ended);
      }
    } catch (failure) {
      if (failure?.name !== "AbortError") {
        setPlaying(false);
        setError("当前视频暂时无法起播，请稍候或点击重试加载。");
      }
    }
  }

  function jump(offset) {
    const video = videoRef.current;
    if (!ready || !video || video.readyState < 1 || !Number.isFinite(video.duration) || video.duration <= 0 || video.error) return;
    try {
      const nextTime = Math.min(video.duration, Math.max(0, video.currentTime + offset));
      video.currentTime = nextTime;
      callbacks.current.onSeek?.(nextTime);
      setError("");
    } catch {
      setError("暂时无法跳到这个位置，请等待视频加载后重试。");
    }
  }

  return <div ref={controlsRef} className="workspace-video-controls">
    <div className="workspace-video-controls-row" role="group" aria-label="看课播放控制">
      <div className="workspace-video-step-controls">
        <button
          type="button"
          className="workspace-video-play-toggle"
          onClick={togglePlayback}
          aria-label={playing ? "暂停视频" : "播放视频"}
          aria-pressed={playing}
          title={playing ? "暂停视频" : "播放视频"}
        >
          {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
          <span>{playing ? "暂停" : "播放"}</span>
        </button>
        <button type="button" disabled={!ready} onClick={() => jump(-10)} aria-label="后退 10 秒" title="后退 10 秒，保持当前播放状态"><RotateCcw size={15} aria-hidden="true" /><span>10 秒</span></button>
        <button type="button" disabled={!ready} onClick={() => jump(10)} aria-label="前进 10 秒" title="前进 10 秒，保持当前播放状态"><RotateCw size={15} aria-hidden="true" /><span>10 秒</span></button>
      </div>
      <WorkspaceOverflowMenu open={menuOpen} onOpenChange={setMenuOpen} label={`播放倍速：${formatRate(rate)}`} menuLabel="选择播放倍速"
        triggerClassName="workspace-video-rate-trigger" triggerContent={<><Gauge size={15} aria-hidden="true" /><span>倍速</span><strong>{formatRate(rate)}</strong></>}>
        {RATES.map(option => <button type="button" key={option} role="menuitemradio" aria-checked={rate === option}
          className="workspace-video-rate-option" onClick={() => changeRate(option)}><span>{formatRate(option)}{option === 1 ? " · 正常" : ""}</span>{rate === option ? <Check size={14} aria-hidden="true" /> : null}</button>)}
      </WorkspaceOverflowMenu>
    </div>
    {error ? <p role="alert" className="workspace-video-controls-error">{error}</p> : null}
  </div>;
}
