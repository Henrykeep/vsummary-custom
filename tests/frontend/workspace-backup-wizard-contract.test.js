import { describe, expect, it, vi } from "vitest";
import {
  POST_BACKUP_RECORDS_NOTICE,
  buildBackupDirectoryName,
  buildColdBackupCliCommands,
  buildDefaultBackupDestination,
  describeRestoreCoverage,
  formatBackupBytes,
  isWindowsSystemDrivePath,
  normalizeBackupPreflightResponse,
  normalizeRestorePreviewResponse,
} from "../../src/frontend/src/local-features/workspace/model/backupWizardContract";
import { createBackupWizardApi } from "../../src/frontend/src/local-features/workspace/api/backupWizardApi";

function makeValidPreflight(overrides = {}) {
  return {
    format_version: 1,
    state: "ready_for_cold_backup",
    generated_at: "2026-12-02T05:00:00Z",
    executes_backup: false,
    writes_performed: false,
    model_calls: 0,
    source: {
      app_root: "D:\\event\\vsummary",
      data_root: "D:\\event\\vsummary\\.vsummary",
      mysql_home: "D:\\event\\vsummary\\runtime\\mysql",
      blob_root: "D:\\event\\vsummary\\.vsummary\\blobs",
      runtime: "managed_mysql",
      schema_revision: "20261201_001",
    },
    destination: {
      path: "E:\\cookie-backups\\cookie-backup-20261202",
      exists: false,
      parent: "E:\\cookie-backups",
      free_bytes: 80 * 1024 ** 3,
      total_bytes: 500 * 1024 ** 3,
      same_physical_disk: false,
      device: {
        same_physical_disk: false,
        source_disk_known: true,
        destination_disk_known: true,
        reason: "源磁盘 PhysicalDrive1 与目标磁盘 PhysicalDrive2 相互独立。",
      },
    },
    estimate: {
      database_bytes: 512 * 1024 ** 2,
      database_files: 34,
      database_complete: true,
      blob_bytes: 1024 ** 3,
      blob_files: 18,
      blob_complete: true,
      configuration_bytes: 16 * 1024,
      configuration_files: 3,
      configuration_complete: true,
      external_media: {
        known: true,
        present: 2,
        missing: 0,
        too_large: 0,
        bytes: 256 * 1024 ** 2,
        complete: true,
        entries: [],
        note: "",
      },
      payload_bytes: Math.round(1.75 * 1024 ** 3),
      required_bytes: Math.round(2.0 * 1024 ** 3),
      margin_bytes: Math.round(0.25 * 1024 ** 3),
      method: "只读取文件元数据与外部媒体路径，不读取或复制内容，不写盘。",
    },
    versions: {
      app_version: "1.4.2",
      version_source: "pyproject.toml",
      mysql_binary: "D:\\event\\vsummary\\runtime\\mysql\\bin\\mysqld.exe",
      mysql_binary_present: true,
      schema_revision: "20261201_001",
      format_version: 2,
    },
    credentials: {
      present: true,
      scope: "windows_current_user_dpapi",
      cross_machine_supported: false,
      decrypted: false,
      note: "凭据由当前 Windows 用户 DPAPI 加密，换机后不能自动解密。",
    },
    checks: [
      { id: "destination_empty", state: "pass", title: "目标目录状态", detail: "目标目录尚不存在，可作为新的冷备目录。" },
      { id: "capacity", state: "pass", title: "目标容量", detail: "需要约 2.0 GiB，目标可用 80.0 GiB。" },
      { id: "physical_disk", state: "pass", title: "物理磁盘独立性", detail: "源与目标映射到不同物理磁盘。" },
    ],
    blockers: [],
    warnings: [],
    next_steps: [
      "退出应用并确认所有应用进程结束。",
      "保持源 MySQL 运行，先用 CLI 捕获最终 SELECT-only receipt。",
      "按协议干净关闭源 MySQL，并确认 PID 与端口消失。",
      "使用 receipt 执行冷备；本预检不会代替停机或复制。",
    ],
    ...overrides,
  };
}

