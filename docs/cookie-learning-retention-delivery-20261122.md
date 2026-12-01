# cookie：本轮交付、验证边界与新增文件位置

核验时间：2026-11-22 12:51（Asia/Shanghai）。本轮已正式发布，不是只有候选构建。

## 1. 交付结果

- 正式地址：<http://127.0.0.1:4173/>。
- 前端入口：`/assets/index-DO97oBv_.js`。103 个冻结候选文件、222 个源输入通过构建前后和发布前一致性检查。
- 新 API：PID 3564，创建时间 `2026-11-22T04:37:21.533364Z`，项目内 Python、127.0.0.1:4173、隐藏窗口。
- 原 MySQL 监听进程仍是 PID 39656、端口 63234、原创建时间和完整命令不变，没有重启正式数据库。
- 正式 schema 为 `0029_review_retention`；45 张表仍在。43 张其他表及定义全列哈希不变，原复习表全部旧列投影不变，Alembic 只更新 revision。新增目的列非空、VARCHAR(16)、默认 remediation，旧记录不被改成留存检验。
- 前端切换使用冻结字节、先复制资源再原子替换 index；248 个旧资源全部保留，仍可支持已经打开的旧页面。当前 served 目录共 279 文件。
- 保留完整课程依据、原答案、逐点反馈和历史；待复核不等于答错，独立回忆草稿不等于通过。

产品说明与下一轮取舍见 `D:\event\vsummary\docs\cookie-learning-retention-20261122.md`。

## 2. 这一轮新增价值

1. 人工判题校准工具保留完整材料和成对样本，程序严格检查字段、原话证据、评分结构和版本，不代人签字。
2. 自愿隔天检验与补弱分开；留存安排绑定具体可靠作答和来源，来源或新作答变化会暂停旧安排，不自动换基线。
3. 结果页只突出一个恰当下一步：先复核、换情景、隔天检验或继续作答；次要内容按需展开而不裁掉全文。
4. 修复真实 320px 下 Markdown 代码块撑宽页面的根因，让共享 Markdown 自带布局约束，长原答支持换行。
5. 修复 Windows MySQL 启动器与监听子进程被当成两个数据库的安全检查问题；严格身份不明确时仍拒绝继续。

### 尚未完成的语义工作

人工校准包仍是待审状态：十一组、二十二份样本、三十四个人工字段尚未填写。59 个工具测试通过，只证明流程和结构，不证明已经校准 AI 的判题含义。没有人工金标准，没有发布模型正确率；本轮没有新增真实产品模型请求。

人工包：`D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1`。

## 3. 实际验收

| 类别 | 最新实际结果 | 边界 |
| --- | --- | --- |
| 前端全量 | 83 文件、1426/1426 | 包含定向回归，不重复加总 |
| 后端聚焦 | 9 模块、316/316 | SQLite / SQL 形状 / 模拟异常，不是全部后端全量 |
| 人工审阅工具 | 59/59 | 不等于人工审阅完成 |
| API→真实 JS 桥接 | 138 次内存 HTTP、777 个 Python 断言、113 个 JS 检查 | synthetic，十九个输入发布前未变 |
| 真实 Edge | R3 21/21，36.2s，重试 0 | 真实组件、内存 API；非静态网络 0、页面错误 0，不接正式数据/模型 |
| Windows 进程身份 | 28/28 | 无 SQL / 子进程 / socket / DPAPI 的纯离线反例 |
| 原备份 / 恢复工具 | 44/44、20/20 | 包含 Windows 只读身份检查及大量隔离模拟 |
| SQL 安全 / DDL / 前端推广门禁 | 16/16、33/33、25/25 | 独立离线门禁，不能冒充实际执行 |
| 真实隔离 MySQL | 45 表恢复、仅迁 29、15 契约通过 | RR 旧快照/新基线和 NOWAIT 实际交错；克隆已停止，夹具清理后全表哈希回原 |
| 正式 HTTP | 18 项通过、22 次 GET/HEAD、2.391s | live_sse_pacing 一项未覆盖：没有创造实时任务 |
| 正式留存验收 | 健康、课程库、学习续看、retention GET 4 项通过 | 当前留存队列为 0；未在正式库创建练习或模拟学生提交 |
| 独立交付快照 | 1164 payload 文件逐项哈希验证通过 | 只含源码、页面、选定证据；不是完整冷备 |

