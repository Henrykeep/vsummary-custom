# AI 概括统一流水线（后端与前端合同）

日期：2026-12-02

## 范围

后端将 `summary -> mindmap -> knowledge_cards` 作为同一条持久化流水线执行，新增 `class_notes`（课堂笔记）summary 模式及结构化内容。本轮前端只改 `aiSummaryPipeline.js` 的数据归一化与对应测试，不修改前端 JSX/CSS 或布局文件。

## 接口合同

### 1. 提交流水线

`POST /api/videos/{series_id}/{video_id}/ai-summary/pipeline`

请求体：

```json
{"template": "class_notes", "request_id": "<uuid-or-null>"}
```

返回 `202`：

```json
{
  "job_id": "<pipeline-job-id>",
  "status": "queued",
  "resource": {"type": "video", "id": "<video_id>"},
  "status_url": "/api/jobs/<pipeline-job-id>",
  "events_url": "/api/jobs/<pipeline-job-id>/events",
  "pipeline_status_url": "/api/videos/<series_id>/<video_id>/ai-summary/pipeline/status?job_id=<pipeline-job-id>"
}
```

### 2. 单接口轮询状态

`GET /api/videos/{series_id}/{video_id}/ai-summary/pipeline/status?job_id={pipeline_job_id}`

```json
{
  "job_id": "<pipeline-job-id>",
  "status": "idle|queued|running|retrying|succeeded|failed|cancelled|partial",
  "job_status": "<durable-job-status>",
  "template": "class_notes",
  "current_stage": "summary|mindmap|knowledge_cards|null",
  "progress": 0.0,
  "complete": false,
  "attempt_count": 1,
  "has_failed_stage": false,
  "completed_stages": 1,
  "total_stages": 3,
  "stages": {
    "summary": {
      "id": "summary",
      "label": "AI 概括",
      "status": "pending|running|succeeded|failed|cancelled",
      "progress": 0.0,
      "detail": "",
      "error": null,
      "result": null,
      "started_at": null,
      "finished_at": null
    },
    "mindmap": {},
    "knowledge_cards": {}
  },
  "results": {
    "summary": null,
    "mindmap": null,
    "knowledge_cards": null
  },
  "error": null,
  "checkpoint_job_id": "<checkpoint-job-id>",
  "status_url": "/api/jobs/<pipeline-job-id>",
  "events_url": "/api/jobs/<pipeline-job-id>/events",
  "pipeline_status_url": "..."
}
```

约定：

- `stages` 是以 `summary | mindmap | knowledge_cards` 为键的对象，不是数组。
- `progress` 按 `summary 60% + mindmap 20% + knowledge_cards 20%` 加权。
- 部分阶段成功但任务失败/取消时，公开 `status` 为 `partial`，`has_failed_stage=true`。
- `results` 返回已完成阶段的完整产物：AI 概括响应（含 `structured_content`）、思维导图、知识卡片。
- `GET /api/jobs/{job_id}` 对流水线任务也带 `pipeline` 字段，并使用与上面的 status 接口相同的 `load_pipeline_stage_results`：`results.summary` 含 `structured_content`，`results.mindmap` 和 `results.knowledge_cards` 同样完整返回。两个入口不再存在语义不同的结果源。

### 3. 单阶段重试

`POST /api/videos/{series_id}/{video_id}/ai-summary/pipeline/retry`

```json
{"stage": "summary|mindmap|knowledge_cards", "request_id": "<uuid-or-null>", "job_id": "<pipeline-job-id-or-null>"}
```

返回与提交相同的 `202` 结构。流水线运行中返回 `409 ai_summary_pipeline_running`；阶段已成功返回 `409 pipeline_stage_not_retryable`。重试会重置目标阶段及未完成的下游阶段，已完成阶段复用原结果。

### 4. AI 概括读取

`GET /api/videos/{series_id}/{video_id}/ai-summary` 增加 `structured_content` 字段，仅 `class_notes` 有值，其它模式为 `null`。

`structured_content` 主要字段：

