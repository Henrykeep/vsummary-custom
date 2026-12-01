# 质量优先迭代：实现与验收记录

日期：2026-11-20。项目：`D:\event\vsummary`。此前数据库已升级至 0022；本轮代码与构建继续更新，新增 0023 仅完成模拟验证，未应用正式库。不代表所有真实课程生成质量已经完成对照试验。

最新内容、路径和上线边界见 [全局产品迭代与上线检查](global-product-iteration-20261120.md)。[长课完整性与解释性评阅迭代](product-iteration-20261120.md) 保留前一轮后端 271、前端 89、浏览器 22 项的历史快照。本页的历史实库验收不能视为后续 0023/0024 已部署。

## 当前可用状态

- 前后端源码及前端生产包已更新；未提交 Git、未新建分支。
- 正式数据库已从 `0021_incremental_rag_updates` 升级至 `0022_learning_practice`。
- 新增 `0023_long_learning_content` 代码等待下次正常启动应用；当前不能称正式数据库已扩容。
- 正式库真实应用组合的首页和 8 个 API 路径通过 HTTP TestClient 验收；验收时关闭任务 worker/outbox 启动，防止自动调用模型。
- 关闭验收进程后，后台常驻启动被执行环境策略拒绝；**当前没有 4173 服务，也没有运行中的 MySQL**。没有改用其他入口绕过限制。
- 正常用户启动入口为 `D:\event\vsummary\start.bat`，地址为 `http://127.0.0.1:4173`。后续已修复启动顺序与失败清理，但正式启动命令重试仍被工具拒绝，尚未完成实机启动验收；详见 [启动链路修复](startup-reliability.md)。
- 本轮没有重新生成旧笔记，没有自动重试旧失败任务，没有真实付费模型调用，也没有新增依赖或下载模型。

## 已实现的变化

关键代码入口（相对项目根目录）：

- 学习检验：`src/backend/video_summary/practice/service.py`、`src/backend/video_summary/infrastructure/persistence/practice_repository.py`、`src/backend/api/routes/practice.py`、`src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx`。
- 进度与恢复：`src/backend/api/adapters/job_status.py`、`src/backend/video_summary/infrastructure/persistence/job_worker.py`、`src/backend/video_summary/generation/checkpoints.py`。
- 证据与内容：`src/backend/agent_graph/runtime/evidence_compaction.py`、`src/backend/agent_graph/runtime/nodes.py`、`src/backend/video_summary/infrastructure/llm/litellm_mindmap_generator.py`、`src/backend/video_summary/infrastructure/llm/prompts/notes.py`。
- 模型与磁盘：`src/backend/video_summary/infrastructure/asr/huggingface_model_downloader.py`、`src/backend/video_summary/infrastructure/rag/rag_models.py`、`src/backend/shared/huggingface_env.py`、`src/backend/local/storage.py`、`src/frontend/src/local-features/workspace/ui/WorkspaceStoragePanel.jsx`、`start.bat`、`update.bat`。

### 1. 质量与完整性优先

- 不下调模型、推理强度或输出长度，不设置为了省钱的固定低输入上限。
- 详细笔记要求保留原文确有的前提、推导、操作步骤、公式变量、例子、反例和适用边界。字幕不清楚的词和步骤标为待核验，不猜测补造命令。
- 导图不再只补充前 3000 字字幕。能容纳时使用全文；超出所配置真实窗口时完整连续分段，确定性保留各段输出节点。
- 检索只对已选命中做可验证的无损重叠合并：同视频、同来源、同全文指纹、精确相同片段交集。保留内容并集、不同文字、时间、每个原命中与最佳匹配；不降低检索条数设置，不改变全文优先路径。
- 两份旧 ROS 课程的抽检结论：大体脉络与结尾覆盖尚可，但实操命令、部分参数含义和噪声词核验不足；详见 `content-quality-sample-review.md`。新提示词尚未用真实收费模型重生成对照，不能据此宣称质量提升已经定量证实。

### 2. 学习检验最小闭环

- 入口与 AI 概括、思维导图同级；系列范围先选择视频。
- 默认 5 道简答/应用题，可选 3–10 题、难度和时间范围；出题基于所选原字幕，不把知识卡或简略摘要作为唯一依据。
- 参考答案、评分点和来源保留在服务端，提交前接口不泄露。引用文字必须实际存在于字幕，时间由服务端提供。
- 逐项给分与反馈，保留作答历史、浏览器草稿和原文跳转；证据不足、低可信度、未作答、疑似评分指令干扰、来源版本更新时显示需复核，不强行给零分。
- 同一请求用 UUID 和参数指纹保证幂等；断线/刷新恢复已有任务，不因重挂载再次付费；切换视频时丢弃过期异步结果。
- 删除练习清空题目和私有作答内容，不删课程；错答不写入权威课程检索材料。
- 首版不做证书、排行榜、虚构总体掌握率或无限自动出题。AI 反馈是形成性评估，不是高风险考试结论。