真实 Edge R1 曾有四个 320px 页面溢出失败，修复后 R3 全过；R1 原始失败记录仍保留。较早全量还出现旧 Framer 弹窗初始透明时立即断言可见的时序失败，最新全量通过，但没有改那项旧测试，也不声称该历史时序问题已被彻底修复。

主流程亲看了 14 张关键截图/裁图，独立审图额外覆盖桌面及部分窄屏。没有声称全部 34 张 R3 原图都逐张完成审美验收。已核实的非阻断细节：320px 统计标签「本次要点完整」末字单独换行，值得下一轮打磨；代码框内需要水平滚动不等于页面重新溢出。

本轮没有成功取得新的 Mobbin 参考图片，不把 metadata 或下载 timeout 描述成已学过案例。

## 4. 备份、演练和发布实录

| 阶段 | 实际结果 | 新 D 盘位置 |
| --- | --- | --- |
| 只读 guard | 45 表、全账号 nonterminal jobs=0；不是写入屏障 | `.cache\quality-tests\cookie-retention-20261122\source-guard-before-maintenance.json` |
| 关闭 API | 只停止已核对命令/创建时间/端口的 PID 37556；保留 MySQL | 同目录 `maintenance-api-stop.json` |
| SQL 备份 | 完整 dump 7,347,236 B，当前用户私有 ACL，临时明文 client.cnf 删除 | `D:\backups\vsummary\database-retention-20261122` |
| 隔离恢复演练 | 克隆独立端口 55573、独立随机密码、完整恢复 28 后迁 29、15 契约、全部夹具清理、克隆停止 | `D:\backups\vsummary\rehearsal-retention-20261122` |
| 正式增量迁移 | passed，43 表及原复习列不变，无假学生行 | `D:\backups\vsummary\production-retention-20261122\migration.json` |
| API 恢复 | 项目内 Python，PID 3564，隐藏窗口，健康 GET 200 | `.cache\quality-tests\cookie-retention-20261122\api-retention.stdout.log` / `.stderr.log` |
| 前端推广 | promoted、30 新资源、248 旧资源保留、原子 index 切换 | 同目录 `frontend-retention-promotion.json` |
| 正式只读验证 | 全部要求的 GET/HEAD 项通过；实时 SSE 未测 | 同目录 `production-http-final.json`、`production-retention-readonly-final.json` |
| 独立源码 / 页面 / 证据快照 | complete，逐项验算通过，当前用户私有 ACL | `D:\backups\vsummary\release-retention-20261122` |

表中 `.cache` 路径均以 `D:\event\vsummary` 为根，不是 C 盘。

快照 manifest SHA256：`7233d489047bcc0a8dcc0f50c86e1c541dd33b1301c4f1459af19bd6c2569708`。
SQL 备份 manifest SHA256：`9be1011e378393bb541198aa8b129e160772d11690f036d32796495e22a361ca`。
候选冻结文件 SHA256：`66b31466ad34e5518aff524d771b616f66bb180e186dba9db4a7f43003a15ab9`。

首次 guard 在产生 SQL 或停止服务之前因两个 mysqld PID 拒绝；修复只涉及共享进程识别工具，旧源码副本保留，四个 SQL helper、DDL helper 和前端推广 helper 的冻结 SHA 均未改。之后使用全新真实 guard，未重用失败产物。

维护中一条长启动命令和一条混合验证/记录命令被工具执行策略阻止，均未运行。已用短、显式、带 Hidden 的启动命令恢复一次 API，后续只读核验确认 PID 和端口；没有反复启动服务，也没有更改权限策略。这是工具执行门禁，不是产品 AI 拒答。

### 保全范围不能夸大

