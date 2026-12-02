# 恢复演练预览：容量、版本与凭据事实展示（2026-12-02）

## 问题

`GET /api/backup/restore-preview` 复用 `workspace_recovery.plan_recovery(..., purpose="rehearse")`，响应已包含 `capacity`、`versions`、`credentials`。但前端 normalizer 只保留 coverage、device relation、blockers、warnings、steps，用户看不到：

- 演练所需空间与目标可用空间，以及是否不足；
- 归档应用版本、schema、源码指纹、MySQL 与当前运行时是否匹配；
- DPAPI 凭据作用域、是否属于同一 Windows 用户，以及换用户时必须重新绑定的动作。

## 本次改动

- `backupWizardContract.js` 的 `normalizeRestorePreviewResponse` 保留三类结构：
  - `capacity`：`requiredBytes`、`freeBytes`、`shortfallBytes`、`isSufficient`；
  - `versions`：归档/候选版本、迁移 head、源码/MySQL/应用版本匹配、隔离升级要求；
  - `credentials`：作用域、同用户判断、是否解密、跨用户自动恢复支持与人工动作。
- 对阻塞或旧版响应缺失这些字段时返回 `null`/未知，不把缺失当成通过。
- `WorkspaceBackupWizard.jsx` 在恢复预览中显示容量、版本基线与凭据边界。
- 后端接口测试补断言，确认恢复计划确实返回 `capacity`、`versions`、`credentials`，避免前端只对 mock 生效。

## 验证

- 前端定向：`workspace-backup-wizard-contract.test.js`、`workspace-backup-wizard-ui.test.jsx`，**2 个文件 / 14 项通过**。
- 后端：`tests.test_backup_preflight`，**20/20 通过**。
- 生产构建：Vite 转换 4079 个模块并成功完成；入口 `index-BdZEHfPe.js` 406.05 kB（gzip 115.29 kB）。构建输出写入 `D:\cache\vsummary-build-check`，未改动项目内 `dist`。

## 边界

- 没有执行真实冷备、恢复或恢复演练；
- 没有启动 MySQL、执行迁移、解密凭据或调用模型；
- 本次只修复恢复预览的事实展示，不改变后端只读计划与执行命令。

## 涉及文件

- `src/frontend/src/local-features/workspace/model/backupWizardContract.js`
- `src/frontend/src/local-features/workspace/ui/WorkspaceBackupWizard.jsx`
- `tests/frontend/workspace-backup-wizard-contract.test.js`
- `tests/frontend/workspace-backup-wizard-ui.test.jsx`
- `tests/test_backup_preflight.py`
