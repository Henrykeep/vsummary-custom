# cookie：本人核对记录发布记录（2026-11-22）

## 当前发布状态

本人核对记录的后端与前端已正式部署，服务地址为 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。本文件区分产品部署、隔离测试与正式环境验收；不能因为页面可打开就称整个发布已验收完成。

- 正式前端入口：`/assets/index-88KFQT3r.js`。
- 入口原始响应为 839,360 B；独立 HTTP 检查实测 gzip 为 243,141 B，解压后的内容哈希一致。
- 正式 API PID 为 38404，启动身份时间为 `2026-11-22T06:59:04.5994280Z`。进程身份以 PID、精确创建时间、可执行路径和命令行共同核对，不能只看端口。
- 正式数据库版本为 `0030_practice_issues`，共 48 张表。原 MySQL 工作进程未重启。
- 我方浏览器验收痕迹已精确清理；修正防线后的正式浏览器验收、关闭后全表复核与独立服务器日志检查均已通过。源码与证据快照另以独立清单和回执验证，不用浏览器通过状态代替快照完成证明。

## 交付了什么

在单题结果旁增加「有疑问」，保存本人对题目表达、参考答案或本次评阅的具体疑问。保留当时原题、原作答、原评阅、来源版本与后续记录历史，便于回看依据，而不是反复生成不同题目。

这不是教师审核、平台申诉、模型重新评阅或自动改分。创建、阅读、补充、关闭或重新打开核对记录均不调用模型，也不自动改变成绩或复习资格。

### 可靠性与隐私

- 记录按本人、工作区及确切课程／课节／题集／题目／作答限定，不能将别人的私有理由拼入公共数据。
- 未答题的参考答案、评分细则与来源正文继续遮蔽；已评阅后才展示本题可见的完整原始证据。
- 用唯一请求编号识别重复提交；断网后的未知结果先核对原请求是否受理，不盲目创建第二条记录。
- 用版本比较处理并发修改，避免后提交的旧状态覆盖新修改。
- 切换账号、课程、课节、题集或作答时，旧请求不得回填到新上下文。
- 原评阅中的有限异常分数保持原值并提示，不裁剪成看似合理的分数。
- 新增 `practice_issues`、`practice_issue_events`、`practice_issue_receipts` 三张表；对应私有副本和受理记录随相关学习记录删除。

主要源码：

