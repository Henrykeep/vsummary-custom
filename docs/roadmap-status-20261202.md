# 路线图现状盘点（仅只读核对）

审计时间：2026-12-02 15:46（Asia/Shanghai）
审计基线：本地 `main`，HEAD `08a5222 perf(workspace-ui): lazy-load course reading pane, settings actions, SSE client, and practice subpanels`
审计对象：

- `docs/cookie-practice-issues-and-roadmap-20261122.md`
- `docs/cookie-continuation-20261122.md`

审计方式：只读查看源码、迁移、测试和同日交付文档；未修改产品代码、未修改测试、未触碰其他工作线文件、未调用模型、未执行备份/恢复。当前工作区中并行工作线的未提交改动保持原样（见文末「审计时的工作区状态」）。

状态口径：

- **已完成**：源码与验收证据均存在；文档写明的验收边界如未覆盖，会在备注中单独说明。
- **进行中**：能力部分落地或已由并行工作线起草，但尚未形成可签署的验收闭环；括号内注明当前承接方/证据位置。
- **未开始**：没有对应源码或验收证据。
- **非交付**：文档中的原则、非目标或历史记录，不是可勾选的功能项。

---

## 一句话结论

11 月 22 日两份文档中的绝大多数 P1/P2 功能，已在 12 月 2 日的主线提交中落地：单题/跨题核对、学习证据时间线、可分享学习位置、备份向导与只读预检、保存时原文投影、首屏拆包、两阶段评分、复习节奏、摘录与学习包、阅读设置均已有对应代码和测试。当前真正未闭环的是**人工语义金标准与真实异机恢复演练**；其中成对金标准已由并行工作线起草，仍待人工逐条签核。两份 11-22 文档本身没有随代码更新，部分「现状」和「下一步」已过期。

---

## 状态总表

### A. `docs/cookie-practice-issues-and-roadmap-20261122.md`

| 编号 | 文档项目 | 状态 | 主要依据 |
| --- | --- | --- | --- |
| D1-1 | 当前已实现：本人核对记录（含 7 条边界） | 已完成 | `practice_issues.py`、`practice_issue_repository.py`、迁移 `0030`、`usePracticeIssues.js`、`PracticeIssuePanel.jsx` |
| D1-2 | P1 学习证据时间线 | 已完成（有遗留缺口） | `learning_evidence/` 后端、`WorkspaceLearningEvidenceTimeline.jsx`；遗留见 D1-2 |
| D1-3 | P1 跨题「本人待核对」清单 | 已完成 | `GET /api/practice/issues`、`WorkspacePracticeIssueInbox.jsx`、`practiceIssueInbox.js` |
| D1-4 | P1 可返回、可分享的学习位置 | 已完成 | `workspaceLocation.js`、`useWorkspaceLocationNavigation.js`、分享/导航测试 |
| D1-5 | P1 完整备份的应用内向导 | 已完成（实现与只读预检）；真实演练不在本项 | `WorkspaceBackupWizard.jsx`、`backup.py`、`backup_preflight.py` |
| D1-6 | P2 保存时原文的阅读投影 | 已完成 | `savedSourceProjection.js`、`SavedSourceSnapshotProjection.jsx` |
| D1-7 | P2 首屏加载性能 | 已完成（本地回环实测）；弱网/低端未测 | `vite.config.js` 拆包、懒加载、`docs/first-screen-performance-20261202.md` |
| D1-8 | 质量优先，不等于无限加长（内容验收） | 进行中（并行工作线起草成对金标准；人工签核未开始） | `docs/practice-paired-gold-20261202.md`（未提交）、`tools/practice_semantic_review.py` |
| D1-9 | 不优先做什么 | 非交付（原则）；抽查未发现排行榜/徽章/巨型知识图谱 | — |
| D1-10 | 本轮实际查看的 Mobbin 参考 | 非交付（参考记录） | 文档内记录与 `.cache/ui-ref` |
| D1-11 | 本轮验证的解释 | 非交付（历史验证记录；数字已过期） | 见「不一致」X9 |

### B. `docs/cookie-continuation-20261122.md`