### 3. 可靠性与进度

- 沿异常因果链区分可恢复网络错误、限流与不可恢复错误；有限指数退避，尊重较长的 Retry-After，不盲重试认证失败、磁盘不足和缺工具。
- yt-dlp 失败分类以最终错误为准；结构化诊断不写入 Cookie、完整签名 URL 等敏感文本。
- 转写回报阶段内 0–100；无法计量的 LLM 步骤保持未知，不用 99% 假装快完成。
- 并行总结/详记分开计权；批次不能在子任务还未全部创建时误报完成；SSE、轮询和旧版路径使用一致语义。
- 成功步骤检查点只复用于同一个耐久任务的失败恢复。身份包含完整输入、模型网关身份、提示词/代码版本、实际视觉文件指纹。新“重新生成”任务仍调用模型。
- 每个视频两个固定检查点文件，各最多 8 MiB，7 天过期；发布成功清理，失败保存。检查点损坏视为未命中，不把缓存故障变成生成失败。
- 整体百分比表示加权步骤完成度，不是剩余时间预测。网络实际限速、站点反爬和上游服务不由进度修复消除。

### 4. 下载、模型与磁盘

- Hugging Face 下载固定版本，按文件大小和远端可用的 SHA256/Git-SHA1 校验；复用正确文件和续传片段，只补缺失/损坏文件；全部校验后才发布当前版本引用。
- 取消保留可续传文件；旧模型有备份/回滚保护；下载前检查目标盘、剩余空间、目录重定向。
- RAG 就绪检查核对同一快照的必需清单、JSON、权重、ONNX 外层结构和离线分词器；有 manifest 才做对应文件摘要验证，旧无 manifest 模型不谎称与远端 hash 对比。
- 常规就绪查询缓存完整验证结果至多 60 秒，检查 stat/小文件内容；下载前后可强制复核。大文件被同大小同 stat 改写不会保证立即发现，TTL 到期或强制校验后再查，避免每次轮询都读数 GB。
- 设置显示真实阶段详情、速度文本、模型目录；未知进度显示不定进度，已下载重排模型不再误称“使用中”。
- 设置新增“存储与缓存”路径与逻辑大小清单；扫描限时结果标为下限。清理仅针对超过 7 天的成功步骤检查点，需要预览与确认，有活动任务时拒绝；不动视频、模型、数据库、笔记和续传文件。
- Windows 在创建数据前验证非 C 盘绝对路径；现代/旧版 HF 缓存变量与已导入 SDK 常量一起同步，修复“环境变量已改 D，SDK 仍记着 C”的边界。
- `.gitignore` 的 `runtime/` 改为 `/runtime/`，仅忽略项目根运行时，不再把前后端同名源码目录隐藏在版本管理之外。

### 5. 前端体验

