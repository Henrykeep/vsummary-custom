# 学习检验可靠性迭代

日期：2026-11-20。项目：`D:\event\vsummary`。本页接续[混合题型学习检验](mixed-practice-20261120.md)，记录请求恢复、完整输入评阅和发布可靠性，不把隔离测试冒充真实课程质量抽检。

## 取舍：质量优先，不盲目削减输入

模型有一次能接收多少内容的上限，称为上下文窗口。正确的优化不是为了节省费用删除答案或证据，而是区分两件事：保留完整必要内容，以及避免故障时无意重复同一次请求。

- 保留既有模型、输出上限、完整题干、学生答案、评分依据和原始引文。
- 简答评阅按完整题目分批，不切碎单题或截掉答案。选择题复核可分批，但每一批仍包含完整所选原字幕。
- 同一次生成/评阅固定配置快照，预算含全部消息和各种结构化输出模式的 schema，沿用安全余量。
- 所有批次先预检再开始评阅；单题连同必要依据超出窗口时明确报错，不暗中降低质量或换模型。
- 每批严格核验题号、结构与依据，全部完成后才发布。末批失败不会显示部分简答分数。格式/证据不可靠时可保留独立核验的客观题匹配分，但不强算整组得分。
- 后批网络故障不自动从第一批重新付费评阅；首批超时仍遵循原任务重试语义，供应商可能已处理请求，不能承诺零重复计费。当前没有跨进程持久化每批模型输出的检查点。

token 预算仍是保守估算，不是供应商分词器的精确承诺。分批保障输入完整，不等于模型一定理解正确；真实课程的难度、错误选项质量、引用支持度和答案反馈还需要样本抽检。

## 断网恢复：先保留凭据，再发送

前端在首次 POST 前保存 `request_id`、冻结的原始 payload、操作类型、课程与练习范围。确认本地存储写入失败时发送零次 POST；草稿仍可编辑，但会说明保存不可靠。

| 情况 | 行为 |
| --- | --- |
| 网络中断、5xx、没有有效任务编号 | 保留未知请求，暂时锁定新出题、改答案和删除；提供“检查原请求”“使用原请求恢复” |
| 已获得任务编号 | 仅查询该任务和结果，不再次 POST |
| 原请求只读查询未找到 | 不把“暂未找到”误判为肯定没受理；保留原请求，可显式同标识、同内容重放 |
| 明确 POST 400/409/422 | 可确认清除本机被拒绝的恢复记录，保留草稿，不立即发起新请求 |
| 任务/结果 401、403、404 | 暂停自动轮询，保留记录以便恢复，不静默制造新 UUID |
| 旧后端缺少查询能力 | 不请求不存在的新接口，明确提示用原 UUID 与原 payload 重放 |

新增只读接口：`GET /api/videos/{series_id}/{video_id}/practice/requests/{request_id}?kind=generate|grade`。它不入队、不预占额度、不创建任务，只返回通过所有权、课程、操作类型及任务关联核验的收据。无权访问、记录已删除或关联失配时不泄露其他人的任务信息。

前端按课程范围保存，并在写入前比对当前记录的 UUID；晚到响应不会覆盖另一课程，冻结的旧答案不会盖掉新草稿。浏览器存储不是跨标签页原子事务锁，不能宣传为任意并发情况下都严格只发一次。服务端幂等收据才是已受理请求的权威来源。

## 后端原子受理与额度保护

`practice_submission.py` 把任务、任务事件和练习/作答收据放在同一外层数据库事务。复用已有请求先于队列准入，所以队列满不应妨碍恢复早已受理的请求。

- 请求指纹包含规范化后的业务参数。单选/多选顺序规范化保留；同 UUID 改内容、跨视频或跨练习不能串用。
- 拒绝把另一个活跃任务的 `created=False` 结果绑定成新练习。
- 收据写入失败先完成事务回滚，再释放属于失败提交的额度。
- 唯一键竞争、队列满及已知锁冲突可回查真正的胜者；与胜者共享的额度不能被失败方误释放。
- 提交成功但确认响应丢失时，独立回查任务和对应收据；只有归属与关联完全一致才恢复。
- 无法确定提交结果、恢复查询失败或发现损坏关联时保守报错并保留额度，不盲目退款或重做。长期未知额度仍需要后续对账机制。

业务锁遵循 workspace 共享锁、series、video 的顺序。访问/来源在事务内重新检查，预读之后删除课程或修改原文不能绕过校验。

## 发布时再次核对原文版本

分批前检查来源仍不够：用户可能在最后一次模型调用等待期间修改字幕。过去最终保存只核验任务租约，存在旧题或旧评分进入数据库的窗口，前端随后标记“过期”不能替代发布的一致性保护。

现在首次读取执行资料时记录当前视频内容版本，复用执行上下文的版本屏障。最终保存事务重新锁定任务及视频并核验版本；内容变化就回滚，不保存旧题或分数，不自动重跑模型。重复读取不会把已观察的版本换成新版本。

