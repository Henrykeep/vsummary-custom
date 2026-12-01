# 应用内完整备份与恢复演练向导（前端实现与验收记录）

日期：2026-12-02  
对应路线图：`docs/cookie-practice-issues-and-roadmap-20261122.md` → **P1：完整备份的应用内向导**  
后端契约参考：`docs/backup-wizard-preflight-20261202.md`（`GET /api/backup/preflight`、`GET /api/backup/restore-preview`）

---

## 1. 实现范围与入口位置

为保持 `@alpha03123/vsummary-workspace-ui` 包边界与首屏包体不受影响（`verify:workspace-ui-boundary` 零违规，主入口 `index-*.js` 保持 `< 500 kB`），本次将完整备份与恢复演练向导作为本地端特性实现于 `src/frontend/src/local-features/workspace/` 下，并在设置面板中按需懒加载：

- **主入口**：设置面板 → **「备份与恢复」**分类标签（位于「存储与缓存」与「应用更新」之间，保留 `End` 键跳转至「应用更新」的既有无障碍顺序；同时隐藏底部「恢复默认设置」按钮，避免与备份操作混淆）。
- **辅助入口**：设置面板 → **「存储与缓存」**底部新增「完整备份与恢复演练」卡片，一键切入「备份与恢复」向导。
- **底层工具复用**：不另造备份格式，不新增后端写入路由，严格对齐现有 `tools/workspace_backup.py`、`tools/workspace_recovery.py` 及只读预检接口。

---

## 2. 核心设计要点

### 2.1 完整备份向导（分步式：选目标目录 → 查看预检结论 → 确认冷备步骤）
1. **第 1 步：选择目标目录**
   - 默认推荐独立非系统盘目录（`E:\cookie-backups\cookie-backup-YYYYMMDD`），并提供 `E:` / `F:` / `D:` 快捷预设，明确标注优先独立物理磁盘/外接硬盘。
   - 若用户输入 `C:` 系统盘路径，立刻展示显眼的危险级提示，阻止默认落盘系统盘。
   - 点击「运行预检（只读）」调用 `GET /api/backup/preflight?destination=...`。
2. **第 2 步：查看预检结论**
   - 顶栏始终显式声明只读边界：**「应用内只读预检 · 不写盘 · 不停库 · 不调模型」**。
   - **同物理盘显式强提醒**：当 `destination.same_physical_disk === true` 时，以高对比度左强调条 `role="alert"` 醒目提示 **「这不能防坏盘：备份目标与原文件位于同一块物理磁盘」**，并在告警块内直接提供 **「返回改选独立物理磁盘」** 操作按钮；当 `same_physical_disk === null` 时明确提示「不能把不同盘符当成独立硬盘」。
   - **容量与体积核对**：以等宽数字（`tabular-nums`）展示目标可用空间、预估所需空间（数据 + 安全余量）、物理数据库 + Blob、配置与外部媒体。容量不足时标红展示具体差额（`还差约 X GiB`）并禁用「下一步：确认冷备步骤」。
   - **路径、版本与凭据限制**：完整呈现目标目录状态、源数据目录、`app_version`、`schema_revision`、`format_version`、`mysql_binary_present`、凭据范围（`Windows 当前用户 DPAPI 密文，不支持直接换机自动恢复，预检不解密`）以及可展开的完整预检检查项列表。
3. **第 3 步：确认冷备步骤**
   - 若目标与原文件位于同物理盘或物理盘独立性未知，必须手动勾选风险知晓确认框后，才展开并允许复制 CLI 冷备命令。
   - 按序呈现后端返回的 `next_steps`（退出应用 → 捕获只读 receipt → 干净关闭 MySQL → 执行冷备），并附可复制的 `tools/workspace_backup.py` 命令及「备份后新增的记录不会自动回到旧副本」提醒。

