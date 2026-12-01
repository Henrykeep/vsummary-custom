# AI 概括统一流水线（后端）

日期：2026-12-02

## 范围

本次只改后端。`summary -> mindmap -> knowledge_cards` 作为同一条持久化流水线执行，新增 `class_notes`（课堂笔记）summary 模式及结构化内容，不修改前端 JSX/CSS。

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
- `GET /api/jobs/{job_id}` 对流水线任务也带 `pipeline` 字段（同样的阶段对象）；该入口不填充完整 `results`，完整结果使用上面的 status 接口。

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
- 覆盖：阶段顺序与结果持久化、跨进程续跑、失败阶段重试、取消后续跑、统一状态 payload、`class_notes` prompt/结构化内容/迁移、摘要持久化与读取、发布工作流、Markdown 导出、图片合同等。

## 未覆盖项

- 未执行全量 pytest：`tests/test_learning_evidence_timeline.py` 等无关长跑测试不在本次改动域，且全量运行会因无关测试长时间挂起而未纳入。
- 未验证真实模型供应商网络调用；测试使用离线/模拟 gateway。
- 未验证前端实际渲染与轮询联调（前端由其它 agent 负责）。

## 后续需要

- `src/frontend/packages/workspace-ui/src/workspace/model/aiSummaryPipeline.js` 当前仍按数组读取 `pipeline.stages`，元素 id 使用 `ai_summary`、`mindmap`、`knowledge_cards`；后端新合同是对象键 `summary`、`mindmap`、`knowledge_cards`，重试 stage 也使用后者。前端需要改为读取对象，或优先轮询 `pipeline_status_url`。
- `/api/jobs/{job_id}` 的流水线 `pipeline.results` 为空，前端若要一次性拿全部阶段结果应使用 `/ai-summary/pipeline/status`。