function makeValidRestorePreview(overrides = {}) {
  return {
    format_version: 1,
    generated_at: "2026-12-02T05:10:00Z",
    mode: "independent_rehearsal_workspace",
    creates_new_workspace: true,
    overwrites_existing: false,
    one_click_overwrite: false,
    requires_empty_destination: true,
    executes_restore: false,
    writes_performed: false,
    model_calls: 0,
    source_modified: false,
    database_started: false,
    credentials_decrypted: false,
    backup: "E:\\cookie-backups\\cookie-backup-20261202",
    destination: "E:\\cookie-backups\\cookie-backup-20261202-rehearsal",
    state: "ready_for_isolated_rehearsal",
    plan_state: "ready_no_execution",
    archive_integrity_verified: true,
    capacity: {
      required_bytes: Math.round(2.0 * 1024 ** 3),
      free_bytes: Math.round(3.0 * 1024 ** 3),
    },
    versions: {
      archived_app_version: "1.4.2",
      provided_app_version: "1.4.2",
      archived_schema: "20261201_001",
      archived_migration_head: "20261201_001",
      candidate_migration_head: "20261201_001",
      source_fingerprints_match: true,
      mysql_binary_matches: true,
      app_version_matches: true,
      isolated_upgrade_required: false,
      manifest_never_rewritten: true,
    },
    credentials: {
      scope: "windows_current_user_dpapi",
      same_windows_user: true,
      decrypted: false,
      cross_user_automatic_restore_supported: false,
      action: "在隔离演练中验证当前用户可解密。",
    },
    coverage: {
      database: "full_physical",
      blobs: "all_files_including_staging",
      original_media: "complete",
      learning_records: "awaiting_isolated_sql_rehearsal",
      configuration: "current_user_dpapi_encrypted",
      browser_drafts: "excluded_browser_local_storage",
      cookies: "excluded_login_rebinding_required",
      models_and_cache: "excluded_rebuildable",
    },
    device_relation: {
      same_physical_disk: false,
      source_disk_known: true,
      destination_disk_known: true,
      reason: "演练目录与当前源数据位于不同物理磁盘。",
    },
    blockers: [],
    warnings: [],
    steps: [
      "校验 manifest.json 与全部文件 SHA-256。",
      "在全新独立目录创建演练工作区，绝不触碰当前工作区。",
      "使用隔离端口启动演练 MySQL 并核对表行数。",
    ],
    not_included: [
      "浏览器登录 Cookie 与 localStorage 草稿；恢复后需要重新登录。",
      "模型、可重建缓存与普通日志。",
      "备份之后新增的课程、笔记、练习、作答与学习进度；它们不会自动回到旧副本。",
    ],
    ...overrides,
  };
}

