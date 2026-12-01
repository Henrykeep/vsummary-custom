export function normalizeModelDownloadProgress(progress) {
  return typeof progress === "number" && Number.isFinite(progress)
    ? Math.max(0, Math.min(100, progress))
    : null;
}

export function ModelDownloadState({
  progress,
  downloading = false,
  cancelling = false,
  ready = false,
  failed = false,
  idleText = "尚未下载",
  readyText = "本地文件已校验",
  label = "模型下载进度",
}) {
  const percent = normalizeModelDownloadProgress(progress);
  const statusText = cancelling
    ? "正在取消下载..."
    : downloading
      ? percent == null
        ? "正在处理模型..."
        : percent === 100
          ? "正在完成模型处理... 100%"
          : `正在下载... ${Math.round(percent)}%`
      : ready
        ? readyText
        : failed
          ? "下载失败"
          : idleText;
  return (
    <div className="mt-1">
      <p role="status" aria-atomic="true" className="text-xs leading-relaxed text-subtle">{statusText}</p>
      {downloading || cancelling ? <ModelDownloadProgress progress={percent} cancelling={cancelling} label={label} /> : null}
    </div>
  );
}

export function ModelDownloadProgress({ progress, cancelling = false, label = "模型下载进度" }) {
  const percent = normalizeModelDownloadProgress(progress);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={percent == null ? "正在处理，暂无法估算进度" : `${Math.round(percent)}%`}
      className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-softer/70"
    >
      <div
        className={`h-full ${cancelling ? "bg-warning" : "bg-accent"} ${percent == null ? "w-full animate-pulse motion-reduce:animate-none opacity-40" : "transition-[width] duration-200 ease-out"}`}
        style={percent == null ? undefined : { width: `${percent}%` }}
      />
    </div>
  );
}

export function ModelDownloadLocation({ path }) {
  if (!path) return null;
  return (
    <p className="mt-2 text-[11px] leading-relaxed text-subtle">
      保存位置：<code className="break-all select-text">{path}</code>
    </p>
  );
}
