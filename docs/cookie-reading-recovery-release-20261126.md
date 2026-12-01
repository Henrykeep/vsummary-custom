# cookie 摘录恢复与发布核验 — 2026-11-26

## 范围与边界

接续「没做完就继续做好」：完成摘录保存冲突后的恢复路径，并核对前后端实际发布状态。保留既有视觉结构、真实课程、练习、作答、设置和待同步学习记录，不重新生成内容、不调用付费 AI、不削减模型输入。

2026-11-26 20:50（Asia/Shanghai）已完成后端重启。旧 API PID 9492 使用其隐藏控制台的 `CTRL_C_EVENT` 退出，启动时间原为 2026-11-25 19:18:29；确认 HTTP `4173` 和旧 MySQL `49919` 都释放后，才通过现有隐藏启动脚本启动新进程。新 API 为 PID 32540，启动时间 2026-11-26 20:50:30，受管 MySQL 使用新端口 `52951`。旧 MySQL 与 API 共用该隐藏控制台，没有留下 `Normal shutdown` 日志；新实例启动时完成 `XA crash recovery`，随后健康检查和真实课程读取均正常。重启前数据库逻辑备份仍位于 `D:\backups\vsummary\cookie-backend-20261126-r1`。

**后端摘录首尾空白保真修复已加载。** 重启完成后健康接口、线上校验探针、相关后端回归、静态入口和真实 Edge 页面加载均已复核。

## 摘录保存冲突恢复

- 永久的 `reading_mark_conflict` 不再被描述成不断点击重试即可恢复的临时网络故障。
- 保留原始选段、原保存请求和原请求标识；同一个冲突操作禁止重复保存，也不静默更换标识来新增记录。
- 提供「查看已保存记录」，先核对是否已经保存；读取失败、入口拒绝、关闭弹窗不假装成功。
- 临时断网仍保留原请求，可用同一个标识重试。
- 显式关闭后重新选择，才建立新的保存操作；切换课程、身份或正文后，旧请求的迟到异常不能影响新选段。
- 常驻「摘录与书签」入口与冲突提示中的入口一致，核对已保存记录时不清空未确认选段。
- 弹窗开启时，背景浮条暂停显示和交互，Alt + Enter 不再抢走弹窗焦点；Escape 不再顺带丢弃背景选段。基于既有 focus-trap 栈判断顶层归属，不用固定 z-index 猜测。
- 分栏阅读时只显示当前阅读栏的选段操作，另一栏的未决请求继续保留；可切回正文或其摘录入口核对。保存请求未返回就切到另一栏，迟到的 409 也不能让两个浮条重新堆叠。
- 上述修复增加真实 Provider、ReadingPane、概括正文、记录弹窗和嵌套确认框的集成测试，不以单独 hook／自制弹窗 fixture 通过替代实际组件集成。

## 后端测试与安全备份

- 完整隔离后端测试：1529 项通过，0 失败、0 错误、0 跳过。测试耗时 143.091 秒，包含发现阶段 149.23 秒。
- runner 审计：网络、受保护文件写入、非白名单子进程违规均为 0。测试不接触生产课程数据库。
- 发布前只读核验：48 张 InnoDB 表、迁移版本 `0030_practice_issues` 与当前源码一致；当时没有活动／排队任务和待投递 outbox。
- 已备份数据库、配置、加密凭证和当时磁盘上的源码／前端构建。数据库是单事务逻辑备份，不复制运行中的物理库，不复制大体积视频／模型。
- 数据库备份核验 48 个建表声明和完成标记；源码归档 CRC 验证通过。备份目录仅当前 Windows 用户和 SYSTEM 可访问；备份所用临时明文 MySQL 客户端配置已移除。
- 此备份不等于重建旧进程已加载的 Python 模块；不能保证回滚到一个未保存源码快照的历史运行环境。

备份位置：`D:\backups\vsummary\cookie-backend-20261126-r1`，6 个文件，共 12058964 字节。

| 文件 | 用途 | 大小（字节） |
| --- | --- | ---: |
| `database.sql` | 必需的生产数据逻辑备份 | 8852878 |
| `current-source-and-frontend.zip` | 本轮操作前的磁盘源码与前端快照 | 3199880 |
| `configuration\.env` | 本地运行配置，不公开内容 | 3636 |
| `configuration\config\settings.toml` | 应用配置，不公开内容 | 2046 |
| `configuration\.vsummary\mysql\vsummary_app.dpapi` | 原有加密凭证副本 | 430 |
| `configuration\.vsummary\mysql\runtime.json` | 原有数据库连接元数据 | 94 |

后端源码的新行为先经过离线真实路由验证：原始 quote 长度 4001，末尾含 4000 个空格时，新规则拒绝超长，而旧规则会先 trim。重启前的旧服务只报告 `body.mutation_id / uuid_parsing`。新 PID 32540 启动后，使用有效 UUID 和不存在的合成课程路径重新探针，接口在业务创建前返回 `422`，错误为 `body.quote / string_too_long`；摘录总数仍为 0，未写入真实或合成记录。正常 HTTP 请求日志仍由应用写到 D 盘。