- 本轮 SQL 备份不含 Blob 原始字节、模型、运行时、配置、DPAPI 副本和外部媒体；本轮源码快照也不含这些，不替代此前冷备。
- D 盘同设备副本只是误操作回退，不代表防硬盘故障或异机恢复。
- 不能自动排除所有未知外部 SQL 客户端；维护确认和前后一致性校验不等于绝对写入屏障。
- 恢复旧 SQL 会回到备份时点，不能静默覆盖其后新增作答或安排。0029 禁止自动 downgrade；有问题优先保留 purpose-aware 后端回退 UI，再单独评审数据库回退。
- 交付文档在快照完成后编写，用于索引已验证证据，不改写快照 manifest 或旧 transfer / review-feedback 封存资料。

## 5. 依赖与工具位置

**本轮没有安装、下载或解压新依赖、模型、SDK 或运行时，也没有移动既有工具。** 下列均复用原有组件；字节数是所列路径的体积，不是新占用。

| 既有组件 | 用途 / 必需性 | 精确位置 | 核验体积 |
| --- | --- | --- | --- |
| Python 3.11.18 | 后端与质量工具必需，项目内置 | `D:\event\vsummary\runtime\python.exe` | exe 93,184 B；不冒充整个 Python 包体积 |
| MySQL 8.4.13 | 数据库必需，项目内置 | `D:\event\vsummary\runtime\mysql\bin\mysqld.exe` | exe 51,645,056 B；不冒充数据库目录体积 |
| Node 26.3.0 | 前端构建/测试时需要，既有系统安装 | `C:\Program Files\nodejs\node.exe` | exe 102,592,328 B；本轮未安装或迁移 |
| Edge 158.0.4370.33 | 真实浏览器验收，非业务运行依赖，既有系统应用 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | exe 5,316,936 B；本轮未安装或迁移 |
| Pillow 13.0.0 | 截图裁图检查，非业务运行依赖，既有 Python 包 | `D:\event\vsummary\runtime\Lib\site-packages\PIL` | 141 文件、15,436,081 B；本轮未安装 |

程序、数据、缓存必须分别核对。正式 SQL 实际变量已 SELECT 确认：

- datadir：`D:\event\vsummary\.vsummary\mysql\data`。
- tmpdir：`D:\event\vsummary\.cache\tmp`。
- log_error：`D:\event\vsummary\.vsummary\mysql\logs\mysqld.err`。
- binlog：`D:\event\vsummary\.vsummary\mysql\data\binlog`。
- 模型、媒体和运行缓存的正式路径也通过现有 `/api/storage` GET 验证为非 C；没有为了本轮验证重新下载模型。
- 项目安装/运行时的 Python、包管理、HF、Torch、CUDA、Triton、Numba 等支持的缓存仍受非系统盘检查控制。工具临时目录在 D。

没有进行整盘 C 增长归因，不能声称 Windows、既有系统应用和 Codex 自身绝对不写系统盘。

## 6. 本轮新增 / 更新的第一方工具

这些是代码与质量辅助文件，不是额外安装的第三方依赖。版本为本轮 `2026-11-22`；运行时复用上述 D 盘 Python。

| 名称 | 必需性 | 精确位置 | 文件体积 |
| --- | --- | --- | --- |
| 人工审阅 CLI | 人工校准流程所需，非日常服务必需 | `D:\event\vsummary\tools\practice_semantic_review.py` | 36,424 B |
| 人工审阅回归 | 开发测试 | `D:\event\vsummary\tests\test_practice_semantic_review.py` | 30,762 B |
| 共享备份工具更新 | 安全维护需要；原工具未另装 | `D:\event\vsummary\tools\workspace_backup.py` | 当前文件 73,452 B，不是全部本轮新增字节 |
| MySQL 身份回归 | 开发测试 | `D:\event\vsummary\tests\test_mysql_process_identity.py` | 12,406 B |
| SQL 安全基础 | 本次受控迁移辅助 | `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\retention_database_safety.py` | 19,885 B |
| 只读 guard / SQL backup | 本次受控迁移辅助 | 同根 `prepare-retention-database.py` | 14,777 B |
| 隔离恢复与契约演练 | 本次受控迁移辅助 | 同根 `rehearse-retention-database.py` | 16,088 B |
| 正式增量 DDL 门禁 | 本次受控迁移辅助 | 同根 `apply-retention-database.py` | 11,958 B |
| 冻结前端推广门禁 | 本次受控发布辅助 | 同根 `promote-retention-frontend.py` | 11,261 B |
| 正式只读留存核验 | 本次验收辅助 | 同根 `inspect-final-retention-release.py` | 5,099 B |
| 独立交付快照 | 本次封存辅助 | 同根 `capture-retention-release-snapshot.py` | 7,359 B |