| 编号 | 文档项目 | 状态 | 主要依据 |
| --- | --- | --- | --- |
| D2-1 | P0 内容与评分质量（两阶段复核/盲判） | 进行中（工程实现完成；人工金标准进行中） | `practice_generator.py:43-68`、`practice/service.py:600`、`tests/test_practice_grounding.py` |
| D2-2 | P1 复习节奏（下一题/明天·3天·7天/撤销/时区/版本冲突） | 已完成 | `ReviewScheduleControls.jsx:97-113`、`review_repository.py:282-305`、`useReviewQueue.js` |
| D2-3 | P1 私人摘录与学习包 | 已完成 | `reading_mark_repository.py:160-185,219-236`、`study_pack_exports.py:23-260` |
| D2-4 | P2 阅读舒适度（字号/行距/行宽/默认/账号独立 SQL） | 已完成 | `reader_preferences` 路由与仓库、`readerPreferencesApi.js:1`、`WorkspaceReaderPreferencesControls.jsx:5-46` |
| D2-5 | P1 安全备份与恢复（非系统目标/设备检查/版本/凭据指引） | 已完成（实现与只读预检）；真实异机演练未开始 | `backup_preflight.py:381-415`、`WorkspaceBackupWizard.jsx` |
| D2-6 | 不做的捷径（5 条） | 非交付（原则）；抽查无明显违背 | — |
| D2-7 | 盘符与资料范围 | 已完成（摘录/设置走 SQL，学习包在 D 盘）；备份默认盘符冲突已由 452f66a 修复，见 X3 | `study_pack_exports.py`、`reader_preference_repository.py` |
| D2-8 | 验收清单 10 项 | 9 项已完成、1 项（综合全量）为历史证据；当前未重跑 | 见 D2-8 明细 |
| D2-9 | 仍需继续 #1：P0 人工金标准 | 进行中（并行 agent 起草 5 对成对样本；`user_review_status=not_reviewed_by_user`） | `docs/practice-paired-gold-20261202.md`（未提交） |
| D2-10 | 仍需继续 #2：显示具体复核差异及前提 | 已完成 | `efc1c6b`、`practice/service.py` 的 `_review_differences`、`PracticeRubricFeedback.jsx` |
| D2-11 | 仍需继续 #3：原作答/新情景对照 | 已完成 | `PracticeTransferComparison.jsx:104-110` |
| D2-12 | 仍需继续 #4：首页一次突出一个下一步 | 已完成 | `WorkspaceLibraryHomePane.jsx:251-275` 的「继续学习」单入口 |
| D2-13 | 仍需继续 #5：真实独立设备恢复演练等 | 未开始 | 无真实演练/DPAPI 重绑定/菜单 200%/实时任务延迟证据 |

---

## A 部分逐项核对

### D1-1 本人核对记录 —— 已完成

文档列出的边界逐条对应到代码：

- **读写不调用模型、折叠时不批量读**：单题仓库没有模型依赖；前端 `usePracticeIssues.js` 只在 `opened` 为真且非 strictEntry 时刷新（`usePracticeIssues.js:184-188`），折叠态不会逐题读取。
- **补充理由、确认、关闭/重开与历史**：`append_event` 只追加 `PracticeIssueEvent` 并递增 `row_version`，不写作答、不改评分（`practice_issue_repository.py:554-589`）；历史事件按版本顺序返回（`:189-192`）。
- **确认不改分、不改复习资格、不把待复核算错**：确认动作只改核对记录自身状态；学习证据时间线把 `pending_review` 与可靠掌握分离（见 D1-2）。
- **保存当时原题、原作答、原评阅与来源版本**：创建时 `_snapshot()` 深拷贝并记录 `snapshot_hash`（`practice_issue_repository.py:531-538`）。
- **未答遮蔽**：只有 `reference_visible === true` 才返回参考回答/评分细则/原文快照；投影组件也二次校验（`savedSourceProjection.js:43-44`、`SavedSourceSnapshotProjection.jsx:22`）。
- **异常原始分数保留**：`PracticeIssuePanel.jsx:47` 直接展示原始分数并注明「仅供追溯」，不裁剪、不改写。
- **上下文变化不回填**：单题 hook 以身份/绑定/来源版本构造 live 判定（`usePracticeIssues.js:50`、`:159`、`:350`），接口切换与 scope 变化会使旧响应失效。
- **断网保存原请求编号、重试不重复**：创建与事件都带 `request_id`，重复请求走 `_recover_receipt()` 返回原受理结果（`practice_issue_repository.py:504-511`、`:527-529`）。
- **删除题集时物理清除**：`delete_set()` 在软删除题集的同一事务内 `DELETE FROM practice_issues`，事件/受理记录按 `issue_id`/`event_id` 级联（`practice_repository.py:612-615`、迁移 `0030_practice_issues.py:21-58`）。

