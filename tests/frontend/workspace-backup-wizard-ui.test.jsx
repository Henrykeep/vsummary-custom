import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceBackupWizard } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceBackupWizard";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { defaultLocalUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiSettings";
import {
  normalizeBackupPreflightResponse,
  normalizeRestorePreviewResponse,
} from "../../src/frontend/src/local-features/workspace/model/backupWizardContract";

function makePreflightFixture(overrides = {}) {
  return normalizeBackupPreflightResponse({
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
  });
}

function makeRestorePreviewFixture(overrides = {}) {
  return normalizeRestorePreviewResponse({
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
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkspaceBackupWizard", () => {
  it("completes the 3-step backup flow cleanly on a separate physical disk", async () => {
    const fetchPreflight = vi.fn().mockResolvedValue(makePreflightFixture());
    render(<WorkspaceBackupWizard api={{ fetchPreflight, fetchRestorePreview: vi.fn() }} initialDestination={"E:\\cookie-backups\\cookie-backup-20261202"} />);

    fireEvent.click(screen.getByRole("button", { name: "运行预检（只读）" }));

    await waitFor(() => expect(screen.getByTestId("backup-preflight-verdict")).toHaveTextContent("预检通过：已满足冷备前置条件"));
    expect(fetchPreflight).toHaveBeenCalledWith({ destination: "E:\\cookie-backups\\cookie-backup-20261202" });
    expect(screen.getByTestId("backup-separate-disk-status")).toHaveTextContent("独立物理磁盘已确认");
    expect(screen.getByText(/应用 1\.4\.2/)).toBeVisible();
    expect(screen.getByText(/Windows 当前用户 DPAPI 密文/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /下一步：确认冷备步骤/ }));
    expect(screen.getByRole("heading", { name: "第 3 步：确认并按序执行冷备" })).toBeVisible();
    expect(screen.getByTestId("backup-cli-commands")).toHaveTextContent("tools/workspace_backup.py");
  });

  it("shows a prominent '这不能防坏盘' alert when backup destination shares the same physical disk and gates Step 3 commands", async () => {
    const sameDiskFixture = makePreflightFixture({
      destination: {
        path: "D:\\cookie-backups\\cookie-backup-20261202",
        exists: false,
        parent: "D:\\cookie-backups",
        free_bytes: 60 * 1024 ** 3,
        total_bytes: 500 * 1024 ** 3,
        same_physical_disk: true,
        device: {
          same_physical_disk: true,
          source_disk_known: true,
          destination_disk_known: true,
          reason: "源目录与目标目录均位于 PhysicalDrive1。",
        },
      },
      checks: [
        { id: "capacity", state: "pass", title: "目标容量", detail: "容量充足。" },
        { id: "physical_disk", state: "warn", title: "物理磁盘独立性", detail: "备份目标与原始数据在同一块物理磁盘上，无法防止整块硬盘损坏。" },
      ],
      warnings: ["备份目标与原始数据在同一块物理磁盘上，无法防止整块硬盘损坏。"],
    });
    const fetchPreflight = vi.fn().mockResolvedValue(sameDiskFixture);
    render(<WorkspaceBackupWizard api={{ fetchPreflight, fetchRestorePreview: vi.fn() }} initialDestination={"D:\\cookie-backups\\cookie-backup-20261202"} />);

    fireEvent.click(screen.getByRole("button", { name: "运行预检（只读）" }));

    const alert = await screen.findByTestId("backup-same-disk-alert");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("这不能防坏盘");
    expect(within(alert).getByRole("button", { name: /返回改选独立物理磁盘/ })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /下一步：确认冷备步骤/ }));
    expect(screen.queryByTestId("backup-cli-commands")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByTestId("backup-cli-commands")).toBeVisible();
  });

  it("blocks advancing to Step 3 when target disk capacity is insufficient", async () => {
    const lowSpaceFixture = makePreflightFixture({
      state: "blocked",
      destination: {
        path: "E:\\cookie-backups\\cookie-backup-20261202",
        exists: false,
        parent: "E:\\cookie-backups",
        free_bytes: Math.round(0.5 * 1024 ** 3),
        total_bytes: 16 * 1024 ** 3,
        same_physical_disk: false,
        device: {
          same_physical_disk: false,
          source_disk_known: true,
          destination_disk_known: true,
          reason: "独立物理磁盘。",
        },
      },
      checks: [
        { id: "capacity", state: "fail", title: "目标容量", detail: "目标剩余空间不足，不能完整复制数据库、Blob、配置与外部媒体。" },
        { id: "physical_disk", state: "pass", title: "物理磁盘独立性", detail: "独立物理磁盘。" },
      ],
      blockers: ["目标剩余空间不足，不能完整复制数据库、Blob、配置与外部媒体。"],
    });
    const fetchPreflight = vi.fn().mockResolvedValue(lowSpaceFixture);
    render(<WorkspaceBackupWizard api={{ fetchPreflight, fetchRestorePreview: vi.fn() }} initialDestination={"E:\\cookie-backups\\cookie-backup-20261202"} />);

    fireEvent.click(screen.getByRole("button", { name: "运行预检（只读）" }));

    await waitFor(() => expect(screen.getByTestId("backup-capacity-alert")).toHaveTextContent("目标磁盘剩余空间不足"));
    expect(screen.getByTestId("backup-capacity-alert")).toHaveTextContent("还差约 1.50 GiB");
    expect(screen.getByRole("button", { name: /下一步：确认冷备步骤/ })).toBeDisabled();
  });

  it("shows independent rehearsal workspace restore preview with clear coverage, exclusions, and post-backup records boundary", async () => {
    const fetchRestorePreview = vi.fn().mockResolvedValue(makeRestorePreviewFixture());
    render(
      <WorkspaceBackupWizard
        api={{ fetchPreflight: vi.fn(), fetchRestorePreview }}
        initialMode="restore"
        initialBackupPath={"E:\\cookie-backups\\cookie-backup-20261202"}
      />
    );

    expect(screen.getByTestId("restore-rehearsal-safety-banner")).toHaveTextContent("创建独立演练工作区");
    expect(screen.getByTestId("restore-rehearsal-safety-banner")).toHaveTextContent("绝不一键覆盖现有数据");

    fireEvent.click(screen.getByRole("button", { name: "预览独立演练方案" }));

    await waitFor(() => expect(screen.getByTestId("restore-preview-verdict")).toHaveTextContent("独立演练方案已就绪"));
    expect(screen.getByTestId("restore-post-backup-notice")).toHaveTextContent("备份后新增的记录不会自动回到旧副本");
    expect(screen.getByTestId("restore-capacity-facts")).toHaveTextContent("需要 2.00 GiB，可用 3.00 GiB");
    expect(screen.getByTestId("restore-version-facts")).toHaveTextContent("源码、MySQL 与应用版本已匹配");
    expect(screen.getByTestId("restore-credential-facts")).toHaveTextContent("当前 Windows 用户身份与备份一致");
    expect(screen.getByTestId("restore-credential-facts")).toHaveTextContent("在隔离演练中验证当前用户可解密");
    expect(screen.getByTestId("restore-coverage-included")).toHaveTextContent("物理数据库");
    expect(screen.getByTestId("restore-coverage-included")).toHaveTextContent("受管媒体与附件");
    expect(screen.getByTestId("restore-coverage-excluded")).toHaveTextContent("浏览器登录 Cookie");
    expect(screen.getByTestId("restore-coverage-excluded")).toHaveTextContent("备份之后新增的课程、笔记、练习、作答与学习进度；它们不会自动回到旧副本。");
  });

  it("warns immediately when a C: system drive path is entered and handles unavailable backend gracefully", async () => {
    const unavailableError = Object.assign(new Error("后端预检接口尚未就绪"), { backendUnavailable: true });
    const fetchPreflight = vi.fn().mockRejectedValue(unavailableError);
    render(<WorkspaceBackupWizard api={{ fetchPreflight, fetchRestorePreview: vi.fn() }} />);

    const input = screen.getByRole("textbox", { name: /备份目标目录/ });
    fireEvent.change(input, { target: { value: "C:\\temp\\backup-1" } });
    expect(screen.getByTestId("backup-system-drive-warning")).toHaveTextContent("系统盘（C:）");

    fireEvent.change(input, { target: { value: "E:\\cookie-backups\\b1" } });
    expect(screen.queryByTestId("backup-system-drive-warning")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "运行预检（只读）" }));
    const errorBox = await screen.findByTestId("backup-preflight-error");
    expect(errorBox).toHaveTextContent("后端预检接口尚未就绪");
  });

  it("does not pre-fill or preset E:/F: drives by default and requires an explicit user path in both backup and restore modes", () => {
    render(<WorkspaceBackupWizard api={{ fetchPreflight: vi.fn(), fetchRestorePreview: vi.fn() }} />);

    const destinationInput = screen.getByRole("textbox", { name: /备份目标目录/ });
    expect(destinationInput).toHaveValue("");
    expect(screen.getByRole("button", { name: "运行预检（只读）" })).toBeDisabled();
    expect(screen.getByTestId("backup-explicit-drive-notice")).toHaveTextContent("不会自动选择盘符");
    expect(screen.queryByRole("button", { name: /外接\/独立盘 E:/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /外接\/独立盘 F:/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "恢复演练预览" }));
    const archiveInput = screen.getByRole("textbox", { name: /完整备份归档目录/ });
    expect(archiveInput).toHaveValue("");
    expect(screen.getByRole("button", { name: "预览独立演练方案" })).toBeDisabled();
  });

  it("clears stale restore preview state when a subsequent restore preview request fails", async () => {
    const unavailableError = Object.assign(new Error("后端恢复演练预览接口尚未就绪"), { backendUnavailable: true });
    const fetchRestorePreview = vi
      .fn()
      .mockResolvedValueOnce(makeRestorePreviewFixture())
      .mockRejectedValueOnce(unavailableError);

    render(
      <WorkspaceBackupWizard
        api={{ fetchPreflight: vi.fn(), fetchRestorePreview }}
        initialMode="restore"
        initialBackupPath={"E:\\cookie-backups\\cookie-backup-20261202"}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "预览独立演练方案" }));
    await waitFor(() => expect(screen.getByTestId("restore-preview-verdict")).toHaveTextContent("独立演练方案已就绪"));
    expect(screen.getByTestId("restore-capacity-facts")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "预览独立演练方案" }));
    await waitFor(() => expect(screen.getByTestId("restore-preview-error")).toHaveTextContent("后端恢复演练预览接口尚未就绪"));
    expect(screen.queryByTestId("restore-preview-verdict")).toBeNull();
    expect(screen.queryByTestId("restore-capacity-facts")).toBeNull();
  });

  it("clears stale preflight state and returns to Step 1 when re-running preflight from Step 2 fails", async () => {
    const fetchPreflight = vi
      .fn()
      .mockResolvedValueOnce(makePreflightFixture())
      .mockRejectedValueOnce(new Error("目标磁盘连接已断开"));

    render(
      <WorkspaceBackupWizard
        api={{ fetchPreflight, fetchRestorePreview: vi.fn() }}
        initialDestination={"D:\\cookie-backups\\cookie-backup-20261202"}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "运行预检（只读）" }));
    await waitFor(() => expect(screen.getByTestId("backup-preflight-verdict")).toBeVisible());

    fireEvent.click(screen.getByRole("button", { name: "重新预检" }));
    await waitFor(() => expect(screen.getByTestId("backup-preflight-error")).toHaveTextContent("目标磁盘连接已断开"));
    expect(screen.queryByTestId("backup-preflight-verdict")).toBeNull();
    expect(screen.getByRole("textbox", { name: /备份目标目录/ })).toBeVisible();
  });

  it("wires cleanly into WorkspaceSettingsPanel as the '备份与恢复' tab", async () => {
    render(
      <WorkspaceSettingsPanel
        ui={{ ...defaultLocalUiSettings }}
        initialTab="backup"
        fasterWhisperModels={[]}
        onLoadLatestLegacyMigrationRun={vi.fn().mockResolvedValue(null)}
      />
    );

    await waitFor(() => expect(screen.getByRole("heading", { name: "备份与恢复", exact: true })).toBeVisible());
    await waitFor(() => expect(screen.getByTestId("workspace-backup-wizard")).toBeVisible());
    expect(screen.queryByRole("button", { name: "恢复默认设置", exact: true })).toBeNull();
  });
});