「同根」指 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122`。其他测试、夹具与门禁日志的完整文件清单/体积/哈希见已验算的 `D:\backups\vsummary\release-retention-20261122\manifest.json`。

### 新产物目录体积

| 目录 | 用途 | 核验体积 |
| --- | --- | --- |
| `D:\backups\vsummary\database-retention-20261122` | 敏感 SQL 回退备份 | 3 文件、7,664,251 B |
| `D:\backups\vsummary\rehearsal-retention-20261122` | 已停止的自有隔离恢复演练 | 220 文件、250,865,144 B |
| `D:\backups\vsummary\production-retention-20261122` | 正式迁移前后证据与收据 | 4 文件、304,537 B |
| `D:\backups\vsummary\release-retention-20261122` | 源码 / 页面 / 选定证据，不是冷备 | 1,166 文件、36,238,253 B，含 manifest；payload 36,009,734 B |
| `D:\event\vsummary\.cache\build\cookie-retention-20261122\candidate-final` | 冻结候选 | 103 文件、3,465,190 B |
| `D:\event\vsummary\.cache\build\cookie-retention-20261122\frontend-before-retention` | 原前端资源快照 | 249 文件、11,260,453 B |
| `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122` | 本轮测试、失败证据、模拟夹具、日志 | 12:50 核验 264 文件、81,216,153 B；运行日志可继续增长 |
| `D:\event\vsummary\.cache\ui-ref\cookie-retention-20261122` | 截图及检查裁图 | 69 文件、22,384,855 B |

这些是有用途的 D 盘证据和一次演练，不是重复下载的模型。未擅自删除旧失败记录或搬移既有数据；也未添加全局包、系统服务或开机自启。

## 7. 下一轮明确优先级

**P0 用户纠错闭环**：报告题目、参考答案或评分疑问，绑定原题、具体作答、来源版本及用户理由；待核对 / 确认 / 驳回可追踪，修正生成新版本而不是覆盖旧成绩。AI 复核不等于持久化异议入口。

**P1 学习证据时间线**：以稳定知识目标串联首次作答、换情景应用和延迟后的实际提交；读过、草稿、一次讲清、迁移、隔天仍讲清、待复核分别呈现，不做虚构掌握率。

**P2 应用内完整备份向导**：先只读核路径、容量、物理设备和版本，再明确非 C 目标；恢复默认全新目录演练，不一键覆盖。学习包导出不是完整备份。

前端继续沿用户新版风格微调内容层级、窄屏统计标签和次要操作；不把「变得高级」误解成再套一层卡片或粗暴大换血。

## 简短教学

- **是什么**：教育技术的学习闭环（learning feedback loop），包含可靠反馈、纠错、再练与延迟检验。界面按需展示叫渐进披露（progressive disclosure），不是删除详细内容。
- **为什么**：答对一次不代表隔天还记得；多个按钮同时抢注意力会让下一步不清楚；没有可追踪纠错就无法积累判题质量证据。
- **通常怎么做**：先建立可靠判题与版本依据，再收集真实学习证据，最后增加提醒和统计，而不是先造漂亮百分比。
- **下次怎么描述**：「请按学习闭环审查产品，分别验证判题正确性、学习证据和下一步操作成本；保留全文与历史，不用不可靠掌握率。」
