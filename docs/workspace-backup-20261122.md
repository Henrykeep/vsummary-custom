# 完整工作区冷备与隔离恢复

日期：2026-11-22。R8 第一版是独立维护工具，不是设置导出，也不是运行中复制数据库目录。

> 后续实机验收更新：本文保留工具交付当时的开发验收范围。主任务随后已完成真实冷备、匹配源码保全、隔离恢复和 schema 24→27 迁移验收；实际位置、大小与恢复前提见 `D:\event\vsummary\docs\cookie-roadmap-delivery-20261122.md`。旧归档必须匹配所保全的旧源码，不能直接用更新后的工作区指纹替代。

## 交付与范围

- 工具：`D:\event\vsummary\tools\workspace_backup.py`；命令为 `capture-receipt`、`backup`、`verify`、`restore`、`rehearse`。
- 测试：`D:\event\vsummary\tests\test_workspace_backup.py`。新增 37 项；连同已有 MySQL、凭据、存储与生命周期回归共 102/102 通过。
- 本次只测试 D 盘临时假数据、固定 SQL 响应和模拟进程；原生测试仅验证当前 SID 读取及 Windows 同字节锁互斥。没有执行真实备份、恢复、迁移或源服务重启。
- 正式 scope 已由主任务只读确认：`D:\event\vsummary\.vsummary`；实际 SQL 目录为其 `mysql\data`，Blob 根目录为其 `blobs`。工具再次通过 SQL `@@datadir` 验证，不根据目录名称猜测实例。
- 源课程、原文、笔记、练习、每次作答、会话、学习进度和图片引用通过整库物理副本与逐表内容哈希恢复验证。所有 Blob 文件连同 staging 都复制字节，不沿用硬链接。
- 全部 `config` 常规文件以及存在的 `.env` 先用当前 Windows 用户 DPAPI 加密才进入备份；现有 MySQL `.dpapi` 凭据保持加密。归档中不写出明文 API key。
- 外部媒体引用从 SQL 单独列举，默认纳入真实字节；缺失、不安全或单文件超过默认 20 GiB 上限时拒绝完整备份。可先审核 receipt，再明确使用 `--allow-partial-media`；此时清单只能标记 `partial-media`，不能宣称原媒体全部恢复。
- 登录 Cookie、浏览器 localStorage 草稿、模型、可重建缓存和普通日志排除。数据库历史与浏览器草稿不是同一存储范围。恢复后登录需要重新绑定。

## 安全前提

1. 主任务明确维护窗口：停止新操作，确认整个源应用 PID 退出，而不只是调用 `worker.stop()`。现有 worker 的 5 秒 join 超时不保证线程已经停止。
2. 源 MySQL 暂时仍运行时，捕获最终 SELECT-only receipt。工具拒绝源应用候选进程，持有与 `ManagedLocalMySql` 相同的 `mysql\run\vsummary-mysql.lock` 字节锁。另一个应用实例不能在持锁期间启动源库。
3. 主任务在核验 `@@datadir` 的同一连接上使用 MySQL 协议干净关闭源实例，确认 PID 消失和源端口关闭。工具不自动停止、杀死或重启源应用和数据库。
4. 不允许 receipt 后再写业务 SQL、改配置/源码或重启源实例。备份只接受本次 receipt 的日志前缀之后、时间不早于 receipt 且版本一致的 `Shutdown complete`；旧的一次关停、被重写日志、后续 start/ready、监听端口或残存 PID 都失败。
5. `backup` 再取得同一个源实例锁，整个复制与复核阶段持续持有。每个源文件复制前后及最后再次哈希；文件集合与 lifecycle 日志必须稳定。
6. 所有输入、归档、恢复与辅助缓存均为 D 盘绝对路径。磁盘根、相对路径、`..`、源目标互相包含、symlink/junction/reparse point、已有目标和已有 `.partial` 均拒绝。
7. 任何失败或超时保留可审查的 `.partial/failure.json`，不覆盖、删除或合并旧内容，不发布成功目录。`.partial` 永远不能通过 `verify`。

