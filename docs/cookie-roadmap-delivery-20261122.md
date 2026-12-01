# cookie 产品迭代交付与下一步建议

日期：2026-11-22，Asia/Shanghai。工作区：`D:\event\vsummary`。

## 结论

上一份路线图中的 R0–R8 首版已经实现、验证并部署到 [cookie 本地服务](http://127.0.0.1:4173/)。保留用户最新版的暖中性色、书封、阅读纸与胶囊导航，没有另做巨型仪表盘，也没有覆盖无关的用户改动。

这不是“所有问题永久消失”的承诺。当前交付包括学习记录、跨课程复习、全文检索、摘录书签、任务中心、静态资源优化和完整恢复工具；真实 AI 语义准确率、运行中任务的实时事件延迟和大资料库性能仍需专项评测。下面区分已交付能力、验收证据与尚未实施的建议。

## 已交付的 R0–R8

| 项目 | 实际交付 | 关键文件 |
| --- | --- | --- |
| R0 课节标题 | 主标题固定为原课节名；有意义的生成主题只作副标题；`source` 等占位标题不再覆盖导航。无需重新生成或改写旧资料。 | `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceSeriesOverviewView.jsx:80`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\summaryDisplayTitle.js:3` |
| R1 继续学习 | 独立保存播放位置、阅读位置、内容版本和主动完成状态；刷新后恢复。SQL 保存正式记录，浏览器只保留待同步请求；逐字段版本与持久请求标识避免重试重复写入和多字段互相覆盖。生成完成不等于学完。 | `D:\event\vsummary\src\backend\api\routes\learning_progress.py:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useLearningProgress.js:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\shared\WorkspaceResumeLearning.jsx:1` |
| R2 跨课复习 | 聚合可信薄弱题，支持课程筛选、原题回看、人工安排复习和持久队列；支持选择 1–3 个薄弱点做关联变式练习。未作答、待复核和来源过期不冒充错题；新题仍独立复核。不会自动出题或自动调用 AI。 | `D:\event\vsummary\src\backend\api\routes\reviews.py:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceReviewQueue.jsx:57` |
| R3 质量评测首版 | 固定样本、正确答案基准、反例控制、来源与生产代码版本记录、离线回放和单独的真实评测入口。完整材料参与处理，不为节省费用截掉长课尾部。离线结构通过不等于真实 AI 内容都准确。 | `D:\event\vsummary\tools\practice_quality_benchmark.py:1`；`D:\event\vsummary\docs\practice-quality-benchmark.md:1` |
| R4 全文检索 | 跨课程检索六类已保存内容，支持中文、多个词共同匹配、字面特殊字符、分页和可见性限制；返回有来源的命中片段并打开受限长度的原文预览。搜索不调用 AI。 | `D:\event\vsummary\src\backend\api\routes\workspace_search.py:1`；`D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\workspace_search_repository.py:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspaceSearchDialog.jsx:1` |
| R5 摘录与书签 | 选中文本加入已有问题草稿，用户发送才调用 AI；摘录和书签在 SQL 私有范围内保存，携带各自来源版本。正文变更时保留旧摘录，不悄悄换出处。跳转保护未保存笔记。 | `D:\event\vsummary\src\backend\api\routes\reading_marks.py:26`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceReadingMarksPanel.jsx:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReadingMarks.js:1` |
| R6 任务中心 | 统一查询当前用户任务、需要处理的失败和最近完成记录；提供安全的已保存结果入口及取消操作。修配置、读取结果和重新发任务明确区分；历史失败不自动重跑，未知进度不编造百分比。 | `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceTaskCenter.jsx:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\taskCenter.js:1`；`D:\event\vsummary\src\backend\api\routes\jobs.py:1` |
| R7 加载与空闲负担 | 设置、导入等对话框与工具按需加载；隐藏页面暂停非必要轮询，回到页面再同步。带哈希资源长期缓存，HTML 不缓存；静态响应支持有界 gzip、ETag、HEAD 和 Range，不对 SSE 增加压缩缓冲。 | `D:\event\vsummary\src\backend\api\http\static_assets.py:1`；`D:\event\vsummary\src\frontend\packages\workspace-ui\src\shared\lib\visiblePoller.js:1`；`D:\event\vsummary\src\frontend\src\local-features\workspace\ui\LocalPanels.jsx:1` |
| R8 完整恢复 | 完整数据库与 Blob 字节副本、内容哈希、同实例锁、干净关闭证明、加密配置和独立恢复演练。工具不自动停止源库，不覆盖已有目标；模型和可重建缓存不混入学习资料备份。 | `D:\event\vsummary\tools\workspace_backup.py:1`；`D:\event\vsummary\docs\workspace-backup-20261122.md:1` |

新增数据库迁移为 `0025_learning_progress`、`0026_learning_review`、`0027_reading_marks`。新表为 `learning_progress`、`learning_progress_mutations`、`learning_review_items` 和 `reading_marks`。学习、复习和摘录均有用户与工作区范围隔离，不作为公开共享资料。

## 实际验收又找出并修好的问题

1. **真实 MySQL 全文搜索报 1210**：JSON 在 CTE 中失去原来的类型信息，进入 `JSON_TABLE` 失败。只在 MySQL 分支显式转换为 JSON，不把长正文改为短字段，也不截掉 40,000 字符之后的内容。定向搜索测试 32/32 通过，真实 MySQL 六源与长尾检验通过。
   - `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\workspace_search_repository.py:1`
   - `D:\event\vsummary\tests\test_workspace_search.py:1`
2. **懒加载对话框丢失键盘焦点**：加载层被替换后，原焦点返回目标和尚未完成的 Tab 意图丢失。修复焦点链与加载后转移，不靠任意等待时间掩盖问题。六项真实 Edge 回归重新通过。
   - `D:\event\vsummary\src\frontend\packages\workspace-ui\src\shared\lib\useFocusTrap.js:1`
   - `D:\event\vsummary\tests\frontend\workspace-dialog-focus.test.jsx:1`
3. **练习恢复时可以过早手动重读**：初始读取尚未结束，按钮已可用，导致额外 GET 与恢复状态竞争。忙态期间锁定手动操作，合法自动只读恢复保持不变；没有重新出题或评阅。
   - `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useVideoPractice.js:649`
   - `D:\event\vsummary\tests\frontend\workspace-practice-recovery.test.jsx:225`
4. **书签显式分页返回 422**：默认值是整数，但 URL 中的 `page=1` 实际是文本，直接进入严格整数模型就被拒绝。增加 HTTP 边界参数适配，保留内部 `StrictInt`、私有身份限制及全部五个查询字段。21/21 定向测试通过；正式服务重启后显式分页实际返回 200，非法值返回 422。
   - `D:\event\vsummary\src\backend\api\routes\reading_marks.py:26`
   - `D:\event\vsummary\tests\test_reading_marks.py:259`
5. **普通启动缺少计算库缓存配置**：本次人工启动已指定 D 盘，但普通启动脚本原先缺少 CUDA、Triton、Numba 和 Matplotlib 缓存。现在在 Python 加载前设置 D 盘缺省值，保留用户显式 D/E 等非系统盘路径，提前拒绝显式 C 盘值；后端同时先完整校验再更新环境，并在存储检查中显示这些位置。11/11 定向测试通过，其中启动顺序是源码级断言，不冒充执行了整份批处理。
   - `D:\event\vsummary\start.bat:30`
   - `D:\event\vsummary\src\backend\local\storage.py:54`
   - `D:\event\vsummary\tests\test_local_storage.py:128`

## 验收结果与边界

| 验证层次 | 结果 | 证据 |
| --- | --- | --- |
| 后端全量离线回归 | 832/832；失败、错误、跳过均为 0。审计没有业务网络连接或保护目录写入；允许的子进程仅为固定合成用例与原生只读扫描。 | `D:\event\vsummary\.cache\offline-backend-20261122\logs\unittest-discover-release-launcher-final.log:1` |
| 前端单元／组件回归 | 69 个文件，894/894。 | `D:\event\vsummary\.cache\quality-tests\cookie-release-full-frontend-final-20261122.log:1` |
| 真实 Edge 浏览器验收 | 112/112，包含窄屏、键盘、焦点、恢复及八项路线图场景。使用隔离接口／固定数据，不代表 112 次真实 AI 或生产业务操作。 | `D:\event\vsummary\.cache\tests\roadmap-e2e-all-after-fixes.txt:1` |
| 生产构建 | 构建和边界检查通过；新构建 102 个文件，3,351,852 B。 | `D:\event\vsummary\.cache\quality-tests\cookie-release-build-final-20261122.log:1` |
| 真实 MySQL 迁移及仓储 | 隔离恢复库从 schema 24 升到 27；38 张旧业务表完整哈希不变；搜索、学习记录、摘录、复习四类仓储全部通过，目标库干净关闭。只在隔离库写合成数据。 | `D:\event\vsummary\.cache\quality-tests\cookie-roadmap-mysql-release-final-20261122.json:1` |
| 正式 HTTP | 健康、精确新入口、缓存、压缩、分页、已保存搜索与已完成任务事件重放全部通过；报告状态为 `passed_with_not_covered`。 | `D:\event\vsummary\.cache\quality-tests\cookie-release-http-complete-20261122.json:1` |
| 计算缓存路径 | 定向 11/11；正式 `/api/storage` GET 显示新增四项均在指定 D 盘位置。只是路径配置，四个目录尚未创建，没有下载缓存内容。 | `D:\event\vsummary\.cache\quality-tests\cookie-release-compute-cache-launcher-final-20261122.log:1`；`D:\event\vsummary\.cache\quality-tests\cookie-release-compute-cache-http-20261122.json:1` |
| 正式资料完整性 | 同连接 SELECT-only 快照；38 张旧业务表完整哈希不变；204 个 SQL 引用对应文件逐字节哈希通过，共 1,637,072,054 B。 | `D:\event\vsummary\.cache\quality-tests\cookie-release-source-integrity-complete-20261122.json:1` |

正式 HTTP 的主 JS 原始字节为 **799,814 B**，真实 gzip 传输为 **230,586 B**，减少 **71.17%**；这是实测传输，不是构建日志的估算。新入口为 `/assets/index-C9yRIHLv.js`。HTML 使用 `no-store`，带哈希资源使用一年不可变缓存；不同编码有独立 ETag，Range 和禁用 gzip 的请求均验证通过。

正式已保存库包含 2 门课程、22 个视频，`DDS` 搜索实际命中 8 条。已完成任务重放实际收到 7 个有序事件帧、7 次线端读取，非终态不提前显示 100%。**没有建立活动任务，因此运行中的实时 SSE 延迟未覆盖**；不把完成后的历史重放冒充实时延迟测试。

正式源库实际为 MySQL 8.4.13，schema 为 `0027_reading_marks`，数据目录经 `@@datadir` 核对为 `D:\event\vsummary\.vsummary\mysql\data`。验收时活动任务为 0，LLM 使用历史仍为 95 条；47 成功／24 失败是保留的历史任务，不能解释为本次修复后的失败率。本次受控只读发布后四张新表为 0 行，证明验收没有凭空制造学习记录；以后用户正常使用当然会增加记录。

R3 离线回放中，15 个标准样本与 16 个反例控制均被评测工具正确识别；同时记录 **11 个合成反例暴露的生产语义门槛缺口**。这不是 11 次真实模型错误，不是线上错误率。样本尚未由用户人工审核，`overall_semantic_quality_passed` 为 `null`，不能宣称真实 AI 语义质量全面通过。

现有 Browserslist 数据陈旧、主包体积提示与 LangChain 弃用警告保留记录；本轮没有为消除提示而安装新包或修改无关依赖。`git diff --check` 无格式错误，现有 CRLF 提示不是业务故障。

## 部署与使用

- 正式地址：[http://127.0.0.1:4173/](http://127.0.0.1:4173/)。仅本机访问，不是假称已发布到公网。
- 最后重启只停止了经身份与活动任务核验的旧 cookie 应用进程；没有杀死 MySQL，也没有重跑历史任务。新应用进程为 PID 12056；现有源 MySQL 监听 57807。PID 和端口是验收时记录，未来重启可变化。
- 本轮由既有 Python 的长运行终端会话启动并保持服务运行，没有安装 Windows 服务或更改安全权限。
- 日志：`D:\event\vsummary\.cache\quality-tests\cookie-release-complete-20261122.console.log:1`。
- 将来关闭服务后，可从 `D:\event\vsummary\start.bat:1` 再启动；脚本显式设置项目数据、下载缓存和临时目录到 D 盘。当前已运行时不要重复启动第二个实例。
- 可先体验继续学习、跨课复习、全文检索、摘录／书签及任务中心。阅读、搜索、准备问题草稿和读取旧结果不调用 AI；用户主动提交生成、变式练习、评阅或聊天才走相应模型流程。

## 完整备份与恢复的真实证据

归档 `D:\backups\vsummary\workspace-20261122-025757` 已完成完整字节复制和校验；425 个 payload 文件共 **1,907,197,436 B**。连同清单与独立哈希文件，归档共 427 个文件、**1,907,507,513 B**。清单内部 SHA-256 为 `de2395f04063512ef7b5c849dc67331d720fff4dea6c2da3fcf2c8cdfd4be23f`。

- 最终收据：`D:\backups\vsummary\receipts\20261122-025757.json:1`。
- **匹配归档的源码快照**：`D:\backups\vsummary\release-20261122-025757\source-fingerprints`。352 个源码指纹文件与旧前端另有保全；整个目录 443 个文件、6,030,182 B。
- 最终隔离演练：`D:\restore-tests\vsummary\workspace-20261122-025757-release-final`。
- 恢复演练证据：`D:\event\vsummary\.cache\quality-tests\cookie-restore-rehearsal-release-final-20261122.log:1`。

**归档捕获的是 schema 24，当前软件已更新。** 校验或恢复此旧归档时必须使用上面的匹配源码快照与同版本 MySQL；不能改写 receipt／manifest 来迁就当前源码。先通过旧版本完整恢复，再按迁移链升级。

文件校验示例不会启动数据库或覆盖数据：

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONPATH = 'D:\event\vsummary\src;D:\event\vsummary'
$env:TEMP = 'D:\event\vsummary\.cache\tmp'
$env:TMP = $env:TEMP
$env:VSUMMARY_BACKUP_CACHE = 'D:\event\vsummary\.cache\backup-helpers'
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 `
  'D:\event\vsummary\tools\workspace_backup.py' verify `
  --backup 'D:\backups\vsummary\workspace-20261122-025757' `
  --app-root 'D:\backups\vsummary\release-20261122-025757\source-fingerprints' `
  --mysql-home 'D:\event\vsummary\runtime\mysql' --app-version 'source-20261122'
```

最终演练目录随后已做 schema 24→27 迁移并加入合成验收数据，所以它**不是未经修改的业务副本，也不是新的正式备份**。真正可重复恢复的来源仍为完整归档。新演练必须指定新的空目录，不能覆盖当前正式库或重用已升级目录冒充全新迁移。

配置在归档中由当前 Windows 用户 DPAPI 加密；换用户／换机需要安全重新绑定凭据，不能直接导出明文 API key。浏览器未提交草稿、登录 Cookie、模型和可重建缓存不在此次学习工作区恢复范围内。D 盘同卷备份主要防误改，防整块硬盘损坏需要用户另选独立存储设备。

## 本轮添加了什么，放在哪里

新增依赖包、运行时、模型、系统字体和系统服务：**全部为 0**。没有重新下载课程或模型，没有真实 AI 调用，也没有把现有工具从 C 盘搬走。

| 类型 | 用途与是否新增 | 精确位置 | 已核实大小 |
| --- | --- | --- | --- |
| Python 3.11.18 | 既有项目运行时，服务及验证必需；未安装 | `D:\event\vsummary\runtime\python.exe` | 二进制 93,184 B，不是整套运行时大小 |
| MySQL 8.4.13 | 既有项目数据库，服务及隔离演练必需；未安装 | `D:\event\vsummary\runtime\mysql\bin\mysqld.exe` | 二进制 51,645,056 B，不是整个数据库安装大小 |
| Node 26.3.0 | 既有系统工具，前端构建必需；未安装、未迁移 | `C:\Program Files\nodejs\node.exe` | 二进制 102,592,328 B；这是原来已有的 C 盘组件 |
| 新前端构建副本 | 本轮构建产物，不是新依赖 | `D:\event\vsummary\.cache\build\cookie-release-20261122\frontend` | 102 文件，3,351,852 B |
| 正式前端 | 新版本加上一版懒加载兼容资源，防已经打开的旧页面立即损坏 | `D:\event\vsummary\src\frontend\dist` | 127 文件，4,918,946 B；兼容资源 25 文件、1,567,094 B |
| 构建内数学字体 | 既有前端依赖附带资源，不是 Windows 字体安装；用于公式显示 | `D:\event\vsummary\src\frontend\dist\assets` | TTF 513,664 B、WOFF 303,116 B、WOFF2 256,168 B，共 1,072,948 B，已计入构建大小 |
| 完整归档 | 新增学习工作区冷备 | `D:\backups\vsummary\workspace-20261122-025757` | 427 文件，1,907,507,513 B |
| 匹配源码快照 | 新增旧版本恢复前提，不含明文运行配置 | `D:\backups\vsummary\release-20261122-025757\source-fingerprints` | 443 文件，6,030,182 B |
| 最终验收恢复库 | 新增隔离恢复与迁移演练数据，不是正式库 | `D:\restore-tests\vsummary\workspace-20261122-025757-release-final` | 434 文件，1,911,751,231 B |
| 保全旧验收证据 | 两次旧演练的 8 个诊断／恢复报告副本和两个清理状态报告 | `D:\event\vsummary\.cache\quality-tests\retired-artifacts-20261122` | 10 文件，20,846 B |

正式应用资料为 `D:\event\vsummary\.vsummary`，数据库为其 `mysql\data`，Blob 为其 `blobs`，模型与应用缓存在显式项目数据／缓存范围内；临时、构建和测试结果在 `D:\event\vsummary\.cache`。本次受控启动显式设置 Hugging Face、Torch、CUDA、Triton、Numba、Matplotlib、pip、uv 与 npm 的 D 盘缓存。普通 `start.bat` 也已补齐新增四项的启动前配置：缺省路径分别为 `D:\event\vsummary\.cache\cuda`、`D:\event\vsummary\.cache\triton`、`D:\event\vsummary\.cache\numba`、`D:\event\vsummary\.cache\matplotlib`；保留用户明确指定的非 C 盘位置，拒绝 C 盘配置，不搬移旧缓存。这是新增缓存位置配置，不是安装计算库或下载编译产物。

完整机器清单与证据文件大小见 `D:\event\vsummary\.cache\quality-tests\cookie-release-artifact-inventory-20261122.json:1`；最终文档、缓存修复源码、最新验证报告和服务状态另记录在 `D:\event\vsummary\.cache\quality-tests\cookie-release-delivery-final-20261122.json:1`。没有声称所有历史全局缓存已迁移，也没有声称 Windows、Codex 或已有浏览器本身绝不在 C 盘写常规系统文件；本轮没有新安装 C 盘依赖，没有主动清理／搬移 C 盘旧数据。

### 重复演练副本：保全了日志，尚未删除

五个旧目录共 **3,833,426,738 B，约 3.57 GiB**。绝对 D 盘路径、祖先／后代无链接、无进程占用、归档清单和旧前端逐文件哈希均已核验；两份演练的 8 个诊断日志／恢复报告共 15,061 B 已另存并验证哈希。

不过，原生 PowerShell 递归删除命令被工具保护策略在执行前拒绝。本轮未绕过限制，也没有实际删除或回收这 3.57 GiB。它们不是 C 盘新增内容，功能交付不依赖删除成功。

- `D:\restore-tests\vsummary\workspace-20261122-025757`
- `D:\restore-tests\vsummary\workspace-20261122-025757-mysql-retry`
- `D:\event\vsummary\.cache\build\cookie-roadmap-20261122`
- `D:\event\vsummary\.cache\build\cookie-roadmap-final-20261122`
- `D:\event\vsummary\src\frontend\dist-retired-20261122-025757`

验证与实际未删除状态分别记录于 `D:\event\vsummary\.cache\quality-tests\retired-artifacts-20261122\validation-report.json:1` 和 `D:\event\vsummary\.cache\quality-tests\retired-artifacts-20261122\cleanup-report.json:1`。正式资料、永久归档、匹配源码快照、最终演练和当前构建均保留。

## 下一轮最值得做什么

以下保留上一轮提出建议时的状态。2026-11-22 后续已完成复习快捷日期／下一项／撤销、摘录全文整理与学习包、SQL 阅读设置及恢复前检查，并验收部署；内容独立复核有改进但仍有语义风险，独立设备／跨用户恢复仍未完成。当前状态以 `D:\event\vsummary\docs\cookie-continuation-20261122.md` 及本轮交付说明为准，不将已交付项再次当作缺失功能。

### 1. 先补真实内容质量闭环

优先级最高。与用户核对固定样本的正确答案、替代解法和必要前提，把 11 个合成语义缺口带入实际工作流逐项验证，然后针对真正复现的缺口改进独立复核与无依据结论检查。再明确执行范围，做有版本记录的真实课程／真实模型评测。

验收看错判、漏知识点、无依据结论和评分一致性，不看篇幅或引用数量。正确同义表达和替代解法不能误扣；缺前提的详记要能被指出。全文材料必须保留；上下文限制用分段与整合处理，不用省钱式截断，也不靠关键词禁令替代语义判断。

### 2. 让复习更省操作

已有人工安排与跨课队列，下一步增加“下一题”“明天／3 天／7 天”快捷安排、撤销和本地时区提示，减少反复填写日期。先做用户可控的节奏，再考虑基于可靠记录的适应性排期；不凭一次高分制造掌握率，不后台自动大量出题。

### 3. 把摘录做成可带走的学习包

在现有私有摘录／书签上增加标题与原文搜索、按课程／来源整理、完整 Markdown／JSON 导出。导出必须遍历完整分页并保留出处和版本，不只导出页面上的 20 项，也不把私有摘录混入公共内容检索。现有笔记导出不等于摘录全量导出。

### 4. 提升阅读舒适度，不再盲目大改风格

在现有设置中增加字号、行距、行宽和一键恢复默认，保留用户的书架／阅读纸设计。验证 320／390／1440 宽度、200% 缩放与深色模式，保证选中文本、章节锚点、引用和键盘焦点不退步。优雅应来自层级、留白与阅读节奏，而不是增加装饰。

### 5. 独立设备备份与安全换机

现有完整冷备和隔离恢复已交付；下一阶段由用户明确选择非系统独立设备，增加恢复向导、旧版本匹配提示和凭据重新绑定流程，解决 D 盘同卷故障与 DPAPI 用户绑定限制。不能自动选择盘符、搬旧数据或导出明文密钥。

暂不优先排行、勋章、巨型知识图谱或更多模型选项。关键词检索也已经覆盖六类全文；当前只有 22 个视频，先用代表性大库测相关性与慢查询，再决定是否需要新索引，不为了技术名词先安装一套额外服务。

## 简短教学

- **是什么**：产品迭代（product iteration），沿真实使用路径补障碍，而不只是增加按钮。
- **为什么**：能打开阅读和练习页，不代表能保存学习位置、找回薄弱点并知道下一步该做什么。
- **通常怎么做**：补“学习 → 检验 → 反馈 → 复习”的学习闭环；把记录持久化，再用回归测试确认旧功能没坏。持久化就是关掉页面后记录仍存在；回归测试就是改新功能后重新检查旧功能。
- **下次怎么描述**：“请沿完整学习路径评审，区分已复现问题、已有能力增强和新功能；给优先级、验收标准和真实验证边界。”
