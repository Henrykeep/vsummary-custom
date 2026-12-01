# cookie 学习迁移对照：实现、发布与下一优先级

这是软件产品体验与教育技术优化。目标是「判断可靠、换情景会用、过几天还记得」，而不是堆更多题型、卡片或按钮。本轮交付第二部分的可解释入口，但不把展示作答当成学习效果已经得到证明。

## 已发布的结果

- 2026-11-22 09:56:08（Asia/Shanghai）原子推广前端；入口由 `/assets/index-CGb0w-v5.js` 变为 `/assets/index-DoMCUTJ0.js`。
- 地址为 `http://127.0.0.1:4173/`。09:56:19 新 API 已健康，PID 从 9116 替换为 37556；MySQL PID 39656、创建时间、63234 端口及 `D:\event\vsummary\.vsummary\mysql\data` 保持不变。
- 增加结果页「学习迁移对照」：按生成时明确绑定的学习目标，查看原作答与新情景作答，原话、合法选项文字、已保存评阅意见及条件分别呈现。
- 默认折叠；首次展开只读取明确的原练习和原次作答，两次 GET 并行。每个目标一次只显示一个情景；情景切换、内层展开及缓存重开不额外读取、不生成、不重新评分。
- 保留用户最新版暖中性色、阅读纸和胶囊导航。桌面双列、窄屏纵排；代码换行，过长公式只在局部横向滚动，不给整个页面加滚动条。
- 不新安装依赖、不下载模型或字体、不新建系统服务、不追加远程模型调用，不裁掉课程来源或完整作答。

使用路径：已有合法的针对薄弱点变式练习 → 保存提交记录 → 在该练习结果页展开「学习迁移对照」。普通练习不显示这个入口，草稿不会提前揭开原答案，缺少旧版关联的历史题不猜测配对。

当前正式资料读取到两组普通练习、一次作答、零个带合法变式关联的题目。因此本轮没有强行为用户造演示记录，也没有用普通练习冒充新卡的生产评分验收；新卡动态证据来自完整的隔离合成资料和真实程序契约。

## 为什么这样实现

### 1. 明确关联，不能凭相似文字或题序猜

- 原点 ID 必须自洽为 `question_id:point_id`，生成时的来源版本必须匹配保存的练习版本。
- 公共题目只新增中性 `variant={focus_ids, scenario}`。每题关联 1–3 个唯一合法目标，情景必须逐字存在于题面；合法与未知 ID 混合时整条拒绝，不静默取交集。
- 不泄露私有评分细则、参考答案、正确选项、推理任务或情景改变说明。
- 原 set/attempt 由确切 ID 和保存的成员关系核对；原次作答可以不是最新一次，但不能被最新作答悄悄替换。
- 四份记录都必须绑定当前 workspace/actor。未发布父课程仍不可读，API 返回的身份来自已授权上下文，不相信存储内容中的伪造身份字段。

### 2. 原话与解释、历史与当前分开

- 原答案字符串完整保留，包括首尾空白；合法选择题的选项文字另外显示。
- 非法选项、重复选择、单选多选或异常分隔格式仍保留原始回答，明确标格式异常，不当成未作答或自动判错。
- 原题与变式评分尺度不同，迁移卡不比较总分，不自动生成「已掌握」「补足全部条件」或掌握率。
- 保存的评阅意见和提取条件只代表当时记录，不代表人工已核验的事实。缺细则时可以查看原话，但不能把生成时目标当成当前薄弱点诊断。
- 来源更新后的旧记录明确标历史。历史出处按钮只是「历史记录定位（内容可能已更新）」，不是旧课程正文快照。
- 选择题不显示简答题的语义复评对照。

### 3. 迟到结果不能覆盖当前页面

- 读取只在展开后发生，不切换当前练习、不改草稿、不调用 AI。
- mounted、API 身份、owner 值、课程/视频、set/attempt 对象以及请求序列共同阻挡过期回复，包括 A→B→A 切换。
- 同一正在读取的关联不重复提交 GET；失败后用户可以明确重读。
- 当前 GET API 不透传 AbortSignal，因此实现是逻辑弃旧，不声称已中止网络传输。

## 文件变化

后端公共读取与父课程发布守卫：

- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\practice_repository.py`。
- 相关回归：`D:\event\vsummary\tests\test_practice_read_queries.py`、`D:\event\vsummary\tests\test_learning_reviews.py`。

新增前端与集成：

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\practiceTransferComparison.js`。
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\usePracticeTransferComparison.js`。
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\PracticeTransferComparison.jsx`。
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\practiceTransferComparison.css`。
- 集成：`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspacePracticeView.jsx`。
- 合成资料：`D:\event\vsummary\tests\fixtures\practiceTransferComparison.js`。
- 新 model/hook/UI 测试：`D:\event\vsummary\tests\frontend\workspace-practice-transfer-model.test.js`、`D:\event\vsummary\tests\frontend\workspace-practice-transfer-hook.test.jsx`、`D:\event\vsummary\tests\frontend\workspace-practice-transfer.test.jsx`。
- 四项隔离 Edge 回归只追加到 `D:\event\vsummary\src\frontend\tests\e2e\workspace-app.spec.js`，旧 284,484 B 前缀完整保留。

辅助脚本均位于 `D:\event\vsummary\.cache\quality-tests\cookie-transfer-20261122`，用途和逐项逻辑字节由独立位置清单列出。它们是本轮验收/发布工具，不是新增安装依赖。

## 验收与证据边界

| 类别 | 已验证 | 不代表什么 |
| --- | --- | --- |
| 全量前端 | 79 文件、1234 测试通过；边界检查退出 0 | 新 94 个 model/hook 和 52 个 UI 测试均在全量内，不能再次相加 |
| 相关后端 | practice 模块 283、learning reviews 22，合计 305 测试通过 | 不是全部后端测试，也不是模型正确率 |
| 真实跨语言程序契约 | in-process FastAPI、私有验证器、隔离 SQLite → 实际 JS adapter，11/11 | 合成出题/评分响应；准备阶段确有本地 POST 与 SQLite 写入，零生产 SQL/远程模型 |
| 新隔离 Edge | 4/4，17.2 秒；7 张最终截图 root 与 UI agent 均逐张实看 | 不连接正式后端，不用真实课程成绩验收新卡 |
| 正式 HTTP | 18 项通过、22 次 GET/HEAD；新版入口、gzip、HEAD、ETag、Range、存量 SSE 历史 | 实时任务延迟 1 项未覆盖，历史回放不能证明实时下载速度 |
| 正式 UI | 38 项通过、135 次 GET/HEAD，4 张正式图 root 实看 | 6 次预期背景写在发送前拦截；未执行保存/出题/评分/导出等业务写 |
| 正式练习公共契约 | 27 次 GET，2 组练习、1 次作答，scope/ID/公共白名单通过 | 变式题 0，生产迁移配对未覆盖 |
| 生产资料保全 | 09:59:35 SELECT-only 后态，45 表与前态一致，原 42 业务表及 204 Blob 引用与冷备 receipt 一致；usage 95、未终止任务 0 | 未重扫 Blob 原始字节，不声称启动零 SQL 或整机零写 |

新隔离 Edge 合计 291 GET，其中原关联 GET 14；25 次局部 fake 启动 POST、1 次局部 fake 出处返回记位 PUT 单独记录。纯迁移卡展开/情景切换/内层展开/缓存重开新增请求为 0；不把整个应用描述为 GET-only。

跨语言契约覆盖真实合法变式、重排、非最新原次作答、保存未评阅提交、真实 stale 掩分、错 owner、错 attempt、混合未知 ID、旧版缺关联、错来源版本和重复回答。通过表示程序遵守边界，不表示 AI 对课程理解正确。

正式主入口原始 819,047 B，实传 gzip 237,096 B，减少 71.052%，解码 SHA 一致。既有大于 500 kB 主包、旧 Browserslist 数据与无用引用提示保留；没有提高阈值或安装升级来掩盖提醒。

独立安全审查发现了正式 UI helper 的一处晚到网络失败漏判路径：原断言只在浏览器关闭前检查。已在 context.close 后、最终状态前等待响应快照，并将完整非策略网络失败集合写入 failures；不抛出导致报告丢失。最终正式运行非策略 request failure、异常业务写、生成、外域、HTTP 4xx/5xx、pageError 和 failures 都为 0。

## 发布与资料保全

- 原子推广先完整保留旧前端资源，新增资源先落盘，最后替换 index。旧 lazy assets 保留 218 个；新增 hashed assets 30 个，发布后目录 249 文件、11,260,453 B。这不是所有字节均为本轮新增。
- 前端推广 receipt 的 `api_or_database_restarted:false` 仅描述推广步骤。后续 API 单独替换的事实由 `api-transfer-reload.json` 记录，不混为同一步。
- 旧 API 精确 PID/命令/创建时间和 listener 核验后仅停止该进程；不执行 Ctrl-C teardown，不停止数据库。新 API 复用已验证 data directory 的现有监听，不建立第二个数据库。
- 全库 SELECT baseline 在停机前完成，最后当前 actor 活动 GET 为 0。二者不是跨所有 actor 的原子新任务屏障，不做这种保证。
- `source-before-transfer-release.json` 与 `source-after-transfer.json` 共同证明观察时业务表、schema、usage 和已记录 Blob 引用未变。schema 仍为 `0028_reader_preferences`，本轮不新增 migration。
- 所有旧报告、失败诊断、快照和冷备 receipt 不覆盖、不倒写。失败的测试装置日志保留，最终产品源与构建冻结版本一致。

证据根目录：`D:\event\vsummary\.cache\quality-tests\cookie-transfer-20261122`。
视觉根目录：`D:\event\vsummary\.cache\ui-ref\cookie-transfer-20261122`。
最终 UI seal：`transfer-ui-freeze-r5.json`，36,201 B，SHA256 `c646dbf57b79afbd476cb5bed7e5bca4c566205c57c4959aa83a887e49047e5a`。

## 依赖与磁盘位置

本轮依赖、运行时、字体、浏览器或模型安装/下载均为 0，新增 Windows 服务为 0。复用组件如下，未搬迁旧工具或数据：

| 名称/版本 | 用途与性质 | 既有确切位置 |
| --- | --- | --- |
| Python 3.11.18 | 项目运行时，后端必需 | `D:\event\vsummary\runtime\python.exe` |
| MySQL 8.4.13 | 项目已有数据库，应用必需 | `D:\event\vsummary\runtime\mysql\bin\mysqld.exe`；数据 `D:\event\vsummary\.vsummary\mysql\data` |
| Node 26.3.0 | 既有系统级构建工具，无新增安装 | `C:\Program Files\nodejs\node.exe` |
| Edge 158.0.4370.33 | 既有系统级浏览器，可选验收工具，无新增安装 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` |
| Vite 7.3.1、Vitest 4.1.2、Playwright 1.61.0 | 复用 D 盘既有项目依赖 | `D:\event\vsummary\src\frontend\node_modules` |