### D1-2 学习证据时间线 —— 已完成（有遗留缺口）

- 稳定目标编号：`kt_<sha256(series,video,objective,anchors)>`、`kf_<...objective>`，缺目标/锚点时退回 `ktq_` 且不参与掌握状态（`learning_evidence/timeline.py:94-110`）。
- 五种状态齐全，且选择题正确只进 `practice_evidence`、不计作独立讲清（`timeline.py:308-366`）。
- 待复核与来源过期不能成为可靠掌握：`pending` 抑制 `explained_once`（`:315-325`），`stale` 在掌握判定前排除（`:316-320`）。
- 每条状态带原题/作答/摘录/阅读位置/核对的精确导航（`timeline.py` 证据构造；前端 `WorkspaceLearningEvidenceTimeline.jsx` 各状态均有点开入口）。
- 无掌握百分比：后端不返回派生指标，前端 `FORBIDDEN_METRIC_KEYS` 直接拒绝（`learningEvidenceTimeline.js:131-138`）。
- 删除原记录后无假进步：聚合每次从原始记录重算，无派生缓存（仓库 `learning_evidence_repository.py:29`、`:42-108`）。
- 长课程尾部可关联：测试覆盖 60 个目标与 3590–3600 秒尾部锚点。
- **同锚点差异提示**：`family_id` 由 `series/video/objective` 组成（`timeline.py:103`），而 `objective_changed` 只在同一 family 内比较（`:194`），因此该字段结构上恒为 `false`；目标措辞改写会落到新 family。已补 `same_anchor_targets`：同一视频、完整锚点集合相同、目标不同的两个有证据目标互相列出（对称，在状态筛选与分页前计算，`:219-403`）。这只回答「同一片段上还有哪些目标」，措辞改写仍不合并 family、不标 `superseded`、不做语义等价判断。另：仓库把匹配题集全部取回后在 Python 中过滤/排序/切片（`learning_evidence_repository.py:42-108`），长数据集是可扩展性风险，不是当前正确性问题。

### D1-3 跨题「本人待核对」清单 —— 已完成

11-22 文档称「还没有跨题私有待核对入口」，该结论已过期：

- 后端 `GET /api/practice/issues` 按认证上下文限定 `workspace_id/actor_id`，支持状态/课程/疑问对象/UTC 时间筛选、1–50 条分页与 HMAC 签名游标（`practice_issues.py:55-79`、`practice_issue_repository.py:429-478`）。
- 列表批量核验原题集/生成任务/作答/评阅归属与完整事件链；缺失原记录返回 `navigation_status=unavailable`，不选替代题、不回退（`practice_issue_repository.py:383-471`）。
- 只返回安全摘要，不加载题集来源快照、原回答、评阅正文或核对大快照（`practice_issue_repository.py:429-478`）。
- 前端 `practiceIssueInbox.js` 对响应做严格键校验、游标/筛选/身份绑定和不可访问状态处理；`WorkspacePracticeIssueInbox.jsx:132-146` 精确跳转，`WorkspacePage.jsx:555-562` 复用 `openSavedContent → requestNavigation` 的未保存草稿守卫。
- 入口在「学习记录」菜单：`WorkspaceToolbar.jsx:136-138`，并支持 `?view=practice-issues`。

### D1-4 可返回、可分享的学习位置 —— 已完成

