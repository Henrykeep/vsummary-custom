# cookie 产品审查与迭代建议

日期：2026-11-21。范围：当前 D 盘工作区、正式服务 `http://127.0.0.1:4173`、已有学习资料的页面与代码。目的：寻找真实问题并给迭代排序，本轮不实施功能、不重启服务。

## 判断

当前版本已经具备导入、整理、阅读、提问和检验的主要能力。下一轮最有价值的工作是：先保障内容属于正确课程、用户编辑不会静默丢失，再让用户能够接着学、针对薄弱点复习、快速找回学过的内容。

保留用户最新版的暖中性色、书籍封面、阅读纸和胶囊导航。新增能力放进已有书架、练习结果和顶部操作，不再通过堆卡片、排行榜或大仪表盘扩大界面负担。

## 证据分级

- **页面复现**：在正式服务的独立浏览器页，通过真实 UI 观察到问题；不提交生成或评阅。
- **隔离复现**：调用当前源码的状态处理函数，用合成数据验证；不写真实数据库。
- **代码确认**：读取完整关键路径确认缺少保护，但未在真实数据上制造冲突、断网或付费生成。
- **产品建议**：现有能力的扩展，不将未提供的新功能称为 bug。

本次确认主页与课程页面可读取。对话入口会调用已有会话恢复接口；审查没有发送聊天消息、触发 AI 生成、提交练习、下载模型或修改真实笔记。用于验证的未发送测试草稿已清空，页面回到首页。

## 应先修的问题

### A1｜高优先级：知识卡片结果可能显示到另一视频

**证据：隔离复现 + 代码确认。**

路径：在 A 视频生成卡片，切到 B 视频，A 的任务随后完成。完成回调加载的确实是 A 的卡片，但派发更新没有 seriesId/videoId/jobId；reducer 直接替换当前页面卡片并标记当前工具 ready。B 已有卡片时，没有 generated 从 false→true 的变化触发重新读取纠正。

- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceContentActions.js:134`
- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceReducer.js:1125`

用现有 Vite 的内存模块加载执行实际 reducer，结果：

```json
{"selectedVideo":"video-b","visibleCardsVideo":"video-a","visibleTitle":"A card","crossedScope":true}
```

**解决方向**：请求、进度和结果都携带课程／视频／任务身份；更新对应资源的缓存，只有与当前视图匹配时更新页面。失败提示和订阅释放也使用同一作用域。

**验收**：A→B、A→B→A、快速重复生成、旧请求迟到、失败与取消分别验证；B 不显示 A 的卡片，也不出现 A 的错误提示。

### A2｜高优先级：笔记多窗口编辑会静默覆盖

**证据：代码确认，未对真实笔记制造覆盖。**

两个窗口读取同一版笔记，A 先保存，B 随后用旧底稿保存，B 会覆盖 A。数据库虽然有 row_version 并在更新时递增，但读取 DTO、更新请求和 UPDATE 条件没有把旧版本作为校验。

- `src/backend/api/schemas/contracts.py:93`
- `src/backend/video_summary/infrastructure/persistence/sql_video_workspace.py:1010`
- `src/backend/video_summary/infrastructure/persistence/sql_video_workspace.py:1048`

**解决方向**：响应返回版本号，保存提交 expected_version，数据库原子比较版本；旧版本返回 409。页面保留用户草稿，允许对比当前保存版与自己的修改。后续补笔记修订历史。

**验收**：第二个窗口不能无提示覆盖；冲突、断网、重试时草稿保持；同窗口正常连续保存不多出冲突。

### A3｜高优先级：对话目录与草稿不够可靠

**草稿：页面复现。** 第一课输入“验收草稿：只属于第一课，未发送。”，切到第二课，输入框仍显示同一文字。根因是页面只有一个 chatDraft，所有课程／话题共享；刷新后又没有持久化。

- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx:143`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx:178`

**历史目录：代码确认。** 新话题的列表与 ID 索引只存浏览器；后端有消息快照，却只有“按已知 ID 恢复”的接口，没有话题列表发现能力。换浏览器或清站点数据后，新话题可能从列表消失；这不等于数据库正文被删除。默认固定 ID 的旧话题可能仍能恢复。

- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceState.js:156`
- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceState.js:218`
- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceChatActions.js:135`
- `src/backend/api/routes/agent.py:227`
- `src/backend/video_summary/infrastructure/persistence/sql_agent_session_store.py:23`

**解决方向**：话题目录进项目数据库，提供按资源列出话题的接口，迁移现有浏览器索引；草稿按会话 ID 保存与恢复，并明确保存状态。

**验收**：两课草稿互不污染；刷新可恢复；同一本机服务换浏览器能发现已有话题；迁移不生成重复会话，不覆盖历史。

### A4｜中优先级：首页标题搜索漏掉视频收纳区

**证据：页面复现 + 代码确认。** 首页搜索“B站导入”，页面提示“没有找到相关的系列或视频”，下方却仍显示 B站导入卡片。搜索先排除了 B站导入／单个视频两类特殊系列，只搜索普通系列；收纳卡又不受搜索词控制。

- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx:419`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx:439`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx:583`

**解决方向**：所有来源统一参与标题搜索，结果显示具体命中视频与所属课程，点击直达；搜索结果和“无结果”用同一份集合计算。

**验收**：普通课程、B站收纳、单个视频标题都能命中；只匹配第 15 节时结果能够直接打开第 15 节；清搜索恢复原书架。

### A5｜中优先级：短视频练习范围默认值不合法

**证据：代码确认，未提交真实生成。** 练习结束时间固定默认 300 秒，前端只校验开始／结束顺序。120 秒视频启用分段练习后，0–300 秒能提交，被后端正确拒绝；随后还会进入需要处理的原请求恢复状态。

- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx:30`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx:43`
- `src/backend/video_summary/infrastructure/persistence/practice_repository.py:117`

**解决方向**：有已知时长时默认 min(300, 时长)，显示总时长与有效范围，提交前校验；切换视频时同步其范围。时长未知时明确说明，后端仍做最终校验。

**验收**：30／120／300／900 秒视频、未知时长和切换视频均正确；无效范围在本地解释原因，不先创建恢复记录。

### A6｜中优先级：部分生成完成后的结果读取失败被吞掉

**证据：代码确认，未对正式服务故障注入。** 通用完成刷新将多个读取串在一起，任一失败会跳过最终 dispatch，外层 catch 忽略错误。重新生成已有概览时，其读取 effect 又没有任务完成标识依赖，可能保留旧正文而不说明读取失败。AI 概括和工具状态有额外完成任务兜底，不能泛称所有内容都不更新。

- `src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceDataEffects.js:27`
- `src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceDataEffects.js:62`
- `src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceDataEffects.js:432`
- `src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceDataEffects.js:646`

**解决方向**：生成状态与结果读取状态分开；保留成功读取的部分，显示“生成完成，结果暂未读取”，提供只读重试。

**验收**：概览、工具、AI 概括任意一个 GET 失败都不吞掉其他成功结果；重试只读原结果，不再次生成。

## 性能与任务体验

### B1｜按需加载和静态缓存

正式服务 HTTP 实测：首屏 HTML 引用的 JS、CSS、motion、icons 合计至少 1,172,752 B，主 JS 800,240 B。请求 gzip/br 后仍返回原始长度、无 Content-Encoding，静态资源统一 no-store。关闭着的设置与导入面板也同步加载。

- `src/backend/api/http/static_assets.py:29`
- `src/frontend/src/local-features/workspace/localHost.jsx:7`
- `src/frontend/src/local-features/workspace/ui/LocalPanels.jsx:2`

先懒加载设置／导入／用量模块；对带内容哈希的资源提供长期缓存，HTML 保持及时更新；需要压缩时只处理静态文件，避免给 SSE 加缓冲。这是可测的资源负担，目前 localhost 没有复现明显网络卡顿，优先级低于内容与数据正确性。

### B2｜空闲轮询降频

RAG、已启用的本地 ASR 模型状态和知识索引三条轮询，空闲通常各 5 秒一次；三条同时启用时约 36 次/分钟，未按标签页可见性或设置打开状态调整。云 ASR 等配置可能少一条，不能说所有用户始终都是 36 次。

- `src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects.jsx:31`
- `src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects.jsx:80`
- `src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceDataEffects.js:227`

下载中保持及时刷新，空闲延长间隔，隐藏页暂停或更低频，恢复可见立即同步。已有活动任务列表具备隐藏页降频，不重复改那部分。

### B3｜统一任务中心

目前首页任务条只收 video 类型的活动任务，终态从条中移除；行内只有标题和状态。课程级、模型级任务与失败历史散落在各入口，用户难判断“正在做什么”“失败后去哪处理”。

