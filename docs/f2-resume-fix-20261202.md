# F2/F3 修复与真实模型复验（2026-12-02）

状态：**已修复，并完成两次真实模型复验**。一次是从 knowledge_cards 阶段续跑视频21，另一次是从 summary 阶段重新跑完视频20的 summary → mindmap → knowledge_cards 全流水线。两次都使用 `class_notes` 模板；不代表其它模板、供应商或并发负载已验收。

## 问题

真实中断后，knowledge_cards 会为每个新 attempt 同步重建视觉帧池。实测重建需要 116–142 s，与 `lease_seconds=120, heartbeat_seconds=20` 的租约重叠；同步工作占住事件循环时 heartbeat 无法续租，最终连续 `lease_lost`，重试预算耗尽后流水线落为 `partial`。

同一根因也存在于 summary 与 mindmap：

- summary 在首次推进生成器工作流时同步读取源、构建帧池并物化模型输入图片。视频20的旧 job `01M8VM4E8A32C7A5FXFMQG0VRJ` 每次建池约 **158–165 s**，3 次 attempt 均未进入模型调用就 `lease_lost`。
- mindmap 的帧池构建同样位于 async 方法内；虽然通常比 summary/knowledge_cards 短，但同一视频或更长的帧池仍可能占住 heartbeat。

失败样本：

- job `01M8V0FN1E3E9CXBSDM36FYSTT`（17:13:32）
- job `01M8V1BXRGPAP4WSW5RBKDHQ6E`（17:28:58）
- job `01M8V24J80MN2AY94BVSSTBH2Q`（17:42:26）

## 修复

`src/backend/video_summary/library/usecases/knowledge_cards.py`：

- 把原生成器工作流拆为 `_prepare()`（读取总结、原文、视觉证据，构建帧池）与 `_save()`（保存知识卡、刷新索引）。
- `arun()` 对 `_prepare()` 与 `_save()` 都使用 `asyncio.to_thread`，确保帧池构建和磁盘读写不阻塞事件循环与 lease heartbeat。
- `run()` 复用同一对 helper，同步语义保持不变。

回归测试 `tests/test_knowledge_cards_stream_checkpoints.py::KnowledgeCardEventLoopTests` 使用会阻塞的帧池构建器证明：在帧池线程等待期间，事件循环仍可继续调度，任务最终成功保存。

`src/backend/video_summary/library/usecases/ai_summary.py`：

- 把摘要用例拆为 `_prepare()`（读设置、源、转写、视觉证据并构建帧池）与 `_finalize()`（物化截图、保存摘要、刷新索引）。
- `arun()` 的 `_prepare()` 与 `_finalize()` 都通过 `asyncio.to_thread()` 执行；同步 `run()` 复用同一对 helper，行为不变。

`src/backend/video_summary/infrastructure/llm/litellm_note_generator.py`：

- `arun_ai_summary()` 的首次 `next(workflow)` 改到 `asyncio.to_thread()`。首次推进不只是解析参数，还会在长文/多图路径中读取图片并生成模型输入副本，是 summary 旧实现的实际阻塞点。
- 因 checkpoint 回退而重建工作流时，同样把首次 `next(workflow)` 移出事件循环。
- 工作流推进封装为 `_advance_workflow()`，在 worker 内捕获 `StopIteration` 并返回完成标记；避免把该异常交给 `asyncio.Future` 后触发 `TypeError` 并使协程永久 pending。

`src/backend/video_summary/library/usecases/mindmap_generation.py`：

- 帧池构建改走 `asyncio.to_thread()`，保留原有提取失败回退到已保存画面的语义。

F3（mindmap `node_count`）：

- `_mindmap_node_count()` 增加“payload 本身是根节点且直接带 `children`”的形态，按整棵树递归计数；原包装 `root` 与 `nodes` 列表形态保持原语义。

## 验证

### 单元回归

以下命令均使用工作区代码和 `PYTHONPATH=src;.` 执行：

```
PYTHONPATH=src;.
runtime\python.exe -m unittest tests.test_ai_summary_pipeline tests.test_summary_style_contract tests.test_mindmap_visual_input
runtime\python.exe -m unittest tests.test_ai_summary_pipeline tests.test_ai_summary_pipeline_and_resume tests.test_ai_summary_artifact_child_jobs tests.test_ai_summary_end_to_end tests.test_ai_summary_publish_workflow tests.test_summary_style_contract tests.test_mindmap_visual_input
PYTHONPATH=src;.
runtime\python.exe -m unittest tests.test_knowledge_cards_stream_checkpoints tests.test_knowledge_cards_quality tests.test_knowledge_card_response_cache tests.test_ai_summary_pipeline_and_resume
```

结果：

- summary/mindmap/事件循环直接相关：**35/35 通过**，其中包含新增的“慢帧池 + 慢图片物化不阻塞事件循环”“生成器初始工作流推进不阻塞事件循环”和“初始工作流直接完成也不挂起”测试。
- 扩展流水线回归：**121/121 通过**。
- knowledge_cards 既有回归：**52/52 通过**（2026-12-02 22:45 左右）。

### 真实模型续跑