```json
{
  "version": 1,
  "mode": "class_notes",
  "title": "课堂笔记标题",
  "sections": [{"id": "section-1", "title": "...", "level": 1, "parent_id": null, "blocks": []}],
  "highlights": [{"section_id": "section-2", "text": "...", "kind": "highlight|bold|important|warning|conclusion"}],
  "images": [{"section_id": "section-2", "timestamp_seconds": 65.0, "image_filename": "01-05.jpg", "caption": "..."}],
  "formulas": [{"section_id": "section-2", "type": "formula", "text": "...", "display": true}],
  "code_blocks": [{"section_id": "section-2", "type": "code", "language": "python", "text": "..."}],
  "references": [{"citation_id": "...", "label": "...", "timestamp_seconds": 12.0, "text": "...", "url": null}],
  "stats": {"section_count": 1, "highlight_count": 0, "image_count": 0, "formula_count": 0, "code_block_count": 0, "reference_count": 0}
}
```

块类型：`paragraph`、`list`、`highlight`、`formula`、`code`、`image`。

## 断点续跑语义

- 流水线状态保存为 `cache_root/llm-checkpoints/<checkpoint_job_id>/pipeline.json`，原子写入、带 payload hash 校验，大小上限 8MB、有效期 7 天。
- 数据库 job request payload 固定 `_checkpoint_job_id`；查询状态或续跑不受原执行进程的 ContextVar 影响，跨进程可读回。
- 进程重启/网络中断时，处于 `running` 的阶段在下次执行时从该阶段继续；阶段内部继续使用原有 LLM 响应 checkpoint，不会从零重跑。
- 取消后再次提交会寻找最近的失败/取消流水线 checkpoint；已完成阶段跳过。
- `retry` 只重新执行指定失败阶段及其未完成的下游阶段；已成功阶段不重跑。
- 迁移 `0031_ai_summary_structured_content` 为 `ai_summaries` 增加可空 JSON 列 `structured_content`；手工编辑正文会清空结构化内容。

## 测试

运行环境：`D:\event\vsummary\runtime\python.exe`（Python 3.11.18），pytest 位于 `D:\cache\pytest311`（9.2.0）；TEMP/TMP/PYTHONPYCACHEPREFIX 均在 D 盘。

- 本次新增测试：13 passed, 8 subtests passed（`tests/test_ai_summary_pipeline.py`、`tests/test_classroom_notes_contract.py`）
- 核心回归 10 个模块：133 passed, 138 subtests passed（提交后 HEAD 重跑）
- 后端全量 pytest（最终工作区，含本轮新增的成对质量测试与视觉帧长路径回归）：1927 passed, 4 warnings, 2700 subtests passed, 0 failures / 0 errors，耗时 1887.24 秒（31:27）；日志 `.cache/pytest-logs/full-real-fix-20261202.clean.log`。
- 模型输入缓存长路径回归：`tests/test_visual_frame_pool.py` 17 passed, 5 subtests passed；新增用例使用真实 `attempts/.../grid-v2-20/grids/model-inputs-v1` 层级，Windows 下旧式临时路径长度 ≥260 字符，新式临时路径 <260 字符，并在真实 JPEG 写入时断言临时文件父目录存在。
- 真实课程 `class_notes` 端到端（job `01M8TZ6WNM3CD1ME0XBCGH62Q8`，checkpoint 自引用、非历史任务复用）：summary 287.131 秒、mindmap 83.391 秒、knowledge_cards 383.402 秒，总计 753.961 秒（12:33）；3/3 阶段 succeeded，结构化摘要 11403 字符、思维导图 JSON 16137 字符、知识卡片 24 张。`job-final.json` 与 `status-final.json` 的 `results`、`stages` 逐项相等。证据目录 `.cache/quality-tests/class-notes-real-20261202/`。
- 前端定向测试：3 files / 28 tests passed（`tests/frontend/ai-summary-pipeline-contract.test.jsx`、`tests/frontend/workspace-ai-summary-pipeline-and-resume.test.jsx`、`tests/frontend/workspace-summary-modes.test.jsx`），其中新增契约测试 4 项。
- 全量 Vitest：149 files / 2764 tests；本轮两次运行分别为 2754 passed / 10 failed 与 2759 passed / 5 failed（其它 agent 并行改动期间结果有波动），失败均来自 `workspace-location-sharing`、`workspace-reading-*`、`workspace-saved-content-navigation`、`workspace-summary-style-scope` 等在途页面/布局用例，不涉及 `aiSummaryPipeline.js` 及本次新增用例。
- 前端构建：`npm run build` 成功；`http://127.0.0.1:4173/` 返回 HTTP 200，并引用本次构建的 `index-VsxJ0X-L.js`。
- 截图：`docs/ai-summary-pipeline-progress-20261202.png`、`docs/ai-summary-pipeline-retry-20261202.png`。
- 覆盖：阶段顺序与结果持久化、跨进程续跑、失败阶段重试、取消后续跑、统一状态 payload、`class_notes` prompt/结构化内容/迁移、摘要持久化与读取、发布工作流、Markdown 导出、图片合同、Windows 260 字符临时路径等。