describe("backupWizardContract", () => {
  it("never auto-selects a drive letter by default, provides a drive-agnostic directory name, and detects C: paths", () => {
    const suggested = buildDefaultBackupDestination();
    expect(suggested).toBe("");
    expect(buildBackupDirectoryName(new Date("2026-12-02T08:00:00Z"))).toBe("cookie-backup-20261202");
    expect(buildColdBackupCliCommands("")).not.toMatch(/\b[EF]:\\/i);
    expect(buildColdBackupCliCommands("")).toContain("<非系统盘>:");
    expect(isWindowsSystemDrivePath(suggested)).toBe(false);
    expect(isWindowsSystemDrivePath("C:\\backups\\test")).toBe(true);
    expect(isWindowsSystemDrivePath("c:/Users/zhish/backup")).toBe(true);
    expect(isWindowsSystemDrivePath("D:\\backups\\test")).toBe(false);
  });

  it("formats byte counts cleanly with honest unknown fallback", () => {
    expect(formatBackupBytes(512)).toBe("512 B");
    expect(formatBackupBytes(1536)).toBe("1.5 KiB");
    expect(formatBackupBytes(2 * 1024 ** 3)).toBe("2.00 GiB");
    expect(formatBackupBytes(null)).toBe("未知");
    expect(formatBackupBytes(Number.NaN)).toBe("未知");
  });

  it("normalizes a valid backup preflight response and computes capacity/disk flags", () => {
    const normalized = normalizeBackupPreflightResponse(makeValidPreflight());
    expect(normalized.isReady).toBe(true);
    expect(normalized.isBlocked).toBe(false);
    expect(normalized.isSeparatePhysicalDisk).toBe(true);
    expect(normalized.isSamePhysicalDisk).toBe(false);
    expect(normalized.hasCapacityBlocker).toBe(false);
    expect(normalized.estimate.shortfallBytes).toBe(0);
    expect(normalized.credentials.scopeLabel).toContain("DPAPI");
  });

  it("rejects backup preflight payloads that violate read-only safety invariants", () => {
    expect(() => normalizeBackupPreflightResponse(makeValidPreflight({ executes_backup: true }))).toThrow(/只读边界/);
    expect(() => normalizeBackupPreflightResponse(makeValidPreflight({ writes_performed: true }))).toThrow(/只读边界/);
    expect(() => normalizeBackupPreflightResponse(makeValidPreflight({ model_calls: 1 }))).toThrow(/只读边界/);
    expect(() => normalizeBackupPreflightResponse(makeValidPreflight({ state: "running" }))).toThrow(/无法识别/);
    expect(() => normalizeBackupPreflightResponse(makeValidPreflight({ checks: [{ id: "bad", state: "weird", title: "x" }] }))).toThrow(/必填字段或状态非法/);
  });

  it("normalizes restore preview response and rejects any overwrite-capable payload", () => {
    const normalized = normalizeRestorePreviewResponse(makeValidRestorePreview());
    expect(normalized.isReady).toBe(true);
    expect(normalized.mode).toBe("independent_rehearsal_workspace");
    expect(normalized.createsNewWorkspace).toBe(true);
    expect(normalized.overwritesExisting).toBe(false);
    expect(normalized.oneClickOverwrite).toBe(false);
    expect(normalized.postBackupRecordsNotice).toBe(POST_BACKUP_RECORDS_NOTICE);
    expect(normalized.capacity).toEqual({
      requiredBytes: Math.round(2.0 * 1024 ** 3),
      freeBytes: Math.round(3.0 * 1024 ** 3),
      shortfallBytes: null,
      isSufficient: true,
    });
    expect(normalized.versions).toMatchObject({
      archivedAppVersion: "1.4.2",
      archivedSchema: "20261201_001",
      sourceFingerprintsMatch: true,
      mysqlBinaryMatches: true,
      appVersionMatches: true,
      isolatedUpgradeRequired: false,
    });
    expect(normalized.credentials).toMatchObject({
      scope: "windows_current_user_dpapi",
      sameWindowsUser: true,
      decrypted: false,
      crossUserAutomaticRestoreSupported: false,
      action: "在隔离演练中验证当前用户可解密。",
    });
    expect(normalized.credentials.scopeLabel).toContain("DPAPI");
    expect(normalized.coverageIncluded.map((item) => item.label)).toContain("物理数据库");
    expect(normalized.coverageExcluded.map((item) => item.label)).toContain("登录会话（Cookie）");

    expect(() => normalizeRestorePreviewResponse(makeValidRestorePreview({ one_click_overwrite: true }))).toThrow(/安全边界/);
    expect(() => normalizeRestorePreviewResponse(makeValidRestorePreview({ overwrites_existing: true }))).toThrow(/安全边界/);
    expect(() => normalizeRestorePreviewResponse(makeValidRestorePreview({ creates_new_workspace: false }))).toThrow(/安全边界/);
    expect(() => normalizeRestorePreviewResponse(makeValidRestorePreview({ mode: "overwrite_active" }))).toThrow(/安全边界/);
  });

  it("keeps restore capacity, version, and credential facts unknown when a blocked preview omits them", () => {
    const normalized = normalizeRestorePreviewResponse(makeValidRestorePreview({
      state: "blocked_no_execution",
      capacity: undefined,
      versions: undefined,
      credentials: undefined,
    }));
    expect(normalized.capacity).toEqual({
      requiredBytes: null,
      freeBytes: null,
      shortfallBytes: null,
      isSufficient: null,
    });
    expect(normalized.versions.sourceFingerprintsMatch).toBeNull();
    expect(normalized.versions.archivedAppVersion).toBeNull();
    expect(normalized.credentials.sameWindowsUser).toBeNull();
    expect(normalized.credentials.scopeLabel).toBeNull();
  });

  it("separates included vs excluded coverage keys accurately", () => {
    const summary = describeRestoreCoverage({
      database: "full_physical",
      original_media: "partial-media",
      cookies: "excluded_login_rebinding_required",
      disk_failure_protection: "not_provided_by_same_disk_copy",
    });
    expect(summary.included.map((item) => item.key)).toEqual(["database", "original_media"]);
    expect(summary.included[1].caution).toBe(true);
    expect(summary.excluded.map((item) => item.key)).toEqual(["cookies", "disk_failure_protection"]);
  });

  it("maps 404/503 responses to backendUnavailable errors without inventing fake routes", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ detail: "Not Found" }),
    });
    const api = createBackupWizardApi(fetchMock);

    await expect(api.fetchPreflight({ destination: "E:\\backups\\b1" })).rejects.toMatchObject({
      code: "backup_api_unavailable",
      backendUnavailable: true,
      status: 404,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/backup/preflight?destination=E%3A%5Cbackups%5Cb1",
      expect.objectContaining({ method: "GET" })
    );

    await expect(api.fetchRestorePreview({ backup: "E:\\backups\\b1", destination: "E:\\backups\\b1-rehearsal" })).rejects.toMatchObject({
      code: "backup_api_unavailable",
      backendUnavailable: true,
    });
  });
});
