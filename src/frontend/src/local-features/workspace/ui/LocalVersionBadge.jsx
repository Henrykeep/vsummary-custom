import { useEffect, useState } from "react";
import "./localVersionBadge.css";

export function LocalVersionBadge({ api, onOpenUpdate }) {
  const [versionStatus, setVersionStatus] = useState({ version: "Source", state: "source" });
  useEffect(() => {
    let live = true;
    api.loadApplicationUpdateStatus().then((status) => {
      if (live) {
        setVersionStatus({
          version: status.installationKind === "source" ? "Source" : status.currentVersion,
          state: status.updateAvailable ? "available" : status.installationKind === "source" ? "source" : "current",
        });
      }
    });
    return () => {
      live = false;
    };
  }, [api]);

  return (
    <div className="relative mr-1 hidden items-center gap-1 sm:flex">
      {versionStatus.state === "available" ? (
        <button
          type="button"
          onClick={onOpenUpdate}
          title="发现新版本，打开更新页面"
          aria-label={`发现新版本，当前 ${versionStatus.version}，打开更新页面`}
          className="local-version-badge inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-transparent px-2 font-mono text-[11px] font-medium tracking-[0.04em] text-subtle transition-colors duration-[120ms] ease-out hover:border-line-strong hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
          {versionStatus.version}
        </button>
      ) : (
        <span className="local-version-badge inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line-soft bg-transparent px-2 font-mono text-[11px] font-medium tracking-[0.04em] text-faint">
          {versionStatus.version}
        </span>
      )}
    </div>
  );
}