### 2.2 恢复演练预览（默认创建独立演练工作区，严禁一键覆盖）
- 顶部常驻不可关闭的安全基线提示：**「默认恢复方案：创建独立演练工作区（绝不一键覆盖现有数据）」**，并显式列出 `creates_new_workspace: true`、`overwrites_existing: false`、`one_click_overwrite: false`、`executes_restore: false`。
- 调用 `GET /api/backup/restore-preview?backup=...&destination=...` 后，清楚并列展示：
  - **备份实际覆盖了什么**（物理数据库、受管 Blob 媒体、外部原始媒体完整度、学习记录核对状态、加密配置与凭据密文）。
  - **备份没覆盖什么**（浏览器登录 Cookie、localStorage 未保存草稿、AI 模型与可重建缓存、未纳入外部媒体）。
  - 独立显眼的告警块明确声明：**「重要边界：备份后新增的记录不会自动回到旧副本（包括备份之后新增的课程、笔记、练习、作答与学习进度）。」**

### 2.3 契约校验与接口降级边界
- `backupWizardContract.js` 严格校验两类响应的安全不变量：
  - 备份预检必须满足 `executes_backup === false`、`writes_performed === false`、`model_calls === 0`，否则拒绝渲染。
  - 恢复预览必须满足 `mode === "independent_rehearsal_workspace"`、`creates_new_workspace === true`、`overwrites_existing === false`、`one_click_overwrite === false`、`executes_restore === false`、`writes_performed === false`，否则拒绝渲染。
- `backupWizardApi.js` 对 `404` / `501` / `503` 及网络异常返回友好的 `backendUnavailable` 降级提示，并引导继续使用现有命令行工具 `tools/workspace_backup.py` 与 `tools/workspace_recovery.py`。
- **线上实测接口状态（`http://127.0.0.1:4173`）**：
  - `GET /api/backup/preflight?destination=D:\cookie-backups\live-probe-20261202` 已返回 `200`，并一次性通过 `normalizeBackupPreflightResponse` 校验（实测返回 `state: "ready_for_cold_backup"`, `same_physical_disk: true`, `checks: 12`, `required_bytes: 2337370673`, `app_version: "v0.6.0"`, `schema_revision: "0031_ai_summary_structured_content"`, `credential_scope: "windows_current_user_dpapi"`）。

---

## 3. 改动文件清单

- 新增：`src/frontend/src/local-features/workspace/model/backupWizardContract.js`
- 新增：`src/frontend/src/local-features/workspace/api/backupWizardApi.js`
- 新增：`src/frontend/src/local-features/workspace/ui/WorkspaceBackupWizard.jsx`
- 新增：`src/frontend/src/local-features/workspace/ui/workspaceBackupWizard.css`
- 修改：`src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel.jsx`
- 修改：`src/frontend/src/local-features/workspace/ui/WorkspaceStoragePanel.jsx`
- 新增测试：`tests/frontend/workspace-backup-wizard-contract.test.js`
- 新增测试：`tests/frontend/workspace-backup-wizard-ui.test.jsx`
- 新增文档：`docs/backup-wizard-ui-20261202.md`

---

## 4. 验证记录

1. **边界校验**：`npm run verify:workspace-ui-boundary` 通过（0 违规）。
2. **全量前端 Vitest**：`npx vitest run --maxWorkers=4` → **151 / 151 文件通过，2,777 / 2,777 用例通过，0 失败**（含新增 13 条备份向导契约与 UI 测试）。
3. **生产构建与包体**：
   - `WorkspaceBackupWizard` 独立懒加载分块：`43.99 kB`（gzip `11.90 kB`）。
   - 主入口 `index-DnLVHQmB.js`：`488.17 kB`（gzip `140.28 kB`），零 `>500 kB` chunk 告警。
4. **线上发布与 4 状态视觉核验（`http://127.0.0.1:4173/`，0 console error / 0 page error）**：
   - 正常路径（独立物理磁盘预检通过）：`.cache/mobbin-learning-view-explore/live-4173-backup-ready.png`
   - 同物理盘告警（「这不能防坏盘」+ 返回改选按钮）：`.cache/mobbin-learning-view-explore/live-4173-backup-same-disk.png`
   - 容量不足阻塞（空间差额高亮 + 下一步禁用）：`.cache/mobbin-learning-view-explore/live-4173-backup-low-space.png`
   - 恢复演练预览（独立演练工作区 + 覆盖/未覆盖边界 + 备份后新增记录提示）：`.cache/mobbin-learning-view-explore/live-4173-backup-restore-preview.png`