## 前端发布方法

正式发布不再直接清空服务正在读取的 dist：先在 D 盘单独构建候选，核验后追加内容哈希命名的静态资源，最后同卷原子替换入口 HTML，并保留旧入口供失败恢复。

最开始的一次默认构建已经清除了前一版资源；最终发布使用本轮可信归档补回缺失的上一版资源，只补不存在且内容已核验的文件，不覆盖同名不同内容。不承诺更早且没有备份的任意历史版本均被恢复，也不把已经发生的 404 描述为没有发生。

任务本地发布脚本：`D:\event\vsummary\.cache\deploy\backend-20261126-r1\publish_frontend.ps1`。脚本限定工作区／备份目录、拒绝 reparse 路径和资源名碰撞；资源写入临时文件并核验后才暴露最终 URL。只访问本机地址、禁用代理且设置 15 秒单请求超时，不执行后端启停、数据库迁移或依赖安装。

## 依赖与磁盘

本轮没有安装、下载或升级依赖、模型、运行时、数据库、浏览器或系统服务。

- Node.js 26.3.0：复用原有 `C:\Program Files\nodejs\node.exe`，并非本轮安装；未擅自迁移。
- Python 3.11.18：复用 `D:\event\vsummary\runtime\python.exe`。
- MySQL 8.4.13：复用 `D:\event\vsummary\runtime\mysql`；数据目录仍为 `D:\event\vsummary\.vsummary\mysql\data`，临时目录为 `D:\event\vsummary\.cache\tmp`。
- 前端依赖：复用 `D:\event\vsummary\src\frontend\node_modules`，无新增包。
- 本轮命令临时目录：`D:\event\vsummary\.cache\tmp`；npm 缓存目标：`D:\cache\npm`。
- 发布预检、备份核验记录、任务本地辅助脚本：`D:\event\vsummary\.cache\deploy\backend-20261126-r1`。
- 测试日志：`D:\event\vsummary\.cache\tests\reading-conflict-*-20261126.log`。

未主动在 C 盘安装或创建项目大文件；没有全程监控操作系统、浏览器宿主和其他应用的所有写入，不能声称 C 盘绝对没有变化。

## 最终验收

### 测试与前端发布完成

- 最终全量前端：130 文件、2551 项通过，耗时 39.03 秒。日志：`D:\event\vsummary\.cache\tests\reading-conflict-final-full-20261126.log`。
- 本轮新增 30 项测试：冲突恢复 15 项、真实阅读页面集成 13 项、focus-trap 只读订阅 2 项。最后相关回归 12 文件、176 项通过。
- workspace-ui 边界检查、生产候选构建、修改的两份 JS 语法检查及限定范围的 `git diff --check` 通过。保留既有 Browserslist、LangGraph deprecation 和主包超过 500 kB 提示，未为消除提示升级依赖。
- 正式入口：`index-a6xm4Nsa.js`，913068 字节，SHA-256：`1286b77b0d011dfed9b4c2ae3f2d74ed319827ac79c078bd3584671b9185bd7a`。
- 发布脚本逐一核对 111 个候选文件的 HTTP 响应字节与 SHA-256，并检查 JS／CSS MIME。原有 110 个资源保留不变，补回备份中的 35 个缺失资源，新增 31 个本次构建资源。没有删除旧资源。
- 新候选的资源文件新增量为 1884357 字节，恢复上一版资源 1747537 字节；不是依赖安装或模型下载。
- 入口 HTML 已原子替换；上一个入口保存在 `D:\event\vsummary\.cache\deploy\backend-20261126-r1\previous-index.html`。完整发布回执在同目录 `frontend-publication.json`。

### 真实浏览器验收

- 发布前已打开的旧页面，在发布后未刷新就能打开知识卡片；本轮观察未出现资源缺失白屏。随后刷新确认 DOM 入口为最终 `index-a6xm4Nsa.js`。
- 真实课程拖选文字后出现操作浮条，Alt + Enter 焦点到「保存摘录」。没有点击真实保存。
- 从全局入口打开摘录弹窗，原浮条仍保留但 `aria-hidden=true`、opacity 为 0，无法盖住弹窗；Alt + Enter 焦点仍在弹窗内。
- Escape 关闭弹窗后，原 quote 与浮条恢复；再次 Alt + Enter 可回到选段按钮，再按 Escape 明确关闭选段。
- 完整走过教学示例的「选中示例 → 保存示例 → 回看原文」；该示例不写课程。最终版再次核对帮助入口可见且可打开。
- 390×844 窄屏下，弹窗宽 358、页面宽 390，没有文档横向溢出；结束后恢复 1280 宽桌面视口。此为视口模拟，不冒充手机实机验证。
- 浏览器捕获的控制台 error 列表为空。视口恢复后的首次点击出现一次 CUA 元素定位失效，刷新页面状态后再次点击成功；未将工具定位失败伪报为应用 JavaScript 错误。
- 409 与双栏未决请求使用合成隔离测试验证；没有为了造冲突而篡改真实账号、存储或保存请求。未实际删除课程、摘录，未提交练习、改期或调用付费 AI。
- 只读数据库复核时，课程、正文、练习、作答和摘录行数不变；学习进度 mutation 从 178 到 181。正常浏览器阅读会按应用机制记录位置，不能称完全无生产状态变化，也不能仅凭行数相同声称逐字段全部未变。后续浏览器验收仍可能产生正常学习位置记录。

