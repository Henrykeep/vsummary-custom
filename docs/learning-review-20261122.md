# 跨课程复习与薄弱点变式练习

日期：2026-11-22。该文档记录 R2 源码交付与隔离验证，正式数据库迁移、应用重启和正式页面验收由主任务统一执行。

## 已实现

- `GET /api/reviews` 在现有题集和最新作答上派生跨课程列表，支持课程、到期时间和完整分页。读取不写队列、不提交任务、不调用 AI。
- `view=weak` 只列出通过现有评阅门槛且有薄弱评分点的题目；`view=queue` 展示用户安排，包括来源更新、待复核、未完成与后来巩固的状态。
- `POST /api/reviews` 手动加入；`PATCH /api/reviews/{id}` 保存下次复习时间；`DELETE /api/reviews/{id}` 移出。安排持久化在 `learning_review_items`，修改和删除必须提交 `expected_version`，冲突保留服务器原安排。
- 同题重新作答沿用既有独立草稿及新 attempt，保存原始历史。删除题集同步移除队列，但移出队列不删除题集或历史。
- `GET /api/videos/{series}/{video}/practice/{set}/review-focus?attempt_id=...` 读取当前可信薄弱点。旧作答、来源变化、空答案和待复核结果不能作为新变式目标。
- `POST /api/videos/{series}/{video}/practice/variants` 要求用户明确选择 1–3 个薄弱点，复用既有持久生成任务、幂等请求与只读恢复。原题完整 source snapshot 没有被缩成摘录。
- 变式题需关联所选目标、在题面给出新情景，通过原有题型/评分依据复核，以及额外的情景变化与学习迁移独立复核。相同或近似改写题面先拒绝；不是只靠模型自报变化。
- 新题集保存原题集、作答、评分点和来源版次关联，答题前后都能回看原作答。新题作答不覆盖旧题历史。

## 状态边界

`weak` 表示当前可靠评分流程发现仍需巩固的点，不是绝对裁决。`consolidated` 表示最新这次作答满足评分点，不等于整门课已掌握。`needs_review`、`unanswered`、`pending`、`stale` 不计入可信薄弱题或到期行动队列；原安排仍可查看或移除。

“最新”优先使用持久任务 ULID 的提交顺序。旧 `created_at` 可能带有历史本地时区偏移，不能让旧错答盖过后来的新正确作答；历史时间本身没有被改写。

现有语义评阅仍可能误判，独立模型复核不构成人工标注盲测。R3 固定评测分别报告语义错误；不以结构校验、引用数量、模型 confidence 或本次高分推断精确掌握率。

## 装配与验证

- 后端：`ReviewService(SqlReviewRepository(sessions, workspace_id=..., practice_repository=...))`，复用同一个 `SqlPracticeRepository`；注册 `api.routes.reviews.router` 和 review metadata。
- 前端：`createReviewApi(fetchJson)`；`WorkspaceReviewQueue` 的 `onOpenPractice` 传递系列、视频、题集、作答、题目与 draft/history 模式。练习视图支持外部指定目标。
- 迁移：`0026_learning_review` 依赖 `0025_learning_progress`。
- 新回归：`tests/test_learning_reviews.py` 与 `tests/frontend/workspace-review-queue.test.jsx`。覆盖多课与权限、纯读、到期筛选、冲突、历史保留、删除清理、完整来源、幂等变式、独立复核拒绝、乱序读取、宿主切换和重复点击。
- 最终后端回归 227/227 通过，其中新增复习/变式测试 17 项；前端练习与复习回归 168/168 通过（11 个文件），其中新增复习测试 15 项。
- 补充旧后端兼容回归：宿主即使每次 render 返回新的无复习能力 API，也不触发无效状态写入或无限 effect 更新。
- 所有 SQL 行为验证使用独立内存 SQLite；模型使用固定响应，迁移只在内存验证。没有真实 AI、真实课程写入或正式服务重启。

新增依赖、运行时、模型与下载为 0。源码、测试与本文均在 `D:\event\vsummary`；测试临时目录为 `D:\event\vsummary\.cache\test-temp`，复用现有 D 盘 Python 与既有 Node，未迁移原工具。

## 简短教学

- 复习队列（review queue）保存“以后什么时候再检查”，作答历史（attempt history）保存“当时答了什么”；两者分开才能安排复习而不覆盖证据。
- 变式练习（transfer practice）换情景和推理任务来检验同一知识，避免只记住原题文字。
- 乐观并发控制（optimistic concurrency）通过版号确认自己修改的是刚读到的安排，两个窗口冲突时先重新读取，不能静默覆盖。
