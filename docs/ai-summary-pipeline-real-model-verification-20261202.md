# AI 概括统一流水线 + 课堂笔记模式：真实模型端到端验证报告

- 日期：2026-12-02
- 验证对象：`generate_video_ai_summary_pipeline`（`class_notes` 模板）
- 工作区：`D:\event\vsummary`
- 验证产物目录：`D:\event\vsummary\.cache\verify-20261202\`
- 约束：只读验证 + 报告；**未修改 `src/` 下任何产品代码**；未记录/输出任何 API 密钥。

## 1. 结论摘要

1. **完整流水线在真实模型下可以跑通。** 视频「2.ROS2对比ROS1」以 `class_notes` 模板完成概括 → 导图 → 知识卡片，任务 `01M8TW3PV4NA3MMRE5RX2XWM22` 成功，总耗时约 **915 s**；三阶段实际耗时分别为 **323.895 s / 63.289 s / 527.671 s**，产物结构完整（28 个 section、63 个内容块、28 条重点、14 张配图、49 条时间点引用、25 张知识卡片）。
2. **中断续跑的“跳过已完成阶段”语义已被真实进程击杀证明。** 在知识卡片阶段杀掉后端后重启，租约恢复重新 claim 同一任务，事件流直接出现 `pipeline_knowledge_cards`，**没有重新执行 summary / mindmap**；两阶段的 checkpoint 时间戳保持原值。显式重新提交同一视频也会固定到同一 checkpoint，并直接进入 knowledge_cards。
3. **但续跑在 knowledge_cards 阶段无法跑完，这是本次发现的真实缺陷。** 每个新 attempt 都会在全新的 per-attempt 目录里同步重建视觉帧池；重建实测 **116–142 s**，与 120 s 租约重叠，同步工作阻塞事件循环导致 heartbeat 无法续租，最终连续三次 `lease_lost`、重试预算耗尽，流水线状态为 `partial`。详见 F2。
4. **长路径缺陷已被并发提交的 `403a75b` 修复，并已完成运行时复验。** 本次 clean2 运行确实曾因 `PATH > 260` 失败；该提交缩短临时文件名并提前创建父目录，新增回归测试在 HEAD 上 17/17 通过。后续 full2 任务 `01M8VNBS2JGMTCESNFCT7EM4RY` 已在修复后启动的进程上走通同一路径层级（见 F1）。
5. 课堂笔记质量总体可用：标题 4 层结构清晰、重点标注与时间点引用保留、无公式/代码块乱版（本讲没有公式/代码，故该项未能实测）。可见问题主要是 **14/14 配图 caption 为空** 和 **导图 node_count 上报值错误**；审计脚本报出的 80 条中大部分是启发式误报，逐条甄别见第 6 节。

## 2. 环境与版本

| 项目 | 值 |
| --- | --- |
| 后端 | `http://127.0.0.1:4173`，`backend.api.http.server`，managed MySQL + `D:\event\vsummary\.vsummary` 数据根 |
| Python | `D:\event\vsummary\runtime\python.exe`（3.11.18） |
| 模型配置 | `.env` 中 `OPENAI_PROVIDER / OPENAI_BASE_URL / OPENAI_MODEL`（密钥未读取、未输出） |
| 验证开始时 HEAD | `d296d03` |
| 报告时 HEAD | `403a75b fix(ai-summary): support long model-input cache paths`（2026-12-02 17:42:10） |
| 运行中的后端进程 | PID 35304，启动于 17:32:56；**早于 403a75b**，因此该进程加载的仍是修复前代码 |
| 系统长路径 | `LongPathsEnabled = 0x0` |

说明：验证期间 HEAD 从 `d296d03` 前进到 `403a75b`，中间还有 `9646c61`（practice）与 `277267a`（docs）。`403a75b` 修改了 `src/backend/video_summary/infrastructure/visual_frame_pool.py`，属于**他人并发提交**，不是本次验证所做改动。本报告把该变更作为环境事实披露，并单独标注哪些结论对应修复前/后代码。

## 3. 复现步骤

### 3.1 启动后端

```powershell
$env:PYTHONPATH = "src"
D:\event\vsummary\runtime\python.exe -m backend.api.http.server `
  --host 127.0.0.1 --port 4173 `
  --managed-mysql-home D:\event\vsummary\runtime\mysql `
  --managed-data-root D:\event\vsummary\.vsummary
