# 启动拒绝的原始证据与处理状态

检查时间：2026-11-20 13:22（北京时间）。项目：`D:\event\vsummary`。

## 14:15 更新：正式服务已恢复并完成实机核验

用户调整权限后，原标准启动命令已能执行，不再停留在 `blocked by policy`。14:00 的首次执行进入了 Python，但受限执行上下文无法解密当前 Windows 用户保存的 MySQL 凭据，报 `Windows DPAPI decryption failed: 0`；失败发生在启动 MySQL 之前，没有重置凭据或重建数据。

随后通过正式 `require_escalated` 批准，在用户正常执行上下文重试同一启动方式，14:03:59 就绪。未更换启动入口、修改安全规则或使用管理员提权作为默认方案。相同既有凭据能正常读取，说明不是凭据文件需要重建；受限与正常上下文的差异是本次解密失败的直接排查依据。

- `/api/health` 返回 `200 {"status":"ok"}`，`/` 返回 HTML 200。后台 Python PID 为 10792；实际数据库进程 PID 为 19336。
- 真实数据库版本为 `0024_durable_submission_keys`，0023 的六列全部为 `LONGTEXT`，0024 的 `idempotency_keys.expires_at` 已可空。
- HTTP `127.0.0.1:4173`、MySQL `127.0.0.1:55613`；本轮实测无 33060 监听。MySQL 端口动态分配，后续不应硬编码该端口。
- MySQL 数据、错误日志与临时目录分别为 `D:\event\vsummary\.vsummary\mysql\data`、同级 `logs\mysqld.err`、`D:\event\vsummary\.cache\tmp`。`/api/storage` 返回的应用存储与缓存路径均在 D 盘，无系统盘警告；限时未完成的目录统计只表示下限。
- 已在真实浏览器打开课程与学习检验页面，读取现存五题练习。没有点击出题、换题、提交评阅或重跑旧失败任务。数据库中无排队/运行任务，outbox 待投递与死信均为 0。

同时修复了一个独立的诊断缺陷：旧 `ctypes.windll` 未启用 `use_last_error`，却读取 ctypes 私有错误码副本，因此失败可能误报 0。现明确 Windows API 签名、启用真实错误捕获并安全释放返回内存；不改变 DPAPI 用户保护、凭据格式或失败策略。12 项新增 mock 回归通过，真实内存加解密及既有凭据只读兼容检查通过，正式凭据未重写。全后端 **393/393** 通过，日志为 `.cache/tests/backend-startup-recovery-20261120.log`。

没有安装或下载新依赖、运行时、模型。新启动 stdout/stderr、进程记录与测试日志位于 `D:\event\vsummary\.cache\tests`；本页之前记录的 273,216,524 字节冷备仍保留。正常服务已恢复，不再需要用户执行下面历史章节中的解阻步骤。下一次启动会加载新增的凭据错误诊断；当前运行实例无需为此中断。

以下是排障过程的历史证据，涉及“仍为 Never”“服务未启动”“迁移未应用”的状态均已由本节更新。

## 后续源码定位：内置危险命令检测与禁止批准的组合

13:40 后继续核对了正在运行的执行器，而非 PATH 中另一份 CLI：App 包内 `resources\codex.exe` 为 **0.169.1**，其直接子进程是本会话使用的 PowerShell。官方精确 tag `rust-v0.169.1` 对应提交 `c376cf7396eff83ce4c6ac61b9553df142e7a0be`。

已定位到与实际报错、命令差异和有效配置一致的代码路径：

1. 复杂 PowerShell 脚本含动态赋值、循环、条件或管道，不能按安全白名单完整拆解时，危险检测回退为整段脚本 tokens 检查。
2. 检测器只要发现 HTTP(S) URL，同时任意 token 含 `start-process`，就判定为危险；没有要求 URL 必须是进程启动参数。
3. 18 日 18:39 成功命令含进程启动，但不含任何 URL。本次被拒的同一段脚本既含 Python 进程启动，又含 `http://127.0.0.1:4173/api/health` 健康查询及展示用本机 URL。只解析原字符串（不执行）确认两者语法均无错误，后者含上述复杂节点。
4. 危险判定在文件访问权限判断之前：审批策略为 `Never` 时直接 `Forbidden`；为 `OnRequest` 时进入正式批准流程。通用危险命令理由正是 `blocked by policy`，与本机错误包装相符。因此 Full access 不会覆盖此分支。

这是代码、命令与日志交叉核对，不是对加载中二进制的逐分支运行跟踪；原日志仍未给出规则 ID。不过证据已足以把“启动程序与健康网址放进同一复杂命令，被保守检测合并；当前又不允许批准”列为主要可解释根因，而不是笼统的未知权限问题。

旧 `0.167.0-alpha.4.1` 与新 `0.169.1` 对应的危险检测器、PowerShell 解析器 Git blob 相同，核心 `Never` 拒绝分支也未改变。运行时确实更新过，但不能说升级新增这条限制。启动命令组合方式是已验证的差异。

### 正式解决路径

由用户通过当前聊天输入框下方的权限控制，选择 **Ask for approval（请求批准）**。收到新一轮有效审批模式为 `on-request` 后，再对原始启动命令走人工批准；这增加人工监督，不关闭检测、不修改执行器、不拆分或重包装被拒操作。若界面切换未使有效策略改变，应先处理权限设置未生效，而不是偷偷改全局配置。