11-22 文档称「没有完整浏览器前进/后退导航层」，该结论已过期：

- `workspaceLocation.js` 统一读写课程、课节、工具、笔记、练习记录、练习疑问五类位置，并做互斥/重复参数/ID 校验（`:5-105`）。
- `useWorkspaceLocationNavigation.js` 监听 `popstate`，区分 `pushState/replaceState`，用位置索引与 pending 保存状态处理后退/前进（`:130-217`）。
- 分享链接只含资源 ID，不含账号、草稿或私有正文；`buildShareableWorkspaceLocation` 在 `workspaceLocation.js:110-120`。
- 失效记录空态与跨课程隔离有对应测试（`tests/frontend/workspace-location-navigation.test.jsx`、`workspace-location-sharing.test.jsx`）。
- 笔记/练习记录精确跳转及草稿守卫见 `docs/learning-location-navigation-20261202.md`。

### D1-5 完整备份的应用内向导 —— 已完成（实现层面）

- 后端只读接口：`GET /api/backup/preflight`、`GET /api/backup/restore-preview` 仅在 Local 应用注册，固定 `executes_backup/executes_restore/writes_performed=false`、`model_calls=0`（`backup.py:63-105`、`backup_preflight.py:356-357`）。
- 路径/容量/版本/凭据/物理磁盘检查齐全：非系统盘显式目标、容量估算与不足阻塞、`DeviceIoControl` 取物理磁盘关系、DPAPI 仅检查密文不解密、同盘告警与未知磁盘不冒充安全（`backup_preflight.py:203-345`）。
- 恢复预览默认独立演练工作区、绝不覆盖、要求空目标、列明覆盖/未覆盖与「备份后新增记录不会回写」（`backup_preflight.py:381-415`）。
- 前端三步向导与恢复预览已接入真实接口：`WorkspaceBackupWizard.jsx`、`api/backupWizardApi.js:66-100`；同盘告警、容量阻塞、C 盘提醒、确认门槛均存在（`WorkspaceBackupWizard.jsx:291,395,596-609`）。
- **未包含**：真实冷备/恢复执行。该边界与文档「源码完成不等于服务已更新」一致，已单列到 D2-13。

### D1-6 保存时原文的阅读投影 —— 已完成

- 纯函数投影只读、`referenceVisible !== true` 直接返回 `null`（`savedSourceProjection.js:43-44`）。
- 第一层展示保存时课名、来源版本、时间定位、原段落；第二层保留未改动的完整 JSON（`SavedSourceSnapshotProjection.jsx:116`）。
- 不渲染链接/播放跳转/网络读取；测试用递归 `Object.freeze` 锁定原字节不变、不跳最新正文、不破未答遮蔽（`tests/frontend/workspace-saved-source-projection.test.jsx:157-283`）。
- 接入点：`PracticeIssuePanel.jsx:53-58`。

### D1-7 首屏加载性能 —— 已完成（本地实测）

- 11-22 文档的「主入口 839.36 kB / 超过 500 kB 告警」已过期。当前构建入口为 `dist/index.html → index-B2nIteY8.js`，**406,053 B**，无 `>500 kB` 分块（`src/frontend/dist/index.html`、`docs/first-screen-performance-20261202.md:108-120`）。
- 拆包与懒加载：`vite.config.js:27-72` 拆 `vendor-react/vendor-ui/vendor-mosaic/vendor-markdown`；`WorkspacePage.jsx:43-55` 懒加载任务中心、复习队列、搜索、核对清单、学习证据、分屏面板、对话抽屉等。
- 实测（同一设备、禁用缓存、5 次中位数）：主入口 930.45→475.52 KiB、首屏 JS+CSS 375.41→288.79 KiB、FCP 132→116 ms、打开练习 63.5→40.1 ms（Pass 2 进一步到主入口 406.05 kB）；旧哈希资源仍返回 200。
- **未覆盖**：真实广域网弱网、低端移动设备、主入口内仍保留的 `WorkspacePage` 课程态状态钩子。

### D1-8 内容质量与人工校准 —— 进行中