```

### 3.2 提交完整流水线

```http
POST /api/videos/{series_id}/{video_id}/ai-summary/pipeline
Content-Type: application/json

{"template": "class_notes"}
```

返回 202，包含 `job_id` 与 `pipeline_status_url`。轮询：

```http
GET /api/videos/{series_id}/{video_id}/ai-summary/pipeline/status?job_id={job_id}
GET /api/jobs/{job_id}/events        # SSE 文本，data: 行可直接解析
```

### 3.3 中断续跑复现

1. 在 summary 成功、mindmap 成功、knowledge_cards 运行中时，用 `taskkill /PID <backend> /T /F` 杀掉后端。
2. 重启后端，等待 lease 恢复（120 s 租约 + 后端启动时间）。
3. 观察同一 `checkpoint_job_id` 的 `pipeline.json`：`attempt` 增加，summary/mindmap 时间戳不变，`current_stage=knowledge_cards`。
4. 也可直接重新 POST 同一 pipeline 接口；新 job 会固定到同一 checkpoint。

验证脚本（均在 `.cache/verify-20261202/`）：
`monitor_pipeline.py`、`restart_backend.py`、`wait_and_kill.py`、`seed_job_inputs.py`、`audit_class_notes.py`。

## 4. 完整流水线（clean3）结果

| 项目 | 值 |
| --- | --- |
| 系列 | `01M7N9SDTAZRBK69ES7QMD7SHC` |
| 视频 | `01M7N9SDTT0WWZ3G0ZVSBN0HME`（「2.ROS2对比ROS1」，duration 802.5 s） |
| Job | `01M8TW3PV4NA3MMRE5RX2XWM22`，`succeeded` |
| Checkpoint | `01M8TVB45HF9V8H7MCWJ000WXP` |
| 模板 | `class_notes` |
| 总耗时 | 915.0 s（job started→finished）；监控脚本观测 899.8 s（首次 poll 晚约 15 s） |

### 4.1 阶段耗时

数据来源：`stage-timings-clean3.txt`、`final-clean3.json`、`full-pipeline-status-clean3.json`。

| 阶段 | 耗时 | 结果描述 |
| --- | ---: | --- |
| summary | 323.895 s | title「2.ROS2对比ROS1」，updated_at `2026-12-02T08:02:30.773455+00:00` |
| mindmap | 63.289 s | title 同上，`node_count: 1`（**实际节点数 43，见 F3**） |
| knowledge_cards | 527.671 s | `card_count: 25` |
| 合计 | **914.855 s** | 与 job 墙钟 915 s 一致 |

### 4.2 structured_content 实际结构

数据来源：`structured-clean3.json`（审计脚本统计与产品 `stats` 完全一致）。

```json
{"mode":"class_notes","version":1,
 "stats":{"image_count":14,"formula_count":0,"section_count":28,
          "highlight_count":28,"reference_count":49,"code_block_count":0}}
```

| 维度 | 实测 |
| --- | --- |
| section | 28 个；层级分布 L1:1 / L2:2 / L3:8 / L4:17 |
| blocks | 63 个：paragraph 40、image 14、highlight 8、list 1 |
| highlights | 28 条；kind 覆盖 bold / conclusion / highlight / important / warning |
| images | 14 张，全部带 `timestamp_seconds`；**14/14 `caption` 为 null** |
| references | 49 条；49/49 同时有 `timestamp_seconds` 与 `end_seconds`；target_type：video 32、transcript 17 |
| formulas | 0（本讲无公式） |
| code_blocks | 0（本讲无代码块） |

结构片段（真实产物）：

```json
{"id":"section-3","level":3,
 "title":"1. ROS 1 的适用背景解释了 ROS 2 为什么出现",
 "blocks":[
   {"text":"本讲从 ROS 的发展历史切入，讨论 **ROS 1 的设计前提**……[1]","type":"paragraph"},
   {"type":"image","caption":null,"image_filename":"26.955.jpg","timestamp_seconds":26.955}
 ],
 "parent_id":"section-2"}
```

```json
{"kind":"conclusion",
 "text":"核心结论：ROS 1 的一些限制并非脱离背景产生；……[2]",
 "section_id":"section-4"}
