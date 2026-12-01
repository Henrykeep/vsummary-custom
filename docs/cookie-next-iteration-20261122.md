# cookie 下一轮产品优化建议

日期：2026-11-22，Asia/Shanghai。工作区：`D:\event\vsummary`。

> 后续状态更新：本文保留提出路线图时的只读审查和历史数字。R0–R8 首版后续已实现、验证并部署；当前结果、未覆盖边界与新建议见 `D:\event\vsummary\docs\cookie-roadmap-delivery-20261122.md`，不要把本文的旧服务资源、任务存量或“尚未实现”描述当成当前状态。

## 本轮做了什么

只读审查当前正式页面、源码、任务与存储接口，重新核实上一轮修复后的产品短板。没有修改业务代码、数据库或设置，没有重新部署，也没有调用真实 AI、下载课程或模型。

审查时正式服务健康，主资源仍为 `/assets/index-r3Y7J8oU.js`。上一轮 A1–A6 的可靠性修复不重复列为待修；新建议没有冒充已经实现。

当前 cookie 已能完成导入、整理、阅读、提问与练习。下一步应优先回答三个问题：**我学到哪里了？哪些地方还不会？下一步该做什么？** 保留用户最新版的暖中性色、书封、阅读纸与胶囊导航，不用大仪表盘或更多卡片掩盖真正的流程缺口。

## 证据边界

- **页面确认**：在正式页面通过 UI 与 DOM 核对，不提交生成、评阅或聊天。
- **代码确认**：核对当前实现的完整关键路径；未在真实业务数据上制造故障。
- **接口实测**：本轮读取正式 HTTP；历史任务存量不能当成修复后的失败率。
- **产品建议**：尚未提供的能力是新功能，不直接称为 bug。
- **历史证据**：旧验收报告只说明当时覆盖范围，不能代替这次的检查。

## 先修一个新确认的显示问题

### R0：课程概览主标题被生成标题覆盖

**页面确认 + 代码确认。** ROS2 课程全局概览全部加载后，21 节中有 20 个章节标题显示为 `source`。另一节显示“ROS 1 与 ROS 2 的对比”。左侧原课节标题仍然正确。

读取路径是结构化 `/summary`，不是 AI Markdown 正文的第一个标题。加载前使用 `video.title`，加载后改成 `summary.title ?? video.title`，所以非空的 `source` 能覆盖正确的课节名：

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceSeriesOverviewView.jsx:79`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceSeriesOverviewView.jsx:100`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\workspaceViewModel.js:184`
- `D:\event\vsummary\src\backend\api\routes\videos.py:104`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\sql_generation_adapters.py:83`

**建议**：章节主标题固定使用课节序号与原视频名称；有意义的生成标题作为正文副标题。生成和发布时明确区分“来源名称”与“内容主题”，不要靠通用文件名决定导航。旧资料不必重新生成或删改正文。

**验收**：等待所有请求返回后，课节名仍稳定；空标题、`source`、与原名不同的主题标题都不破坏定位；展开、跳转、手机及键盘操作仍关联正确视频。

这是本轮新增发现，不在上一轮已经交付的 A1–A6 范围内；也不证明整篇概括内容损坏。

## 下一版最值得交付

### R1：继续学习与独立学习记录

**增强已有续播，新增持久学习记录。** 播放位置目前保存在页面的 `useRef(Map)`，能在同一次打开期间切课续播，刷新后丢失；AI 概括阅读位置也只是组件内存状态。现有“已生成／已整理”文案是处理状态，没有错误地称为“已学完”，但尚无独立学习完成记录。

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspacePage.jsx:144`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspacePage.jsx:498`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceAiSummaryView.jsx:52`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspaceLibraryHomePane.jsx:323`

**第一版**：按工作区、课程和视频保存上次课节、播放位置、阅读锚点、内容版本与学习时间；书架只有一个显眼的“继续学习”入口。允许用户主动标记已学完，独立于资料生成状态。若做服务器持久化，可统一不同浏览器的读取；若首版只存浏览器，则必须明确其范围，不能宣称跨浏览器同步。

**验收**：看至 06:30 或某个小节后刷新／重开能恢复；A/B 课程不串记录；正文改版后的旧锚点有合理回退；自动生成完全部内容不等于全部学完。

### R2：跨课程复习队列，随后补薄弱点变式练习

**现有基础**：单选、多选、简答、应用情景、评分点与出处、需要复核提示、历史作答、同题再答都已经存在。新请求会建立新作答记录，旧历史保留，不应再包装为待新增能力。

**实际缺口**：当前“待巩固”是当前作答的筛选，题集与查询主要绑定单个视频；没有跨课持久复习队列。重新出题参数没有明确的薄弱知识点或原题关联，随机换题不一定检验原来的理解缺口。

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspacePracticeView.jsx:62`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useVideoPractice.js:620`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\practice_repository.py:267`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\practice_repository.py:309`
- `D:\event\vsummary\src\backend\video_summary\practice\contracts.py:30`