- 工程侧已把「完整来源保留、两阶段评阅、盲判选项、逐点一致才发布」落到真实发布路径（见 D2-1）。
- 人工侧仍未完成：11-22 的 22 个样本/34 个人工字段仍为 `pending`；12-02 并行工作线另起草 5 对/10 例成对金标准，但文件明确标注「Agent 起草，等待人工逐条审阅」「`user_review_status=not_reviewed_by_user`」。
- 当前承接方：另一并行 agent 的练习质量线（工作区未提交文件：`docs/practice-paired-gold-20261202.md`、`tests/test_practice_paired_gold.py`、`tests/fixtures/practice_quality/paired_gold_20261202.json`、`practice_generator.py`、`question_quality.py`、`verify_practice_quality.py`）。人工签核人尚未确定。

### D1-9 / D1-10 / D1-11 非交付项

- 「不优先做什么」：抽查未发现排行榜、勋章、巨型知识图谱或自动批量补跑；模型调用仍由显式任务触发。
- Mobbin 参考：属于设计参考与本地图片记录，不是功能项。
- 「本轮验证的解释」：为 11-22 当时的验证记录；其中的文件数/用例数（85 文件、1491/1491 等）已被后续模板与测试增长取代，见 X9。

---

## B 部分逐项核对

### D2-1 P0 内容与评分质量 —— 进行中

工程实现已完成：

- 简答题两阶段：初评 + 独立复核，互相不看分数/反馈/参考答案，使用同一完整来源、题面、评分点与等价示例；逐点一致且证据核验通过才发布，否则整题 `score=null, needs_review=true`，不取最低分（`practice_generator.py:43-52`、`practice/service.py:600-628`）。
- 选择题两阶段：第一阶段只看完整来源、题干、公开目标与选项，不接收生成答案/参考回答/解析，先独立判定；第二阶段再核参考回答与解析，并与第一阶段比对，允许发现多正确项/歧义（`practice_generator.py:53-68`、`:228-303`）。
- 替代解法、否定/矛盾、双方同错边界有专门提示词与测试（`tests/test_practice_grounding.py`、`tests/test_practice_question_types.py`）。
- 11 个合成语义风险已映射到发布路径的基准回放，但基准文档仍列出残余风险：2 个短题生成负控、7 个「双方同错」假响应、11 个单响应隔离门缺口；文档措辞应理解为「已覆盖/已映射」，不是「已根治」。
- **未闭环**：人工金标准与真实模型语义质量。并行工作线正在起草成对样本，尚未人工签核。

### D2-2 P1 复习节奏 —— 已完成

- 快捷日期：明天/3 天后/7 天后，按本机时区显示并立即保存（`ReviewScheduleControls.jsx:97-108`）。
- 下一题：`WorkspaceReviewQueue.jsx:74` 的 `queue.nextQuestion(item)`；筛选/分页与队列一致（`reviews.py:39-45`、`WorkspaceReviewQueue.jsx:143`）。
- 撤销：保留上次已接受的改期，失败时保留原输入与冲突（`useReviewQueue.js:150-206,281-283`）。
- 版本冲突：后端 `row_version` CAS，冲突返回 409 并保留服务器原安排（`review_repository.py:282-305`、`reviews.py:24-28`）。
- 时区：后端统一 UTC 存储/比较，前端本地时区输入与显示（`review_repository.py:24,119,152`、`ReviewScheduleControls.jsx:101-108`）。

### D2-3 P1 私人摘录与学习包 —— 已完成

- 标题/完整选段检索：SQL `icontains(..., autoescape=True)` 同时匹配 `title` 与 `quote`，`%/_/反斜线`按字面处理（`reading_mark_repository.py:173-174`）。
- 私有 facets：课程/来源计数分别忽略自身筛选、其他筛选继续生效，且全部限定当前工作区/账号/可见父资源（`reading_mark_repository.py:160-185`）。
- 学习包：`REPEATABLE READ + START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY`，总数量/分页/父资源/来源状态同一事务（`reading_mark_repository.py:219-236`）；Markdown+JSON+manifest 全量、逐文件哈希、`.partial` 原子发布、失败不发布（`study_pack_exports.py:239-260`）；上限 50,000 条 / 64 MiB（`:23-24`）。
- 前端删除后从第一页重读、船尾回填、账号/筛选/API 切换竞态与草稿保护有 `useReadingMarks.js` 的所有权校验（`:9-160`）和对应测试。

