# 学习证据时间线前端实现与对接边界（2026-12-02）

## 范围与设计原则

本轮实现 roadmap P1「学习证据时间线」的前端视图（仅修改 `src/frontend/` 与 `tests/frontend/`，不触碰后端代码，不新增依赖）。

核心约束：
- **不展示掌握百分比与进度条**：界面与数据校验层均严禁出现任何「掌握百分比」、估分、圆形进度图或 `<progress>` 条；若上游响应包含 `mastery_percent` / `progress_percent` / `mastery_score` 等派生指标字段，前端 normalizer 会直接拒绝。
- **按课程分组展示知识目标与五种状态**：在「学习记录」菜单新增「学习证据」入口（同时加入课程库快捷入口与 URL 位置 `view=learning-evidence`），按课程分组列出当前页知识目标及其状态（`读过`、`一次讲清`、`换情景仍能运用`、`隔天仍能讲清`、`等待核对`）。
- **每个状态均可点开查看原始证据**：点击任一状态标签或独立标注即可在当前卡片内展开原始依据（来源版本、题号与题型、实测得分、保存时间、变式情景、隔天间隔小时数与首次/复测双入口、本人核对对象、摘录/阅读位置与来源锚点），并支持复用现有未保存草稿保护跳转到原题/原核对记录/原摘录/视频位置，且跳转后支持通过面包屑「返回学习证据」回到原分页与筛选位置。
- **待核对与来源过期严格独立标注**：
  - `等待核对`（`states.pending_review`）、`来源过期`（`source_status !== "current"` / `stale_evidence`）与 `一般练习记录`（`practice_evidence`，如选择题选对或薄弱作答）均放在虚线分隔的独立标注区，明确标明「不计作掌握」或「不计作独立讲清」，绝不混入可靠掌握状态。
  - 若某目标尚未形成可靠掌握状态，直接显示静态提示「尚未形成可靠掌握证据」，而不是 `0%`。
- **空态清晰说明无证据而非 0%**：
  - 无筛选第一页空态展示「还没有可核对的证据」与行动入口（去课程做一次练习）。
  - 筛选或翻页无结果展示「当前筛选下没有可核对的证据」。
  - 账号未确认时展示「先确认当前账号」，不读取旧记录。

## 字段契约对齐

前端契约校验与 API 适配严格对齐 [`docs/learning-evidence-timeline-20261202.md`](./learning-evidence-timeline-20261202.md)，沿用 `practiceIssueInbox.js` 的 `exactKeys` + `normalize` 校验范式：

- **接口地址**：`GET /api/learning/evidence-timeline`
- **查询参数**（[`normalizeLearningEvidenceQuery`](../src/frontend/packages/workspace-ui/src/workspace/model/learningEvidenceTimeline.js)）：
  - 必填：`expected_workspace_id`、`expected_actor_id`
  - 可选：`state`（`all` / `read` / `explained_once` / `applied_in_new_scenario` / `retained_next_day` / `pending_review`）、`series_id`、`created_from`、`created_to`（显式 UTC 左闭右开）、`limit`（1–50，默认 20）、`cursor`
- **响应顶层**（[`normalizeLearningEvidencePage`](../src/frontend/packages/workspace-ui/src/workspace/model/learningEvidenceTimeline.js)）：`scope`、`items`、`limit`、`has_more`、`next_cursor`
- **条目字段**（[`normalizeLearningEvidenceItem`](../src/frontend/packages/workspace-ui/src/workspace/model/learningEvidenceTimeline.js)）：
  - 身份与定位：`target_id`（`kt_*` / `ktq_*`）、`family_id`（`kf_*` / `null`）、`link_status`（`source` / `question_only`）、`objective`、`question_excerpt`、`series_id`、`series_title`、`video_id`、`video_title`
  - 来源版本：`source_version`、`source_versions`、`current_source_version`、`source_status`（`current` / `mixed` / `stale`）、`anchors`
  - 时间：`first_seen_at`、`last_evidence_at`
  - 五种状态：`states.read`、`states.explained_once`、`states.applied_in_new_scenario`、`states.retained_next_day`、`states.pending_review`
  - 非掌握证据与演进：`stale_evidence`、`practice_evidence`、`superseded`、`superseded_by`、`changes_to_successor`、`changes_from_predecessor`
  - 同锚点提示：`same_anchor_targets`（每条必填数组，无关时为空）；每项严格为 `target_id`、`objective_excerpt`（非空）、`first_seen_at`、`source_version`，不接受完整 `objective`；视图最多展示前 3 条并只显示剩余数量，文案不判断是否同义