**第一版**：聚合有可信评阅依据的薄弱题，按课程筛选、回看出处、加入复习、设置到期时间。后续让用户选择 1–3 个薄弱知识点，用不同情景重新检验；新题继续独立复核，保留新旧题关系与每次作答记录。用户明确点击才调用 AI，不自动不断出题。

**验收**：待复核、来源过期或未作答不能简单算作错题；刷新保留安排；删除题集同步处理队列；变式不是换几个字，正确替代解法不能被错误扣分。

### R3：质量评测与内容覆盖检查，与学习功能并行建设

**增强已有质量保障，而不是从零增加复核。** 当前题目生成已有独立复核，简答评阅已有原文依据和可信度校验；深度详记已按完整材料分段并拼合。没有理由为了节省输入而截短课程，或只通过加长输出证明质量。

已有真实合成验收覆盖三种用例、四次模型调用，并明确保留人工语义检查需求。这不是“从没验证”，但覆盖还不足以代表各种课程与学生答案。

- `D:\event\vsummary\src\backend\video_summary\infrastructure\llm\practice_generator.py:102`
- `D:\event\vsummary\src\backend\video_summary\practice\service.py:227`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\llm\litellm_note_generator.py:280`
- `D:\event\vsummary\tools\verify_practice_quality.py:130`
- `D:\event\vsummary\.cache\quality-tests\practice-live-20261120.json:1`

**第一版**：固定一批人工标注的跨课程评测样本，覆盖同义答案、替代解法、部分正确、歧义选项、否定语义、未给出的前提及长课尾部细节。分别记录错判、无依据结论、遗漏概念与评分一致性，记录模型与提示词版本。真实模型评测作为明确的独立执行，不隐含在阅读或搜索中。

**内容体验**：提供简洁导览、完整深度正文、可回看的原文依据三个阅读层次；保留完整材料，只让读者更容易找到重点。以后再加知识点覆盖清单，不把引用数量、篇幅或一次高分当成完整覆盖与精确掌握率。

**验收**：同义正确答案和替代解法不误扣；缺少条件的答案能说明缺口；漏掉关键前提的详记能被识别；旧内容标注未评估而不凭空宣称通过。

## 接着加，提高学习资料复用率

### R4：跨课程全文检索

标题检索已修好，但仍只查课程名、视频名及别名。下一步查已经保存的逐字稿、概括和笔记，返回命中片段、课节、内容类型与时间／锚点，并复用已有原文跳转。

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\libraryTitleSearch.js:7`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspaceLibraryPanel.jsx:739`

先做好关键词检索，再融合已有语义检索能力；每次搜索不需要调用 AI。正文重生成后索引更新，标题没有关键词但正文有时仍应命中。索引属于派生数据，不能成为唯一资料副本。

### R5：选中文本提问、摘录与书签

已有引用预览、原文回看与普通笔记；未在生产前端找到划线提问或书签入口。先做“选中一段 → 放进问题草稿／保存摘录”，携带课程与来源锚点。准备草稿不等于自动发送，正式发送才调用 AI。

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\shared\WorkspaceMarkdownMessage.jsx:112`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceNotesView.jsx:144`

首版不做复杂的多色标注系统。摘录跨刷新保存，切课不会把 A 的文本送给 B；手机长按与键盘都应可用。导入成功页另补“打开刚导入的课程”，这是比增加新手教程更小、更直接的流程完善。

## 并行优化底层体验

### R6：统一任务抽屉与可操作的失败原因

当前持久任务、分页、统计、取消与事件重放已有底座；书架只显示活动任务，课程、模型和历史失败仍分散。建议顶部一个紧凑任务入口，分进行中、需要处理、最近完成，定位到原课程与原操作。

本轮约 01:02 的正式历史存量为 40 条：25 成功、15 失败，其中 13 条为 `bilibili_risk_control`，1 条内部错误，1 条练习独立复核拒绝。**这些是历史记录，不是本轮修复后的失败率。** 源站风控应给出登录状态检查、等待和可控重试，不能靠无脑提高并行或不断重试解决。

- `D:\event\vsummary\src\backend\api\routes\jobs.py:47`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\job_repository.py:860`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspaceLibraryHomePane.jsx:182`

**验收**：所有任务类型明确归类且分页无遗漏；读取已完成结果不触发再生成；修配置、读取结果、重发失败请求三种操作清楚区分；未知进度不编造百分比；历史失败不批量自动重跑。

### R7：继续减轻首次加载与空闲负担

工具页、Markdown、导图和图表已经按需加载；仍可拆出提前加载的本地设置／导入。正式主 JS 实测 829,489 B，请求 `gzip, br` 仍没有 `Content-Encoding`，带哈希资源也统一 `no-store`。这是已测得的资源负担，不等于已经复现 localhost 严重卡顿。

- `D:\event\vsummary\src\backend\api\http\static_assets.py:29`
- `D:\event\vsummary\src\frontend\src\local-features\workspace\ui\LocalPanels.jsx:2`
- `D:\event\vsummary\src\frontend\src\local-features\workspace\model\LocalWorkspaceEffects.jsx:31`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useWorkspaceDataEffects.js:224`