```

```json
{"citation_id":"1","target_type":"video","source_type":"visual",
 "timestamp_seconds":26.955,"end_seconds":26.955,
 "video_id":"01M7N9SDTT0WWZ3G0ZVSBN0HME",
 "series_id":"01M7N9SDTAZRBK69ES7QMD7SHC","label":"2.ROS2对比ROS1"}
```

## 5. 真实中断续跑验证

### 5.1 中断点与 checkpoint 前后对比

- 被杀进程：当时真正提供服务的后端（PID 5876），杀于 **17:20:57**，知识卡片第 1/5 批模型响应过程中。
- 中断前 checkpoint（`kill-before-pipeline-resume21b.json`，`updated_at=1796203257.65`）：

```text
checkpoint_job_id = 01M8TXVAY2EDW5FJ6DR720PWFV
attempt           = 3
current_stage     = knowledge_cards
overall_progress  = 84.0
summary           = succeeded 1796202812.610255 -> 1796203115.7942822
mindmap           = succeeded 1796203115.823410 -> 1796203201.2265851
knowledge_cards   = running   20.0 since 1796203201.2496178
```

- 重启后首次恢复（`snapshots-resume21/pipeline-1796203479.json`，17:24:36）：

```text
attempt           = 4
current_stage     = knowledge_cards
overall_progress  = 80.2
summary           = succeeded 1796202812.610255 -> 1796203115.7942822   # 原值未动
mindmap           = succeeded 1796203115.823410 -> 1796203201.2265851   # 原值未动
knowledge_cards   = running   1.0 since 1796203476.6329677               # 只重跑本阶段
```

- 对应事件流（`events-resume21-auto.json`）在恢复后**没有** summary/mindmap 事件：

```text
17:20:57 seq 32 pipeline_knowledge_cards  "第 1/5 批画面：已收到首段内容……"
17:24:36 seq 33 lease_recovered          "Worker lease 已过期，任务将重试"
17:24:36 seq 34 claimed
17:24:36 seq 35 pipeline_started         "AI 概括流水线已开始。"
17:24:36 seq 36 pipeline_knowledge_cards "正在生成知识卡片。"
17:26:37 seq 37 lease_recovered
17:26:37 seq 40 pipeline_knowledge_cards
17:28:38 seq 41 lease_lost               "Worker lease expired and retry budget is exhausted."
```

结论：**summary + mindmap 被跳过，续跑直接从 knowledge_cards 开始**；原阶段时间戳与结果均保留。

### 5.2 显式重新提交同一视频

- 新 job `01M8V1BXRGPAP4WSW5RBKDHQ6E`（17:28:58）固定到同一 checkpoint `01M8TXVAY2EDW5FJ6DR720PWFV`。
- 事件（`events-resume21-resubmit.json`）：

```text
17:28:58 seq 1 queued
17:28:58 seq 2 claimed
17:28:58 seq 3 pipeline_started
17:28:59 seq 4 pipeline_knowledge_cards   # 直接进入卡片阶段
```

同样没有 summary/mindmap 重启事件。再次提交的另一 job `01M8V24J80MN2AY94BVSSTBH2Q`（17:42:26）行为一致，最终于 17:48:29 `lease_lost` 失败。

### 5.3 恢复窗口内的并发提交

恢复期间（job 仍 active）再次 POST 同一接口返回 **HTTP 409**：

```json
{"detail":{"code":"ai_summary_pipeline_active_conflict",
           "message":"该视频的生成任务发生冲突，请确认任务状态后再操作。"}}
```

证据：`resubmit-during-recovery.json`。

### 5.4 续跑最终状态

`pipeline.json`（`D:\event\vsummary\.vsummary\cache\llm-checkpoints\01M8TXVAY2EDW5FJ6DR720PWFV\pipeline.json`）当前：

```text
attempt = 10
summary           = succeeded  1796202812.610255 -> 1796203115.7942822
mindmap           = succeeded  1796203115.823410 -> 1796203201.2265851
knowledge_cards   = cancelled  1796204788.1717138 -> 1796204927.464855
                    error = "任务被中断，可稍后重试。"