截图目录：`D:\event\vsummary\.cache\ui-ref\reading-recovery-20261126`，3 张 JPEG，共 165868 字节。`desktop-modal.jpg` 展示弹窗前不再叠加背景浮条；`narrow-modal.jpg` 为窄屏；`final-reading-guide.jpg` 为最终引导。

### 后端加载与重启验收

2026-11-26 20:50（Asia/Shanghai）完成重启并核验：旧 PID 9492 退出，旧 `4173`／`49919` 监听均关闭；新 PID 32540 启动，`/api/health` 返回 `{"status":"ok"}`，MySQL 在新端口 `52951` 上完成 `XA crash recovery` 并正常启动。重启前后均没有排队或执行中任务。不能把这次退出描述为旧 MySQL 已通过 SQL 平滑停机；当前服务和数据读取正常，且重启前已有逻辑数据库备份。

线上 quote 探针返回 `422 body.quote / string_too_long`，证明新契约已在运行服务加载；`/api/learning/reading-marks` 仍为 0 项，说明探针未写入数据。相关 `unittest` 30 项通过。已发布入口仍为 `index-a6xm4Nsa.js`，913068 字节，SHA-256 为 `1286b77b0d011dfed9b4c2ae3f2d74ed319827ac79c078bd3584671b9185bd7a`。真实 Edge 无头页面加载到真实课程数据，控制台错误、页面异常和失败资源请求均为 0。最终状态记录为 `D:\event\vsummary\.cache\deploy\backend-20261126-r1\final-release-state.json`。

本次启动日志为 `D:\event\vsummary\logs\server-20261126-205030.out.log` 和 `D:\event\vsummary\logs\server-20261126-205030.err.log`。启动脚本固定 8 秒的首次探测早于实际约 19 秒的就绪时间，曾返回一次连接失败误报；进程没有因此被重复启动，后续健康接口和完整加载检查均通过。任务本地启动辅助脚本已改为轮询就绪，状态不会再把“仍在迁移”误判为启动失败。

### 产物位置与大小

| 项目 | 类型／用途 | 绝对位置 | 大小（字节） |
| --- | --- | --- | ---: |
| 已发布前端，177 文件 | 必需；含保留旧版本资源 | `D:\event\vsummary\src\frontend\dist` | 7337873 |
| workspace-ui 构建，35 文件 | 必需；现有包构建产物 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 3022722 |
| 独立候选，111 文件 | 发布校验／恢复证据，不是第二个运行服务 | `D:\event\vsummary\.cache\deploy\backend-20261126-r1\frontend` | 3708419 |
| 备份辅助脚本 | 任务本地工具，未安装到系统 | `D:\event\vsummary\.cache\deploy\backend-20261126-r1\deployment_snapshot.py` | 10219 |
| 前端发布辅助脚本 | 任务本地工具，未安装到系统 | `D:\event\vsummary\.cache\deploy\backend-20261126-r1\publish_frontend.ps1` | 10308 |
| 全量后端日志 | 可选测试证据 | `D:\event\vsummary\.cache\deploy\backend-20261126-r1\backend-release-regression.log` | 26048 |
| 前端发布回执 | 可选逐文件 HTTP 校验证据 | `D:\event\vsummary\.cache\deploy\backend-20261126-r1\frontend-publication.json` | 27892 |
| 本轮匹配命名的前端日志，17 文件 | 可选红绿／构建／回归证据 | `D:\event\vsummary\.cache\tests` | 98864 |
| 冲突恢复测试 | 项目测试源码，非依赖 | `D:\event\vsummary\tests\frontend\workspace-reading-conflict-recovery.test.jsx` | 18270 |
| 真实页面集成测试 | 项目测试源码，非依赖 | `D:\event\vsummary\tests\frontend\workspace-reading-pane-conflict-integration.test.jsx` | 24659 |
| 弹层订阅测试 | 项目测试源码，非依赖 | `D:\event\vsummary\tests\frontend\workspace-focus-trap-interaction.test.jsx` | 5739 |

以上构建目录数值为最终目录总大小，不冒充本轮净增长；备份大小另见前文。没有主动向 C 盘新增依赖。