- `D:\event\vsummary\src\backend\video_summary\practice\issue_service.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\practice_issue_repository.py`
- `D:\event\vsummary\src\backend\api\routes\practice_issues.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\migrations\versions\0030_practice_issues.py`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\usePracticeIssues.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\PracticeIssuePanel.jsx`

## 已验证的范围

### 程序与隔离浏览器

- 前端最新全量：85 个测试文件，1491/1491 通过。
- 练习相关后端：419/419；邻接回归：177/177。
- 专用本人核对记录契约：后端 42/42，前端 59/59。
- API 到真实 JavaScript 客户端的契约重放，以及隔离 Edge 第二轮 26/26 通过；使用合成数据和模拟模型，不是正式用户数据的写入测试。
- 独立正式 HTTP 检查：18 项通过，1 项未覆盖（实时 SSE 节奏）；共 22 次 GET/HEAD，不创建处理任务。

保留最初前端弹窗动画时序断言失败和后续复测证据，不把后续通过说成已根治旧时序问题。正式浏览器的新验收脚本与隔离产品测试分别计数，不能混为同一次验收。

### 数据库迁移与前端推广

正式 SQL 备份后，先在独立 MySQL 克隆里完整恢复，进行迁移与真实并发契约验证，再精确清理演练夹具、核对原表内容及定义。克隆已停止；不是在正式库里生成测试题或清空用户记录。

正式升级由版本 29 到 30；当时 44 张原业务表内容与 45 张原表定义不变，三张新表为空。新的只读观测回执 `source-schema30-readonly-v2.json` 是前端推广所绑定的历史基线，不能用后来的变化替换它。

前端推广保留旧哈希资源，只增新资源并原子替换 `index.html`。旧页面已加载的资源继续可访问；独立旧前端副本保留，不通过覆盖回滚目录来制造成功。

## 验收事故及恢复边界

### 原正式浏览器 v2 的只读结论已撤销

原脚本的页面交互检查通过，但它只依靠 Playwright 网络路由拦截写请求。关闭页面时，产品正常的 `pagehide`／隐藏事件触发学习位置的 `keepalive` 自动保存，而 Playwright 在关闭阶段可能跳过路由处理器。

服务器独立日志记录了三次成功 PUT，都是相同请求编号的幂等重放。实际只新增一条学习位置和一条对应受理记录，不是三份重复数据。

只读 SQL 诊断实测：只有 `learning_progress`、`learning_progress_mutations` 两张表各从 0 行变成 1 行；其余 46 张表内容及全部 48 张表定义与历史基线一致。原课程、答案和成绩未改变。这一结论来自全表比较，不是仅凭界面猜测。

原浏览器报告、失败的最终只读检查日志、服务器请求记录、测试配置和后续推翻报告全部保留。原 v2 报告中的通过状态不能继续作为「正式库零写入」证据。

### 新防线与精确恢复原则

新防线在应用代码运行之前检查当前窗口的 `fetch`、XHR 和 `sendBeacon`，禁止非 GET/HEAD 请求到达原生网络 API；同时保留原网络路由门禁。有效方法以原生 `Request` 规范化的结果为准，不将 PUT 改写成 GET。

隔离第一轮已在实际合成 HTTP 服务器复现旧路由方案的关闭期漏写，新防线下没有收到写请求；但该轮整体仍失败，因为 Edge 强制关闭整个浏览器上下文没有触发所要求的原生生命周期正控。失败结果不修改成通过。原生 `page.close` 的隐藏与 `pagehide` 事件则有真实 GET 标记证明执行。

后续验证须以服务器收到的方法为准，而不是只数页面内的拦截日志；关闭后等待排空，再独立核对正式日志和全表内容。页面绑定在关闭时可能丢失，仅作为补充证据。该防线针对受信任产品代码的当前窗口网络 API，不是恶意 JavaScript 或整个操作系统的网络沙箱。

隔离第二轮真实合成服务器验证共 49 项通过：旧方案复现 6 次 PUT 和 4 次 POST；新防线场景收到的写请求为 0。原生 `page.close` 的隐藏与 `pagehide` GET 标记实际到达服务器，包括关闭返回后的流量；强制 `context.close` 没有产生原生生命周期事件，因此没有把显式预关闭正控冒充该场景的原生事件。两个独立尝试及失败原因均保留。

恢复只允许删除已独立证明由本次测试创建的确切一行学习位置及其对应受理记录。执行前锁定完整行值、请求编号、版本、时间和作用域；同一事务内必须证明删除后的全部 48 张表内容与定义回到原历史基线才提交。出现额外变化就中止，不清表、不覆盖原库、不接受新变化为基线。

精确清理工具第一轮也在数据库操作之前被安全检查中止：`prepared` 阶段失败，没有开始数据库事务、DELETE 或 COMMIT。另一个只读探针确认全部原始文件、数据库源输入与完整发布源码／依赖指纹均通过；真正错误是检查工具要求的专用 `tmp` 目录尚未创建。

根因是初始化顺序：底层调用先检查子进程工作目录存在，再求值负责创建该临时目录的环境参数，因此创建操作来不及执行。新独立 v2 工具将在私有父目录保护后显式初始化 D 盘临时目录，再做主机身份检查；不修改旧工具或失败目录，也不放宽行值、全表、来源或提交边界检查。该修复与后续实际恢复仍须单独验收，不能把只读诊断通过说成数据已清理。

独立 v2 修复随后完成 42/42 离线回归及独立静态审查：原 34 项事务测试保持，另 8 项用真实初始化方法与内存文件系统覆盖目录保护、临时目录初始化和失败停止。正式受控执行于 `2026-11-22T09:27:23.243920+00:00` 完成，退出码为 0。

实际恢复只执行了一条绑定全部 23 个父／子字段的父行 DELETE，影响父行 1 条，由原外键级联删除对应受理记录 1 条。提交前的全 48 张表、提交后的独立只读连接及再次读取均精确等于原历史 v2；原有用户记录变更为 0、DDL 为 0、模型调用为 0，API 与 MySQL 均未停止或重启。恢复回执 seal 为 `ba14d33a746f6adfb819e3f41b6096c8bcaa3f0719b6659bfebd9ebe8cbff8e5`。独立审查重算回执、所有子证据 seal 和 sidecar、完整行指纹及全表比较，确认不是接受一个新的宽松基线。

### 修正后的正式验收

正式 v3 浏览器在 `2026-11-22T09:33:44.650Z` 至 `2026-11-22T09:34:12.536Z` 实际运行，使用原推广绑定和未经修改的 v3 防线。1440、390、320 三种宽度共 55 项检查通过、27 张截图；页面错误、控制台错误及非策略网络失败均为 0，浏览器已关闭。

页面防线记录到 20 次预期后台非读取尝试：14 次学习位置 PUT、3 次 context／usage POST、3 次 session／recover POST，均在进入原生网络 API 前被阻止。正式库没有为了验收创建题目、作答或核对记录，因此三种宽度只覆盖了真实空核对列表，详情路径明确未覆盖；详情、创建和并发契约来自隔离环境，不冒充正式写入测试。

关闭后重新运行原冻结 SQL 检查工具。前后独立回执的完整 48 张表内容、定义与来源身份均等于原历史 v2。另一个仅读取既有文件的检查工具对照服务器日志：由测试前 SQL 观测至关闭后 SQL 观测的窗口内有 196 个已完成 GET/HEAD，包含真实前端入口和本人核对列表正控，已完成非 GET/HEAD 为 0。独立 audit seal 为 `8e7ea0a172357ab169fa728e13eb92565032b253e8f7292d839f54d29972aba4`。

这仍是有时间边界的观测，不排除未来其他客户端写入；服务器完成日志不等于所有未完成请求的完整抓包。页面截图中的「待同步」或 `ERR_BLOCKED_BY_CLIENT` 来自本次有意禁止保存的验收策略，不能用它声称普通使用没有提示，也不能为消除验收提示修改正常保存行为。原 v2 的只读结论始终保持撤销。

## 文件位置与空间

本轮没有新增依赖、运行时或模型，没有真实产品模型请求。以下是本轮组件与产物的位置，不是整个磁盘的新增占用统计：

| 内容 | 位置 | 用途及已记录大小 |
| --- | --- | --- |
| 候选前端 | `D:\event\vsummary\src\frontend\dist-practice-issues-20261122-v1` | 新构建，103 文件，3,507,683 B |
| 独立旧前端 | `D:\backups\vsummary\frontend-before-practice-issues-20261122-v1` | 回退副本，目录实测 281 文件，12,978,785 B；其中旧有效负载 279 文件，12,928,973 B |
| 正式 SQL 备份 | `D:\backups\vsummary\database-practice-issues-20261122-v1` | 恢复依据，3 文件，7,666,181 B |
| 独立迁移克隆 | `D:\backups\vsummary\rehearsal-practice-issues-20261122-v1` | 已停止的演练环境，已记录 224 文件、252,036,074 B |
| 正式迁移回执 | `D:\backups\vsummary\production-practice-issues-20261122-v1` | 升级前后原始观测与迁移结果，4 文件，233,913 B |
| 测试与验收证据 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1` | 本次收尾观测实测 5,446 文件，203,043,070 B；包含保留的失败证据及浏览器测试配置，不是新依赖 |
| 精确恢复证据 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\owned-smoke-progress-cleanup-v2` | 18 文件，610,844 B；包含在上述证据目录内，不重复相加 |
| 正式 v3 浏览器证据 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\deployment\run-2026-11-22T09-33-43.040Z-ae34d334` | 260 文件，20,782,188 B；含 D 盘测试 profile，包含在上述证据目录内 |
| 可选设计参考 | `D:\event\vsummary\.cache\ui-ref\cookie-practice-inbox-20261122-v1\mobbin` | 同一 Duolingo 流程的两张 JPEG 及两个响应头文件，共 4 文件，203,970 B；图片本体为 81,777 B 和 118,548 B |
| 新临时文件 | `D:\event\vsummary\.cache\tmp` | 当前验证命令的 TEMP/TMP/TMPDIR |
| 复用 Python | `D:\event\vsummary\runtime\python.exe` | 既有项目运行时，未重新安装 |
| 复用 Node.js | `C:\Program Files\nodejs\node.exe` | 既有 26.3.0，未新增或迁移；复用它不代表全机没有 C 盘写入 |
| 复用 Edge | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | 既有 158.0.4370.33，测试配置与缓存明确放在 D 盘 |