- 已经排队的出题在执行前发现来源过期，直接停止，不再调用模型。
- 原来已过期的评阅请求仍可按既有语义保存“未评分、需复核”的反馈，保留原答案；若保存前内容再变，仍拒绝发布。
- 最终发布锁序为 job → video → practice → attempt（评阅时），不在拿到视频锁后反向补锁 series。
- 正式 worker 必须绑定执行上下文，版本屏障才生效。隔离测试使用真实绑定与 `asyncio.to_thread`，不能用只有 mock repository 的测试代替这一验证。

这是一致性保护，不是把旧记录改造成新课程的结果。既有历史不重写；出现内容冲突时应基于最新资料重新出题。

## 时间来源和前端易用性

时钟专项见[学习检验时间来源审计](learning-clock-audit-20261120.md)。数据库当前 `NOW()` 与 UTC 相差八小时，而无时区 `DATETIME` 被错误标记为 UTC，导致历史显示再次偏移。

本轮不修改数据库全局/连接时区、不批量减八小时、不迁移历史数据，也不改变租约时钟。练习 API 新增 `submission_started_at` 与 `submission_time_source=job_id`，使用本项目任务 ULID 中明确的 Unix 毫秒。它表示服务器分配任务编号的时刻，不是用户点击或事务完成的精确时刻。非法或来源未知时为空，UI 显示“时间待核验”，不猜测。

另外修复两个真实交互问题：切换练习/作答后清除旧反馈筛选，合法的空分类有解释；题号导航不仅滚动，也把键盘焦点移到对应题目，并让读屏软件能读到题目状态。仍保持隐藏可见滚动条、保留滚动和键盘操作。

## 历史列表查询和关联隔离

继续检查发现 N+1 查询：先取一批记录，再为每条单独查任务。历史越多，数据库往返就越多。隔离实测如下，数字为单次请求的 SELECT 数量，不是耗时倍数：

| 历史数量 | 优化前练习列表 | 优化后练习列表 | 优化前练习详情 | 优化后练习详情 |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 3 | 2 | 6 | 5 |
| 8 | 10 | 2 | 13 | 5 |
| 32 | 34 | 2 | 37 | 5 |

列表与作答历史现一次关联查询所需任务状态，避免每行二次查库；列表/详情不读取字幕快照，作答历史摘要不读取完整答案。仍由明确白名单构造响应，不直接序列化 ORM 对象。

同时补齐关联校验：任务必须属于同一 workspace、actor、video 和操作，payload 中的 series/set/attempt 也必须逐一对应。异常关联集合会被过滤，直接访问异常详情返回不存在，而非把另一条任务的私人失败诊断显示出来。空/数组 payload、悬空关联与同 actor 错绑另一练习均有故障注入回归。相同校验用于原请求查询和收据重放。

本轮没有悄悄截断历史，也没有新增分页合同。全部历史、题目和评分 JSON 仍可能随记录增长，需要后续明确的分页与摘要投影设计；消除 SQL 往返的线性增长不代表彻底解决无界历史容量。

## 验证与部署边界

本轮使用现有 D 盘 Python、前端依赖以及现有系统浏览器进行隔离回归，没有新增依赖、下载模型或发起真实收费出题/评阅。

最终验证：

- 后端全量 **540/540** 通过，26.916 秒；包括请求事务 **41/41**、时钟 helper **7/7**、练习 API/服务 **59/59**、历史查询与异常关联 **15/15**。
- 前端 Vitest **162/162**，真实浏览器 Playwright **42/42**，共享 UI 包与应用生产构建、workspace-ui boundary 检查、`git diff --check` 均通过。
- 390px 与 1440px 回顾截图已刷新，390px 目视检查包含时间说明，无横向溢出或可见滚动条。历史筛选切换和键盘焦点由浏览器断言覆盖，不以静态截图代替交互验证。
- 只读 HTTP 验证实际前端 bundle 已包含原请求恢复和新时间合同，`4173` 健康；`4174` 测试服务器已释放。没有额外驻留测试服务。

测试使用内存 SQLite、固定模型响应、故障注入和浏览器接口夹具，不代表真实 MySQL 并发压测或真实模型内容质量认证。后端日志中的受管数据库停止失败等信息来自故障注入，整体测试最终为成功，不能误读为正式数据库被停止。

正式 `127.0.0.1:4173` 在本轮健康查询返回 `{"status":"ok"}`，Python 仍为原 PID 10792（2026-11-20 14:03:52 启动）。后端新代码尚未载入，实时 OpenAPI 也未包含新 `practice/requests/{request_id}` 接口。先前标准启动命令被执行策略拒绝后，没有关闭现有服务、改换工具或绕过策略。前端兼容旧接口：缺少新题型能力则继续使用旧简答；缺少请求查询则显式重放原请求；缺少可靠时间字段则标记待核验。