进程扫描显式识别 `backend.api.http.server`、`backend.local.http.server`、uvicorn 与源安装目录下的可执行进程。无法查看身份的 Python/MySQL 候选进程也按未知运行状态拒绝，不以“看不到”推断“没有”。

## 正式位置与命令

以下命令仅供主任务在实际执行前明确宣布具体时间子目录后使用，本次没有运行它们。

- receipt：`D:\backups\vsummary\receipts\<stamp>.json`。
- 归档：`D:\backups\vsummary\workspace-<stamp>`；失败目录为同名追加 `.partial`。
- 演练：`D:\restore-tests\vsummary\workspace-<stamp>`；其中 `data` 是隔离数据根，`runtime` 保存解密后的独立配置。
- 示例应用版本 `source-20261122` 是明确的源码快照标签，不是假称官方发布版本；实际版本由主任务选定，后续命令必须使用相同值。源码、迁移链和现有 MySQL 二进制另外以哈希严格核对。

```powershell
$python = 'D:\event\vsummary\runtime\python.exe'
$tool = 'D:\event\vsummary\tools\workspace_backup.py'
$app = 'D:\event\vsummary'
$data = 'D:\event\vsummary\.vsummary'
$mysql = 'D:\event\vsummary\runtime\mysql'
$version = 'source-20261122'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$receipt = "D:\backups\vsummary\receipts\$stamp.json"
$archive = "D:\backups\vsummary\workspace-$stamp"
$rehearsal = "D:\restore-tests\vsummary\workspace-$stamp"
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:VSUMMARY_BACKUP_CACHE = 'D:\cache\vsummary-backup'

# 仅在源应用已完整退出、源 MySQL 仍运行时执行。
& $python $tool capture-receipt --app-root $app --data-root $data `
  --blob-root "$data\blobs" --mysql-home $mysql --app-version $version --output $receipt

# 主任务完成协议关停并验证 PID/端口/日志；工具不会代为关停。
& $python $tool backup --receipt $receipt --destination $archive

& $python $tool verify --backup $archive --app-root $app `
  --mysql-home $mysql --app-version $version

# 此命令完整验归档、恢复到全新目录，再启动仅属于隔离目录的 MySQL 验证。
& $python $tool rehearse --backup $archive --destination $rehearsal `
  --app-root $app --mysql-home $mysql --app-version $version