- `src/frontend/packages/workspace-ui/src/workspace/model/useActiveVideoJobs.js:32`
- `src/frontend/packages/workspace-ui/src/workspace/model/useActiveVideoJobs.js:90`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx:194`

建议一个紧凑任务抽屉，分“进行中／需要处理／最近完成”，涵盖下载、转写、生成、模型与课程导入。每条显示真实阶段、原任务身份、可定位资源和具体恢复动作。只读重试、重发原请求、重新生成必须明确区分。未知进度不编造百分比；取消请求不能提前显示已停止。

## 最值得新增的功能

| 顺序 | 功能 | 第一版边界 | 用户收益与验收 |
| --- | --- | --- | --- |
| 1 | 继续学习 | 保存上次课节、播放位置、阅读锚点、手动完成标记；书架显示一个继续入口 | 刷新／重启后直达原处；“已生成”与“学过”分开，播放结束不等于掌握 |
| 2 | 错题本与复习队列 | 聚合现有可信评阅结果，按知识点／课程筛选，回看出处，重练薄弱题，记录后续复习 | 先回答再揭示解析；“待复核／来源已变”不算错题；保留每次作答版本与时间 |
| 3 | 跨课程全文检索 | 搜索标题、逐字稿、AI 概括与手动笔记；返回片段、来源、时间点并直达 | 输入知识点可以找到讲解位置，不要求记住视频标题；先完善关键词搜索，再结合现有检索模型 |
| 4 | 划线提问、摘录与书签 | 阅读时选中一段文字，解释／举例／保存摘录；引用跟随来源和版本 | 不用复制粘贴来回切页；区分课程原文、用户笔记和 AI 补充，来源变更能提示 |
| 5 | 课程工作区备份与恢复 | 导出数据库学习记录、笔记、练习与会话目录；媒体按需包含，默认排除可重建大模型／缓存 | 可在 D 盘指定位置备份，恢复前验证清单与完整性，不能只复制运行中的 MySQL 文件冒充一致备份 |

现有练习历史已在数据库持久化，复习功能应在其上扩展。已有同组“再答一次”仍偏向返回草稿，专门的闭卷重练应保存新一轮尝试，不悄悄覆盖旧答案。不把少量题目得分展示成精确“掌握率”。

目前播放位置只存 `WorkspacePage.jsx:145` 的内存 Map，页面内切换可续播，刷新丢失；因此“继续学习”应做成持久能力，不能只是换一个首页按钮。

## 设计参考

本次新的 Mobbin 检索一部分只返回元数据，另一请求连接超时；没有根据应用名称猜测页面设计。重新实际查看了此前保存在 D 盘的两张参考：

- [Babbel 结果与复习](https://mobbin.com/screens/2b82718a-ea68-4be0-93a1-1829bf9da6e5)：结果页同时提供纠错和继续复习，值得借鉴“看完反馈后下一步明确”；不照搬品牌色，也不把全部学习压成一道分数。
- [Circle 课程检验](https://mobbin.com/screens/b6376625-f021-4063-a45c-61c097d747da)：课程目录与练习进度连在一起；借鉴课节定位，不照搬其自动通过结论。

参考文件分别为 `.cache/ui-ref/mobbin-20261121/babbel-results.webp` 和 `circle-results.webp`，都是既有文件，本轮没有新增下载。

## 建议迭代顺序

1. A1–A3：内容作用域、编辑冲突、对话目录与草稿可靠性。
2. A4–A6：补齐搜索、分段练习校验、生成完成后的读取恢复；配合 B3 统一任务入口。
3. 继续学习 + 错题复习：优先完成“学到哪、哪里不会、下一步练什么”的闭环。
4. 全文检索 + 划线操作，提高资料复用和阅读效率。
5. 性能优化按实测数据推进，工作区备份在用户资料持续增长前完成。

暂不优先新增排行榜、打卡勋章、AI 自动每日生成大量题目、巨型知识图谱首页或更多模型下拉选项。这些不是当前最主要的使用障碍。

## 本轮产物与边界

- 新增依赖、工具、运行时、模型、字体、设计参考下载：0。
- 新增审查报告：`D:\event\vsummary\docs\product-audit-cookie-20261121.md`。
- 隔离 reducer 复现使用已有 D 盘前端依赖，TEMP/TMP 指向项目 `.cache/test-temp`，没有启动第二份服务或修改真实数据。
- 没有修改业务源码、设置或数据库，没有运行大规模回归；本报告不声称上列问题已经修复，也不代表穷尽所有问题。

## 教学

**是什么**：本次是产品体验审查（UX Audit）与可靠性审查。**为什么会发生**：异步结果缺少所属资源身份、可恢复的用户信息只留浏览器、校验在太晚的环节发生。**通常怎么解决**：先保护数据与上下文，再补用户下一步行动，最后做按需加载等性能优化。**下次这样描述**：“按真实用户路径审查，区分已复现缺陷、代码风险和新增功能，并给优先级与验收标准。”
