# 学习证据时间线后端（2026-12-02）

## 范围

本轮实现 roadmap P1「学习证据时间线」的后端只读聚合，回答“我现在真正会什么、依据是什么”。不修改前端，不新增依赖，不新增数据表或迁移，不调用任何模型，也不在后台生成或修复记录。所有内容都来自已经保存的练习、作答、评阅、摘录、阅读位置与本人核对记录。

接口：`GET /api/learning/evidence-timeline`

查询参数：

- 必填 `expected_workspace_id`、`expected_actor_id`：检测工作区或账号切换；必须与服务端认证上下文一致。
- `state`：`all`（默认）、`read`、`explained_once`、`applied_in_new_scenario`、`retained_next_day`、`pending_review`。
- `series_id`：可选课程筛选。
- `created_from`、`created_to`：显式 UTC 左闭右开时间边界，按知识目标首次出现时间筛选。
- `limit`：1–50，默认 20。
- `cursor`：不透明签名游标。

成功响应顶层为 `scope`、`items`、`limit`、`has_more`、`next_cursor`。每个 `items` 元素包含：

- 目标身份：`target_id`、`family_id`、`link_status`、`objective`、`question_excerpt`。
- 课程定位：`series_id`、`series_title`、`video_id`、`video_title`。
- 来源状态：`source_version`、`source_versions`、`current_source_version`、`source_status`（`current`／`mixed`／`stale`）、`anchors`。
- 时间：`first_seen_at`、`last_evidence_at`。
- 五种状态及其证据：`states.read`、`states.explained_once`、`states.applied_in_new_scenario`、`states.retained_next_day`、`states.pending_review`。
- 非掌握证据：`stale_evidence`（来源过期）、`practice_evidence`（选择题正确或薄弱等，不计作讲解）。
- 目标版本关系：`superseded`、`superseded_by`、`changes_to_successor`、`changes_from_predecessor`。
- 同锚点目标提示：`same_anchor_targets`，始终存在；每项为 `target_id`、`objective_excerpt`（归一目标文本的 120 字截断）、`first_seen_at`、`source_version`，按 `(first_seen_at, target_id)` 升序；无关系时为 `[]`。

不返回掌握百分比、估分或“可靠度分数”。状态的成立只看已保存记录，不把选择题选对等同于能够独立解释。

## 数据模型与知识目标编号

不新增表。知识目标在读取时由已保存内容确定性计算：

- 来源锚点取自题目保存的 `citations` 中 `target_type=video` 的 slot：系列/视频必须匹配，起止时间为有限非负数，文本非空；文本做 NFKC 与空白归一，时间保留到毫秒。
- 有公开学习目标和来源锚点时，`target_id = "kt_" + sha256(series_id, video_id, 归一目标, 锚点列表)[:24]`；同一内容再次出题会得到相同编号。
- `family_id = "kf_" + sha256(series_id, video_id, 归一目标)[:24]`，用于把同一目标的不同来源版本放在一起。
- 缺少目标文本或锚点时退回 `ktq_` 题目级编号，`link_status=question_only`；这类目标不参与“讲清/运用/隔天”等掌握状态，避免把无法回溯来源的记录当成掌握。

旧关系不会被覆盖：聚合逐条读取所有未删除的练习集、题目、作答和评阅，旧题集消失前其目标与证据仍独立出现。来源版本或锚点变化会生成新的 `target_id`；同一 family 内按 `(source_version, first_seen_at, target_id)` 排序，旧目标标记 `superseded` 并给出 `changes_to_successor`，新目标给出 `changes_from_predecessor`：

- `source_version.from/to`
- `added_anchors`、`removed_anchors`
- `changed_anchors`（同一时间范围引文变化，给出前后哈希与摘录）
- `objective_changed`（当前 family 内恒为 `false`；目标文本改写会拆成不同 family，见“未覆盖项”）

删除原练习、作答、摘录或核对记录后，相关目标和证据直接消失；系统不保留派生缓存，因此不会在删除后留下假进步。

同锚点目标提示只陈述事实：同一 `video_id` 下完整 `(start, end, quote)` 锚点集合相同、目标文本不同、双方 `link_status=source` 且双方都已有证据（`attempts`／`issues`／`read`／`applied`／`practice_evidence`／`stale_evidence` 任一非空，只有过期证据也算）时，把对方列入 `same_anchor_targets`。关系对称，且在状态筛选与分页之前计算，因此对端可能不在当前页。它不写 `superseded`／`superseded_by`，也不写 `changes_*`；同一片段上的多个不同知识目标与目标改写无法仅凭锚点区分，因此该字段只做中性提示，不做语义判断。