**源码完成、构建完成、正式服务更新和真实课程验收是四个不同状态，不能混为“已全部上线”。**

## 磁盘清单

新增依赖、运行时、数据库或模型安装：**0**。不修改或移动既有工具位置。

| 本轮产物 | 位置 |
| --- | --- |
| 源码、回归测试、文档 | `D:\event\vsummary\src`、`tests`、`docs` |
| 覆盖构建的前端 | `D:\event\vsummary\src\frontend\dist` |
| 共享 UI 产物 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` |
| 回归日志 | `D:\event\vsummary\.cache\tests` |
| 临时文件 | `D:\event\vsummary\.cache\test-temp` |
| 视觉验收截图 | `D:\event\vsummary\.cache\ui-ref` |

复用 `D:\event\vsummary\runtime\python.exe` 和既有 `src\frontend\node_modules`，没有重新安装或修改系统 Node/Edge。当前任务没有在 C 盘创建依赖、模型或项目缓存；Codex、浏览器原有资料和系统日志仍可能产生 C 盘写入，不能宣称整机零写入。

| 覆盖构建或验证产物 | 相对工程路径 | 当前字节数 |
| --- | --- | ---: |
| 前端应用包 | `src\frontend\dist` | 3,059,811 |
| 共享 UI 包 | `src\frontend\packages\workspace-ui\dist` | 2,273,157 |
| 最终全后端日志 | `.cache\tests\backend-learning-reliability-final-20261120.log` | 9,591 |
| 时钟 API 专项日志 | `.cache\tests\practice-clock-20261120.log` | 527 |
| 发布屏障专项日志 | `.cache\tests\practice-publish-fence-20261120.log` | 532 |
| 历史读取 API 回归日志 | `.cache\tests\practice-history-reads-20261120.log` | 532 |
| 共享 UI 构建日志 | `.cache\tests\practice-workspace-ui-build-20261120.log` | 2,181 |
| 应用构建日志 | `.cache\tests\practice-frontend-build-20261120.log` | 6,918 |
| 手机回顾截图 | `.cache\ui-ref\practice-review-390.png` | 191,505 |
| 桌面回顾截图 | `.cache\ui-ref\practice-review-1440.png` | 223,938 |
| 原请求恢复截图 | `.cache\ui-ref\practice-original-request-390.png` | 52,693 |

尺寸是当前总量而非净增；没有清理用户历史、数据库或备份。前端完整测试输出在本轮工具记录，浏览器持久状态为 `.cache\tests\practice-playwright\.last-run.json`，不能把只包含通过状态的文件称为完整测试报告。

## 关键实现索引

以下均相对 `D:\event\vsummary`，用于定位本轮代码，不表示回滚整个工作区的全部历史修改：

- `src\backend\api\routes\practice.py`：只读原请求查询接口。
- `src\backend\video_summary\infrastructure\persistence\practice_submission.py`：原子任务/收据提交与故障恢复。
- `src\backend\video_summary\infrastructure\persistence\practice_repository.py`：查询合并、归属与关联核验、时间来源、发布版本观察。
- `src\backend\video_summary\infrastructure\llm\practice_generator.py`：完整题目分批及结构化请求预算。
- `src\backend\video_summary\practice\service.py`：逐批取消/版本检查、过期出题拒绝、结果发布。
- `src\backend\core\ids.py`：规范 ULID 时间读取，不引入依赖。
- `src\frontend\packages\workspace-ui\src\workspace\model\practiceRequests.js`、`practiceApi.js`、`useVideoPractice.js`：冻结请求、原请求恢复及兼容旧接口。
- `src\frontend\packages\workspace-ui\src\workspace\model\practiceSubmissionTime.js`：严格时间来源校验与本地时区展示。
- `src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspacePracticeView.jsx`：恢复操作、筛选复位、空态、键盘与读屏导航。
- `tests\test_practice.py`、`test_practice_submission.py`、`test_practice_context_batches.py`、`test_practice_read_queries.py`、`test_ids.py`：API、事务、批次、发布屏障、查询数量与时间回归。
- `tests\frontend\workspace-practice-recovery.test.jsx`、`workspace-practice.test.jsx`、`workspace-practice-time.test.js` 及 `src\frontend\tests\e2e` 中练习/真实 App 测试：浏览器恢复、交互与时间合同验证。
- `README.md`、本页、`docs\mixed-practice-20261120.md`、`docs\learning-clock-audit-20261120.md`：设计、验收、磁盘与部署边界。

## 简短教学

- **幂等性（idempotency）**：同一张请求凭据重复送达，取回原结果，而不是每次都重新做一遍。
- **版本屏障（version fence）**：保存前确认资料仍是开工时那一版，防止旧模型输出覆盖新内容。
- **时区来源（timezone provenance）**：只有知道时间原本属于哪个时区才能转换；缺少来源时应说明不确定，不擅自加减小时。
