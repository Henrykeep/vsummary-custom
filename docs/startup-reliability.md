# 本地启动链路修复与验收

日期：2026-11-20。项目：`D:\event\vsummary`。

## 当前状态：正式服务已启动

14:03:59 正式批准下的标准后台启动成功；14:15 完成健康、数据库、浏览器及存储核验。访问 `http://127.0.0.1:4173/`，课程与学习检验页面可用。

- `/api/health` 与首页均为 200；数据库实际版本为 `0024_durable_submission_keys`，六个正文/证据字段为 `LONGTEXT`，永久提交收据的到期字段可空。
- HTTP 与 MySQL 仅监听 `127.0.0.1`，33060 无监听；数据、日志、MySQL 临时目录及应用缓存均在 D 盘。
- 没有活动/排队任务，outbox 待投递/死信均为 0；保留旧任务记录，没有自动付费重生成或覆盖原学习内容。
- 受限执行上下文无法读取用户 DPAPI 凭据，正常用户上下文可读；通过正式沙箱外执行批准解决，不删除凭据、不重建库。另外修复错误码误报 0 的 ctypes 调用方式，新增 12 项凭据回归，真实内存加解密和原凭据只读检查均通过。
- 全后端 **393/393** 通过；此前前端 108 项单元测试、27 项隔离页面测试结果保留，本次另做真实服务页面只读验收，没有宣称真实 AI 出题/评阅已经重新验证。

新增依赖、运行时及模型下载为 0。启动与验证日志在 `.cache/tests`，冷备在 `.cache/backups/pre-start-recovery-20261120/mysql`。详细事实见 [启动拒绝诊断的最新状态](startup-policy-diagnosis-20261120.md)。以下保留本次恢复前的排障过程与历史测试数量。

13:22 补充：已对照以前成功与本次拒绝的原始工具记录；同一命令再次被执行门禁拒绝，当前全访问状态不等于命令策略允许。已禁用 Windows MySQL 不必要的 X Plugin 监听，并完成新的 D 盘冷备。证据、路径和仍需用户操作的边界见 [启动拒绝诊断](startup-policy-diagnosis-20261120.md)。

后续源码定位：精确版本 0.169.1 对复杂 PowerShell 的整段检测会把进程启动与后续健康检查 URL 合并判为危险，而当前 `Never` 使其无法请求人工批准。旧版也有该分支；优先由用户在聊天权限控制选择 Ask for approval，确认生效后对原命令正式审批，不修改检测规则或改换执行入口。详见上述诊断报告开头。

## 恢复前状态：代码修复完成，正式服务未启动

用户要求处理启动问题后，按原来的 `exec_command` + `Start-Process -WindowStyle Hidden` 标准后台启动方式明确重试一次，工具在创建进程前再次返回 `rejected: blocked by policy`。因此程序本身尚未执行；不能把这次拒绝归因于数据库、端口或依赖，也不能通过改入口、换工具、调整安全策略去规避。

核验时 4173 无监听，MySQL 未运行。正常用户启动入口仍为 `D:\event\vsummary\start.bat`，需由用户手动执行这一受阻步骤，才能继续真实服务验收。本次没有修改执行策略、请求管理员权限、安装系统服务或自动启动项。

后续代码又新增 0023（六个长文本字段扩容）和 0024（永久提交收据）待升级，正式库仍为 0022；最新发布检查及测试边界见 [全局产品迭代](global-product-iteration-20261120.md)。本页测试数量是启动修复轮次的历史记录。

## 独立发现并修复的代码问题