当前代理被明确配置为 `never`，不能自行把自己的执行权限切换掉，也不能假装已经获得批准。完成用户这一步后，仍须核验服务健康、数据库升级及实际监听状态，不能用“批准成功”代替应用启动成功。

精确源码：
- [整段脚本回退](https://github.com/openai/codex/blob/c376cf7396eff83ce4c6ac61b9553df142e7a0be/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs#L22)
- [URL 与启动关键字合并判定](https://github.com/openai/codex/blob/c376cf7396eff83ce4c6ac61b9553df142e7a0be/codex-rs/shell-command/src/command_safety/windows_dangerous_commands.rs#L104)
- [Never 拒绝、OnRequest 请求批准](https://github.com/openai/codex/blob/c376cf7396eff83ce4c6ac61b9553df142e7a0be/codex-rs/core/src/exec_policy.rs#L894)
- [拒绝文本生成](https://github.com/openai/codex/blob/c376cf7396eff83ce4c6ac61b9553df142e7a0be/codex-rs/core/src/exec_policy.rs#L1224)

以下保留 13:22 的初始诊断与备份事实；初始“未定位具体触发原因”的状态已由本节进一步收窄。本次后续调查没有安装、下载到磁盘、启动服务或修改权限，仅读取官方源码及本机相关记录。

## 已确定的故障层

原始会话记录确实包含以前成功的后台启动，不应把本机描述为一直不能启动：

- 11 月 18 日 04:42、04:44，PowerShell `Start-Process` 返回 Python PID 38548、47224。
- 11 月 18 日 18:39，同类启动返回 PID 29756。进程创建成功不单独等于全部应用健康检查通过。
- 11 月 20 日 04:08、09:39，相同的部署命令在执行工具创建 PowerShell 进程之前被拒绝。
- 本次用户明确要求排查并解决后，13:22:07 用相同工具、相同 shell、相同部署命令重新提交一次，仍返回 `exec_command failed: CreateProcess … Rejected … blocked by policy`。未改换工具、隐藏到脚本或通过其它入口规避拒绝。

本次拒绝在 Codex 日志的 `codex_core::tools::router`、`dispatch` 阶段可复核；没有 Python/MySQL 新进程，没有新的 stdout/stderr 日志文件。错误未提供规则编号或审核理由，因此只能确定是工具执行门禁，不能声称找到具体触发规则、更新缺陷或 Windows 安全软件根因。

## 权限与环境核对

- 当前生效状态是 `approval_policy=Never`、`sandbox_policy=DangerFullAccess`。前者表示不弹批准提示，后者是文件/网络访问边界，不等于所有命令策略失效。
- 用户/项目/祖先目录未发现本地命令规则文件；官方 Windows 系统位置的 requirements 与用户 managed_config 未发现。不能据此排除宿主或下发策略。
- 未修改 Codex 权限配置、PowerShell 执行策略、Windows 防火墙/杀毒设置，也未请求管理员权限。
- 当前 Codex App 26.1111.9664.0、PrimaryRuntime 26.1118.904.0；历史运行时路径确有差异，但没有证据证明该差异造成拒绝。
- 正式 HTTP 4173、MySQL 均未运行。依赖、数据、缓存路径均在 D 盘；没有发现现存文件缺失或磁盘空间不足。

## 已完成的实际修复与保护

发现一项与工具拒绝无因果证明、但应在启动前修复的安全问题：Windows MySQL 曾通过 X Plugin 在 `::33060` 监听。`managed_mysql.py` 现对 Windows 与 macOS 都传 `--mysqlx=0`，只保留原有回环地址的普通 MySQL 服务。新增两项 mock 启动参数回归，相关 20 项通过；没有为验证而启动真实数据库。

在停库、无 4173 监听条件下创建冷备份：

- 源：`D:\event\vsummary\.vsummary\mysql`
- 备份：`D:\event\vsummary\.cache\backups\pre-start-recovery-20261120\mysql`
- 220 个文件，共 **273,216,524 字节**；逐文件 SHA256 一致。
- 验证记录：`D:\event\vsummary\.cache\backups\pre-start-recovery-20261120\verification.json`

备份仅在 D 盘新增，旧备份未删除；没有新增依赖、运行时或模型。正式库没有执行 0023/0024 升级。

## 初始交接方案（后续优先走正式批准）

需要用户直接运行项目已有正常入口 `D:\event\vsummary\start.bat`，保留控制台窗口。随后可以检查实际应用启动日志、`http://127.0.0.1:4173/api/health`、数据库迁移版本及实际监听地址。此手动启动是用户操作，不表示 Codex 工具拒绝已被修复。

若要修复 Codex 的执行门禁异常，可通过当前聊天输入框 `/` 的反馈入口附带这段最小诊断。提交会话日志前检查敏感信息；本报告不包含 API Key、数据库密码或令牌。无需上传完整 100 MB 会话记录来描述问题。

官方说明：
- [批准策略与安全边界](https://developers.openai.com/codex/agent-approvals-security)
- [命令规则](https://developers.openai.com/codex/agent-configuration/rules)
- [反馈与日志](https://developers.openai.com/codex/reference/troubleshooting#feedback-and-logs)