前端契约按严格键数校验：`same_anchor_targets` 必须出现在每个 item 上，空数组也算；每个对端只校验 `target_id`（`kt_` 编号）、非空 `objective_excerpt`、可解析的 `first_seen_at` 与正整数 `source_version`，不接受完整 `objective` 或其他额外键。视图最多展示前 3 条，超出部分只显示剩余数量。

## 状态判定规则

评阅证据必须先通过现有 `bind_review_answers` 与 `describe_review_question` 校验：作答与保存题目完全对应、评阅任务成功且请求载荷匹配、评阅结果绑定同一来源版本。未通过校验的记录不参与状态。

- `read`（读过）：本人未删除的逐字稿摘录，其时间范围与目标锚点重叠，或摘录文本与锚点引文互相包含；或者本视频阅读位置已越过后一个锚点结束时间／标记完成。只表示读过，不表示掌握。
- `explained_once`（一次讲清）：简答题的已校验评阅状态为 `consolidated`（满分、无薄弱点、依据充分且无需复核），来源未过期，且该题或该次作答没有待核对的本人记录。选择题不进入此状态。
- `applied_in_new_scenario`（换情景仍能运用）：变式题已校验为 `consolidated`，其 `variant.focus_ids` 能通过保存的 `variant_origin.points` 对应回本目标的原题与评分点；原题集、原题和来源版本仍可核验，变式题本身无待核对记录。原关系缺失时不回退到其他题。
- `retained_next_day`（隔天仍能讲清）：同一目标至少有两次可靠的简答题 `consolidated` 证据，且较晚一次与最早一次相隔不少于 24 小时。返回两次作答的确切导航与间隔小时数；只记录事实间隔，不推断记忆强度。
- `pending_review`（等待核对）：本人 `pending` 状态的核对记录，或评阅成功但结果为 `needs_review` 的作答。它永远不是可靠掌握证据；同一题/同一次作答存在待核对记录时，对应 `explained_once`／`applied` 证据也会被抑制。
- `stale_evidence`：练习 `source_version` 与视频当前 `content_version` 不一致的作答证据。来源过期记录仍可打开原始作答，但不进入任何掌握状态。
- `practice_evidence`：选择题正确、薄弱评分等已评阅但不计作独立讲解的证据，带 `counts_as_explanation=false`。

## 证据可追溯性

每条状态证据都带确切定位，而不是只有进度数字：

- 作答证据：`set_id`、`question_id`、`attempt_id`、`job_id`、`source_version`、评分、满分、评阅状态、锚点摘录与哈希，以及 `navigation`。
- 摘录证据：`mark_id`、`video_id`、时间范围、摘录哈希/截断、创建时间与 `navigation`。
- 阅读位置证据：`video_id`、位置秒数、完成标记、最后学习时间、来源版本是否为当前版本。
- 核对证据：`issue_id`、`set_id`、`question_id`、`attempt_id`、核对目标、状态、来源版本与 `navigation`。

响应不包含学生原始回答、参考答案、评分细则、私有核对快照或练习来源快照。所有查询同时按工作区与本人限制；生成任务、评阅任务、题目集、作答、核对、摘录和阅读位置都校验所属账号。

## 分页与筛选语义

排序固定为 `first_seen_at DESC, target_id DESC`；`first_seen_at` 取该目标所有关联练习集中最早的创建时间。游标使用 HMAC 签名，绑定本人、`state`、`series_id`、`created_from/to` 与 30 分钟有效期；`limit` 不属于筛选绑定，可在续页时改变。工作区、账号或筛选变化、游标过期或进程重启导致签名密钥变化时返回 409，调用方应重新读取第一页。

游标冻结的是首次出现顺序，不是状态或证据成员快照：两次请求之间新增作答、核对状态变化、删除摘录或练习，都会改变某目标的状态或让它消失；晚于第一页锚点创建的新目标不会插入后续页。需要最新完整清单时应重新读取第一页。这一点与本人待核对清单的“稳定时间排序不等于冻结状态成员”一致。

## 验证

新增 `tests/test_learning_evidence_timeline.py`，共 16 项，覆盖：