- 后端：PID `9232`，`http://127.0.0.1:4173`，当前工作区代码。
- 任务：`01M8VJG8RDH1GYNC2QFRVFPBE9`，attempt `1`。
- 系列/视频：`01M7N9SDTAZRBK69ES7QMD7SHC` / `01M7N9SDVVSCC1XC47YAYNHG8D`。
- 复用 checkpoint：`01M8TXVAY2EDW5FJ6DR720PWFV`（summary/mindmap 已完成）。
- 终态：`succeeded`，3/3 阶段完成，progress `100.0`。
- knowledge_cards：`started_at=2026-12-02T14:28:27.316Z`，`finished_at=2026-12-02T14:42:42.929Z`，耗时 **855.6 s**，单 attempt 跑完。
- 事件流：41 个 progress 事件，**0 次 `lease_lost`**，最后事件 `status=succeeded`。
- checkpoint 时间戳未变：summary `09:13:32.610 → 09:18:35.794`，mindmap `09:18:35.823 → 09:20:01.226`（UTC）；与续跑前一致。
- 帧池：`grid-v2-20`，19 张 grid，`coverage.complete=true`（candidate 180 / extracted 180 / distinct 170 / failed 0），manifest 写于 22:31:46。
- 产物：23 张知识卡（18 `concept` + 5 `insight`），首卡含 4 条原文引用与画面依据；summary 正文 5,732 字符。

对比：旧实现每次约 116–142 s 内触发 `lease_lost`；修复后同一阶段持续 855.6 s、跨 7 个以上租约窗口仍正常续租并成功落盘。

### 真实模型全流水线

- 旧 job：`01M8VM4E8A32C7A5FXFMQG0VRJ`，summary 阶段 3 次 attempt 均在建池期间 `lease_lost`，job 终态 `failed`。
- 新 job：`01M8VNBS2JGMTCESNFCT7EM4RY`，复用旧 job 的 checkpoint `01M8VM4E8A32C7A5FXFMQG0VRJ`，job 自身 attempt `1`。
- 环境：后端 PID `33232`，`http://127.0.0.1:4173`，当前工作区代码，真实模型 `gpt-6-luna`。
- 终态：`succeeded`，3/3 阶段完成，progress `100.0`。job `started_at → finished_at` 为 **1049.0 s**，三阶段合计约 1048.9 s；monitor 从首次轮询起算为 953.3 s，比 job 实际起点晚约 96 s。
- 阶段耗时：summary **418.9 s**、mindmap **53.4 s**、knowledge_cards **576.6 s**。
- 事件流：68 个 progress 事件，**0 次 `lease_lost`**，**0 次 `ai_note_image_prepare_failed`**。
- 产物：summary 生成 `20.RQT：模块化可视化工具`；mindmap checkpoint 写 `node_count=37`，与 `/mindmap` 返回的树递归计数 **37/37 一致**；知识卡接口返回 **22** 张（10 `concept` + 11 `method` + 1 `insight`）。
- 关键点：旧实现连模型调用都来不及进入；修复后 summary、mindmap 和 knowledge_cards 三段均跨越各自长耗时窗口，事件循环仍持续处理轮询与 heartbeat。

### F3 同步修复

- 旧续跑证据中 mindmap 的 `node_count: 1` 仍在历史 checkpoint 中保留，作为 F3 的失败样本；代码已按现有工件形态修正递归计数。
- 本次全流水线的 `/mindmap` 实际树为 37 个节点，checkpoint 的 `node_count` 也为 37；F3 不再复现。
- F3 回归测试覆盖 4 节点嵌套、包装 `root`、`nodes` 列表和空对象四种形态。

## 证据

全部位于 `.cache/verify-20261202/`：

| 内容 | 文件 |
| --- | --- |
| 提交回执 | `f2-resume-submit.json` |
| 最终流水线状态 | `final-f2-resume.json`、`final-pipeline-f2-resume.json` |
| 续跑前 checkpoint 状态 | `checkpoint-f2-before.json` |
| 知识卡产物 | `kc-f2-resume.json` |
| 事件流 | `events-f2-resume.sse` |
| 轮询记录 | `polls-f2-resume-compact.jsonl`（紧凑版）；完整轮询为 `polls-f2-resume.jsonl`（52 MB，另存 `polls-f2-resume.jsonl.gz`） |
| 后端日志 | `backend-f2-fix.log` |
| 全流水线提交回执 | `full2-video20-submit.json` |
| 全流水线终态 | `final-full2-video20.json`、`final-pipeline-full2-video20.json` |
| 全流水线事件流 | `events-full2-video20.sse` |
| 全流水线前序失败 | `final-full-video20-job.json`、`final-pipeline-full-video20.json`、`polls-full-video20.jsonl` |
| 全流水线轮询与日志 | `polls-full2-video20.jsonl`、`backend-full2-video20.log` |

## 边界

- 这两次复验只覆盖视频20、21，不能替代其它模板、供应商、并发负载或 MySQL 生产数据验证。
- 全流水线复验是视频20、`class_notes`、本地单 worker 的一次真实模型运行；知识卡续跑是视频21的另一次运行。两者都不覆盖真实 MySQL、多 worker 并发或其它模型路由。
- 修复只移动阻塞工作的执行线程，没有改变 summary/mindmap/knowledge_cards 的提示词、视觉帧池格式、checkpoint 身份或保存契约。
- F1（长路径 `image-1` 安全副本）已由 full2 任务在修复后进程上完成运行时复验，详见 `docs/ai-summary-pipeline-real-model-verification-20261202.md` 的 F1；本文不重复展开。