## 前端合同

- `normalizeAiSummaryPipeline(snapshot)` 同时接受：
  - 旧后端的数组形式 `snapshot.pipeline.stages`，阶段 id 为 `ai_summary | mindmap | knowledge_cards`，保持原行为不变；
  - 新后端的对象键形式 `snapshot.pipeline.stages`，键为 `summary | mindmap | knowledge_cards`；
  - 新状态接口的扁平形式 `snapshot.stages`（对象键或数组均可）。
- 新对象键形式归一化后的阶段 id 为 `summary | mindmap | knowledge_cards`，进度权重为 `summary 60% + mindmap 20% + knowledge_cards 20%`；旧数组形式继续使用 `ai_summary` 作为第一阶段 id。
- `WorkspacePipelineProgressBar` 的失败阶段重试回调会收到归一化后的阶段 id：新合同为 `summary`，旧合同为 `ai_summary`；`applyPipelineStageUpdate` 同时兼容 `summary` 与 `ai_summary` 别名。
- `pipeline.complete` 仅在所有阶段均为终态时为真；部分阶段失败时保留失败阶段与可重试按钮，已完成阶段不重复执行。
- 实现文件为 `src/frontend/packages/workspace-ui/src/workspace/model/aiSummaryPipeline.js`；本轮采用对象键兼容方案，现有 `useAiSummaryJob` 轮询入口保持不变，不依赖 `pipeline_status_url` 改造。

## 未覆盖项

- 全量后端 pytest 已执行并清零（最终工作区）：1927 passed, 2700 subtests passed, 4 warnings, 0 failures / 0 errors，耗时 1887.24 秒（31:27）；`tests/test_learning_evidence_timeline.py` 等长跑模块已纳入，不再存在“全量未跑”项。
- 真实模型供应商网络调用已完成一次单课程 `class_notes` 验收（summary/mindmap/knowledge_cards 均成功）；仍未验证真实 MySQL 生产库、并发生产负载、强制终止进程后的续跑恢复，也不代表其它模板、供应商或模型路由的生成质量。
- 前端本轮没有重跑全量 Vitest；此前定向 AI 概括测试为绿，但页面布局/导航/阅读选区仍有并行改动，不能把后端全量绿写成前端全量通过。
- 截图使用临时未提交的浏览器渲染 harness（真实 `WorkspacePipelineProgressBar` 组件），主应用预览已在 `127.0.0.1:4173` 验证 HTTP 200。

## 后续需要

- `workspaceContentActions.onRetryPipelineStage` 仍位于其它 agent 负责的 UI 控制器范围内，当前只识别 `ai_summary | mindmap | knowledge_cards`；若后续把新 `summary` 阶段直接接到该回调，需要在控制器中补一个 `summary` 分支（本次按边界未改该文件）。
- `GET /api/jobs/{job_id}` 的流水线 `pipeline.results` 现已与 `/ai-summary/pipeline/status` 共用 `load_pipeline_stage_results`，后者有路由测试保证两个 payload 的阶段结果逐项相等；后续若增加阶段，只需扩展该共享适配器，不要再按入口复制结果解析。
- 仍需在受控环境补真实 MySQL、并发生产负载和强制进程中断后的续跑验收；真实供应商单课程绿灯不能替代生产库与故障恢复验证。