```

即：**checkpoint 跨进程、跨 job 持久保存 summary/mindmap 成功结果**；失败集中在 knowledge_cards，原因见 F2。

## 6. 课堂笔记质量审查

### 6.1 标题层级

Markdown 与结构化数据都是 4 层：`##`（L2）/`###`（L3）/`####`（L4），L1 用于文档标题。层级分布 1/2/8/17，父子关系连续；L1/L2 标题和 3 个 L3 标题本身没有 blocks，但都直接挂着有内容的 L4 子节（例如「3. 架构、API 与构建系统是 ROS 2 的框架级变化」下有三个 L4 小节）。因此审计脚本报的 4 个 `empty_section` **均为父标题误报**，不是结构破损。

### 6.2 重点标注

- 28 条 highlights，kind 包含 `bold / conclusion / highlight / important / warning`。
- Markdown 中保留 `**…**`（26 处）与 `==…==`（1 处），并有 `> **核心结论**：…` 引用块。
- 结构化 blocks 里也保留 Markdown 标记（例如 paragraph 文本包含 `**ROS 1 的设计前提**`）。这是产品的存储约定，前端通过 `markdownHighlightMarks.js` 渲染；**消费方必须按 Markdown 渲染，不能把 `**`/`==` 当纯文本展示**。
- 结论/重点的语义与上下文一致（示例片段见 4.2）。

### 6.3 配图与时间点出处

- 14 张图全部有 `timestamp_seconds`，与 Markdown 中 14 个 `[[IMG:...]]` 标记一一对应（`markdown_image_marker_count=14`）。
- 图片文件名由时间点生成（如 `26.955.jpg`），可回溯到视频画面。
- **问题：14/14 图片 `caption` 为 null。** 图片能显示、能定位时间点，但缺少说明文字（F4，低优先级）。
- 引用 49 条全部带起止时间与 `citation_id`；Markdown 中编号引用 [1]–[32] 连续出现。`target_type=video` 的 32 条是画面证据引用，`transcript` 17 条是转写引用，均为产品设计内的合法类型。

### 6.4 公式 / 代码块

本讲没有公式和代码块，`formula_count=0`、`code_block_count=0`、`markdown_fence_count=0`。**公式/代码块的排版未能在本轮验证**（需要另选含公式/代码的课程）。

### 6.5 审计脚本 80 条 issue 的甄别

`audit-clean3.json` 的 80 条中，人工核对后没有新的产品级阻断问题：

| code | 数量 | 结论 |
| --- | ---: | --- |
| `reference_target_type` | 32 | 误报：`video` 是合法的画面证据引用类型 |
| `unparsed_bold_marker` | 21 | 误报：结构化块按约定保留 Markdown 标记，由前端渲染 |
| `image_caption_missing` | 14 | 真实但低优先级：caption 全空（F4） |
| `highlight_not_in_section` | 8 | 误报：highlight 文本含“核心结论：”等前缀，与 block 原文不完全等值 |
| `empty_section` | 4 | 误报：均为父标题/文档标题（见 6.1） |
| `unparsed_highlight_marker` | 1 | 同 `unparsed_bold_marker`，设计内行为 |

## 7. 发现清单

### F1（高，已修复并完成运行时复验）长路径导致 image-1 安全副本准备失败

- 现象：clean2 任务 `01M8TVXKT2ME2PQTX11E5AAKVG` 在 summary 阶段失败，`failure_code=ai_note_image_prepare_failed`，`failure_detail="无法准备 image-1 的安全模型输入副本；未裁切画面，也未改用原始大图。"`（`final-clean2.json`）。
- 现场条件：`LongPathsEnabled=0`；按实际 attempt 目录重建的旧临时路径长 **267 字符**（>260），同一路径在新命名下为 **222 字符**。
- 修复：`403a75b` 把临时文件名从 `.{stem}-{uuid}.tmp.jpg` 改为 `.{uuid16}.tmp.jpg`，并在写文件前 `mkdir(parents=True, exist_ok=True)`；新增真实文件系统回归测试 `test_model_input_temp_write_survives_real_attempt_hierarchy_path_length`。
- 验证：HEAD 上 `python tests/test_visual_frame_pool.py` → **17 tests OK**（包含该回归测试）。
- 运行时复验：full2 任务 `01M8VNBS2JGMTCESNFCT7EM4RY` 运行于修复后启动的 PID 33232（23:18:06，晚于 17:42:10 的 `403a75b`）。该任务 `model-inputs-v1` 目录完整路径为 **196 字符**，与 clean2 同层级的 `model-inputs-v1` 目录同长；按旧命名 `.{stem}-{32位uuid}.tmp.jpg` 临时路径为 **267 字符**（>260），按新命名 `.{16位uuid}.tmp.jpg` 为 **222 字符**。summary 阶段 418.9 s 成功，目录内生成 **20 个模型输入副本**，`ai_note_image_prepare_failed=0`，整条流水线 3/3 succeeded、68 个事件。
- 证据：`final-clean2.json`、`longpath-test/`、`tests/test_visual_frame_pool.py:121`；`f1-runtime-recheck.json`、`final-full2-video20.json`、`final-pipeline-full2-video20.json`、`events-full2-video20.sse`、`restart-full2-video20.json`、`.vsummary/cache/attempts/01M8VNBS2JGMTCESNFCT7EM4RY/.../model-inputs-v1/`。

