import {useEffect,useState} from 'react';
export function LocalVersionBadge({api,onOpenUpdate}){const [versionStatus,setVersionStatus]=useState({version:'Source',state:'source'});useEffect(()=>{let live=true;api.loadApplicationUpdateStatus().then(status=>{if(live)setVersionStatus({version:status.installationKind==='source'?'Source':status.currentVersion,state:status.updateAvailable?'available':status.installationKind==='source'?'source':'current'});});return ()=>{live=false};},[api]);return (        <div className="relative mr-1 hidden items-center gap-1 sm:flex">
        {versionStatus.state === "available" ? (
          <button
            type="button"
            onClick={onOpenUpdate}
            title="发现新版本，打开更新页面"
            aria-label={`发现新版本，当前 ${versionStatus.version}，打开更新页面`}
            className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[10.5px] font-medium tracking-[0.04em] text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
            {versionStatus.version}
          </button>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line/75 bg-surface/65 px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-[0.04em] text-faint">
            <span className="h-1.5 w-1.5 rounded-full bg-success/75" aria-hidden="true" />
            {versionStatus.version}
          </span>
        )}
        </div>
);}
