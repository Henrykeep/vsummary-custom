import { useEffect, useState } from "react";
import { HardDrive, LoaderCircle, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { WorkspaceDisclosure } from "@alpha03123/vsummary-workspace-ui";

export function formatStorageBytes(value) {
  if (!Number.isFinite(value)) return "未单独统计";
  if (value < 1024) return `${value} B`;
  const exponent = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** exponent).toFixed(1)} ${["B", "KiB", "MiB", "GiB", "TiB"][exponent]}`;
}

async function requestStorage(path, options) {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "存储操作失败");
  return payload;
}

export function WorkspaceStoragePanel({ showHeader = true, onOpenBackupWizard = null }) {
  const [snapshot, setSnapshot] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    requestStorage("/api/storage", { signal: controller.signal })
      .then(setSnapshot)
      .catch((failure) => { if (failure.name !== "AbortError") setError(failure.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  const perform = async (action) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try { await action(); } catch (failure) { setError(failure.message || "存储操作失败"); } finally { setBusy(false); }
  };

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <div className={`flex items-start gap-3 ${showHeader ? "justify-between" : "justify-end"}`}>
        {showHeader ? <div>
          <h3 style={{ fontFamily: "var(--font-editorial)" }} className="flex items-center gap-2 text-[22px] font-semibold tracking-[-0.02em] text-strong"><HardDrive size={18} strokeWidth={1.7} className="text-accent" />存储与缓存</h3>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-subtle">安装目录、模型、课程数据和临时缓存分别核对，避免系统盘悄悄增长。</p>
        </div> : null}
        <button type="button" disabled={busy} onClick={() => perform(async () => setSnapshot(await requestStorage("/api/storage")))} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line/85 bg-surface text-body shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.04)] transition-colors hover:border-line-strong hover:bg-sunken hover:text-strong disabled:opacity-50 dark:shadow-none" aria-label="刷新存储统计">
          {busy ? <LoaderCircle size={15} className="animate-spin" /> : <RefreshCw size={15} />}
        </button>
      </div>
      {error && <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle p-3.5 text-sm text-danger">{error}</p>}
      {message && <p role="status" className="rounded-xl border border-accent/20 bg-accent/5 p-3.5 text-sm text-body">{message}</p>}
      {busy && !snapshot && <p role="status" className="text-sm text-subtle">正在读取目录占用与磁盘余量…</p>}
      {snapshot?.warnings?.map((warning) => <p key={warning} role="alert" className="rounded-xl border border-warning-border/80 bg-warning-subtle/80 px-3.5 py-2.5 text-sm text-warning">{warning}</p>)}
      <div className="grid gap-3.5 @[480px]:grid-cols-2">
        {snapshot?.volumes?.map((volume) => {
          const hasRatio = Number.isFinite(volume.total_bytes) && volume.total_bytes > 0 && Number.isFinite(volume.free_bytes);
          const usedPct = hasRatio ? Math.max(0, Math.min(100, Math.round(((volume.total_bytes - volume.free_bytes) / volume.total_bytes) * 100))) : null;
          return (
            <div key={volume.path} className={`rounded-2xl border p-4 shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.03)] dark:shadow-none ${volume.low_space ? "border-danger-border/85 bg-danger-subtle/40" : "border-line/85 bg-surface"}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono text-sm font-semibold text-strong">{volume.path}</p>
                {usedPct != null ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${volume.low_space ? "bg-danger/[0.12] text-danger" : "bg-sunken text-subtle"}`}>已用 {usedPct}%</span> : null}
              </div>
              <p className="mt-1.5 text-sm tabular-nums text-body">剩余 {formatStorageBytes(volume.free_bytes)} / {formatStorageBytes(volume.total_bytes)}</p>
              {usedPct != null ? (
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-soft" aria-hidden="true">
                  <div className={`h-full rounded-full transition-[width] duration-300 ${volume.low_space ? "bg-danger" : "bg-inverse/75"}`} style={{ width: `${usedPct}%` }} />
                </div>
              ) : null}
              {volume.low_space && <p className="mt-2.5 text-xs font-medium text-danger">空间不足 5 GiB，建议先检查容量再下载。</p>}
            </div>
          );
        })}
      </div>
      <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-2xl border border-line/85 bg-surface shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.03)] dark:shadow-none">
        {snapshot?.locations?.map((location) => (
          <div key={location.id} className="px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <strong className="font-medium text-strong">{location.label}</strong>
              <span className="rounded-md bg-sunken px-2 py-0.5 text-xs font-medium tabular-nums text-subtle">{!location.exists ? "尚未创建" : location.included_in ? "已计入上级目录" : `${location.complete ? "" : "至少 "}${formatStorageBytes(location.bytes)}`}</span>
            </div>
            <code className="mt-1.5 block break-all font-mono text-[11.5px] leading-relaxed text-faint">{location.path}</code>
          </div>
        ))}
      </div>
      {snapshot?.note && <p className="text-xs leading-relaxed text-faint">{snapshot.note}</p>}
      <div className="rounded-2xl border border-line/85 bg-surface p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.03)] dark:shadow-none">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-strong"><ShieldCheck size={16} strokeWidth={1.75} className="text-success" />保守清理</h4>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-subtle">只提供超过 7 天的 AI 成功步骤检查点清理，不动课程、笔记、模型、数据库和可续传下载。不会自动执行删除。</p>
        <button type="button" disabled={busy} onClick={() => perform(async () => { setConfirmed(false); setPreview(await requestStorage("/api/storage/cleanup-preview")); })} className="mt-3.5 rounded-xl border border-line/85 bg-surface px-4 py-2 text-xs font-medium text-body shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.04)] transition-colors hover:border-line-strong hover:bg-sunken hover:text-strong disabled:opacity-50 dark:shadow-none">预览可清理文件</button>
        {preview && (
          <div className="mt-4 space-y-3 rounded-xl border border-line-soft bg-sunken/70 p-4 text-sm text-body">
            <p className="font-medium tabular-nums text-strong">{preview.files.length} 个文件，共 {formatStorageBytes(preview.bytes)}</p>
            {preview.files.length > 0 && <>
              <WorkspaceDisclosure label="查看完整清单"><ul className="space-y-1.5">{preview.files.map((file) => <li key={file.path} className="break-all rounded-lg border border-line-soft bg-surface px-2.5 py-1.5 font-mono text-[11px] text-subtle">{file.path} · {formatStorageBytes(file.bytes)}</li>)}</ul></WorkspaceDisclosure>
              <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-body"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-accent" />我已查看清单，确认删除这些可重建的过期检查点。</label>
              <button type="button" disabled={busy || !confirmed} onClick={() => perform(async () => {
                const result = await requestStorage("/api/storage/cleanup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: preview.token, confirm: true }) });
                setPreview(null);
                setConfirmed(false);
                setMessage(`已清理 ${result.removed_files} 个文件，释放 ${formatStorageBytes(result.freed_bytes)}`);
                setSnapshot(await requestStorage("/api/storage"));
              })} className="inline-flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-4 py-2 text-xs font-medium text-danger transition-colors hover:bg-danger/15 disabled:opacity-40"><Trash2 size={14} />确认清理</button>
            </>}
          </div>
        )}
      </div>
      {onOpenBackupWizard ? (
        <div className="rounded-2xl border border-line/85 bg-surface p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.85),0_1px_2px_rgb(24_23_21/0.03)] dark:shadow-none">
          <h4 className="text-sm font-semibold text-strong">完整备份与恢复演练</h4>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-subtle">在执行冷备前核对目标路径、可用空间、凭据限制与物理磁盘独立性，或预览独立演练恢复方案。</p>
          <button
            type="button"
            onClick={onOpenBackupWizard}
            className="mt-3.5 rounded-xl border border-line-strong bg-surface px-4 py-2 text-xs font-medium text-strong transition-colors hover:bg-sunken"
          >
            打开备份与恢复向导
          </button>
        </div>
      ) : null}
    </div>
  );
}