### D2-4 P2 阅读舒适度 —— 已完成

- 字号 14–22px、行距 1.45–2.2、行宽 560–1000px，默认 16px / 1.88 / 768px（`readerPreferencesApi.js:1,14-19`、`WorkspaceReaderPreferencesControls.jsx:5-7`）。
- 账号独立 SQL 持久化：键为 `(workspace_id, actor_id)`，`row_version` CAS，GET 只读，保存有严格输入与重放/冲突处理（`reader_preference_repository.py:41,54-103`）。
- 一键「恢复默认并保存」只重置该账号阅读设置，不动机器级设置（`WorkspaceReaderPreferencesControls.jsx:44-46`）。
- 320/390/1440、200% zoom、深色、选文等为 11-22 历史浏览器验收；本次未重跑。文档已注明「实际浏览器菜单 200% 未测」。

### D2-5 P1 安全备份与恢复 —— 已完成（实现层面）

- 非系统显式目标、绝对路径/越界/符号链接拒绝、源目标互相包含拒绝（`workspace_backup.py:97-129`、`backup_preflight.py:203-221`）。
- 物理设备关系：只读 `DeviceIoControl`，同盘返回 warn「无法防止整块硬盘损坏」，未知返回 `null` 并明确不能当作独立（`backup_preflight.py:65-112,324-345`）。
- 源码版本匹配：恢复计划对应用版本/归档版本做阻塞校验（`workspace_recovery.py:109-152`）。
- 凭据：只检查密文存在且非空，`cross_machine_supported=false`、`decrypted=false`，提示换机需重新绑定（`backup_preflight.py:279-290`）。
- **未闭环**：真实独立设备冷备/恢复演练、跨用户 DPAPI 重绑定流程；文档自己也注明未做，不能在报告中写成已成功。

### D2-6 ~ D2-8 原则、路径与验收清单

- **不做的捷径**：抽查未发现为省成本截断原文、删除替代答案、用关键词黑名单代替语义判断、新增排行榜/勋章，或把私人阅读设置写进机器配置/localStorage。阅读设置走 SQL、学习包走服务端 D 盘目录，与文档一致。
- **盘符与资料范围**：学习包输出由服务端确定在 `data/exports/study-packs`，不接受客户端任意路径；阅读设置与重放标识在 SQL；测试临时目录使用项目 `.cache`。备份向导默认盘符冲突已由 452f66a 修复，见 X3。
- **验收清单 10 项**：
  1. 旧基准 provenance / 新报告区分风险：已完成（`docs/practice-quality-benchmark.md`、`tools/practice_semantic_review.py`）。
  2. 两阶段完整上下文、取消/lease、幂等、历史不重评、替代解法、否定/矛盾与双方同错：已完成（`practice_generator.py`、`practice/service.py`、`tests/test_practice_grounding.py`）。
  3. 复习快捷日期/下一项/撤销/CAS：已完成（见 D2-2）。
  4. 摘录字面检索/facets/竞态/草稿/删除回填：已完成（见 D2-3）。
  5. 学习包一致事务/尾部/损坏全包失败/原子发布/哈希：已完成（见 D2-3；真实 MySQL 106 条为历史证据，本次未重跑）。
  6. 阅读设置严格输入/GET 不写/账号隔离/重放/重置：已完成（见 D2-4）。
  7. 阅读体验多宽度/zoom/深色/选文/锚点：已完成（11-22 历史浏览器证据；本次未重跑；菜单 200% 文档自述未测）。
  8. 恢复非系统目标/设备关系/版本/DPAPI 提示：已完成（实现层面；见 D2-5）。
  9. schema27 冷备 + 27→28、42 表/Blob 保全：已完成（历史迁移/冷备证据；本次只读无法重验）。
  10. 综合全量前端/后端/Edge/MySQL/HTTP：已完成（历史证据；当前 HEAD 有并行改动，本次未重跑全量）。注意：两次同日文档记录了 `workspace-review-conflict-freshness.test.jsx` 的固定日期断言失败，属于时间相关测试问题，已由 45ed9b7 修复，见 X8。