### F2（高）续跑 knowledge_cards 时同步重建帧池，阻塞 heartbeat，必然 lease_lost

- 现象：视频「21.ROS2应用与进阶攻略」中断续跑后，knowledge_cards 每次 attempt 都在约 **121 s** 后被杀，连续 3 次 `lease_lost`，流水线 `partial`。job `01M8V0FN1E3E9CXBSDM36FYSTT`（17:13:32）、`01M8V1BXRGPAP4WSW5RBKDHQ6E`（17:28:58）、`01M8V24J80MN2AY94BVSSTBH2Q`（17:42:26）均如此。
- 关键测量（attempt 目录 birth → 第一张 grid 写入）：

| 运行 | attempt 目录 | 建池耗时 |
| --- | --- | ---: |
| 首次 summary（含建池） | `2LeRcvml…` @17:13:32 | **30.2 s** |
| 续跑卡片的 attempt 1 | `1CZqC2Ko…` @17:24:38 | **130.6 s** |
| 续跑卡片的 attempt 2 | `L_qcN9es…` @17:26:37 | **132.8 s** |
| 重提交 attempt 1 | `Q09aVF1g…` @17:28:59 | **141.6 s** |
| 重提交 attempt 2 | `AlJLwzDQ…` @17:33:05 | **123.7 s** |
| 再提交 attempt 1/2/3 | `h566…/0E0p…/skr9…` | **117.4 / 116.2 / 116.9 s** |

- 机制：
  - `WorkerOptions.local` 为 `lease_seconds=120, heartbeat_seconds=20`（`job_worker.py:78-85`）。heartbeat 是事件循环上的 asyncio 任务，先 `sleep(20)` 再 `asyncio.to_thread(renew_lease)`（`job_worker.py:490-517`）。
  - knowledge_cards 的 `_card_requests` 在第一个 await 之前同步调用帧池构建；`_visual_frame_pool_paths` → `build_or_load_visual_frame_pool` 是同步函数（`knowledge_cards.py:71-100`，`visual_frame_pool.py:136`）。summary 的 `_generation_requests` 同样在 async 流程中同步建池（`ai_summary.py:98-111`）。
  - 每个 claim 使用新的 `attempts/<claim>/<token>` 目录（`media_root`），续跑从 knowledge_cards 开始时该目录没有帧池，必须从头同步重建；同步工作期间事件循环无法运行 heartbeat。
  - 实测续跑建池 116–142 s，加上图片 token/prompt 构造等同步前缀后超过 120 s 租约；当循环让出时 `renew_lease` 已判租约失效，`JobLeaseLostError: Job lease is no longer valid.`。
- 为什么 clean3 能成功：clean3 的 summary 在同一 attempt 目录先建好帧池（首次约 30 s），knowledge_cards 复用该池，没有二次重建，模型调用期间 heartbeat 正常续租。
- 影响：**中断续跑在 knowledge_cards 阶段不可用**，且在全局 3 次重试预算下会直接耗尽并落为 `partial`；这也解释了为什么“完整流水线能跑通，但真实中断后卡片续跑跑不完”。
- 建议（交给产品修复）：把帧池构建/图片派生放到 `asyncio.to_thread`/线程池，或在 knowledge_cards 阶段复用 checkpoint 所在 attempt 的帧池；同时 heartbeat 的续租与长同步任务解耦。
- 证据：`attempts/01M8V0FN…/`、`attempts/01M8V1BX…/`、`attempts/01M8V24J…/` 的目录 birth/mtime；`events-resume21-auto.json`、`events-resume21-resubmit.json`；`polls-resume21*.jsonl`；`snapshots-resume21*/`。