- **冲突防护**：若 `explained_once` 中混入 `stale=true`、非简答题或 `reliable=false` 的记录，前端 normalizer 会直接拒绝渲染并提示重新读取。

## 主要源码文件

- [`learningEvidenceTimeline.js`](../src/frontend/packages/workspace-ui/src/workspace/model/learningEvidenceTimeline.js)：查询/条目/分页严格 normalizer、课程分组、原始证据导航构造器
- [`learningEvidenceApi.js`](../src/frontend/packages/workspace-ui/src/workspace/model/learningEvidenceApi.js)：`GET /api/learning/evidence-timeline` 客户端封装
- [`useLearningEvidenceTimeline.js`](../src/frontend/packages/workspace-ui/src/workspace/model/useLearningEvidenceTimeline.js)：竞态安全分页、游标锚点校验、账号隔离、409/404/503 错误处理与会话恢复
- [`WorkspaceLearningEvidenceTimeline.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspaceLearningEvidenceTimeline.jsx) + [`workspaceLearningEvidence.css`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/workspaceLearningEvidence.css)：按课程分组的学习证据视图与可展开原始证据面板
- [`workspaceApi.js`](../src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js)、[`WorkspaceToolbar.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceToolbar.jsx)、[`WorkspacePage.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx)、[`workspaceLocation.js`](../src/frontend/packages/workspace-ui/src/workspace/model/workspaceLocation.js)、[`useWorkspaceLocationNavigation.js`](../src/frontend/packages/workspace-ui/src/workspace/model/useWorkspaceLocationNavigation.js)：菜单入口、快捷入口、URL 位置与返回面包屑接入

## 等后端接口就绪后的对接边界

1. **当前 4173 线上服务尚未重启加载新后端路由**：后端 `GET /api/learning/evidence-timeline` 由另一 agent 在同仓库并发开发；在后端提交并重启 4173 服务前，线上访问真实接口若返回 `404` 或 `503`，前端会平稳降级显示「学习证据时间线接口尚未就绪」，不影响现有练习、摘录与本人核对记录。
2. **后端接口上线后的直接生效项**：接口就绪并启用 `learning_evidence_service` 后，前端无需改代码即可直接消费真实聚合响应、HMAC 签名游标分页（含 `409` 游标失效恢复）与本人身份范围校验。
3. **跨后端联调验收建议**：后端合入并重启服务后，补跑一轮真实前后端联调（不拦截 `/api/learning/evidence-timeline`），验证真实 SQLite/MySQL 数据下的课程分组、翻页游标、来源版本变更差异及点击原证据跳回原题/核对记录。

## 验证记录

- `npm run verify:workspace-ui-boundary`：通过
- 全量前端 Vitest（`npx vitest run --maxWorkers=4`）：**148 / 148 测试文件，2,760 / 2,760 用例全部通过，0 失败**（含新增 [`workspace-learning-evidence-contract.test.js`](../tests/frontend/workspace-learning-evidence-contract.test.js) 与 [`workspace-learning-evidence-view.test.jsx`](../tests/frontend/workspace-learning-evidence-view.test.jsx)）
- 生产构建并原子发布至 `http://127.0.0.1:4173/`（`indexSha256=9d6c9a70ae4b`），验证 `/` 与 `/api/health` 返回 HTTP 200，并在无头 Edge 下核验并截取线上实测图：
  - `.cache/mobbin-learning-view-explore/live-4173-learning-evidence.png`（按课程分组、状态展开原始证据、待核对/来源过期独立标注，无百分比与进度条）
  - `.cache/mobbin-learning-view-explore/live-4173-learning-evidence-empty.png`（空态明确提示「还没有可核对的证据」，无 `0%`）
