# 长课完整性、解释性评阅与状态恢复

日期：2026-11-20。工作区：`D:\event\vsummary`。这是已完成代码、模拟回归和前端构建的一轮迭代，不是正式服务上线或真实模型质量验收的证明。

这是前一轮的历史验收快照；其中“详记分批待实现”“首次响应丢失待处理”和五列扩容等状态已由 [后续全局迭代](global-product-iteration-20261120.md) 更新，请以新报告为当前状态。本页保留原轮次测试计数，不与后续结果混算。

## 本轮交付

### 1. 长课的结构化概况

- 原来只按字幕段分组，一条超长字幕仍会原样超出模型窗口；现在连续拆开超长段，保留每个原文字符和原始时间，不猜测子段秒数。
- 输入规划计入模板、消息包装、结构化 schema 和原有输出预留，另留 15% 输入估算余量。能放下的整体汇总维持原路径；放不下则分批生成章节，再用程序合并各批完整正文、要点与速览，不再次让模型压缩。
- 时间重叠的章节取区间并集；显示标题保持数据库长度约束，各原始标题留在正文，章节 ID 跨批唯一。
- 格式不合格仍保留原有最多两次纠错；错误说明只带字段位置、错误类型和说明，不再把整份错误输出塞回输入。网关在每次格式尝试及纠错发送前检查最终消息和 schema；超过配置窗口就明确失败，不静默删除课程材料或缩短输出。
- 这是 **结构化概况** 的长输入修复。独立 **AI 概括／深度详记生成器** 仍需另做长输入分批与图文对齐方案，本轮只是开放其已有模板，不能把两者混称为全部解决。

相关入口：`src/backend/video_summary/generation/prompts/summary.py`、`src/backend/video_summary/infrastructure/llm/litellm_summarizer.py`、`src/backend/shared/llm/litellm_gateway.py`、`src/backend/shared/llm/json_mode.py`。

### 2. 长正文的数据库容量

MySQL `TEXT` 最多容纳 65,535 **字节**，不是 65,535 个汉字。原文、章节或详记变长后，模型可以成功返回，数据库却可能保存失败。

新迁移 `0023_long_learning_content` 将以下五列扩为 `LONGTEXT`，不删减既有内容：

- `transcript_segments.text`
- `summaries.markdown`
- `summary_chapters.body`
- `notes.content`
- `ai_summaries.content`

三个 ORM 字段同步使用 MySQL/MariaDB 类型变体；另外两个表为原生 SQL。SQLite 保持 `TEXT`。MySQL/MariaDB 降级明确拒绝缩回原容量，避免长内容被截断。

**正式库仍为此前已应用的 0022，本次未执行 0023。** 下一次正常启动会走现有升级流程。类型变更可能重建表、短时锁表并占用额外 D 盘空间，应在没有活动任务时启动升级；保留既有冷备份，不将备份直接覆盖运行中的数据库。`LONGTEXT` 不是无限容量，传输包大小、磁盘与内存仍是实际限制。

### 3. 逐项学习反馈

- 保存并展示每个评分点的描述、得分、满分、作答原话、反馈、原文出处和可接受的等价表达。
- 描述、满分、出处 ID 与等价表达来自服务器保留的原评分规则，不接受评分模型擅自更改。
- 引用的作答原话必须真正在原答案中；任一点证据、题号、分值或可信度不可靠，整题及明细均标记需复核，不显示伪精确分数。课程内容更新时，旧评分明细同样撤分，但不改写数据库里的历史记录。
- 提交前仍不返回参考答案和评分细则。旧记录没有明细也能正常查看。
- 重复题检测只统一全角 ASCII、空白和明确题号，再精确比较。保留上下标、圈号和真实数值差异，不把 `x²`、`x₂` 与 `x2` 混为一题，不做可能误删内容的模糊语义去重。
- “引文存在”不等于“结论正确”，等价表达也不是机械关键词表；保留原文跳转与人工复核入口，未增加自动二次付费评审。

相关入口：`practice/service.py`、`practice/contracts.py`、`infrastructure/llm/practice_generator.py`、`infrastructure/persistence/practice_repository.py`（均位于 `src/backend/video_summary`）；前端 `PracticeRubricFeedback.jsx`。

### 4. 草稿与结果恢复

- 草稿和历史作答是两种独立状态；看历史、返回、刷新不会把新草稿替换成旧答案。“继续草稿”不会清空输入。
- 失败或评阅中的历史记录展示该次提交的原始答案，只读，不混入当前新草稿。
- 已确认任务编号与提交快照持久化。任务完成但结果读取失败时锁住再次生成/提交，只提供重新读取；页面刷新后继续原任务，不因 GET 失败再发付费 POST。
- 成功结果只清掉与已提交快照完全一致的旧稿，不删除之后修改过的草稿。切换视频后旧请求不能回写当前视频。

相关入口：`src/frontend/packages/workspace-ui/src/workspace/model/useVideoPractice.js`、`ui/views/WorkspacePracticeView.jsx`。

### 5. AI 概括页面

- 开放现有八种风格，包括深度详记、操作教程；选择风格本身不调用模型、不改现有正文。
- 重新生成前明确确认会调用 AI 并替换当前概括，提醒先导出手动修改；云端不支持重生成的约束不变。
- 保存等待接口结果，失败保留正在编辑的标题和正文，可直接重试，不再假装保存成功。
- 任务以已确认 job ID 恢复，SSE 推送与定期 GET 相互补充；读取失败、切换视频、整页刷新后仍读取同一任务，不重复生成。
- 概括已读取成功时同步已知工具状态，后续工具接口 503 不会把正文清回空页面。
- 新交互保持原有无可见滚动条设计，窄屏评分展开与出处跳转已实际截图检查。

