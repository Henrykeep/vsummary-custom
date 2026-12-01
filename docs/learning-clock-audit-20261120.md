# 学习检验时间来源审计（2026-11-20）

## 结论与本轮边界

学习检验时间显示偏移的原因，是把没有时区信息的 MySQL `DATETIME` 当作 UTC，再交给浏览器转换为本地时间。本轮只修正显示来源，不回写旧时间、不修改 MySQL 全局或会话时区、不修改公共时间戳模型，也不改变任务租约和排队时钟。

练习关联的任务编号由本项目 ULID 生成器创建，其中时间部分是服务器分配任务编号时的 Unix 毫秒。它可提供无时区歧义的显示时间，但**不是数据库事务提交完成时间，也不是用户点击按钮或 HTTP 请求到达的精确时间**。

已实现、待后端进程更新生效的练习 API 合同：

- `submission_started_at`：从合法关联任务 ULID 解出的 UTC ISO 时间；无法可靠解码时为 `null`。
- `submission_time_source`：成功解码时为 `job_id`，否则为 `null`。
- `created_at`：保留原数据库值的 ISO 表示；无时区的值不擅自补 `Z` 或 `+00:00`。
- UI 只使用 `submission_time_source=job_id` 且带明确偏移的合法 `submission_started_at`，文案说明是服务器任务编号分配时间。旧后端缺少字段、非法值或来源不明时，显示“作答 N · 时间待核验”，不使用 `created_at` 猜测历史偏移，也不在前端自行解析任务编号。

## 已有实测证据

当前任务在 2026-11-20 15:17 左右已有一次只读数据库查询，结果如下；本次审计复用该结果，没有重复查询、写数据库或重启服务：

| 读数 | 结果 |
| --- | --- |
| `@@global.time_zone` | `SYSTEM` |
| `@@session.time_zone` | `SYSTEM` |
| `NOW()` | `2026-11-20 15:17:03` |
| `UTC_TIMESTAMP()` | `2026-11-20 07:17:03` |
| 同次读数差 | `+08:00` |

`@@system_time_zone` 当时返回本地化名称，但终端显示乱码，因此没有把该字符串当作可确认的时区标识。上述读数只能证明**测量时**该连接的数据库时钟比 UTC 快八小时，不能证明所有历史记录、所有旧连接或所有机器一直采用同一时区。

本轮另外进行了不连接数据库的离线检查：

- SQLAlchemy 的 `DateTime(timezone=True)` 在 MySQL 方言下仍编译为 `DATETIME`，不会自动存储偏移，也不会把 `NOW()` 转换成 UTC。
- `func.now()` 在 MySQL 下编译为 `now()`，在 SQLite 下编译为 `CURRENT_TIMESTAMP`。
- 当前 PyMySQL `converters.py` 的 `convert_datetime` 返回无 `tzinfo` 的 Python `datetime`；`escape_datetime`按年月日时分秒格式写出，不根据 `tzinfo` 做 UTC 转换。
- 因此，仅在 ORM 字段上加 `timezone=True` 或在展示阶段使用 `replace(tzinfo=UTC)`，都不能证明数据库值本来就是 UTC。

## 时间列完整清点

### 公共默认值

`src/backend/video_summary/infrastructure/persistence/models.py` 的 `TimestampedRow`：

- `created_at`：`DateTime(timezone=True)`，`server_default=func.now()`。
- `updated_at`：同样的插入默认值，另外有 SQLAlchemy `onupdate=func.now()`。
- 文档字符串写着“统一保存 UTC”，但代码没有显式 UTC 默认值，也没有连接时区保证，因此注释不等于实际存储语义。
- `onupdate` 是 SQLAlchemy 生成更新语句时使用的表达式，不是数据库触发器；绕过 ORM 的原生 SQL 更新未必自动更新该列。

### 学习检验表

| 表与时间列 | 实际写入入口和来源 | 读取与用途 |
| --- | --- | --- |
| `practice_sets.created_at` | `practice_repository.py` 的 `submit_generation` 新建 `PracticeSet` 时未指定，由数据库 `NOW()` 默认值填入 | `list_sets` 返回并用于列表倒序 |
| `practice_sets.updated_at` | 新建时数据库默认；`save_questions` 更新标题/题目以及 `delete_set` 清空内容时由 ORM `onupdate=NOW()` 更新 | 当前练习 API 未把它当作可靠 UTC 时间展示 |
| `practice_sets.deleted_at` | `delete_set` 显式 `datetime.now(timezone.utc)`；经 MySQL 驱动保存后不保留时区元数据 | 仅用于 `IS NULL` 软删除判断，不参与租约时间比较 |
| `practice_attempts.created_at` | `submit_attempt` 新建 `PracticeAttempt` 时未指定，由数据库 `NOW()` 默认值填入 | `_attempt_summary` 返回，`get_set` 作答历史按其倒序 |
| `practice_attempts.updated_at` | 新建时数据库默认；`save_result` 写结果、删除练习清空答案/结果时由 ORM `onupdate=NOW()` 更新 | 不作为评分或租约时钟 |