### D2-9 ~ D2-13 「仍需继续的优先项」

| 编号 | 文档要求 | 状态 | 说明 |
| --- | --- | --- | --- |
| D2-9 | P0 人工金标准，优先「缺比较证据/实际反例」「缺失/明确前提」成对样本 | 进行中 | 并行 agent 已起草 5 对/10 例并修复「被否定字面片段被当成前提」漏洞；文件明确未人工签核，不能称为金标准或正确率。 |
| D2-10 | 显示具体复核差异及所用前提 | 已完成 | `efc1c6b`：`review_differences`/`grading_review.review_differences`，三类差异（缺前提/证据不足/评分点冲突）在 `PracticeRubricFeedback.jsx` 展示；旧记录不补造。 |
| D2-11 | 原作答/新情景对照，帮助说清补足哪个条件或步骤 | 已完成 | `PracticeTransferComparison.jsx:104-110`：原解释与新情景只读对照，不调用 AI；含条件/评阅意见展开。 |
| D2-12 | 首页一次只突出一个下一步，详细证据按需展开 | 已完成 | 书架首页为单个「继续学习」恢复卡（`WorkspaceLibraryHomePane.jsx:251-275`）；学习证据/核对清单均为按需弹窗。 |
| D2-13 | 用户明确选择独立设备后真正恢复演练；跨用户 DPAPI 重绑定、实际菜单缩放、实时任务延迟另验 | 未开始 | 未发现真实异机演练、DPAPI 重绑定流程、实际菜单 200% 或实时任务 SSE 延迟的验收证据。 |

---

## 文档与代码不一致

以下按影响排序。「时间性」表示文档写于 11-22，而代码在 12-02 已推进，不是当时写错。