相关入口：`model/aiSummaryJobs.js`、`model/useAiSummaryJob.js`、`model/workspaceContentActions.js`、`model/workspaceReducer.js`、`ui/views/WorkspaceAiSummaryView.jsx`（均位于 `src/frontend/packages/workspace-ui/src/workspace`）。

## 验证

| 项目 | 本轮最终结果 |
| --- | --- |
| 后端 unittest | 271/271，通过；含摘要 24、结构化错误与预算 9、长内容存储 6、学习检验 39 |
| 前端 Vitest | 89/89，12 文件通过 |
| Playwright | 22/22：14 个真实 App 组件树场景 + 8 个 fixture；所有 API mock |
| 前端生产构建 | 通过；重建共享 UI 和应用 dist |
| workspace-ui 边界检查 | 通过 |
| `git diff --check` | 通过；仅已有 LF/CRLF 通知 |
| 交叉审查 | 独立审查发现并修复标题超长、正文容量、纠错输入膨胀和概括完成/旧工具状态竞态 |

新增浏览器场景覆盖草稿/历史/刷新、已完成评阅读取失败及恢复、风格选择与确认、390px 逐项反馈出处、概括成功后工具 503、概括读取失败后刷新恢复。两个概括回归先复现失败再验证修复。测试不连接正式后端、不发送真实 AI 请求。

报告：`.cache/tests/backend-product-iteration.log`、`.cache/tests/frontend-product-build.log`。截图：`.cache/ui-ref/practice-read-recovery-390.png`、`.cache/ui-ref/practice-rubric-390.png`，均已实际查看。

仍有非阻断构建提示：Browserslist 数据旧，主 JS 约 756.69 kB、gzip 214.85 kB；没有为消除警告升级依赖。

## 依赖、产物与磁盘

**本轮新增依赖、工具安装、模型下载：0。** 沿用 Python 3.11.18、MySQL 8.4.13 与现有前端包；没有改变全局缓存配置、安装系统服务或搬迁既有程序。以下是本次核对的逻辑文件大小，不是本轮磁盘增长量：

| 内容 | 位置 | 字节数 |
| --- | --- | ---: |
| 已有运行时与 Python 包 | `D:\event\vsummary\runtime` | 2,247,908,521 |
| 已有前端依赖（含工具缓存） | `D:\event\vsummary\src\frontend\node_modules` | 206,604,949 |
| 应用生产包（覆盖重建） | `D:\event\vsummary\src\frontend\dist` | 3,028,138 |
| 共享 UI 生产包（覆盖重建） | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 2,235,679 |
| 测试 TEMP/TMP | `D:\event\vsummary\.cache\test-temp` | 4,291,487 |
| npm 缓存（原有目录） | `D:\event\vsummary\.cache\npm` | 39,132,340 |
| 验证日志/脚本（含旧产物） | `D:\event\vsummary\.cache\tests` | 4,435,664 |
| UI 截图/参考图（含旧产物） | `D:\event\vsummary\.cache\ui-ref` | 5,680,795 |

测试继续复用系统原有 `C:\Program Files\nodejs\node.exe`（26.3.0）和 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（157.0.4341.60），本轮没有重新安装或复制。浏览器业务草稿/任务编号仍在既有用户浏览器 localStorage，可能属于 C 盘用户配置；这些小型记录不是模型/课程文件。不能声称 Windows、浏览器或 Codex 整机零 C 写入。

正式数据库、课程数据和模型仍在 D 盘；本轮未写正式库。之前因策略拒绝未删除的隔离验证副本仍在 `D:\event\vsummary\.cache\migration-check-20261120`（273,272,709 字节），冷备份仍在 `.cache\backups\pre-quality-practice-20261120-030134\mysql`（286,221,507 字节），没有绕过拒绝再次删除。

## 上线状态与已知边界

1. 正式 HTTP 4173 与 MySQL 仍未运行；前面常规后台启动被工具策略拒绝，本轮未改入口绕过。用户正常入口是 `D:\event\vsummary\start.bat`，启动成功后才可验收真实服务和 0023 升级。
2. 测试证明分片/合并没有程序性截断及状态恢复逻辑成立，不证明模型一定不遗漏知识。没有重跑旧失败任务或付费重生成旧课，不能给出未经实测的新失败率或学习质量分数。
3. token 是 UTF-8 字节近似，不是供应商真实 tokenizer 的精确值。完整输入与输出预留不变；AI 概括的长课详记分批仍是下一项工作。
4. 防重复保证针对已拿到任务编号的恢复。首次 POST 响应完全丢失、尚未获得 job ID 时，后端活动任务锁并不等同于永久幂等；应先核对任务中心，不能承诺所有网络场景绝不重复付费。
5. 浏览器存储被禁用/写满会影响刷新恢复；跨标签全局协调、已删除任务的恢复管理仍可增强。普通失败不会自动重试收费任务。

## 简短教学

- **这是什么**：这是端到端可靠性与可解释评阅（explainable assessment）。不仅看“AI 有没有回答”，还看能否完整保存、能否恢复、能否解释依据。
- **为什么发生**：模型窗口、数据库字段容量、浏览器状态是三道不同限制；其中一道成功，不代表整条链路成功。
- **通常怎么做**：完整分段而非截尾、扩正文存储而非删内容、区分“提交任务”和“读取结果”，用稳定任务编号恢复；再用失败注入测试覆盖断线和晚到响应。
- **下次怎么描述**：“请检查长材料全链路容量、任务恢复的幂等性，以及评分证据是否可回溯。”幂等性指重复发送同一请求不会产生多份重复工作。