`practice_models.py` 两个模型都继承 `TimestampedRow`。迁移 `0022_learning_practice.py` 给两表的 `created_at`、`updated_at` 创建同样的数据库默认值。

修复前 `practice_repository.py` 的 `_timestamp` 会对 naive 值调用 `replace(tzinfo=timezone.utc)`。前端 `WorkspacePracticeView.jsx` 的作答历史又使用 `new Date(value).toLocaleString(...)`，从而在本机 `+08:00` 时把已经是本地墙钟的数值再加八小时。这是标错时间来源，不是浏览器额外随机修改了记录。修复后的 `_record_times` 保留原 `created_at` 数值，另返回来源明确的任务编号时间；没有修改数据库记录。

### 任务、任务执行尝试和事件

| 表与时间列 | 实际写入来源 |
| --- | --- |
| `jobs.created_at` | `control_plane_repository.py::submit_job` 新建 `Job` 未指定时间；数据库 `NOW()` 默认值 |
| `jobs.updated_at` | 同公共 ORM 默认/`onupdate=NOW()`；领取、续租、状态变化等更新会触发 |
| `jobs.available_at` | 新任务由数据库默认 `NOW()`；重试使用 `_database_now(session) + retry_delay`；过期恢复重新可运行时使用数据库当前时间 |
| `jobs.started_at` | `job_repository.py::claim` 使用 `_database_now(session)`，首次开始后保留 |
| `jobs.lease_expires_at` | `claim` 与 `renew_lease` 使用数据库当前时间加租约秒数；完成、取消、等待子任务等路径清空 |
| `jobs.cancel_requested_at` | 请求取消时使用 `_database_now(session)` |
| `jobs.finished_at` | 成功、失败、取消、过期租约回收、系列聚合完成均使用数据库当前时间；`current_content_repository.py` 的完成发布分支同样直接查询 `func.now()` |
| `job_attempts.started_at` | 领取任务时显式写入刚查询的数据库当前时间 |
| `job_attempts.heartbeat_at` | 领取与续租时显式写入数据库当前时间 |
| `job_attempts.finished_at` | `_finish_attempt`、过期回收或完成发布时写数据库当前时间 |
| `job_events.created_at` | 入队和后续 `_append_event` 都未显式指定；由数据库 `NOW()` 默认值填入 |

`JobAttempt` 没有通用 `created_at`/`updated_at` 字段；它记录的是开始、心跳与结束时间。`JobEvent` 只有 `created_at`，没有 `updated_at`。

`job_repository.py::_database_now` 为 `session.scalar(select(func.now()))`。`execution_context.py::require_execution_lease` 也直接读取数据库 `NOW()`，并与 `jobs.lease_expires_at` 比较。任务领取、续租、可运行时间判断、过期恢复及最终写入租约核验目前都处于同一数据库墙钟语义，不能为了修练习显示而只改其中一个函数。

相邻的 outbox 也有同类约束：`occurred_at`/`available_at` 默认数据库当前时间，`claimed_at`、`delivered_at`、`dead_lettered_at` 与重试时间使用 `outbox_repository.py::_database_now`。迁移全库时区时不能遗漏。

### 展示层中的其他相关差异

- `src/backend/core/jobs.py::job_snapshot_payload` 对任务 `created_at`、`started_at`、`finished_at` 也有直接标为 UTC 的处理；本轮不扩大改动，但应列入后续时钟合同统一工作。
- `api/routes/jobs.py` 的事件流用无偏移 `occurred_at.isoformat()`，并对 naive `started_at` 调 `.timestamp()`；`api/adapters/job_status.py` 也有后一种做法，结果依赖应用宿主本地时区。
- `elapsed_seconds` 由同一数据库语义下两个时间相减，在时钟配置不变时通常仍自洽；不应把显示修复替换成对这些租约/持续时间数值加减八小时。

## 关联 ULID 的来源与语义

在当前 `src` 中，`PracticeSet(...)` 和 `PracticeAttempt(...)` 各只有 `practice_repository.py` 内一个生产创建入口。没有发现练习历史导入器或允许客户端指定关联 `job_id` 的路径。

新建路径为：