### F3（中，元数据）mindmap 的 node_count 上报为 1，实际 43

- `stage-timings-clean3.txt` 与 pipeline result 中 mindmap 描述为 `{"title":"2.ROS2对比ROS1","node_count":1}`。
- `full-mindmap-clean3.json` 的根对象带 `children`，实际节点数（含根）为 **43**。
- 原因：`_mindmap_node_count` 只识别 `nodes` 列表或 `root` 字段；本产物是根对象直接带 `title/children` 的形态，函数落到 `return 1 if payload else 0`（`ai_summary_pipeline.py:445-457`）。
- 影响：仅进度/结果摘要元数据错误，导图内容本身已完整持久化；不影响渲染。
- 建议：当 payload 自身含 `title/children` 时把 payload 当作 root 递归计数。

### F4（低，质量）配图 caption 全为空

- 14 张 image block 的 `caption` 均为 `null`；Markdown 只保留 `[[IMG:26.955]]` 这类时间点标记。
- 影响：图片可定位、可渲染，但缺少“这张图在讲什么”的说明；审计脚本据此报 14 条低优先级问题。
- 证据：`structured-clean3.json`、`raw-clean3.md`。

### F5（观察，待产品确认）已完成 checkpoint 下再次提交会“秒成功”

- 验证过程中对已完成视频再次提交 pipeline，任务在 0 s 内变为 `succeeded`（示例 job `01M8TZZ4XQKWCW6WW8P0JV9BWC`，17:04:31），没有重新调用模型。
- 这可以理解为 checkpoint 幂等；但若用户期望“重新生成”，需要走 `pipeline/retry` 或清理 checkpoint。建议在 UI/文档中明确。
- 这不是本次真实缺陷，但容易造成“重新生成没生效”的误解。

### F6（验证工具）审计脚本误报

- `audit_class_notes.py` 的 `reference_target_type`、`unparsed_bold_marker`、`unparsed_highlight_marker`、`empty_section`、`highlight_not_in_section` 规则与产品约定不一致，80 条中约 66 条为误报。
- 建议后续把审计规则改为按“渲染后文本”和产品合法 target_type 校验，避免误导质量结论。

## 8. 未验证 / 局限

1. **公式与代码块排版未验证**：所选课程没有公式/代码块（两者计数均为 0），需要另选素材复测。
2. **UI 渲染未验证**：本次只验证后端结构化产物与 Markdown；`**`/`==`/`[[IMG:...]]` 在真实前端的最终显示未截图确认。
3. **长路径修复已完成运行时端到端复验**：full2 任务在修复后启动的进程上走通同一路径层级（196 字符基路径、旧命名 267 / 新命名 222），生成 20 个模型输入副本且无 `ai_note_image_prepare_failed`，详见 F1。
4. **续跑卡片的完整成功未能取得**：受 F2 影响，video21 的 knowledge_cards 在多次 attempt 后仍失败；因此“中断后整条流水线最终完成”这一路径**未被证明**，只证明了跳过 summary/mindmap 的语义。
5. **并发/负载影响**：验证期间有监控与派生文件 seeding 脚本运行，可能放大了建池耗时；但多次 attempt 均稳定跨过 120 s 租约，且首次建池仅 30 s，说明 F2 的结构性风险独立存在。精确的“干净环境耗时”建议在修复后复测。
6. **绝对时间口径**：job 记录中的 `created_at` 与 epoch 字段存在 8 小时偏移（历史存储口径），本报告的耗时均取同一来源的差值，阶段先后顺序以事件流/checkpoint 为准。

## 9. 证据文件索引