- 系列概览最多 3 个读取请求并发，逐项显示、局部重试，默认折叠与图片懒加载。
- Markdown 引用在解析后的文本节点插入，不改写代码、已有链接、数学、显式转义；保留中文加粗兼容。
- 聊天支持中文输入法合成态 Enter；阅读历史时不强制拉回底部，提供回到最新按钮。
- 学习检验参考 Mobbin 中课程侧栏、题号导航、反馈分组和答案对照，保留现有视觉体系，不复制品牌图片；不恢复可见滚动条。
- 窄屏测试发现的提交栏遮挡已修复，提交区放回正常文档流。
- 参考：[Circle](https://mobbin.com/screens/b6376625-f021-4063-a45c-61c097d747da?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp)、[Babbel](https://mobbin.com/screens/2b82718a-ea68-4be0-93a1-1829bf9da6e5?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp)、[Codecademy](https://mobbin.com/screens/8137b8b9-2481-47b6-87d9-7755ed527d0f?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp)。

## 验证结果

| 验证 | 结果与边界 |
| --- | --- |
| 后端 `unittest discover -s tests -p 'test_*.py'` | 第二轮 183/183；追加启动链路修复后最终 226/226 通过 |
| 前端 Vitest | 第二轮最终 63/63，10 个文件通过 |
| Playwright 练习/存储与真实 App 树 | 第二轮最终 16/16 通过：8 个 fixture + 8 个真实 App 集成场景；390/700/1024/1440 视图含暗色、历史反馈、作答、出处与提交无遮挡，所有 API 拦截，无真实 AI |
| 前端包与应用 `npm run build` | 第二轮重建通过；已有 Browserslist 数据陈旧和主 JS 约 752 kB（gzip 约 213 kB）体积提醒，未为消警告新增依赖 |
| `verify-workspace-ui-boundary.mjs` | 通过 |
| `git diff --check` | 通过；仅 Git LF/CRLF 通知 |
| 真 MySQL 副本 | 升级与出题→幂等→作答→评分→引用→删除通过；真实 repository/worker，模型使用固定响应 |
| 正式库保全 | 升级前后比较既有表内容摘要：2 系列、22 视频、21 字幕/概况、8742 字幕段、154 章节、124 知识卡、22 导图等一致；67 个旧任务状态与尝试次数一致 |
| 正式应用组合 | 首页、health、videos、settings、storage、cleanup-preview、RAG/ASR models、practice，共 9 条 GET 通过；未启动任务池 |
| 已有 embedding 真推理 | CPU，1 条文本输出 `[1, 512]`，全部有限数值 |
| 已有 reranker 真推理 | CPU，2 段候选输出 `[2]`，全部有限数值 |
| 已有 ASR 本地结构检查 | 第二轮 large-v3-turbo 必需文件、真实 tokenizer、CT2 v6 容器与 128 维预处理配置通过；未执行音频推理，旧模型无远端校验清单 |

RAG 推理使用本地 snapshot、HF 离线模式、`local_files_only=True`，Python 网络连接拦截计数 0，ONNX 遥测关闭；不是操作系统级抓包。前后 17 个模型文件共 1,224,893,045 字节的 SHA256、大小、mtime 一致，无新增/改写。未验证 CUDA 推理。

## 第二轮集成复核与修复

### 下载与就绪状态

- 修复 ASR 首次读取 idle 后停止轮询、取消中停止跟踪、SSE 断线被当作完成、刷新接口报错被当作下载失败等状态分叉。活动任务每秒核对，空闲或读取失败每 5 秒核对；卸载和切换供应商取消旧轮询。
- ASR 与 RAG 按 durable job ID 合并状态；提交中的临时状态不会被旧 poll 覆盖，旧任务事件不能写入新任务。取消/完成从后端返回明确终态，成功下载后的短暂刷新失败不改成失败；queued 的提交仍显示处理中。
- 下载状态读取失败只在模型区域提示，不清除课程生成状态。下载完成不再把旧的整份设置保存回后端，避免覆盖用户下载期间的新选择。
- ASR 就绪检查不再只看文件名：要求 tokenizer、词表、配置与适用的预处理文件，检查 CT2/GGML 基本结构。faster-whisper 强制本地路径及 `local_files_only=True`，缺失文件不会隐式回退到远端下载。
- 显式修复旧 ASR 模型时先核对远端固定版本的逐文件摘要，只下载缺失/损坏项；好文件优先硬链接复用，受控复制为备用。下载不原地覆盖硬链接；发布前检查哈希与格式，失败保留原正式文件。
- 旧模型无 manifest 时只称“本地结构就绪”，不称“已核验远端哈希”。本次真实 large-v3-turbo 的 5 个文件共 1,621,665,983 字节在检查前后 SHA256、大小、mtime 均一致，Python 网络尝试为 0，无下载、修复或音频推理。报告：`.cache/tests/asr-local-readiness.json`。

### 并发、练习与引用

- 一个总结分段失败后，取消并等待同批其它运行任务退出，尚未取得并发槽的分段不再发送请求；用户主动取消也等待子任务收尾。成功路径仍保留完整输入/输出与原顺序，不降低模型或输出长度。已发到远端的请求不保证供应商立即停止或退费。
- 检查点的提示词/实现身份直接核对小源码文件内容，修复同大小、同修改时间改动不能失效的问题。
- 修复恢复批量任务时无百分比便引用未定义 `queue` 的崩溃；未知进度保留 `null`，不编造百分比。
- 过期题集的新作答请求拒绝评阅；已存在请求仍按原 ID 幂等返回。任务排队期间原字幕变化则直接保存“需复核”，不继续调用模型。
- 明确区分“模型已返回但结构/证据不合格”和“配置/网络/依赖失败”。前者可提供未给分的复核反馈，后者保持失败，不误报成功或提前展示参考答案。
- 新题使用数字引用 ID，旧题 `source-N` 只在练习模块受控兼容；Markdown 代码、已有链接、数学与转义不被替换。
- 引用跳转不再只改隐藏状态：练习、AI 概括、聊天和系列抽屉引用会打开/聚焦可见原文，保留返回来源工具入口。切换视频清除跨视频返回上下文，窄屏已有原文标签也能正确切换。

### 验收方法与边界

真实 App 集成测试使用应用入口和完整组件树，但所有接口都由测试响应，不连接正式后端。覆盖系列选视频、作答反馈引用、旧引用、原文高亮、返回工具、切视频、抽屉遮罩与下载状态恢复；ASR 两条额外场景验证一次下载 POST、一次取消 POST、一次 SSE 连接、零设置 PUT，断线后经轮询到 cancelled/completed，进度条不会残留。

首次新增批队列测试因测试环境缺省 localStorage 不可用而失败，改用显式内存存储后 63 项全量通过；不是通过改业务逻辑绕开测试。最终后端 183 项、浏览器 16 项和生产构建均通过。截图 `.cache/ui-ref/practice-app-citation-390.png` 已实际查看。正式 MySQL/4173 服务保持关闭，第二轮没有重新迁移或操作正式库，也没有真实付费内容质量试验。

## 安装、版本与路径清单

**本轮新增安装包、运行时和模型下载为 0。** 下列组件均复用原有内容；容量是当前逻辑文件大小，不是本轮增长量，也不是磁盘分配空间。

| 组件/用途 | 版本或内容 | 位置 | 当前字节数 |
| --- | --- | --- | ---: |
| 项目运行时（必需，已有） | Python 3.11.18，含下列 Python 包及 MySQL | `D:\event\vsummary\runtime` | 2,247,908,521 |
| MySQL（必需，已有） | 8.4.13；升级仅新增练习表结构 | `D:\event\vsummary\runtime\mysql` | 计入运行时 |
| Python 包（必需/按功能，已有） | FastAPI 0.162.0、SQLAlchemy 2.1.8、Alembic 1.20.1、FastEmbed 0.9.1、ONNX Runtime 1.31.1、HF Hub 0.36.2、faster-whisper 1.2.1、yt-dlp 2026.10.26、LiteLLM 1.74.0 | `D:\event\vsummary\runtime\Lib\site-packages` | 计入运行时 |
| 前端开发/构建依赖（已有） | 现有 lock/node_modules，未安装或更新 | `D:\event\vsummary\src\frontend\node_modules` | 206,604,524 |
| Node.js（系统原有，仅复用） | 26.3.0 | `C:\Program Files\nodejs\node.exe` | 未复制/安装；不计本轮新增 |
| Edge（系统原有，仅测试复用） | 157.0.4341.60 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | 未复制/安装；不计本轮新增 |
| 向量/重排模型（已有） | BAAI/bge-small-zh-v1.5，BAAI/bge-reranker-base | `D:\event\vsummary\data\models\fastembed` | 1,224,893,045 |
| 语音模型（已有） | faster-whisper large-v3-turbo | `D:\event\vsummary\data\models\faster-whisper` | 1,621,665,983 |
| 正式 MySQL 数据（已升级） | 0022；含课程与练习记录 | `D:\event\vsummary\.vsummary\mysql` | 273,216,524（停库时） |
| 课程媒体与制品（已有） | 原视频、生成制品 | `D:\event\vsummary\.vsummary\blobs` | 1,637,072,054 |
| 工作区缓存（已有路径） | 索引、生成过程、HF 缓存 | `D:\event\vsummary\.vsummary\cache` | 203,764,946 |
| npm 缓存（已有路径） | 当前构建继续使用 | `D:\event\vsummary\.cache\npm` | 39,132,328 |
| pip / uv 缓存（配置，无安装） | 两目录为空 | `D:\event\vsummary\.cache\pip` / `D:\event\vsummary\.cache\uv` | 0 |
| 临时目录（配置） | TEMP / TMP | `D:\event\vsummary\.cache\tmp` | 3,515,635 |

HF_HOME 为 `D:\event\vsummary\.vsummary\cache\huggingface`；现代/旧版 hub 与 assets 变量分别指向其 `hub`、`assets` 子目录，token/xet 也在该目录。Torch/XDG 缓存指向 `.cache\torch` / `.cache\xdg`。本轮没有修改用户全局环境变量或搬迁原有工具。

### 本轮新增/替换的交付与验证产物

| 产物 | 位置 | 字节数 |
| --- | --- | ---: |
| 应用生产包（第二轮替换重建） | `D:\event\vsummary\src\frontend\dist` | 3,012,696 |
| 共享 UI 生产包（第二轮替换重建） | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 2,216,173 |
| 升级前冷备份（保留） | `D:\event\vsummary\.cache\backups\pre-quality-practice-20261120-030134\mysql` | 286,221,507 |
| 隔离验证副本（已停库，保留） | `D:\event\vsummary\.cache\migration-check-20261120` | 273,272,709 |
| 3 张 Mobbin 参考图（非应用素材） | `D:\event\vsummary\.cache\ui-ref\mobbin` | 157,972 |
| 正式库部署验收报告 | `D:\event\vsummary\.cache\tests\deployment-report.json` | 12,042 |
| 真实模型推理报告 | `D:\event\vsummary\.cache\tests\rag-inference-smoke.json` | 2,545 |
| 真 MySQL 练习报告 | `D:\event\vsummary\.cache\tests\mysql-practice-smoke-report.json` | 1,124 |
| 第二轮 ASR 离线只读报告 | `D:\event\vsummary\.cache\tests\asr-local-readiness.json` | 1,736 |
| 第二轮 ASR 本地验证脚本（非依赖） | `D:\event\vsummary\.cache\tests\asr_local_readiness.py` | 2,460 |
| 第二轮窄屏引用截图 | `D:\event\vsummary\.cache\ui-ref\practice-app-citation-390.png` | 44,198 |
| 截图/单测临时输出 | `D:\event\vsummary\.cache\ui-ref` / `.cache\tests` / `.cache\test-temp` | 含旧文件；未称全部为本轮新增 |

第二轮复用原 Python 3.11.18、Node 26.3.0、Edge 157.0.4341.60 与既有前后端依赖，新增安装/模型下载仍为 0。测试 TEMP/TMP 固定到 `D:\event\vsummary\.cache\test-temp`，npm 缓存为 `D:\event\vsummary\.cache\npm`；前端输出替换现有 dist，不额外保留多个构建。最终盘符抽查 C 可用 212,719,628,288 字节、D 可用 504,395,362,304 字节，这只是抽查时剩余空间，不能据此计算本轮增量或断言系统/浏览器/Codex 零 C 写入。

冷备份最初逐文件比对 SHA256，229 个文件一致，不能在运行库上直接覆盖恢复。验证副本的安全删除命令被执行环境策略拒绝，因此没有删掉，也没有绕过；它在 D 盘占约 260.6 MiB，不是 C 盘残留。真正升级前备份约 273.0 MiB，保留用于恢复。

全局规则 `C:\Users\zhish\.codex\AGENTS.md` 已含“非系统盘安装/缓存”和“报告组件版本、用途、路径、大小”，本轮核对后未重复修改。浏览器草稿、Windows 自身日志和 Codex 自身数据可能仍在既有 C 盘用户目录，不能承诺整台机器零 C 写入；应用课程、数据库、模型和构建路径均已核验为 D 盘。

## 仍须明确的限制

1. 上游视频站限速、鉴权失效和 AI 服务不稳定无法仅靠本地重试消除；历史 23 个失败任务未被自动重跑，因此不提供未经实测的新失败率。
2. 内容/评分测试使用固定模型响应。真实生成质量、长课多主题出题覆盖及等价答案判分仍应按具体课程抽检；不以模型自报 confidence 或一次得分证明掌握。
3. 首版时间范围以相交字幕段为边界，不切碎一句话；极长材料超过真实模型窗口时明确提示缩小范围，不静默裁掉尾部。token 为近似估算，含结构化 schema 与输出预留，不是计费限额。
4. 同一练习页面只跟踪一个活动任务；跨标签同时出题与评阅的多任务集中管理仍可进一步增强。
5. 720p/30fps 未擅自改变。语音识别不受画面分辨率直接影响；代码、公式、小字课件优先分辨率，30fps 对普通教学足够。是否提到 1080p 应按画面可读性和源站能力判断，不能无条件用更高码率换更慢下载。

## 简短教学

- **这是什么**：软件工程的可靠性改进，以及教育产品的形成性评估（formative assessment）。后者是通过作答暴露理解缺口，不是给人贴“学会/没学会”的标签。
- **为什么发生**：阶段百分比不是总进度、缓存位置可能在模块导入时已固定、短笔记也可能覆盖结尾却丢掉操作细节；分别需要不同证据判断。
- **通常怎么做**：统一进度语义、保存已成功步骤、显式验证实际路径；内容按概念/前提/步骤/例子/边界逐项对照原文，而不是只看字数。
- **下次怎么描述**：“请检查阶段进度与总进度聚合；请核验依赖和运行缓存实际路径；请评估笔记的知识点覆盖与实操可复现性。”