| 编号 | 不一致 | 文档说法 | 代码/证据 | 类型 |
| --- | --- | --- | --- | --- |
| X1 | 路线图 P1/P2 多项已落地，文档仍写「还没有/下一步/设计缺口」 | `cookie-practice-issues-and-roadmap-20261122.md` 的 P1 清单、URL 导航、备份向导、P2 投影/性能条目 | 见 D1-3~D1-7；对应提交 `1f058b7`、`ac6c24e`、`2dfbeee`、`ce8b760`、`c8e9af8`、`7a67a3e`、`08a5222`、`937a7c7` | 时间性 |
| X2 | 跨题清单「现状：还没有跨题私有待核对入口」 | 同文档第 51 行 | `GET /api/practice/issues` + `WorkspacePracticeIssueInbox.jsx` 已接入菜单与 URL | 时间性 |
| X3 | 备份向导默认盘符与「不擅自选新盘符」冲突 | `cookie-continuation-20261122.md` 第 13 行；`workspace-recovery-guide.md` 第 11 行「工具不自动选择 E／F」 | `backupWizardContract.js:106-132` 硬编码默认 `E:\cookie-backups\...` 并提供 E/F/D 预设；后端本身不选盘，但前端默认值可能指向不存在的盘 | 已修复（452f66a：默认目标为空串、移除 E/F/D 预设与样式，并清理失败态） |
| X4 | 备份测试数量 | `backup-wizard-preflight-20261202.md:85` 写「共 18 项」 | `tests/test_backup_preflight.py` 实际 20 个 `test_` 方法 | 计数过时 |
| X5 | 备份 preflight 文档称前端未接入 | `backup-wizard-preflight-20261202.md:112` | `WorkspaceBackupWizard.jsx` 已调用 `/api/backup/preflight` 与 `/api/backup/restore-preview`（`backupWizardApi.js:66-100`） | 时间性/错误陈述 |
| X6 | 恢复预览前端丢弃结构化字段 | 已修复（2026-12-02） | normalizer 保留 `capacity`/`versions`/`credentials` 并在预览显示；缺失字段按未知处理，不伪造通过。见 `docs/restore-preview-facts-20261202.md` | 实现缺口 → 已修复 |
| X7 | 首屏性能证据过期 | 文档写主入口 839.36 kB、gzip 244.56 kB、有 >500 kB 告警 | 当前 `dist/index.html → index-B2nIteY8.js` 为 406,053 B，无 >500 kB 分块；`docs/first-screen-performance-20261202.md:108-120` | 时间性 |
| X8 | 全量测试「已验」与当前已知失败 | `cookie-continuation-20261122.md` 验收清单 [x] | `docs/saved-source-projection-20261202.md:106` 与 `docs/practice-review-diff-20261202.md:36` 均记录 `workspace-review-conflict-freshness.test.jsx` 因硬编码 `2026-12-02T01:00:00Z` 在当天晚些时候失败；属于时间相关测试，不是功能回归 | 已修复（45ed9b7：审查冲突用例改用确定性时间，不再依赖当天时钟） |
| X9 | 验证数字过期 | 11-22 文档写前端 85 文件/1491 用例、后端 419/419 等 | 后续文档已达 151/152 文件、约 2782 用例、后端 1913/1919 等；数字随新增测试变化 | 时间性 |
| X10 | 「11 个语义风险已修复」容易被误读 | `cookie-continuation-20261122.md` 表头「把 11 个合成语义风险映射到真实发布路径」 | 基准文档明确仍存在 11 个单响应隔离门缺口、2 个短题生成负控、7 个双方同错假响应；是「已映射/已覆盖」，不是「已根治」 | 表述歧义 |
| X11 | 后端功能文档称前端未接入 | `practice-issue-inbox-backend-20261202.md:44`、`learning-evidence-timeline-20261202.md:111` | 两个前端视图、菜单入口、URL 位置均已接入（`WorkspaceToolbar.jsx:136-141`、`WorkspacePage.jsx:1741-1747`） | 时间性 |
| X12 | 学习证据「目标变化时说明差异」只有部分实现 | 路线图 P1 文字 | `family_id` 含 objective，`objective_changed` 恒为 false；已提供同锚点差异提示 `same_anchor_targets`，措辞改写仍不合并 family、不做语义等价判断（`timeline.py`） | 已提供同锚点提示 |
| X13 | `integration-acceptance-20261202.md` 的入口哈希已过期 | 文档记录 `index-DnLVHQmB.js` 488,165 B | 当前 dist 入口为 `index-B2nIteY8.js` 406,053 B（同日后续 Pass 2 构建与提交） | 时间性 |

---

## 审计时的工作区状态（只读说明）

- 审计基线 HEAD：`08a5222`。审计期间并行工作线继续提交了 `08a5222`、`27c192f`、`efc1c6b`、`8cf930d` 等，均已进入本地 `main`。
- 审计时存在**其他工作线的未提交改动**，本盘点未修改、未暂存、未提交它们：
  - 修改：`docs/ai-summary-pipeline-20261202.md`、`src/backend/video_summary/infrastructure/llm/practice_generator.py`、`src/backend/video_summary/practice/question_quality.py`、`tests/test_practice_question_quality.py`、`tools/practice_quality_benchmark.py`、`tools/verify_practice_quality.py`、`tests/frontend/workspace-source-panel.test.jsx`。
  - 未跟踪：`docs/android-port-assessment-20261202.md`、`docs/practice-paired-gold-20261202.md`、`tests/fixtures/practice_quality/paired_gold_20261202.json`、`tests/test_practice_paired_gold.py`。
- 本文只新增 `docs/roadmap-status-20261202.md`，不改产品代码与测试。

## 本次未做的事

- 未重跑后端/前端全量测试；文中「已完成」的测试数字来自对应交付文档与测试文件存在性核对。
- 未调用真实模型，未执行真实备份/恢复，未启动或迁移数据库。
- 未对文档中的历史浏览器截图、真实 MySQL 106 条导出、27→28 迁移等做逐字节复验；这些只作为历史证据引用。