未迁移用户原有的 C 盘临时目录或既有应用。不能把项目数据位置检查说成全机 C 盘审计。

以上大小是各目录在收尾观测时的逻辑文件字节数，不是全磁盘差分或 NTFS 实际分配空间。测试证据与其子目录存在包含关系。源码／证据快照只复制源码、正式与旧前端及明确选定的证据，不复制运行时、依赖文件、模型、媒体、整个浏览器 profile 或凭据。它不是完整冷备份，也不能防同一物理磁盘损坏；实际完成与大小以独立清单及回执为准。

快照第一次尝试在 `D:\backups\vsummary\release-practice-issues-20261122-v1.partial` 遇到超过旧 Windows 路径长度边界的证据文件名：完整目标 264 个字符，文件创建失败，未发布最终目录。失败部分 63 文件、4,944,146 B 及执行日志保留，不把它当完整备份。为保留全部证据而不是删掉长文件，第二次尝试只将目标缩短为 `D:\backups\vsummary\pi-v2`，回执为测试目录下 `release\source-release-snapshot-v2.json`；原冻结工具字节、复制结构、全部选证据、哈希与权限检查均保持。预检新 `.partial` 下最长选证据路径为 234 个字符，未改变系统长路径策略。第二次是否完成仍须检查其真实清单与逐文件副本，不以路径预检代替完成证明。

