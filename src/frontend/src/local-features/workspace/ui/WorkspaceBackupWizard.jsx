import { useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  HardDrive,
  Info,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { WorkspaceDisclosure } from "@alpha03123/vsummary-workspace-ui";
import { defaultBackupWizardApi } from "../api/backupWizardApi";
import {
  POST_BACKUP_RECORDS_NOTICE,
  buildBackupDirectoryName,
  buildColdBackupCliCommands,
  buildDefaultBackupDestination,
  buildRestoreRehearsalCliCommand,
  formatBackupBytes,
  isWindowsSystemDrivePath,
} from "../model/backupWizardContract";
import "./workspaceBackupWizard.css";

const BACKUP_STEPS = [
  { id: "select", number: 1, label: "选择目标目录" },
  { id: "review", number: 2, label: "查看预检结论" },
  { id: "confirm", number: 3, label: "确认冷备步骤" },
];

const CHECK_BADGE_LABELS = {
  pass: "通过",
  warn: "提醒",
  fail: "阻塞",
};

function CopyCommandButton({ text, label = "复制命令" }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      setCopied(false);
    }
  };

  return (
    <button type="button" onClick={() => void handleCopy()} className="workspace-backup-btn">
      <Copy size={14} aria-hidden="true" />
      {copied ? "已复制" : label}
    </button>
  );
}

