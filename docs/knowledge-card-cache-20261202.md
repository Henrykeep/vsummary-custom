# 知识卡片缓存与生成耗时验证（2026-12-02）

## 本轮范围与分工

知识卡片缓存的核心改动由并行的另一位 agent 完成，并已进入提交 `393c96f`（`chore: checkpoint pending backend generation and export workspace changes`）：

- `src/backend/video_summary/generation/response_cache.py`（按内容寻址、可跨任务复用的模型响应缓存）
- `src/backend/video_summary/infrastructure/llm/litellm_knowledge_card_generator.py`（缓存接入、正文批次并发）
- `src/backend/video_summary/generation/checkpoints.py`（`knowledge-cards` 断点阶段）
- `src/backend/api/di/bootstrap.py`（缓存目录、任务断点与进度绑定）

按本轮硬边界，没有修改 `generation/`、`infrastructure/llm/`、`practice/service.py` 或前端文件。本轮的独立验证、基准与缓存单测 `tests/test_knowledge_card_response_cache.py`、`tools/knowledge_card_cache_benchmark.py` 也随 `393c96f` 一并落库；本文档是后续独立提交。`393c96f` 之后，并发改动仍修复了 `test_generation_markdown_body` 的异步流式桩，见下文回归说明。

## 行为契约

### 跨任务复用

缓存按以下身份做内容寻址，任一变化都会失效：

- 模型网关身份（供应商、模型、推理档位等调用方提供的 `cache_identity`）
- 完整原文（标题、每段时间与文本）与已保存的画面证据文本
- 视觉模式、帧图片的内容摘要
- 上下文窗口与保留输出预算
- 生成器、提示词、来源校验、Markdown 正文校验与网关实现的指纹

缓存只保存**已通过来源覆盖校验**的模型响应。未通过校验的草稿不会写入，修正后的有效响应才可复用。后续任务命中缓存时不调用模型，但仍重新执行请求校验与来源覆盖校验；失效条目会被删除并重新请求。缓存文件包含版本、身份、创建时间、载荷哈希，读取时校验大小、时效（30 天）、身份、版本与哈希；损坏、过期、超大或不匹配的条目一律忽略，不阻塞生成，也不会静默返回旧内容。

缓存目录由工作区缓存根目录提供，结构为 `llm-response-cache/knowledge-cards/<identity>.json`；写入使用同目录临时文件加原子替换，并有进程内键锁与目录维护锁。没有缓存目录或网关不提供身份时不跨任务复用，也不创建缓存目录。

### 断点与并发

任务内断点仍按 job 隔离，只复合同一任务已经校验成功的批次；新任务不能覆盖旧任务断点。正文批次最多 3 个并发请求，视觉批次保持顺序，失败时取消尚未完成的兄弟任务并等待收敛，不发布部分卡片。

## 优化与耗时

`tools/knowledge_card_cache_benchmark.py` 使用合成提供商延迟，不联网、不调用真实模型。5 个正文批次、每次 200 ms 合成延迟：

| 路径 | 模型调用 | 实测墙钟 | 相对串行 |
|---|---:|---:|---:|
| 串行逐批（旧行为下界） | 5 | 1.000 s（按调用数计算） | 1.00× |
| 批次并发冷启动 | 5 | 0.5046 s | 1.98× |
| 跨任务缓存热启动 | 0 | 0.0379 s | 26.4× |

热启动的 37.9 ms 主要花在重新计算实现指纹、原文身份与逐请求校验；真实课程上的收益主要来自跳过分钟级的模型调用，合成比例不能替代真实供应商测量。两次结果卡片一致。

## 验证

新增 `tests/test_knowledge_card_response_cache.py`，覆盖：

- 后续任务零模型调用复用全部已校验响应
- 无缓存目录或无模型身份时不复用、不落盘
- 原文、模型身份、视觉模式/证据、实现指纹变化时失效
- 损坏、非对象、错误身份/哈希/版本、过期/未来时间、超大缓存均忽略并重建
- 部分缓存只补发缺失请求；无效缓存条目只重放受影响请求
- 未通过校验的草稿不缓存，修正结果可复用
- 两个任务并发写同一缓存不损坏、不产生非法哈希
- 多图路径的视觉批次与正文批次均可跨任务复用
- 三个正文批次确实并发请求（并发峰值 3）

结果：该文件 **10 passed、9 subtests passed**；知识卡片相关三套共 **46 passed**。新增用例在缓存模块尚未合入时会整体跳过，避免只提交测试时破坏干净检出。

### 全量后端回归

使用项目内 `runtime/python.exe`（Python 3.11.18）与 `unittest discover -s tests -p 'test_*.py'`，共跑两轮（第二轮未重跑同一进程，而是等待已启动进程跑完）：

- 第一轮（缓存测试合入后、并发修复尚未完成）：运行 **1,857 项**，**1 项报错**。报错用例为 `test_generation_markdown_body.GenerationMarkdownBodyTests.test_real_gateway_empty_body_failure_is_safe_and_never_regenerates`，堆栈为真实网关流式响应得到 `dict` 而非异步迭代器。该文件按字母序先于本轮新增测试执行，单独运行该用例与整个 `test_generation_markdown_body` 模块（5/5）均通过，当时判定为既有顺序/共享状态干扰，未修改产品迁就测试。日志：`.cache/tests/knowledge-card-cache-20261202/backend-full.log`。
- 第二轮（并发 agent 修复该测试的流式桩并随 `44f4766` 合入，另新增 4 项测试）：运行 **1,861 项**，结果 **OK**，0 failures、0 errors；上述用例未再复现。日志：`.cache/tests/knowledge-card-cache-20261202/backend-full-2.log`。

### 服务与预览

- `http://127.0.0.1:4173/api/health` → `{"status":"ok"}`；`/` → 200 HTML。
- 入口资源 `/assets/index-DHw-LrGw.js`（919,698 B）、`/assets/index-Cnd7ItDS.css`（261,014 B）及 vendor 分块均 HTTP 200。
- `/api/videos`、`/api/jobs` → 200；真实课程 `【古月居】古月·ROS2入门21讲` 的知识卡片读取 200、5 张卡；伪造课程/视频的知识卡片读取按预期 404。
- 当前 4173 进程 PID 35016 启动于 00:48，早于缓存改动的提交 `393c96f`（01:39）；因此服务检查确认的是“现有服务可用并仍能读取真实卡片”，不证明新缓存代码已部署到该进程。本轮未重启服务，避免干扰并发的其他改动。

## 未覆盖项

- 未调用真实模型或供应商，未验证不同网络、速率限制与真实长课程下的绝对耗时。
- 合成延迟只证明批次并发与缓存复用行为，不证明内容语义质量。
- 跨进程重启后仍可复用响应缓存（签名不依赖进程密钥），但任务断点仍按 job 隔离；这不等于分页/状态成员冻结。
- 缓存核心文件由另一 agent 负责提交；本轮没有修改或暂存这些文件，也没有重启 4173 以载入它们。