- 已保存的摘录、阅读位置、简答评阅、变式评阅和两次相隔 26 小时的评阅形成五种状态，且响应没有百分比字段；证据带导航 ID，学生回答与参考答案不泄漏。
- 阅读位置只在越过目标锚点后才算“读过”，不会因为视频开头播放过就覆盖尾部目标。
- 待核对记录和 `needs_review` 评阅不进入 `explained_once`；选择题正确只进入 `practice_evidence`。
- 来源过期（练习版本 1、视频版本 2）不进入掌握状态，只在 `stale_evidence` 中保留。
- 删除作答、软删除摘录、改掉待核对状态后，对应状态消失；软删除练习集后目标全部消失。
- 60 个目标覆盖到视频尾部，摘录在 3590–3600 秒仍能关联；限制 50 条时游标续页不重不漏。
- 同一目标两个来源版本都保留，family 相同，旧目标 `superseded_by` 新目标，差异包含版本、增加锚点与引文变化，新目标反向差异一致。
- 同片段两道不同目标的题互为对称的 `same_anchor_targets`，且都不产生 `superseded`／`changes_*`；跨视频或锚点集合不完全相同不建关系；对端落在状态筛选之外或第二页时仍出现在第一页的列表中；超过 3 个同锚点目标时顺序稳定，未带证据的目标为 `[]`。
- 其他账号的记录不可见，课程筛选生效，身份不匹配返回明确冲突。
- 游标签名、本人/筛选绑定、篡改与过期拒绝。
- HTTP 接口形状、未知参数 422、非法游标 409、服务未启用 503。

受影响的既有模块（学习进度、复习、本人核对清单、核对记录、摘录）与本模块合计运行 **194 项，全部通过**。

### 全量后端回归

真实运行（unittest discover，覆盖 `tests/test_*.py` 共 123 个模块）：

- 用例总数：**1879**；通过 **1856**，失败 **2**，错误 **21**；耗时 **1527.410 秒**（约 25.5 分钟）。
- 原始结果：`Ran 1879 tests in 1527.410s` → `FAILED (failures=2, errors=21)`。
- 日志：`.cache/tests/learning-evidence-20261202/backend-full.log`。

失败的 23 项全部与本功能无关，且均可追溯到同一份工作区里其他 agent 的在途改动：

- 21 个错误全部位于 `test_job_access_cancel.JobAccessCancellationTests`。根因是该测试自建 `FastAPI()` 时只覆盖了 `get_job_repository` 与 `get_workspace_context`，而 `GET /api/jobs/{job_id}` 在上一提交 `37a7813` 中新增了 `WorkspaceServicesDep`；请求解析时转入 `get_container`，测试应用的 `app.state` 没有 `container`，最终报 `AttributeError: 'State' object has no attribute 'container'`。已核对 `HEAD` 的 `jobs.py` 与 `test_job_access_cancel.py` 均为该签名，属于既有问题，不是本功能引入。
- 2 个失败位于 `test_ai_summary_publish_workflow.GenerateAiSummaryPublishTests.test_sync_and_async_publish_body_citations_and_evidence_in_one_save`（同步/异步各一）。工作区中他人未提交的 `library/usecases/ai_summary.py` 开始在 `save_video_ai_summary` 调用里传 `structured_content=None`，测试的期望调用参数尚未同步；`HEAD` 版本没有该参数，与本功能无关。

本功能自身与直接受影响模块不受影响：`test_learning_evidence_timeline` **12/12 通过**；学习进度、复习、核对清单、核对记录、摘录等受影响模块合计 **194/194 通过**。本次全量运行包含其他 agent 未提交的改动，因此上述 1879/1856 不是干净的基线；待并发改动合入后应以新一次全量结果为准。

## 未覆盖项

- 本轮只做后端聚合，前端时间线、状态分组和证据跳转尚未接入。
- 知识目标按“来源锚点 + 公开学习目标文本”识别。若出题重新生成时只改写了目标措辞而锚点不变，会形成新的 family，不自动推断两次措辞语义等价；本轮不调用模型做语义合并。
- 同锚点不同目标只在 `same_anchor_targets` 中做中性提示（“同一来源片段上还有 N 个目标”），不合并 family、不标记取代关系，也不判断两段目标文本是否同义；同一片段上本来就可能有多个不同知识点。
- `same_anchor_targets` 当前是无界输出：同一锚点组内每个目标都列出其余全部目标，空间与时间为组内目标数的平方级。真实数据中单组通常只有 1–2 个目标，暂不截断；若出现被多题反复引用的公共定义段，需要另议上限或按证据强度收敛，这与下面的“全量取回再切片”同属可扩展性风险，不是当前正确性问题。
- “读过”只使用逐字稿摘录/书签的文本或时间重叠，以及视频阅读位置；“AI 概括/笔记”里没有时间锚点的摘录只能靠文本包含关系匹配，可能漏掉同义改写。
- “隔天”按保存的 UTC 作答时间计算 24 小时间隔，不按用户本地自然日划分。
- 变式题的“换情景运用”依赖原题集、原题和 `variant_origin` 仍存在；原记录删除后不猜测关联，也不回退到其他题。
- 没有新增迁移；目标编号是读取时派生结果，不写入数据库，因此不会出现目标表与原始记录不同步，但也不提供跨删除记录保留的历史档案。
- 测试使用 SQLite 合成数据，未对生产 MySQL 数据量、真实长课程或正式部署做性能与语义验收；没有调用真实模型。