## 关键证据入口

- 正式迁移：`D:\backups\vsummary\production-practice-issues-20261122-v1\migration.json`
- 历史推广基线：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\source-schema30-readonly-v2.json`
- 前端推广：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\release\frontend-promotion.json`
- 新前端只读 HTTP：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\deployment\release-http-new-frontend-v1.json`
- 正式浏览器 v2 只读结论撤销：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\deployment\smoke-v2-env-r2-readonly-audit-v2.json`
- 实际 SQL 差异：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\progress-drift-readonly-v1\diagnostic.json`
- 首轮精确清理提前中止：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\owned-smoke-progress-cleanup-v1\failed.json`
- 不连接数据库的根因诊断：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\owned-cleanup-preflight-diagnostic-v1.log`
- 精确恢复成功：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\owned-smoke-progress-cleanup-v2\receipt.json`
- 正式 v3 前后独立 SQL：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\source-schema30-readonly-final-v2.json`、`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\database\source-schema30-readonly-final-v3.json`
- 正式 v3 浏览器：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\deployment\run-2026-11-22T09-33-43.040Z-ae34d334\read-only-smoke-report.json`
- 独立服务器与 SQL 对照：`D:\event\vsummary\.cache\quality-tests\cookie-practice-issues-20261122-v1\deployment\run-2026-11-22T09-33-43.040Z-ae34d334\independent-server-sql-audit-v1.json`

源码快照必须继续绑定原历史 `source-schema30-readonly-v2.json`，新的前后回执仅作为追加证据，不能替换前端推广的原绑定。快照存在性、清单 seal 和每个独立副本字节必须另外核对，不预写未执行步骤成功。

## 下一阶段与教学

下一阶段取舍见 `D:\event\vsummary\docs\cookie-practice-issues-and-roadmap-20261122.md`。优先把学习证据、待核对入口与可返回的位置连成闭环；不靠重复堆按钮、粗暴截掉课程或生成更长的文字冒充质量。

目前没有人工审定的模型正确率。程序契约、合成浏览器和数据库恢复演练不能替代真实题目严谨性、内容覆盖度或学习效果的人工校准。

- **发布验收（Release verification）**：确认功能不仅能打开，还不会影响旧数据。
- **幂等（Idempotency）**：同一个请求重试多次，系统只受理一次，避免断网重试制造重复记录。
- **事务（Transaction）**：把一组检查和修改放在一起，要么全部满足条件后提交，要么撤回，避免只恢复一半。

下次排查可以说：「请检查关闭页面后的自动保存、重复请求的幂等性，以及测试前后全表数据和定义是否一致。」
