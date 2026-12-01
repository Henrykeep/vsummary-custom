# 完整备份向导后端与全量回归修复（2026-12-02）

## 本轮范围

本轮做两件事：

1. 修复上一轮全量回归中的 23 项非绿，并判断产品行为是否正确，而不是把失败改小。
2. 实现 roadmap P1「完整备份的应用内向导」的后端只读 preflight，以及恢复方案预览。

只修改 `src/backend/local/`、`src/backend/api/` 中本轮需要的接线、`tests/` 与 `docs/`；没有改前端（`src/frontend/`）、没有新增依赖、没有调用模型、没有执行真实备份或恢复、没有写业务数据。

## 回归修复

### `tests/test_job_access_cancel`：21 个 error

**结论：产品行为正确，修测试夹具，不改只读查询依赖。**

- `GET /api/jobs/{job_id}` 在 `37a7813` 中新增了 `WorkspaceServicesDep`，因为 AI 概括任务需要从工作区服务读取可选 pipeline 上下文。这个只读查询本身仍通过 `job_repository.get(..., workspace_id=..., actor_id=...)` 做工作区与账号校验，`WorkspaceServicesDep` 只补充可选展示数据，没有放宽访问控制。
- 测试自建 `FastAPI()` 应用时只覆盖了 `get_job_repository` 与 `get_workspace_context`，请求解析随后转入 `get_container`，`app.state` 没有 `container`，报 `AttributeError: 'State' object has no attribute 'container'`。这是测试夹具没有跟上真实依赖接线，不是产品应删除依赖。
- 修复：在夹具中增加 `get_workspace_services` 覆盖，返回 `Mock(linked_series_workspace=None)`；该用例访问的普通 job 分支不需要更多服务。修复后 `tests.test_job_access_cancel` **22/22 通过**。

### `tests/test_ai_summary_publish_workflow`：2 个 failure

**结论：契约变化正在由并发 agent 的未提交改动完成，测试期望无需修改。**

- 失败原因是工作区中未提交的 `library/usecases/ai_summary.py` 开始在发布调用中传 `structured_content=None`，而测试仍然是旧期望。
- 并发 agent 随后补上了测试与产品两侧的对齐；本轮复跑 `tests.test_ai_summary_publish_workflow` **13/13 通过**。没有为了让测试变绿而删除产品字段，也没有把契约差异藏进 mock。

## 备份 preflight API

接口均只在 Local 应用注册：

- `GET /api/backup/preflight`
- `GET /api/backup/restore-preview`

两个接口都返回结构化 JSON，`executes_backup` / `executes_restore` / `writes_performed` 固定为 `false`，`model_calls` 为 `0`。它们复用 `tools/workspace_backup.py` 与 `tools/workspace_recovery.py` 的既有校验与恢复计划，不另造一套更宽松的规则。

### `GET /api/backup/preflight`

查询参数：

- `destination`（必填）：备份目标绝对路径。
- `mysql_home`（可选）：受管 MySQL 目录；默认 `runtime/mysql`，也读取 `VSUMMARY_MYSQL_HOME`。
- `app_version`（可选）：写入 receipt 的应用版本；默认读取应用根目录 `VERSION`。
- `max_external_bytes`（可选）：单个外部媒体上限，默认 20 GiB。

资源根目录由服务端确定：应用根目录取容器 `root_dir`，数据根目录取工作区 Blob 根的父目录，schema revision 与外部媒体路径通过只读 SQL 查询获得。客户端只提供备份目标，不能用请求参数替换应用或数据来源。

返回内容：

- `state`：`ready_for_cold_backup` 或 `blocked`。
- `checks`：逐项 `pass` / `warn` / `fail`，包含路径、目标是否已被占用、Blob 根、runtime 契约、物理数据库、MySQL 二进制、配置、应用版本、凭据、容量、物理磁盘、外部媒体。
- `estimate`：数据库、Blob、配置、外部媒体的字节数，以及所需容量与安全余量；只读取文件元数据，不读取或复制内容。
- `versions`：应用版本及来源、MySQL 二进制路径与存在性、schema revision、备份格式版本。
- `credentials`：加密凭据是否存在、DPAPI/平台凭据范围、`cross_machine_supported=false`、`decrypted=false`。
- `destination`：目标路径、父目录、可用/总容量、`same_physical_disk` 与 `device` 依据。
- `blockers`、`warnings`、`next_steps`。

