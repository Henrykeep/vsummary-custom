const BACKUP_PREFLIGHT_STATES = new Set(["ready_for_cold_backup", "blocked"]);
const RESTORE_PREVIEW_STATES = new Set(["ready_for_isolated_rehearsal", "blocked_no_execution"]);
const CHECK_STATES = new Set(["pass", "warn", "fail"]);

export const POST_BACKUP_RECORDS_NOTICE = "备份后新增的记录不会自动回到旧副本（包括备份之后新增的课程、笔记、练习、作答与学习进度）。";

const COVERAGE_META = {
  database: {
    label: "物理数据库",
    values: {
      full_physical: { text: "完整包含（冷备物理数据目录）", included: true },
    },
  },
  blobs: {
    label: "受管媒体与附件（Blobs）",
    values: {
      all_files_including_staging: { text: "完整包含（含暂存区文件）", included: true },
    },
  },
  original_media: {
    label: "外部原始媒体",
    values: {
      complete: { text: "完整包含（全部外部媒体已校验纳入）", included: true },
      "partial-media": { text: "仅部分包含（partial-media，部分外部媒体缺失或超限）", included: true, caution: true },
    },
  },
  learning_records: {
    label: "学习记录与核对数据",
    values: {
      awaiting_isolated_sql_rehearsal: { text: "已随数据库打包（需在独立演练中做 SQL 核对确认）", included: true },
      verified_against_final_sql_receipt: { text: "已与最终 SQL receipt 核对一致", included: true },
    },
  },
  configuration: {
    label: "配置文件与加密凭据",
    values: {
      current_user_dpapi_encrypted: { text: "包含密文（Windows 当前用户 DPAPI 保护，不支持换机自动解密）", included: true, caution: true },
    },
  },
  browser_drafts: {
    label: "浏览器未保存草稿（localStorage）",
    values: {
      excluded_browser_local_storage: { text: "不包含（保存在浏览器本地存储中）", included: false },
    },
  },
  cookies: {
    label: "登录会话（Cookie）",
    values: {
      excluded_login_rebinding_required: { text: "不包含（恢复后需要重新登录）", included: false },
    },
  },
  models_and_cache: {
    label: "AI 模型权重与可重建缓存",
    values: {
      excluded_rebuildable: { text: "不包含（可重新下载或自动重建）", included: false },
    },
  },
  disk_failure_protection: {
    label: "防单块硬盘损坏能力",
    values: {
      not_provided_by_same_disk_copy: { text: "同物理盘副本不提供防坏盘保护，需存放在独立物理磁盘", included: false, caution: true },
    },
  },
};

const CREDENTIAL_SCOPE_LABELS = {
  windows_current_user_dpapi: "Windows 当前用户 DPAPI 密文（不支持直接换机自动恢复）",
  none: "当前目录未发现独立凭据文件",
};

function createContractError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asOptionalString(value) {
  return typeof value === "string" ? value : null;
}

function asOptionalFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asOptionalBoolean(value) {
  return value === true ? true : value === false ? false : null;
}