```

若只需要恢复文件而不启动 MySQL，可把最后命令改为 `restore`。它输出 `restored_not_rehearsed`，不能当作已通过恢复演练。`rehearse` 是“新恢复 + SQL 验证”的组合命令，必须给另一个未存在的目录，不在已有 restore 目录上覆盖操作。

遇到大外部媒体，可在捕获前明确调整 `--max-external-bytes`；超时可通过各命令的 `--timeout` 指定。调整大小/超时不能把缺文件伪装成完整。源 receipt 失效必须重新捕获，不绕过关停检查。

## 验证契约

receipt 保存 schema revision、所有业务 base table 的主键排序行数及完整内容哈希、Blob key/哈希/大小、外部媒体指针/哈希/大小、实际 datadir/Blob 根目录/端口、配置/源码/迁移/二进制指纹、当前 Windows SID 和捕获时间。SQL 内容仅哈希，receipt 不导出逐行私密正文。

`verify` 核对清单自身与独立哈希文件、全部列出的字节副本、无多余文件、无重复恢复位置、Blob 与配置及外部引用交叉完整性。它是文件完整性验证，不启动任何数据库，不把“文件能读取”当作“业务能恢复”。

`rehearse` 首先完整校验归档和版本，随后只在全新 D 盘目录恢复。MySQL 使用独立且不复用源端口的 loopback 端口、`--no-defaults`、隔离 datadir/log/pid/tmp/export 路径，关闭自动 replica 启动及 event scheduler。不启动 HTTP、worker、AI，不调用 `start_and_migrate`，不执行隐含迁移。

隔离连接先校验 `@@datadir`，再核对实际 MySQL/schema 版本、所有原表数量/内容哈希和所有 Blob 引用。只有完全一致后，才对该隔离库中的 `external_media_references` 做按旧指针精确匹配的重绑定，指向已还原的外部媒体；原库指针不变。目标 MySQL 也必须协议干净停止并确认退出，才写 `rehearsal-report.json` 的 `state: passed`。

报告分别保存 `sql_verified_before_rebinding`、逐表行数、隔离端口、目标外部媒体重绑定、是否做迁移、原媒体覆盖状态。`learning_records: verified_against_final_sql_receipt` 说明恢复的是最终快照，不能证明 AI 评分语义正确。

## 边界与磁盘记录

- 当前用户 DPAPI 依赖原 Windows 用户及可解密的账户环境。本版没有换机/换用户直接恢复或凭据重绑定向导，不能宣称复制 `.dpapi` 到任意机器即可使用。
- 冷备期间的锁只约束合作的应用启动；无法禁止不受管理的其他程序直接改硬链接原媒体，因此仍做文件前后和末尾完整哈希。receipt 后手工修改 SQL 会在隔离逐表哈希验证时失败，不伪装为已通过。
- checksum（校验和）防丢文件与意外损坏，不是数字签名，也不是抵抗攻击者同时重写数据和清单的认证。物理数据库包含私人学习数据，归档目录应受信任并限制访问。
- D 盘同卷归档防误删误改，不防整块硬盘损坏。异盘/离线备份位置需要用户另选并单独审查；本版 CLI 严格只接受 D 盘，不静默改规则或搬迁旧数据。
- 新增依赖、安装、下载、运行时、模型为 **0**。复用现有 Python 和 `D:\event\vsummary\runtime\mysql\bin\mysqld.exe`；二进制文件元数据为 8.4.13.0、51,645,056 B，未在本次实际启动，实际 SQL 版本在维护时另验。
- Windows PowerShell 为系统已有工具，仅做只读 CIM 进程枚举；其临时目录和模块分析缓存明确指向 `D:\cache\vsummary-backup\tmp` 与 `D:\cache\vsummary-backup\powershell-module-analysis.cache`。工具每次调用显式设置，不依赖 C 盘默认缓存。此辅助缓存尚未在真实流程创建，大小在主任务实际执行后统计。
- 本次新增文件仅本工具、测试与本文，均在 `D:\event\vsummary`。测试假数据目录为 `.cache\tests\workspace-backup-*`，测试临时目录为 `.cache\test-temp`；测试结束清理假数据，没有业务资料副本。

## 简短教学

**做了什么**：实现“最终只读快照凭据 → 干净停机 → 数据库和资料共同冷备 → 全新目录恢复验证”的工具与测试，没有擅自运行正式维护。

**是什么**：这是数据运维中的冷备（cold backup）与恢复演练（restore rehearsal）。冷备是停止写入再复制；恢复演练是实际检查副本能否重新读出课程、资料与学习记录。

**为什么**：数据库记“资料在哪里”，Blob 保存“资料字节”。只备份一边、复制活动数据库或遗漏外部媒体，都可能留下有记录却打不开图片/视频的工作区。

**通常怎么解决**：先建立明确写入边界，再共同备份数据库和实际文件，用 checksum 核对完整性，最后在隔离目录实际恢复。DPAPI 是 Windows 按当前用户加密的机制，密钥文件复制成功不等于换用户能解密。

**下次怎么描述/自己先检查**：“请做数据库与文件一致的完整冷备，并在独立目录恢复演练，不覆盖运行库。”先确认真实 datadir、资料目录、外部引用、当前用户凭据范围和停机证据；不要只看目录大小或复制是否结束。