Node 编译缓存为 `D:\event\vsummary\.cache\node-compile`；隔离 Edge runner 另用 `D:\cache\node-compile`。npm 缓存为 `D:\cache\npm`，浏览器下载缓存配置为 `D:\cache\playwright`，本轮没有触发下载。

API 的 TEMP/TMP 为本轮证据目录下 `api-temp`；其他测试、浏览器 profile、构建及报告均在 D。新 API 的应用/Hugging Face/Torch/CUDA 等位置显式设置为项目 D 目录，与既有 `start.bat` 下次启动配置一致。

源码/证据/前端快照目标为 `D:\backups\vsummary\release-transfer-20261122`，不包含真实配置、明文凭据、数据库、模型、runtime、node_modules 或浏览器 profile。它是本机源码快照，不是新冷库备份，也不是异机备份；C 与 D 在同一物理设备，不能防整盘故障。

快照完成后的位置/大小清单单独生成于 `D:\event\vsummary\.cache\quality-tests\cookie-transfer-20261122\artifact-location-inventory-transfer.json`，不倒写快照。统计为观察时普通文件逻辑字节，不是分配空间或净新增量；父子目录有重叠，不能相加。既有组件尺寸保留原观察时间，不冒称本轮新安装体积。

全局 `C:\Users\zhish\.codex\AGENTS.md` 已有 D 盘与位置/大小报告规则，本轮未改。没有整盘 C 扫描或整机零写证明；Windows、Codex 与既有 C 盘程序仍可能写自己的小文件。

## 下一步最值得做的三件事

1. **P0：人工语义校准，先保证判得准。** `docs/practice-quality-benchmark.md` 仍记录两类短题负控和七个双方共同误判风险，这不是线上错误率。十一组成对草案尚无人工批准，不能升格为 gold。先提供可填的人工审阅/版本封存流程，再在明确预算下盲评，分别统计误扣、误放、待复核；程序通过、引文真实或两次 AI 一致都不替代人工标准。本轮不追加已用完的二十次远程模型预算。
2. **P1：答对后的自愿延迟回忆。** 现到期队列只认 weak，答对成为 consolidated 后不再算到期。新增价值是几天后先独立回忆、再对照旧答。应把安排目的「补弱/自愿保持」与诊断状态分离，沿用日期和历史，不直接把 weak 条件放宽成 weak 或 consolidated，不自动出题、不造掌握率。
3. **P2：结果页按状态只突出一个下一步。** 待复核先核对题目/出处，待巩固再换情景解释，可靠完整结果再安排延迟检验。设置、完整薄弱点选择和长记录按需展开，而不是并列更多大卡片；完整材料仍保留。保留用户新版阅读风格，参考已实际查看的 Mobbin Circle/Babbel 层级，不声称本轮下载或看到新案例。

这些是后续迭代目标，不宣称本轮已经解决。已有定向变式、跨课程复习、日期安排/撤销、书签摘录、全文搜索、全量学习包、阅读设置、继续学习、复核意见对照和本轮迁移对照不再包装为新增建议。

## 简短教学

- **是什么：** 学习迁移（Learning transfer）是换个情景仍会运用同一个原理；延迟回忆（Delayed recall）是隔几天还能独立讲清楚。它们与当次分数是不同证据。
- **为什么：** 题序可能变化、原答可能不是最新、旧来源可能更新；只按相似文字或分数配对会把不相干记录当成进步。
- **通常怎么解决：** 用明确 ID、身份与版本绑定完整原话，按需展开证据，再用人工标准、换情景和隔天检验验证质量。
- **下次怎么描述：** 「按判得准、能迁移、长期记住来优化；保存作答对照不要自动重评，不同题的总分不能当掌握证明。」