1. **网页先于服务启动**：删除批处理里的提前 `start URL`，改为 `--open-browser`。服务监听并完成本机 `/api/health` 检查后再打开浏览器；自动开浏览器失败只提示访问地址，不让健康服务退出。
2. **HTTP 端口冲突发现太晚**：数据库和任务启动前先绑定 socket，Windows 使用独占地址。把同一个 socket 交给 Uvicorn，不采用“检查后关闭再绑定”的竞态方式；预留期间不提前 listen。端口冲突立即退出，不先运行迁移或 worker，不终止无关进程。
3. **数据库旧端口被误认**：不再只凭 TCP 可连接复用旧端口，必须连通 MySQL 并核对 `@@datadir`。探针 connect/read/write 各有 2 秒超时，避免无关服务不发握手导致无限等待；30 秒是重试窗口，并非严格总墙钟上限。业务查询与长迁移的超时设置不变。
4. **停止依赖损坏状态文件**：停止流程使用本次启动保存的连接信息，不重新依赖 runtime.json 或凭据文件。只在同一条已验证数据目录的连接执行 SHUTDOWN，只终止本对象拥有的子进程；任何清理失败都继续尝试释放锁与临时资源，并记录不含凭据的提示。
5. **部分启动或取消泄漏资源**：worker 启动纳入异常清理，退出时逆序停止 outbox、job，再关闭核心资源；一个清理失败不跳过其它清理，且不覆盖原始错误。Uvicorn 接管 socket 失败、健康检查/开浏览器阶段取消也进入清理。

本机健康请求不使用环境代理（`trust_env=False`），有单次 I/O 超时与外层 5 秒期限。HTTP 优雅关闭请求等待上限为 5 秒；这不等于整个进程及数据库的退出总期限。

## 实际验证

- 新增启动测试 43 项：HTTP/socket/就绪 17 项、应用生命周期 8 项、托管 MySQL 18 项。
- 全后端 `unittest discover -s tests -p 'test_*.py'` 最终 **226/226 通过**；`git diff --check` 通过。
- 旧入口 `python -m backend.api.http.server --help` 成功，包含 `--open-browser`。
- 覆盖 bind 失败前零数据库操作、健康失败、读写超时、陌生目录、旧端口、状态文件损坏、部分 worker 启动、清理失败和取消。
- 一条测试运行真实 Uvicorn/FastAPI lifespan，但 listener 与健康网络被 mock；验证确实接管预留 socket、执行正常清理，没有启动真实监听或数据库。
- **以上不是正式服务实机启动成功的证明**。没有调用付费模型、执行真实下载、迁移或修改正式数据库；未将工具拒绝伪装成应用错误修复结果。

## 文件与磁盘

- 修改：`start.bat`、`src/backend/local/http/server.py`、`src/backend/local/http/app.py`、`src/backend/local/persistence/managed_mysql.py`。
- 新增测试：`tests/test_local_server_startup.py`（16,523 字节）、`tests/test_local_app_lifespan.py`（7,199 字节）、`tests/test_managed_mysql_startup.py`（14,686 字节）；均在 `D:\event\vsummary`，不是安装组件。
- 新增依赖、运行时、模型下载：**0**。复用现有 `D:\event\vsummary\runtime\python.exe`（3.11.18）与已安装 Python 包。
- 测试 TEMP/TMP：`D:\event\vsummary\.cache\test-temp`。用户启动后的数据库在 `D:\event\vsummary\.vsummary\mysql`，模型在 `D:\event\vsummary\data\models`，应用日志在 `D:\event\vsummary\logs`；未迁移原有工具。
- 被拒的后台命令原计划将 stdout/stderr 写到 `.cache/tests/deployed-server.*.log`，但命令未执行，不能称其创建了新日志。

## 排查顺序

先判断错误来自哪一层：执行工具是否允许创建进程 → Python 是否进入启动入口 → HTTP 端口能否绑定 → 私有 MySQL 身份与连接是否正确 → 应用生命周期能否完成 → `/api/health` 是否成功 → 浏览器页面。

“文件构建好了”“进程存在”“端口开放”“服务健康”是不同状态。以后可以要求：“检查服务启动链路与 readiness，失败要保留根因并清理已经启动的资源。”