function PhysicalDiskAlert({ samePhysicalDisk, reason, onChangeDestination, context = "backup" }) {
  if (samePhysicalDisk === true) {
    return (
      <div role="alert" data-testid="backup-same-disk-alert" className="workspace-backup-alert workspace-backup-alert-warning">
        <div className="workspace-backup-alert-head">
          <AlertTriangle size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <h4 className="workspace-backup-alert-title">
              {context === "restore"
                ? "这不能防坏盘：演练目录与当前原始数据位于同一块物理磁盘"
                : "这不能防坏盘：备份目标与原文件位于同一块物理磁盘"}
            </h4>
            <p className="workspace-backup-alert-body mt-1">
              {context === "restore"
                ? "演练本身仍可在独立目录中进行，不会覆盖正在使用的数据；但同物理盘副本无法防止整块硬盘损坏，切勿把它当作异盘备份。"
                : "如果这块物理硬盘损坏，原始课程数据与本次备份会同时丢失。即使盘符不同，同一块硬盘上的分区也不能防坏盘，请改选另一块独立硬盘或外接存储设备。"}
            </p>
            {reason ? <p className="mt-1.5 text-xs text-subtle">{reason}</p> : null}
          </div>
        </div>
        {onChangeDestination ? (
          <div>
            <button type="button" onClick={onChangeDestination} className="workspace-backup-btn workspace-backup-btn-warning">
              <ArrowLeft size={14} aria-hidden="true" />
              返回改选独立物理磁盘
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  if (samePhysicalDisk === null) {
    return (
      <div role="alert" data-testid="backup-unknown-disk-alert" className="workspace-backup-alert workspace-backup-alert-warning">
        <div className="workspace-backup-alert-head">
          <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <h4 className="workspace-backup-alert-title">无法确认物理磁盘独立性：不能把“不同盘符”当成独立硬盘</h4>
            <p className="workspace-backup-alert-body mt-1">
              当前环境未能只读核验源目录与目标目录是否属于不同物理磁盘。请在执行冷备前自行确认目标目录位于另一块物理硬盘上。
            </p>
            {reason ? <p className="mt-1.5 text-xs text-subtle">{reason}</p> : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="status" data-testid="backup-separate-disk-status" className="workspace-backup-alert workspace-backup-alert-success">
      <div className="workspace-backup-alert-head">
        <ShieldCheck size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <h4 className="workspace-backup-alert-title">独立物理磁盘已确认</h4>
          <p className="workspace-backup-alert-body mt-0.5">
            {reason || "源数据与备份目标在当前主机上映射到不同物理磁盘，可降低单块硬盘故障风险。"}
          </p>
        </div>
      </div>
    </div>
  );
}

export function WorkspaceBackupWizard({
  api = defaultBackupWizardApi,
  initialMode = "backup",
  initialDestination = "",
  initialBackupPath = "",
}) {
  const suggestedDirName = useMemo(() => buildBackupDirectoryName(), []);
  const [mode, setMode] = useState(initialMode === "restore" ? "restore" : "backup");

  // Backup wizard state
  const [step, setStep] = useState("select");
  const [destination, setDestination] = useState(() => initialDestination || buildDefaultBackupDestination());
  const [preflight, setPreflight] = useState(null);
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [preflightError, setPreflightError] = useState(null);
  const [sameDiskAcknowledged, setSameDiskAcknowledged] = useState(false);

  // Restore preview state
  const [backupArchivePath, setBackupArchivePath] = useState(() => initialBackupPath || "");
  const [rehearsalDestination, setRehearsalDestination] = useState("");
  const [restorePreview, setRestorePreview] = useState(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState(null);

  const destinationInputRef = useRef(null);
  const destinationInputId = useId();
  const backupArchiveInputId = useId();
  const rehearsalDestInputId = useId();

  const isSystemDrive = isWindowsSystemDrivePath(destination);

  const runPreflight = async (targetPath = destination) => {
    const trimmed = targetPath.trim();
    setPreflightBusy(true);
    setPreflightError(null);
    setSameDiskAcknowledged(false);
    try {
      const result = await api.fetchPreflight({ destination: trimmed });
      setPreflight(result);
      setStep("review");
    } catch (error) {
      setPreflight(null);
      setStep("select");
      setPreflightError({
        message: error?.message || "读取备份预检失败。",
        backendUnavailable: Boolean(error?.backendUnavailable),
      });
    } finally {
      setPreflightBusy(false);
    }
  };

  const runRestorePreview = async () => {
    setRestoreBusy(true);
    setRestoreError(null);
    setRestorePreview(null);
    try {
      const result = await api.fetchRestorePreview({
        backup: backupArchivePath.trim(),
        destination: rehearsalDestination.trim(),
      });
      setRestorePreview(result);
    } catch (error) {
      setRestorePreview(null);
      setRestoreError({
        message: error?.message || "读取恢复演练预览失败。",
        backendUnavailable: Boolean(error?.backendUnavailable),
      });
    } finally {
      setRestoreBusy(false);
    }
  };

  const handleReturnToSelect = () => {
    setStep("select");
    window.requestAnimationFrame(() => destinationInputRef.current?.focus());
  };

  const stepIndex = BACKUP_STEPS.findIndex((item) => item.id === step);
  const requiresDiskAck = Boolean(preflight && (preflight.isSamePhysicalDisk || preflight.isPhysicalDiskUnknown));
  const coldBackupCli = buildColdBackupCliCommands(preflight?.destination?.path || destination);
  const restoreRehearsalCli = buildRestoreRehearsalCliCommand(
    restorePreview?.backup || backupArchivePath,
    restorePreview?.destination || rehearsalDestination
  );

  return (
    <div className="workspace-backup-wizard" data-testid="workspace-backup-wizard">
      <div className="workspace-backup-mode-bar">
        <div className="workspace-backup-mode-switch" role="group" aria-label="备份与恢复模式">
          <button
            type="button"
            aria-pressed={mode === "backup"}
            onClick={() => setMode("backup")}
            className="workspace-backup-mode-tab"
          >
            <Archive size={14} aria-hidden="true" />
            完整备份向导
          </button>
          <button
            type="button"
            aria-pressed={mode === "restore"}
            onClick={() => setMode("restore")}
            className="workspace-backup-mode-tab"
          >
            <RotateCcw size={14} aria-hidden="true" />
            恢复演练预览
          </button>
        </div>

        <span className="workspace-backup-readonly-pill">
          <ShieldCheck size={13} aria-hidden="true" />
          应用内只读预检 · 不写盘 · 不停库 · 不调模型
        </span>
      </div>

      {mode === "backup" ? (
        <>
          <nav aria-label="完整备份步骤" className="workspace-backup-steps">
            {BACKUP_STEPS.map((item, idx) => {
              const status = idx === stepIndex ? "active" : idx < stepIndex ? "done" : "upcoming";
              const canJump = item.id === "select"
                || (item.id === "review" && preflight != null)
                || (item.id === "confirm" && preflight?.isReady);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!canJump}
                  aria-current={status === "active" ? "step" : undefined}
                  data-status={status}
                  onClick={() => setStep(item.id)}
                  className="workspace-backup-step"
                >
                  <span className="workspace-backup-step-num">{item.number}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {preflightError ? (
            <div
              role="alert"
              data-testid="backup-preflight-error"
              className={`workspace-backup-alert ${preflightError.backendUnavailable ? "workspace-backup-alert-warning" : "workspace-backup-alert-danger"}`}
            >
              <div className="workspace-backup-alert-head">
                {preflightError.backendUnavailable ? <Info size={18} aria-hidden="true" className="mt-0.5 shrink-0" /> : <XCircle size={18} aria-hidden="true" className="mt-0.5 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <h4 className="workspace-backup-alert-title">
                    {preflightError.backendUnavailable ? "后端预检接口尚未就绪" : "备份预检未能完成"}
                  </h4>
                  <p className="workspace-backup-alert-body mt-1">{preflightError.message}</p>
                </div>
              </div>
            </div>
          ) : null}

          {step === "select" ? (
            <section className="workspace-backup-card" aria-label="选择完整备份目标目录">
              <div className="workspace-backup-card-header">
                <div>
                  <h4 className="workspace-backup-card-title">第 1 步：选择备份目标目录</h4>
                  <p className="workspace-backup-card-desc">
                    请手动输入本机已连接的非系统盘绝对路径（优先另一块物理硬盘或外接硬盘）。向导不会自动替你选择 E:/F: 等盘符，本步骤只做只读检查，不会创建目录或复制数据。
                  </p>
                </div>
              </div>

              <div className="workspace-backup-field">
                <label htmlFor={destinationInputId} className="workspace-backup-label">
                  备份目标目录（必须为绝对路径，且不能指向正在使用的数据目录或已有非空目录）
                </label>
                <input
                  ref={destinationInputRef}
                  id={destinationInputId}
                  type="text"
                  value={destination}
                  onChange={(event) => {
                    setDestination(event.target.value);
                    if (preflightError) setPreflightError(null);
                  }}
                  placeholder={`请输入已连接的非系统盘绝对路径，例如 <独立盘符>:\\cookie-backups\\${suggestedDirName}`}
                  className="workspace-backup-input"
                />
              </div>

              {isSystemDrive ? (
                <div role="alert" data-testid="backup-system-drive-warning" className="workspace-backup-alert workspace-backup-alert-danger">
                  <div className="workspace-backup-alert-head">
                    <ShieldAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <h4 className="workspace-backup-alert-title">不建议将完整备份放入系统盘（C:）</h4>
                      <p className="workspace-backup-alert-body mt-1">
                        系统盘空间通常紧张，且重装系统时容易误清；请改选非系统盘的独立物理硬盘或外接存储目录。
                      </p>
                    </div>
                  </div>
                </div>
              ) : null}

              <div role="note" data-testid="backup-explicit-drive-notice" className="workspace-backup-alert">
                <div className="workspace-backup-alert-head">
                  <Info size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-subtle" />
                  <div className="min-w-0 flex-1">
                    <h4 className="workspace-backup-alert-title text-strong">不会自动选择盘符（需由你明确指定）</h4>
                    <p className="workspace-backup-alert-body mt-1">
                      工具不预设或自动选择 E:/F: 等盘符，也不会自动挂载磁盘或创建目录。请确认目标盘已连接并输入完整绝对路径（建议目录名{" "}
                      <code className="font-mono text-strong">{suggestedDirName}</code>
                      ）；如需先只读核对本机盘符与物理磁盘映射，可在终端运行{" "}
                      <code className="font-mono text-strong">python tools/workspace_recovery.py inventory</code>。
                    </p>
                  </div>
                </div>
              </div>

              <div className="workspace-backup-actions">
                <span className="text-xs text-faint">
                  底层沿用现有 <code className="font-mono text-subtle">tools/workspace_backup.py</code> 协议，不另造新备份格式。
                </span>
                <button
                  type="button"
                  disabled={preflightBusy || !destination.trim()}
                  onClick={() => void runPreflight(destination)}
                  className="workspace-backup-btn workspace-backup-btn-primary"
                >
                  {preflightBusy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <HardDrive size={15} aria-hidden="true" />}
                  {preflightBusy ? "正在执行只读预检…" : "运行预检（只读）"}
                </button>
              </div>
            </section>
          ) : null}

          {step === "review" && preflight ? (
            <>
              <div
                role={preflight.isBlocked ? "alert" : "status"}
                data-testid="backup-preflight-verdict"
                className={`workspace-backup-alert ${preflight.isBlocked ? "workspace-backup-alert-danger" : "workspace-backup-alert-success"}`}
              >
                <div className="workspace-backup-alert-head">
                  {preflight.isBlocked ? <XCircle size={20} aria-hidden="true" className="mt-0.5 shrink-0" /> : <CheckCircle2 size={20} aria-hidden="true" className="mt-0.5 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <h4 className="workspace-backup-alert-title">
                      {preflight.isBlocked ? "存在阻塞项，当前不能继续执行冷备" : "预检通过：已满足冷备前置条件"}
                    </h4>
                    <p className="workspace-backup-alert-body mt-1">
                      {preflight.isBlocked
                        ? "请先解决下方阻塞项（例如目标磁盘容量不足、目录已存在或数据库路径异常），再重新运行预检。"
                        : "可以进入第 3 步核对停机与 CLI 冷备清单。本预检未复制任何数据，也没有停止数据库。"}
                    </p>
                  </div>
                </div>
                {preflight.blockers.length > 0 ? (
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] font-medium text-strong">
                    {preflight.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                  </ul>
                ) : null}
              </div>

              <PhysicalDiskAlert
                samePhysicalDisk={preflight.destination.samePhysicalDisk}
                reason={preflight.destination.device?.reason}
                onChangeDestination={handleReturnToSelect}
                context="backup"
              />

              <section className="workspace-backup-card" aria-label="容量与预估体积">
                <div className="workspace-backup-card-header">
                  <div>
                    <h4 className="workspace-backup-card-title">可用容量与预估占用</h4>
                    <p className="workspace-backup-card-desc">{preflight.estimate.method}</p>
                  </div>
                  {preflight.hasCapacityBlocker ? (
                    <span className="workspace-backup-badge workspace-backup-badge-fail" data-testid="backup-capacity-blocker-badge">
                      容量不足
                    </span>
                  ) : (
                    <span className="workspace-backup-badge workspace-backup-badge-pass">容量充足</span>
                  )}
                </div>

                {preflight.hasCapacityBlocker ? (
                  <div role="alert" data-testid="backup-capacity-alert" className="workspace-backup-alert workspace-backup-alert-danger">
                    <div className="workspace-backup-alert-head">
                      <ShieldAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <h4 className="workspace-backup-alert-title">
                          目标磁盘剩余空间不足
                          {preflight.estimate.shortfallBytes > 0 ? `（还差约 ${formatBackupBytes(preflight.estimate.shortfallBytes)}）` : ""}
                        </h4>
                        <p className="workspace-backup-alert-body mt-1">
                          {preflight.capacityCheck?.detail || "目标剩余空间不足以容纳完整数据库、Blob 媒体、配置文件及安全余量。请清理目标盘空间或改选更大容量的独立磁盘。"}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="workspace-backup-metric-grid">
                  <div className={`workspace-backup-metric ${preflight.hasCapacityBlocker ? "workspace-backup-metric-danger" : ""}`}>
                    <span className="workspace-backup-metric-label">目标可用空间</span>
                    <span className="workspace-backup-metric-value">{formatBackupBytes(preflight.destination.freeBytes)}</span>
                    <span className="workspace-backup-metric-sub">总容量 {formatBackupBytes(preflight.destination.totalBytes)}</span>
                  </div>
                  <div className="workspace-backup-metric">
                    <span className="workspace-backup-metric-label">预估所需空间（含安全余量）</span>
                    <span className="workspace-backup-metric-value">{formatBackupBytes(preflight.estimate.requiredBytes)}</span>
                    <span className="workspace-backup-metric-sub">
                      数据 {formatBackupBytes(preflight.estimate.payloadBytes)} + 余量 {formatBackupBytes(preflight.estimate.marginBytes)}
                    </span>
                  </div>
                  <div className="workspace-backup-metric">
                    <span className="workspace-backup-metric-label">物理数据库 + Blob</span>
                    <span className="workspace-backup-metric-value">
                      {formatBackupBytes(preflight.estimate.databaseBytes + preflight.estimate.blobBytes)}
                    </span>
                    <span className="workspace-backup-metric-sub">
                      数据库 {formatBackupBytes(preflight.estimate.databaseBytes)} · Blob {formatBackupBytes(preflight.estimate.blobBytes)}
                    </span>
                  </div>
                  <div className="workspace-backup-metric">
                    <span className="workspace-backup-metric-label">配置与外部媒体</span>
                    <span className="workspace-backup-metric-value">
                      {formatBackupBytes(preflight.estimate.configurationBytes + preflight.estimate.externalMedia.bytes)}
                    </span>
                    <span className="workspace-backup-metric-sub">
                      {preflight.estimate.externalMedia.known
                        ? `外部媒体 ${preflight.estimate.externalMedia.present} 个可纳入${preflight.estimate.externalMedia.missing ? ` · ${preflight.estimate.externalMedia.missing} 个缺失` : ""}`
                        : "外部媒体清单待核对"}
                    </span>
                  </div>
                </div>
              </section>

              <section className="workspace-backup-card" aria-label="路径、版本与凭据限制">
                <h4 className="workspace-backup-card-title">路径、版本与凭据限制</h4>
                <div className="workspace-backup-facts">
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">备份目标路径</span>
                    <span className="workspace-backup-fact-value workspace-backup-fact-mono">{preflight.destination.path || "未提供"}</span>
                    <span className="text-[11.5px] text-subtle">
                      {preflight.destination.exists ? "目标目录已存在（完整备份要求不存在的新目录）" : "目标目录尚未创建（符合冷备要求）"}
                    </span>
                  </div>
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">源数据目录</span>
                    <span className="workspace-backup-fact-value workspace-backup-fact-mono">{preflight.source.dataRoot || "未检测到"}</span>
                    <span className="text-[11.5px] text-subtle">
                      运行时：{preflight.source.runtime || "本地受管 MySQL"}
                    </span>
                  </div>
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">应用与数据库版本基线</span>
                    <span className="workspace-backup-fact-value tabular-nums">
                      应用 {preflight.versions.appVersion || "未解析"} · Schema {preflight.versions.schemaRevision || "未知"} · 格式 v{preflight.versions.formatVersion ?? preflight.formatVersion}
                    </span>
                    <span className="text-[11.5px] text-subtle">
                      MySQL 二进制：{preflight.versions.mysqlBinaryPresent ? "已就绪" : "缺失"}
                    </span>
                  </div>
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">凭据与跨机限制</span>
                    <span className="workspace-backup-fact-value">{preflight.credentials.scopeLabel}</span>
                    <span className="text-[11.5px] text-subtle">
                      {preflight.credentials.note || (preflight.credentials.crossMachineSupported ? "支持跨机恢复" : "仅限当前 Windows 用户原机解密；换机后需重新填写 API Key。预检阶段不会解密凭据。")}
                    </span>
                  </div>
                </div>

                {preflight.warnings.length > 0 ? (
                  <div className="workspace-backup-field">
                    <span className="workspace-backup-label">注意事项（{preflight.warnings.length} 条）</span>
                    <ul className="workspace-backup-list">
                      {preflight.warnings.map((warning) => (
                        <li key={warning} className="workspace-backup-list-item">{warning}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <WorkspaceDisclosure label={`查看全部预检检查项（${preflight.checks.length} 项）`}>
                  <div className="workspace-backup-check-list">
                    {preflight.checks.map((check) => (
                      <div key={`${check.id}-${check.title}`} className="workspace-backup-check-row">
                        <div className="workspace-backup-check-main">
                          <div className="workspace-backup-check-title">{check.title}</div>
                          {check.detail ? <div className="workspace-backup-check-detail">{check.detail}</div> : null}
                        </div>
                        <span className={`workspace-backup-badge workspace-backup-badge-${check.state}`}>
                          {CHECK_BADGE_LABELS[check.state]}
                        </span>
                      </div>
                    ))}
                  </div>
                </WorkspaceDisclosure>
              </section>

              <div className="workspace-backup-actions">
                <div className="workspace-backup-actions-group">
                  <button type="button" onClick={handleReturnToSelect} className="workspace-backup-btn">
                    <ArrowLeft size={14} aria-hidden="true" />
                    上一步：修改目标目录
                  </button>
                  <button
                    type="button"
                    disabled={preflightBusy}
                    onClick={() => void runPreflight(destination)}
                    className="workspace-backup-btn"
                  >
                    {preflightBusy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                    重新预检
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!preflight.isReady}
                  onClick={() => setStep("confirm")}
                  className="workspace-backup-btn workspace-backup-btn-primary"
                >
                  下一步：确认冷备步骤
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          ) : null}

          {step === "confirm" && preflight ? (
            <section className="workspace-backup-card" aria-label="确认完整冷备步骤">
              <div className="workspace-backup-card-header">
                <div>
                  <h4 className="workspace-backup-card-title">第 3 步：确认并按序执行冷备</h4>
                  <p className="workspace-backup-card-desc">
                    本向导不会在应用运行中强行停库或复制数据库文件。请按以下经过校验的顺序执行冷备，避免产生半截副本。
                  </p>
                </div>
              </div>

              <div className="workspace-backup-facts">
                <div className="workspace-backup-fact">
                  <span className="workspace-backup-fact-label">已核对的目标目录</span>
                  <span className="workspace-backup-fact-value workspace-backup-fact-mono">{preflight.destination.path}</span>
                </div>
                <div className="workspace-backup-fact">
                  <span className="workspace-backup-fact-label">预估体积 / 可用空间</span>
                  <span className="workspace-backup-fact-value tabular-nums">
                    需约 {formatBackupBytes(preflight.estimate.requiredBytes)} / 可用 {formatBackupBytes(preflight.destination.freeBytes)}
                  </span>
                </div>
                <div className="workspace-backup-fact">
                  <span className="workspace-backup-fact-label">物理磁盘状态</span>
                  <span className="workspace-backup-fact-value">
                    {preflight.isSamePhysicalDisk
                      ? "同物理磁盘（不能防坏盘）"
                      : preflight.isPhysicalDiskUnknown
                        ? "未确认独立物理磁盘"
                        : "独立物理磁盘"}
                  </span>
                </div>
              </div>

              {requiresDiskAck ? (
                <label className="workspace-backup-confirm-box">
                  <input
                    type="checkbox"
                    checked={sameDiskAcknowledged}
                    onChange={(event) => setSameDiskAcknowledged(event.target.checked)}
                  />
                  <span>
                    {preflight.isSamePhysicalDisk
                      ? "我已知晓：当前备份目标与原文件位于同一块物理磁盘，这不能防坏盘；我只将其作为临时副本并会尽快转存到独立磁盘。"
                      : "我已知晓：当前无法只读确认物理磁盘独立性，执行冷备前我会自行确认目标位于独立物理硬盘。"}
                  </span>
                </label>
              ) : null}

              <div className="workspace-backup-field">
                <span className="workspace-backup-label">停机与冷备执行顺序</span>
                <ol className="workspace-backup-steps-ol">
                  {(preflight.nextSteps.length > 0 ? preflight.nextSteps : [
                    "退出应用并确认所有应用进程结束。",
                    "保持源 MySQL 运行，先使用 CLI 捕获最终只读 receipt。",
                    "按协议干净关闭源 MySQL，并确认 PID 与端口消失。",
                    "使用 receipt 执行完整冷备；本预检不会代替停机或复制。",
                  ]).map((line) => <li key={line}>{line}</li>)}
                </ol>
              </div>

              {!requiresDiskAck || sameDiskAcknowledged ? (
                <div className="workspace-backup-field" data-testid="backup-cli-commands">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="workspace-backup-label">CLI 冷备参考命令（复用 tools/workspace_backup.py）</span>
                    <CopyCommandButton text={coldBackupCli} label="复制冷备命令" />
                  </div>
                  <pre className="workspace-backup-code">{coldBackupCli}</pre>
                </div>
              ) : (
                <p role="status" className="text-xs text-subtle">
                  请先勾选上方的物理磁盘风险知晓确认，再展开并复制冷备命令。
                </p>
              )}

              <div className="workspace-backup-alert">
                <p className="workspace-backup-alert-body">
                  <strong>重要提醒：</strong>{POST_BACKUP_RECORDS_NOTICE}
                </p>
              </div>

              <div className="workspace-backup-actions">
                <button type="button" onClick={() => setStep("review")} className="workspace-backup-btn">
                  <ArrowLeft size={14} aria-hidden="true" />
                  返回预检结论
                </button>
                <button type="button" onClick={handleReturnToSelect} className="workspace-backup-btn">
                  更换目标目录
                </button>
              </div>
            </section>
          ) : null}
        </>
      ) : (
        <>
          <div role="status" data-testid="restore-rehearsal-safety-banner" className="workspace-backup-alert workspace-backup-alert-success">
            <div className="workspace-backup-alert-head">
              <ShieldCheck size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <h4 className="workspace-backup-alert-title">默认恢复方案：创建独立演练工作区（绝不一键覆盖现有数据）</h4>
                <p className="workspace-backup-alert-body mt-1">
                  恢复向导始终把备份解压并校验到全新的独立目录中演练，不会覆盖你当前正在使用的课程、模型、笔记或数据库。
                </p>
              </div>
            </div>
            <div className="workspace-backup-guarantee-strip">
              <span className="workspace-backup-guarantee-tag">默认模式：创建独立演练工作区</span>
              <span className="workspace-backup-guarantee-tag">覆盖现有工作区：禁止</span>
              <span className="workspace-backup-guarantee-tag">一键覆盖：禁止</span>
              <span className="workspace-backup-guarantee-tag">预览阶段：只读、不启动数据库</span>
            </div>
          </div>

          <section className="workspace-backup-card" aria-label="输入需要演练的备份目录">
            <div className="workspace-backup-card-header">
              <div>
                <h4 className="workspace-backup-card-title">选择要检查的完整备份归档</h4>
                <p className="workspace-backup-card-desc">
                  预览会校验归档清单并列出备份实际覆盖与未覆盖的范围，不会写入目标目录、不会解密凭据。
                </p>
              </div>
            </div>

            <div className="workspace-backup-field">
              <label htmlFor={backupArchiveInputId} className="workspace-backup-label">
                完整备份归档目录（必填）
              </label>
              <input
                id={backupArchiveInputId}
                type="text"
                value={backupArchivePath}
                onChange={(event) => {
                  setBackupArchivePath(event.target.value);
                  if (restoreError) setRestoreError(null);
                }}
                placeholder="请输入已核验的完整备份归档目录绝对路径"
                className="workspace-backup-input"
              />
            </div>

            <div className="workspace-backup-field">
              <label htmlFor={rehearsalDestInputId} className="workspace-backup-label">
                独立演练工作区目录（可选，留空默认在备份同级生成 &lt;归档名&gt;-rehearsal）
              </label>
              <input
                id={rehearsalDestInputId}
                type="text"
                value={rehearsalDestination}
                onChange={(event) => setRehearsalDestination(event.target.value)}
                placeholder="留空即自动使用全新的独立演练目录"
                className="workspace-backup-input"
              />
            </div>

            <div className="workspace-backup-actions">
              <span className="text-xs text-faint">
                底层沿用 <code className="font-mono text-subtle">tools/workspace_recovery.py</code> 与 <code className="font-mono text-subtle">tools/workspace_backup.py</code>。
              </span>
              <button
                type="button"
                disabled={restoreBusy || !backupArchivePath.trim()}
                onClick={() => void runRestorePreview()}
                className="workspace-backup-btn workspace-backup-btn-primary"
              >
                {restoreBusy ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}
                {restoreBusy ? "正在生成演练预览…" : "预览独立演练方案"}
              </button>
            </div>
          </section>

          {restoreError ? (
            <div
              role="alert"
              data-testid="restore-preview-error"
              className={`workspace-backup-alert ${restoreError.backendUnavailable ? "workspace-backup-alert-warning" : "workspace-backup-alert-danger"}`}
            >
              <div className="workspace-backup-alert-head">
                {restoreError.backendUnavailable ? <Info size={18} aria-hidden="true" className="mt-0.5 shrink-0" /> : <XCircle size={18} aria-hidden="true" className="mt-0.5 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <h4 className="workspace-backup-alert-title">
                    {restoreError.backendUnavailable ? "后端恢复演练预览接口尚未就绪" : "无法生成恢复演练预览"}
                  </h4>
                  <p className="workspace-backup-alert-body mt-1">{restoreError.message}</p>
                </div>
              </div>
            </div>
          ) : null}

          {restorePreview ? (
            <>
              <div
                role={restorePreview.isBlocked ? "alert" : "status"}
                data-testid="restore-preview-verdict"
                className={`workspace-backup-alert ${restorePreview.isBlocked ? "workspace-backup-alert-danger" : "workspace-backup-alert-success"}`}
              >
                <div className="workspace-backup-alert-head">
                  {restorePreview.isBlocked ? <XCircle size={20} aria-hidden="true" className="mt-0.5 shrink-0" /> : <CheckCircle2 size={20} aria-hidden="true" className="mt-0.5 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <h4 className="workspace-backup-alert-title">
                      {restorePreview.isBlocked
                        ? "归档或演练目标存在阻塞项（未执行任何写入）"
                        : "独立演练方案已就绪（只读预览，未改动当前工作区）"}
                    </h4>
                    <p className="workspace-backup-alert-body mt-1">
                      {restorePreview.isBlocked
                        ? "请核对归档完整性或更换为空的独立演练目标目录。"
                        : "该方案会创建全新的独立演练工作区进行校验，绝不会覆盖你现有的课程、模型或数据库。"}
                    </p>
                  </div>
                </div>
                {restorePreview.blockers.length > 0 ? (
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-[13px] font-medium text-strong">
                    {restorePreview.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}
                  </ul>
                ) : null}
              </div>

              {restorePreview.deviceRelation ? (
                <PhysicalDiskAlert
                  samePhysicalDisk={restorePreview.deviceRelation.samePhysicalDisk}
                  reason={restorePreview.deviceRelation.reason}
                  context="restore"
                />
              ) : null}

              <div role="note" data-testid="restore-post-backup-notice" className="workspace-backup-alert workspace-backup-alert-warning">
                <div className="workspace-backup-alert-head">
                  <AlertTriangle size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <h4 className="workspace-backup-alert-title">重要边界：备份后新增的记录不会自动回到旧副本</h4>
                    <p className="workspace-backup-alert-body mt-1">
                      {restorePreview.postBackupRecordsNotice}
                    </p>
                  </div>
                </div>
              </div>

              <section className="workspace-backup-card" aria-label="演练路径与范围核对">
                <h4 className="workspace-backup-card-title">演练目录与备份覆盖边界</h4>
                <div className="workspace-backup-facts">
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">读取的备份归档</span>
                    <span className="workspace-backup-fact-value workspace-backup-fact-mono">{restorePreview.backup}</span>
                  </div>
                  <div className="workspace-backup-fact">
                    <span className="workspace-backup-fact-label">新建的独立演练工作区</span>
                    <span className="workspace-backup-fact-value workspace-backup-fact-mono">{restorePreview.destination}</span>
                    <span className="text-[11.5px] text-subtle">要求为空目录 · 不触碰现役工作区</span>
                  </div>
                  <div className="workspace-backup-fact" data-testid="restore-capacity-facts">
                    <span className="workspace-backup-fact-label">演练容量核对</span>
                    <span className="workspace-backup-fact-value tabular-nums">
                      {restorePreview.capacity.requiredBytes == null || restorePreview.capacity.freeBytes == null
                        ? "未取得容量核对结果"
                        : restorePreview.capacity.isSufficient
                          ? `需要 ${formatBackupBytes(restorePreview.capacity.requiredBytes)}，可用 ${formatBackupBytes(restorePreview.capacity.freeBytes)}`
                          : `空间不足：需要 ${formatBackupBytes(restorePreview.capacity.requiredBytes)}，可用 ${formatBackupBytes(restorePreview.capacity.freeBytes)}，还差 ${formatBackupBytes(restorePreview.capacity.shortfallBytes)}`}
                    </span>
                    <span className="text-[11.5px] text-subtle">只读预估 · 不会创建或写入演练目录</span>
                  </div>
                  <div className="workspace-backup-fact" data-testid="restore-version-facts">
                    <span className="workspace-backup-fact-label">版本与源码基线</span>
                    <span className="workspace-backup-fact-value">
                      {restorePreview.versions.archivedAppVersion || "未取得归档应用版本"}
                      {" · Schema "}
                      {restorePreview.versions.archivedSchema || "未知"}
                    </span>
                    <span className="text-[11.5px] text-subtle">
                      {restorePreview.versions.sourceFingerprintsMatch === true &&
                       restorePreview.versions.mysqlBinaryMatches === true &&
                       restorePreview.versions.appVersionMatches === true
                        ? "源码、MySQL 与应用版本已匹配"
                        : restorePreview.versions.sourceFingerprintsMatch === false ||
                          restorePreview.versions.mysqlBinaryMatches === false ||
                          restorePreview.versions.appVersionMatches === false
                          ? "版本基线不匹配，必须先选择与归档对应的源码与运行时"
                          : "未取得完整的版本匹配结果"}
                      {restorePreview.versions.isolatedUpgradeRequired === true
                        ? "；归档 schema 落后于对应源码，演练中需先隔离迁移"
                        : ""}
                    </span>
                  </div>
                  <div className="workspace-backup-fact workspace-backup-fact-wide" data-testid="restore-credential-facts">
                    <span className="workspace-backup-fact-label">凭据作用域与恢复边界</span>
                    <span className="workspace-backup-fact-value">
                      {restorePreview.credentials.scopeLabel || "未取得凭据作用域"}
                    </span>
                    <span className="text-[11.5px] text-subtle">
                      {restorePreview.credentials.sameWindowsUser === true
                        ? "当前 Windows 用户身份与备份一致；仍需在隔离演练中验证实际解密。"
                        : restorePreview.credentials.sameWindowsUser === false
                          ? "备份属于其他 Windows 用户：不能直接恢复启动，必须重新绑定凭据。"
                          : "未取得 Windows 用户身份比较结果。"}
                      {restorePreview.credentials.action ? ` ${restorePreview.credentials.action}` : ""}
                    </span>
                  </div>
                </div>

                <div className="workspace-backup-split">
                  <div className="workspace-backup-field" data-testid="restore-coverage-included">
                    <span className="workspace-backup-label">备份实际覆盖了什么</span>
                    {restorePreview.coverageIncluded.length > 0 ? (
                      <ul className="workspace-backup-list">
                        {restorePreview.coverageIncluded.map((item) => (
                          <li key={item.key} className="workspace-backup-list-item">
                            <strong>{item.label}</strong>
                            <span>{item.detail}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="workspace-backup-list-item">当前未能读取到归档覆盖清单。</p>
                    )}
                  </div>

                  <div className="workspace-backup-field" data-testid="restore-coverage-excluded">
                    <span className="workspace-backup-label">备份没覆盖什么</span>
                    <ul className="workspace-backup-list">
                      {restorePreview.notIncluded.map((item) => (
                        <li key={item} className="workspace-backup-list-item">{item}</li>
                      ))}
                      {restorePreview.coverageExcluded.map((item) => (
                        <li key={item.key} className="workspace-backup-list-item">
                          <strong>{item.label}</strong>
                          <span>{item.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {restorePreview.warnings.length > 0 ? (
                  <div className="workspace-backup-field">
                    <span className="workspace-backup-label">演练注意事项</span>
                    <ul className="workspace-backup-list">
                      {restorePreview.warnings.map((warning) => (
                        <li key={warning} className="workspace-backup-list-item">{warning}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {restorePreview.steps.length > 0 ? (
                  <div className="workspace-backup-field">
                    <span className="workspace-backup-label">独立演练执行步骤</span>
                    <ol className="workspace-backup-steps-ol">
                      {restorePreview.steps.map((line) => <li key={line}>{line}</li>)}
                    </ol>
                  </div>
                ) : null}

                {restorePreview.isReady ? (
                  <div className="workspace-backup-field">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="workspace-backup-label">CLI 独立演练参考命令</span>
                      <CopyCommandButton text={restoreRehearsalCli} label="复制演练命令" />
                    </div>
                    <pre className="workspace-backup-code">{restoreRehearsalCli}</pre>
                  </div>
                ) : null}
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
