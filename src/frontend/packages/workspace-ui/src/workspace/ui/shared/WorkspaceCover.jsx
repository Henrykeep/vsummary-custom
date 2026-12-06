import { useState } from "react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";

const PALETTE_COUNT = 6;

function paletteIndexFor(seed) {
  let hash = 0;
  for (const character of String(seed ?? "")) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % PALETTE_COUNT;
}

export function WorkspaceCoverPlaceholder({ seed, iconSize = 20, className = "" }) {
  const palette = paletteIndexFor(seed);
  const variant = palette % 3;
  return (
    <div
      data-cover-palette={palette}
      className={`workspace-cover-art workspace-cover-art--${palette} relative flex h-full w-full items-center justify-center overflow-hidden bg-gradient-to-br ${className}`}
    >
      <svg
        viewBox="0 0 320 180"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        className="workspace-cover-art-motif pointer-events-none absolute inset-0 h-full w-full"
      >
        {variant === 0 ? (
          <>
            <circle cx="258" cy="36" r="88" fill="currentColor" opacity="0.10" />
            <circle cx="258" cy="36" r="54" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M-12 146 Q 96 92 204 134 T 340 112 L 340 196 L -12 196 Z" fill="currentColor" opacity="0.09" />
            <line x1="28" y1="36" x2="112" y2="36" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <line x1="28" y1="48" x2="78" y2="48" stroke="currentColor" strokeWidth="1.2" opacity="0.14" />
          </>
        ) : variant === 1 ? (
          <>
            <rect x="196" y="-14" width="144" height="144" rx="28" transform="rotate(14 268 58)" fill="currentColor" opacity="0.09" />
            <rect x="212" y="10" width="104" height="104" rx="20" transform="rotate(14 264 62)" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.20" />
            <circle cx="48" cy="148" r="64" fill="currentColor" opacity="0.08" />
            <line x1="28" y1="34" x2="96" y2="34" stroke="currentColor" strokeWidth="1.2" opacity="0.20" />
          </>
        ) : (
          <>
            <path d="M-10 158 C 70 116, 130 56, 224 72 C 272 80, 304 42, 336 26" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.22" />
            <path d="M-10 176 C 84 128, 152 84, 242 98 C 282 104, 310 74, 336 62 L 336 196 L -10 196 Z" fill="currentColor" opacity="0.09" />
            <circle cx="72" cy="48" r="42" fill="currentColor" opacity="0.08" />
            <circle cx="72" cy="48" r="22" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
          </>
        )}
      </svg>
      <span className="workspace-cover-art-emblem relative z-[1] flex items-center justify-center rounded-xl" aria-hidden="true">
        <svg
          width={Math.max(16, Math.min(26, iconSize + 2))}
          height={Math.max(16, Math.min(26, iconSize + 2))}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
          <path d="m10 8 4 2.5-4 2.5Z" fill="currentColor" stroke="none" opacity="0.85" />
        </svg>
      </span>
    </div>
  );
}

/** A video cover that falls back to a neutral monochrome placeholder when there is no image or it fails to load. */
export function WorkspaceCover({ url, seed, alt = "", iconSize = 20, className = "", imageClassName = "", fallback = null, loading = "lazy" }) {
  const { api } = useWorkspaceRuntime();
  const [failedUrl, setFailedUrl] = useState(null);
  const [loadedUrl, setLoadedUrl] = useState(null);
  if (!url || failedUrl === url) {
    return fallback ?? <WorkspaceCoverPlaceholder seed={seed} iconSize={iconSize} className={className} />;
  }
  const src = url.startsWith("/api/") && api?.resourceUrl ? api.resourceUrl(url) : url;
  if (fallback !== null) {
    return (
      <div className={`relative h-full w-full ${className}`}>
        {loadedUrl !== url ? fallback : null}
        <img
          src={src}
          alt={alt}
          loading={loading}
          draggable={false}
          onLoad={() => setLoadedUrl(url)}
          onError={() => setFailedUrl(url)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-[160ms] ease-out ${loadedUrl === url ? "opacity-100" : "opacity-0"} ${imageClassName}`}
        />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      draggable={false}
      onError={() => setFailedUrl(url)}
      className={`h-full w-full object-cover ${className} ${imageClassName}`}
    />
  );
}

export function formatDuration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}