function asStringArray(value, fallback = []) {
  if (!Array.isArray(value)) return fallback;
  return value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

export function formatBackupDateStamp(now = new Date()) {
  const date = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

export function buildDefaultBackupDestination(now = new Date()) {
  return `E:\\cookie-backups\\cookie-backup-${formatBackupDateStamp(now)}`;
}

export function buildBackupDestinationPresets(now = new Date()) {
  const stamp = formatBackupDateStamp(now);
  return [
    {
      id: "drive-e",
      label: "外接/独立盘 E:",
      path: `E:\\cookie-backups\\cookie-backup-${stamp}`,
      hint: "推荐：独立物理磁盘或移动硬盘",
    },
    {
      id: "drive-f",
      label: "外接/独立盘 F:",
      path: `F:\\cookie-backups\\cookie-backup-${stamp}`,
      hint: "推荐：另一块独立物理磁盘",
    },
    {
      id: "drive-d",
      label: "非系统盘 D:",
      path: `D:\\cookie-backups\\cookie-backup-${stamp}`,
      hint: "若与源数据同盘，预检会明确提醒不能防坏盘",
    },
  ];
}

export function isWindowsSystemDrivePath(rawPath) {
  if (typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  return /^c:(?:[\\/]|$)/i.test(trimmed);
}

export function formatBackupBytes(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "未知";
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** exponent).toFixed(exponent === 1 ? 1 : 2)} ${units[exponent]}`;
}

export function formatCredentialScope(scope) {
  if (!scope) return "未声明凭据范围";
  return CREDENTIAL_SCOPE_LABELS[scope] ?? scope;
}

function normalizeCheck(item, index) {
  if (!isPlainObject(item)) {
    throw createContractError("backup_preflight_invalid_check", `预检返回的第 ${index + 1} 项检查格式不完整。`);
  }
  const id = asNonEmptyString(item.id);
  const state = asNonEmptyString(item.state);
  const title = asNonEmptyString(item.title);
  const detail = asOptionalString(item.detail) ?? "";
  if (!id || !state || !CHECK_STATES.has(state) || !title) {
    throw createContractError("backup_preflight_invalid_check", `预检返回的第 ${index + 1} 项检查缺少必填字段或状态非法。`);
  }
  return { id, state, title, detail };
}

function normalizeDeviceRelation(raw) {
  if (raw == null) return null;
  if (!isPlainObject(raw)) {
    throw createContractError("backup_contract_invalid_device", "物理磁盘关系字段格式不完整。");
  }
  const same = raw.same_physical_disk === true ? true : raw.same_physical_disk === false ? false : null;
  return {
    samePhysicalDisk: same,
    sourceDiskKnown: raw.source_disk_known === true,
    destinationDiskKnown: raw.destination_disk_known === true,
    reason: asOptionalString(raw.reason) ?? "",
    relations: isPlainObject(raw.relations) ? raw.relations : null,
  };
}

export function normalizeBackupPreflightResponse(raw) {
  if (!isPlainObject(raw)) {
    throw createContractError("backup_preflight_invalid_payload", "备份预检响应格式不完整，请重新检查。");
  }
  const state = asNonEmptyString(raw.state);
  if (!state || !BACKUP_PREFLIGHT_STATES.has(state)) {
    throw createContractError("backup_preflight_invalid_state", "备份预检状态无法识别，已拒绝展示。");
  }
  if (raw.executes_backup !== false || raw.writes_performed !== false || raw.model_calls !== 0) {
    throw createContractError("backup_preflight_safety_violation", "预检接口未声明只读边界（必须满足不执行备份、不写盘、不调用模型）。");
  }
  if (!isPlainObject(raw.destination) || !isPlainObject(raw.estimate) || !isPlainObject(raw.versions) || !isPlainObject(raw.credentials)) {
    throw createContractError("backup_preflight_missing_sections", "备份预检响应缺少路径、容量、版本或凭据结论。");
  }
  if (!Array.isArray(raw.checks)) {
    throw createContractError("backup_preflight_missing_checks", "备份预检响应缺少检查项清单。");
  }

  const checks = raw.checks.map(normalizeCheck);
  const device = normalizeDeviceRelation(raw.destination.device) ?? {
    samePhysicalDisk: raw.destination.same_physical_disk === true ? true : raw.destination.same_physical_disk === false ? false : null,
    sourceDiskKnown: false,
    destinationDiskKnown: false,
    reason: "",
    relations: null,
  };
  const samePhysicalDisk = raw.destination.same_physical_disk === true
    ? true
    : raw.destination.same_physical_disk === false
      ? false
      : device.samePhysicalDisk;

  const freeBytes = asOptionalFiniteNumber(raw.destination.free_bytes);
  const totalBytes = asOptionalFiniteNumber(raw.destination.total_bytes);
  const payloadBytes = asOptionalFiniteNumber(raw.estimate.payload_bytes);
  const requiredBytes = asOptionalFiniteNumber(raw.estimate.required_bytes);
  const marginBytes = asOptionalFiniteNumber(raw.estimate.margin_bytes);
  const shortfallBytes = freeBytes != null && requiredBytes != null && freeBytes < requiredBytes
    ? requiredBytes - freeBytes
    : 0;

  const rawExternal = isPlainObject(raw.estimate.external_media) ? raw.estimate.external_media : {};
  const externalMedia = {
    known: rawExternal.known === true,
    present: asOptionalFiniteNumber(rawExternal.present) ?? 0,
    missing: asOptionalFiniteNumber(rawExternal.missing) ?? 0,
    tooLarge: asOptionalFiniteNumber(rawExternal.too_large) ?? 0,
    bytes: asOptionalFiniteNumber(rawExternal.bytes) ?? 0,
    complete: rawExternal.complete === true,
    note: asOptionalString(rawExternal.note) ?? "",
  };

  const capacityCheck = checks.find((check) => check.id === "capacity") ?? null;
  const physicalDiskCheck = checks.find((check) => check.id === "physical_disk") ?? null;
  const blockers = asStringArray(raw.blockers);
  const warnings = asStringArray(raw.warnings);
  const nextSteps = asStringArray(raw.next_steps);

  return {
    formatVersion: asOptionalFiniteNumber(raw.format_version) ?? 1,
    state,
    isReady: state === "ready_for_cold_backup",
    isBlocked: state === "blocked",
    generatedAt: asOptionalString(raw.generated_at),
    executesBackup: false,
    writesPerformed: false,
    modelCalls: 0,
    source: isPlainObject(raw.source) ? {
      appRoot: asOptionalString(raw.source.app_root),
      dataRoot: asOptionalString(raw.source.data_root),
      mysqlHome: asOptionalString(raw.source.mysql_home),
      blobRoot: asOptionalString(raw.source.blob_root),
      runtime: asOptionalString(raw.source.runtime),
      schemaRevision: asOptionalString(raw.source.schema_revision),
    } : {
      appRoot: null,
      dataRoot: null,
      mysqlHome: null,
      blobRoot: null,
      runtime: null,
      schemaRevision: null,
    },
    destination: {
      path: asOptionalString(raw.destination.path),
      exists: raw.destination.exists === true,
      parent: asOptionalString(raw.destination.parent),
      freeBytes,
      totalBytes,
      samePhysicalDisk,
      device,
    },
    estimate: {
      databaseBytes: asOptionalFiniteNumber(raw.estimate.database_bytes) ?? 0,
      databaseFiles: asOptionalFiniteNumber(raw.estimate.database_files) ?? 0,
      databaseComplete: raw.estimate.database_complete !== false,
      blobBytes: asOptionalFiniteNumber(raw.estimate.blob_bytes) ?? 0,
      blobFiles: asOptionalFiniteNumber(raw.estimate.blob_files) ?? 0,
      blobComplete: raw.estimate.blob_complete !== false,
      configurationBytes: asOptionalFiniteNumber(raw.estimate.configuration_bytes) ?? 0,
      configurationFiles: asOptionalFiniteNumber(raw.estimate.configuration_files) ?? 0,
      configurationComplete: raw.estimate.configuration_complete !== false,
      externalMedia,
      payloadBytes,
      requiredBytes,
      marginBytes,
      shortfallBytes,
      method: asOptionalString(raw.estimate.method) ?? "只读取文件元数据，不复制内容、不写盘。",
    },
    versions: {
      appVersion: asOptionalString(raw.versions.app_version),
      versionSource: asOptionalString(raw.versions.version_source),
      mysqlBinary: asOptionalString(raw.versions.mysql_binary),
      mysqlBinaryPresent: raw.versions.mysql_binary_present === true,
      schemaRevision: asOptionalString(raw.versions.schema_revision),
      formatVersion: asOptionalFiniteNumber(raw.versions.format_version),
    },
    credentials: {
      present: raw.credentials.present === true,
      scope: asOptionalString(raw.credentials.scope),
      scopeLabel: formatCredentialScope(asOptionalString(raw.credentials.scope)),
      crossMachineSupported: raw.credentials.cross_machine_supported === true,
      decrypted: raw.credentials.decrypted === true,
      note: asOptionalString(raw.credentials.note) ?? "",
    },
    checks,
    blockers,
    warnings,
    nextSteps,
    isSamePhysicalDisk: samePhysicalDisk === true,
    isPhysicalDiskUnknown: samePhysicalDisk === null,
    isSeparatePhysicalDisk: samePhysicalDisk === false,
    hasCapacityBlocker: capacityCheck?.state === "fail" || shortfallBytes > 0,
    capacityCheck,
    physicalDiskCheck,
  };
}

export function describeRestoreCoverage(coverage) {
  if (!isPlainObject(coverage)) {
    return { included: [], excluded: [] };
  }
  const included = [];
  const excluded = [];
  for (const [key, rawValue] of Object.entries(coverage)) {
    const valueText = typeof rawValue === "string" ? rawValue : String(rawValue ?? "");
    const meta = COVERAGE_META[key];
    if (meta) {
      const matched = meta.values[valueText];
      const item = {
        key,
        label: meta.label,
        rawValue: valueText,
        detail: matched ? matched.text : valueText,
        caution: Boolean(matched?.caution),
      };
      if (matched && matched.included === false) {
        excluded.push(item);
      } else {
        included.push(item);
      }
    } else {
      const lower = valueText.toLowerCase();
      const item = {
        key,
        label: key,
        rawValue: valueText,
        detail: valueText,
        caution: lower.includes("partial") || lower.includes("not_provided"),
      };
      if (lower.startsWith("excluded") || lower.includes("not_provided")) {
        excluded.push(item);
      } else {
        included.push(item);
      }
    }
  }
  return { included, excluded };
}

export function normalizeRestorePreviewResponse(raw) {
  if (!isPlainObject(raw)) {
    throw createContractError("restore_preview_invalid_payload", "恢复演练预览响应格式不完整，请重新读取。");
  }
  const state = asNonEmptyString(raw.state);
  if (!state || !RESTORE_PREVIEW_STATES.has(state)) {
    throw createContractError("restore_preview_invalid_state", "恢复演练预览状态无法识别，已拒绝展示。");
  }
  if (
    raw.mode !== "independent_rehearsal_workspace" ||
    raw.creates_new_workspace !== true ||
    raw.overwrites_existing !== false ||
    raw.one_click_overwrite !== false ||
    raw.executes_restore !== false ||
    raw.writes_performed !== false
  ) {
    throw createContractError(
      "restore_preview_safety_violation",
      "恢复预览未满足安全边界（必须默认创建独立演练工作区，禁止一键覆盖现有工作区，且预览不写盘）。"
    );
  }

  const backup = asOptionalString(raw.backup);
  const destination = asOptionalString(raw.destination);
  if (!backup || !destination) {
    throw createContractError("restore_preview_missing_paths", "恢复演练预览缺少备份目录或演练目标目录。");
  }

  const coverage = isPlainObject(raw.coverage) ? raw.coverage : {};
  const coverageSummary = describeRestoreCoverage(coverage);
  const notIncluded = asStringArray(raw.not_included);
  const deviceRelation = normalizeDeviceRelation(raw.device_relation);
  const rawCapacity = isPlainObject(raw.capacity) ? raw.capacity : {};
  const requiredBytes = asOptionalFiniteNumber(rawCapacity.required_bytes);
  const freeBytes = asOptionalFiniteNumber(rawCapacity.free_bytes);
  const shortfallBytes = requiredBytes != null && freeBytes != null && freeBytes < requiredBytes
    ? requiredBytes - freeBytes
    : null;
  const rawVersions = isPlainObject(raw.versions) ? raw.versions : {};
  const rawCredentials = isPlainObject(raw.credentials) ? raw.credentials : {};
  const credentialScope = asOptionalString(rawCredentials.scope);

  return {
    formatVersion: asOptionalFiniteNumber(raw.format_version) ?? 1,
    generatedAt: asOptionalString(raw.generated_at),
    mode: "independent_rehearsal_workspace",
    createsNewWorkspace: true,
    overwritesExisting: false,
    oneClickOverwrite: false,
    requiresEmptyDestination: raw.requires_empty_destination !== false,
    executesRestore: false,
    writesPerformed: false,
    modelCalls: asOptionalFiniteNumber(raw.model_calls) ?? 0,
    sourceModified: raw.source_modified === true,
    databaseStarted: raw.database_started === true,
    credentialsDecrypted: raw.credentials_decrypted === true,
    backup,
    destination,
    state,
    isReady: state === "ready_for_isolated_rehearsal",
    isBlocked: state === "blocked_no_execution",
    planState: asOptionalString(raw.plan_state),
    archiveIntegrityVerified: raw.archive_integrity_verified === false ? false : state === "ready_for_isolated_rehearsal",
    coverage,
    coverageIncluded: coverageSummary.included,
    coverageExcluded: coverageSummary.excluded,
    capacity: {
      requiredBytes,
      freeBytes,
      shortfallBytes,
      isSufficient: requiredBytes != null && freeBytes != null ? freeBytes >= requiredBytes : null,
    },
    versions: {
      archivedAppVersion: asOptionalString(rawVersions.archived_app_version),
      providedAppVersion: asOptionalString(rawVersions.provided_app_version),
      archivedSchema: asOptionalString(rawVersions.archived_schema),
      archivedMigrationHead: asOptionalString(rawVersions.archived_migration_head),
      candidateMigrationHead: asOptionalString(rawVersions.candidate_migration_head),
      sourceFingerprintsMatch: asOptionalBoolean(rawVersions.source_fingerprints_match),
      mysqlBinaryMatches: asOptionalBoolean(rawVersions.mysql_binary_matches),
      appVersionMatches: asOptionalBoolean(rawVersions.app_version_matches),
      isolatedUpgradeRequired: asOptionalBoolean(rawVersions.isolated_upgrade_required),
      manifestNeverRewritten: asOptionalBoolean(rawVersions.manifest_never_rewritten),
    },
    credentials: {
      scope: credentialScope,
      scopeLabel: credentialScope ? formatCredentialScope(credentialScope) : null,
      sameWindowsUser: asOptionalBoolean(rawCredentials.same_windows_user),
      decrypted: rawCredentials.decrypted === true,
      crossUserAutomaticRestoreSupported: rawCredentials.cross_user_automatic_restore_supported === true,
      action: asOptionalString(rawCredentials.action) ?? "",
    },
    deviceRelation,
    isSamePhysicalDisk: deviceRelation?.samePhysicalDisk === true,
    isPhysicalDiskUnknown: deviceRelation != null && deviceRelation.samePhysicalDisk === null,
    blockers: asStringArray(raw.blockers),
    warnings: asStringArray(raw.warnings),
    steps: asStringArray(raw.steps),
    notIncluded,
    postBackupRecordsNotice: POST_BACKUP_RECORDS_NOTICE,
  };
}

function quoteCliArg(value) {
  const safe = String(value ?? "").replace(/"/g, '\\"');
  return `"${safe}"`;
}

export function buildColdBackupCliCommands(destination) {
  const target = (destination || "").trim() || buildDefaultBackupDestination();
  const receiptPath = `${target}.receipt.json`;
  return [
    `# 1. 保持源 MySQL 运行，在关闭应用后捕获最终只读 receipt：`,
    `python tools/workspace_backup.py receipt --output ${quoteCliArg(receiptPath)}`,
    `# 2. 按协议干净关闭源 MySQL 后，执行完整冷备（不修改源目录）：`,
    `python tools/workspace_backup.py backup --receipt ${quoteCliArg(receiptPath)} --destination ${quoteCliArg(target)}`,
  ].join("\n");
}

export function buildRestoreRehearsalCliCommand(backup, destination) {
  const archive = (backup || "").trim();
  const target = (destination || "").trim();
  const destinationFlag = target ? ` --destination ${quoteCliArg(target)}` : "";
  return `python tools/workspace_backup.py rehearse --backup ${quoteCliArg(archive)}${destinationFlag}`;
}