全部位于 `D:\event\vsummary\.cache\verify-20261202\`：

| 内容 | 文件 |
| --- | --- |
| clean3 提交/状态/结构 | `clean3-submit.json`、`final-clean3.json`、`final-pipeline-clean3.json`、`full-pipeline-status-clean3.json`、`full-ai-summary-clean3.json`、`full-mindmap-clean3.json`、`full-knowledge-cards-clean3.json`、`structured-clean3.json`、`raw-clean3.md`、`stage-timings-clean3.txt` |
| clean3 轮询 | `polls-clean3.jsonl`、`snapshots-clean3/` |
| 质量审计 | `audit-clean3.json`、`audit-clean3-stdout.json`、`audit_class_notes.py` |
| 中断前 | `kill-before-pipeline-resume21b.json`、`kill-status-resume21b.json`、`kill-command-resume21b.txt`、`snapshots-resume21/pipeline-1796203257.json` |
| 重启后 | `restart-resume21b-after.json`、`restart-resume21d-after.json`、`backend-resume21b-after.log`、`backend-resume21d-after.log`、`snapshots-resume21/pipeline-1796203479.json`、`snapshots-resume21d/` |
| 事件流 | `events-resume21-auto.json`、`events-resume21-resubmit.json` |
| 重新提交 / 409 | `resume21c-submit.json`、`resume21d-submit.json`、`resubmit-during-recovery.json`、`polls-resume21*.jsonl` |
| 失败与长路径 | `final-clean2.json`、`final-pipeline-clean2.json`、`longpath-test/` |
| 帧池计时 | `framepool-video21-timing/`、`framepool-video3-runtime/`、`attempts/01M8V0FN…/`、`attempts/01M8V1BX…/`、`attempts/01M8V24J…/` |
| 脚本 | `monitor_pipeline.py`、`restart_backend.py`、`wait_and_kill.py`、`seed_job_inputs.py`、`audit_class_notes.py`、`prebuild_frame_pool.py` |

## 10. 交付结论

- **能跑通**：真实模型 + `class_notes` 完整流水线成功（915 s，三阶段 323.9/63.3/527.7 s，结构化内容完整）。
- **续跑语义正确**：summary/mindmap 被跳过，checkpoint 时间戳保留，事件流与 `pipeline.json` 可互相印证；恢复期并发提交返回 409。
- **续跑体验初验时被 F2 阻断**：knowledge_cards 的同步帧池重建 + 120 s 租约 heartbeat 饥饿，导致真实中断后卡片阶段反复 `lease_lost`，无法完成；后续修复与复验见第 11、12 节。
- **待修复清单优先级（初验时）**：F2（高，阻断续跑）> F1（高，已有并发修复，需运行时复验）> F3（中，元数据）> F4（低，caption）。

## 11. F2 续跑复验（2026-12-02 22:42）

F2 的 knowledge_cards 路径已修复并通过真实模型续跑复验：job `01M8VJG8RDH1GYNC2QFRVFPBE9` 复用 video21 的 summary/mindmap checkpoint，knowledge_cards 单 attempt 运行 855.6 s 后成功，事件流 0 次 `lease_lost`，生成 23 张知识卡；summary/mindmap 的 checkpoint 时间戳未变。修复与证据见 `docs/f2-resume-fix-20261202.md`。本次复验当时仍确认 F3 存在（`node_count=1`，实际 71 个节点），随后已修复。

## 12. F2 全流水线复验与 F3 修复（2026-12-02 23:35）

summary 与 mindmap 的同步帧池/图片物化路径也已线程化。视频20旧 job `01M8VM4E8A32C7A5FXFMQG0VRJ` 的 summary 阶段连续 3 次在建池期间 `lease_lost`；修复后新 job `01M8VNBS2JGMTCESNFCT7EM4RY` 自身 attempt `1`，复用旧 job 的 checkpoint，从 summary 重新执行，3/3 阶段成功：

- job `started_at → finished_at` 为 **1049.0 s**；summary **418.9 s**、mindmap **53.4 s**、knowledge_cards **576.6 s**（合计约 1048.9 s）。monitor 从首次轮询起算为 953.3 s，比 job 实际起点晚约 96 s。
- 事件流 68 个 progress 事件，**0 次 `lease_lost`**、**0 次 `ai_note_image_prepare_failed`**。
- 知识卡接口返回 22 张；`/mindmap` 实际树节点数 37，checkpoint `node_count=37`。

F3 已修复：`_mindmap_node_count()` 现在识别“payload 自身是根节点且直接带 `children`”的形态并递归计数。本次真实工件 37/37 一致；证据位于 `.cache/verify-20261202/final-full2-video20.json`、`final-pipeline-full2-video20.json`、`events-full2-video20.sse`、`polls-full2-video20.jsonl`、`backend-full2-video20.log`。