1. `submit_generation` / `submit_attempt` 完成访问、幂等、视频锁与题目/来源校验。
2. `submit_practice_transaction` 在受控事务中调用 `transactional_jobs.submit(...)`。
3. `job_repository.py::submit` 分配 `operation_id = new_ulid()`，之后才继续用量估计、额度预留以及 `control_plane_repository.py::submit_job` 入库。
4. `PracticeSet.job_id` / `PracticeAttempt.job_id` 绑定返回的新任务；事务成功才留下练习和任务记录。新 helper 拒绝把 `created=False` 的无关活动任务绑定给新的练习收据。
5. 同一请求的幂等重放返回既有收据，因此显示时间稳定，不因刷新、恢复查询或重放请求改变。

`core/ids.py::new_ulid` 使用 `int(time.time() * 1000)` 作为高 48 位，后 80 位为随机数。Unix 时间与系统显示时区无关；标准库解码使用 UTC epoch 加毫秒，不读取当前本地时区。该时间依赖服务器系统时钟是否准确，不是单调时钟，也不能保证和数据库时钟完全同步。

`ulid_created_at` 只接受本项目产生的规范形式：26 个大写 Crockford Base32 字符、首字符 `0` 至 `7`。非法类型、长度、字符、超出 128 位编码或超出 Python `datetime` 范围均返回 `None`，不猜测、不截取、不把任意旧标识当成时间。合法外形不是来源真实性证明；未来若增加导入/外部任务创建入口，必须重新确认其时间合同。

UI 可将字段简写为“提交开始时间”，但辅助说明应写清“来自服务器分配任务编号的时间”。它不能改称“练习创建完成时间”“数据库提交成功时间”或“用户点击时间”。列表当前仍按原数据库 `created_at` 排序；时区或系统时钟历史变化可能造成显示时间与原排序不完全一致。本轮不应偷偷重排或改写历史记录。

## 为什么不立即改全库 UTC

`database.py::create_database_engine` 没有连接级 `SET time_zone`、`init_command` 或时区事件钩子。受管 `managed_mysql.py::_start_server` 没有 `--default-time-zone`；Windows 启动也没有该文件中仅 macOS 分支使用的 `--no-defaults`。因此不能只根据启动代码断言数据库历史时区始终固定。

若现在把会话或全局时区从 `+08:00` 切成 UTC，旧 `DATETIME` 值本身不会自动转换。旧 `available_at=15:17` 或 `lease_expires_at=15:19` 将与新 `NOW()=07:17` 比较，可能让排队任务延后约八小时或让租约长时间不过期；反向切换又可能让租约立即被判断为过期。连接池中新旧会话并存还会造成同一进程的不一致判断。

只给练习新记录显式 UTC 时间可以作为未来隔离改进，但必须另有持久的时间来源标记。若直接把新 UTC 值和旧本地值混写到同一 `created_at`/`updated_at` 而没有标记，将无法可靠展示或排序；`updated_at` 的旧 `onupdate=NOW()` 也会重新混入本地值。安全选项是增加独立 nullable UTC 呈现列与来源版本，旧记录保持 `null/unknown`，不对不明历史回填。与仅用关联任务 ULID 呈现相比，这需要额外 schema 迁移和所有练习写入点的约束，本轮不需要。

## SQLite 测试差异与后续验证

当前练习测试主要使用内存 SQLite。SQLite 的 `CURRENT_TIMESTAMP` 返回 UTC 的无时区文本，所以错误地给 naive 值贴 UTC 标签恰好看起来正确，不能替代非 UTC MySQL 环境的验证。`Base.metadata.create_all` 与生产 Alembic/MySQL 默认值、连接池会话时区也不完全等价。

本轮可不连接数据库完成以下验证：

- 固定 ULID 时间验证 epoch、毫秒、随机尾无影响和 `+08:00` 仅转换一次。
- 显式制造 naive 历史时间，检查 API 保留原值且不补 UTC 偏移，UI 不执行隐式本地时间推断。
- 非规范/溢出任务 ID 返回空来源时间，历史详情仍可读。
- 保持租约相关代码和配置未修改，现有领取、续租、过期恢复及请求幂等测试继续通过。

未来若要统一全系统 UTC，应单独安排维护与迁移：先只读采样服务器/连接时区与旧数据来源；备份；停止或排空所有写入 worker、活动租约、排队重试和 outbox；确认哪些历史值可换算；再协调所有连接的 UTC 合同、未来写入方式及可证实的数据转换。未知历史必须保留来源不明标记，不能全表机械减八小时。最后在真正的非 UTC MySQL 测试实例验证默认值、连接池重连、租约边界、重试、排序与展示，然后再恢复服务。

本审计未读取或记录密码、密钥、连接字符串等秘密；未新增依赖或第三方时间包。