**物理磁盘**：Windows 下用只读 `DeviceIoControl(IOCTL_STORAGE_GET_DEVICE_NUMBER)` 取得卷所在物理磁盘编号，不启动 PowerShell、不写缓存；非 Windows 使用 `st_dev`。同一块物理磁盘会返回 `warn`，明确提示“无法防止整块硬盘损坏”；映射失败返回 `null` 与“不能把不同盘符当成独立设备”，不会伪装成安全。

**容量**：数据库 + Blob + 配置 + 当前可纳入的外部媒体，再加 `max(64 MiB, 估算值/10)` 余量。若外部媒体引用无法读取，会明确标记为不完整，不把未知当成 0。

**凭据与版本**：凭据只检查密文文件存在且非空，不在此阶段解密；换机/换用户仍被明确标为不支持自动恢复。缺少 `VERSION`、MySQL 二进制、`config/settings.toml` 或受管 `runtime.json` 契约都会阻塞。

### `GET /api/backup/restore-preview`

查询参数：

- `backup`（必填）：既有冷备目录。
- `destination`（可选）：全新演练目录；默认在归档旁生成 `<归档名>-rehearsal`。
- `mysql_home`、`app_version`：同 preflight。

返回既有 `workspace_recovery.plan_recovery(..., purpose="rehearse")` 的完整计划，并补充：

- `mode="independent_rehearsal_workspace"`。
- `creates_new_workspace=true`、`overwrites_existing=false`、`one_click_overwrite=false`、`requires_empty_destination=true`。
- `executes_restore=false`、`writes_performed=false`、`database_started=false`、`credentials_decrypted=false`、`source_modified=false`。
- 归档完整性、版本、容量、凭据范围、物理磁盘关系、阻塞原因与步骤。
- `coverage` 与 `not_included`：明确备份包含数据库/Blob/配置/媒体，但不包含浏览器 Cookie、localStorage 草稿、模型与可重建缓存，也不包含备份之后新增的记录。

默认不会覆盖任何现有目录；目标或同名 `.partial` 已存在时返回 `blocked_no_execution`。它不启动 MySQL、不执行迁移、不修改原归档。

## 测试

新增 `tests/test_backup_preflight.py`，共 **18 项**，覆盖：

- 就绪 preflight 的结构、版本、凭据、容量与“不执行、不写盘、不调用模型”。
- 同一物理磁盘的明确告警、物理磁盘未知时的“不证明独立”，以及低容量阻塞。
- 目标已存在、目标嵌套在源目录、系统盘目标、凭据缺失、版本缺失、外部媒体缺失。
- preflight 不读取/哈希 payload、不复制、不创建目标目录。
- 恢复预览默认新建独立演练目录、绝不覆盖、不启动数据库、不解密凭据、不修改归档。
- 现有目标保持原样；无效/不完整归档返回可审阅的 blocked 结果；版本不匹配阻塞且不改写 manifest。
- HTTP 接口结构、缺失参数 422、负上限 422、缺少 Blob 根 409。

回归修复后相关模块：`tests.test_job_access_cancel` **22/22**、`tests.test_ai_summary_publish_workflow` **13/13**。

## 全量后端回归

并发 agent 的改动已全部落进本地 `main` 后才执行最终回归。运行条件：

- HEAD：**`81d65af4d29be34b7e40dc753566ba6da41be8e4`**（`docs: record full-stack integration acceptance for 20261202`）。
- 工作区：**干净**，`git status --porcelain` 输出为空。
- 范围：`tests/test_*.py` 共 **124 个模块**。
- 结果：**1913 项，全部通过，0 failures、0 errors；耗时 1032.625 秒**（约 17.2 分钟）。
- 原始结果：`Ran 1913 tests in 1032.625s` → `OK`。
- 日志：`.cache/tests/backup-preflight-20261202/backend-full-clean-head.log`。

本次回归包含本轮备份 preflight、上一轮学习证据时间线、并发 agent 的 AI summary pipeline / class_notes / 前端契约改动。没有在未提交工作区上宣称干净基线。

## 未覆盖项

- 本轮只做后端可查询的 preflight 与计划；前端向导页面、按钮与结果展示尚未接入。
- 没有执行真实冷备、恢复或恢复演练；preflight 不能替代停机和 receipt 捕获。
- 凭据范围只检查密文存在与平台绑定声明，不在 preflight 中解密；换机/换用户重绑定仍未实现。
- 外部媒体容量依赖当前可读的 SQL 引用；数据库不可读时明确标记不完整，精确值仍以 receipt 为准。
- 物理磁盘识别依赖卷设备号；动态磁盘、存储阵列、虚拟磁盘或权限不足可能返回未知，界面必须保留“不证明独立”的含义。
- 备份之后新增的记录不会回到旧副本，这是冷备的预期边界，不是可修复遗漏。