对带内容哈希的静态资源设置长期缓存，只压缩静态响应；首页 HTML 及时更新，SSE 不增加缓冲。模型与索引状态空闲读取可由 5 秒延长到 30–60 秒，隐藏页暂停非必要轮询，返回页面立即同步；活动下载仍及时更新。活动视频任务已有后台暂停，不重复从零改。

**验收**：测实际 HTTP 传输量、二次加载命中、可操作时间和空闲五分钟请求数；新版本不会读到旧 HTML；事件逐条到达和断线恢复不退步。构建日志的 gzip 估算不等于服务器已经压缩。

### R8：完整工作区备份与恢复演练

已有数据库冷备与前端回滚备份，但不等于当前整个学习工作区能恢复。数据库和 Blob 文件分开，本轮正式完整统计 Blob 为 1,637,072,054 B、数据库为 283,517,113 B；凭据还绑定当前 Windows 用户。

- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\file_blob_store.py:101`
- `D:\event\vsummary\src\backend\local\persistence\local_credentials.py:26`

第一版可采用明确维护窗口的完整冷备，暂停所有写入，备份数据库、实际资料和版本清单，再在独立 D 盘目录恢复验证。模型与可重建缓存默认不包含；浏览器草稿范围单独说明。换机恢复需重新绑定凭据，不能直接导出明文密钥。

**验收**：课程、笔记、练习、会话与图片引用共同恢复；缺文件或版本不兼容时明确失败；演练不覆盖运行库。D 盘同卷副本主要防误改，防整块硬盘损坏还需要用户另选存储位置。

## 推荐交付顺序

1. **先做小而确定的 R0**：稳定课节标题，避免学习导航混乱。
2. **下一版主线 R1 + R2 第一阶段**：继续学习、跨课复习队列；R3 的固定质量评测并行建设。
3. **随后 R2 变式练习 + R4 + R5**：针对弱点检验，把资料找回和阅读提问接起来。
4. **R6–R8 分批并行**：任务体验、实测性能、恢复能力；完整备份应在真实用户资料继续增长前完成，不无限后置。

暂不优先排行榜、勋章、复杂打卡、自动每天大量出题、首页巨型知识图谱或更多模型选项。它们会增加界面和使用负担，却不能替代续学、可靠复习与完整恢复。

## 设计参考与磁盘记录

本轮重新实际打开了此前保存在 D 盘的两个 Mobbin 案例：

- [Babbel 结果与复习](https://mobbin.com/screens/2b82718a-ea68-4be0-93a1-1829bf9da6e5)：明确区分正确／错误，并给纠错与继续复习动作；借鉴下一步清晰，不照搬品牌色。
- [Circle 课程检验](https://mobbin.com/screens/b6376625-f021-4063-a45c-61c097d747da)：把课节目录、练习与继续学习放在同一条流程中；不照搬单次分数就自动通过的判断。

来源文件为 `D:\event\vsummary\.cache\ui-ref\mobbin-20261121\babbel-results.webp` 与 `D:\event\vsummary\.cache\ui-ref\mobbin-20261121\circle-results.webp`，均为既有文件。

本轮新 Mobbin 查询只返回了元数据，尝试从高分辨率链接下载两张新参考图均超时，因此没有根据应用名称猜测其设计，也不把它们列为实际看过的案例。指定的 D 盘目标目录 `D:\event\vsummary\.cache\ui-ref\cookie-roadmap-20261122` 没有下载成功的文件。

新增依赖、工具、运行时、模型、字体：**0**。唯一新增实质产物是本报告；没有主动写入 C 盘应用数据。当前正式存储接口没有系统盘路径警告；缓存和运行时限时扫描标记未完成时只可视为下限，不当成完整大小。

## 简短教学

- **是什么**：产品体验评审（UX audit）与迭代路线图（product roadmap）；前者找用户使用中的障碍，后者决定先交付什么。
- **为什么**：拥有阅读与练习按钮，不代表能持续记住学习位置、找回弱点并指导下一步。信息丢在临时内存里也会打断这条流程。
- **通常怎么做**：优先完成学习闭环，再增加功能。学习闭环就是“学 → 做 → 得到反馈 → 针对弱点再学”；生成完成与真正学会必须分开。
- **下次怎么描述**：“请从真实学习路径评审，区分已复现问题、已有能力增强和新功能，并给每项验收标准，不只罗列功能名。”
