# 导入到处理的延迟修复（2026-12-06）

基线：`00ab4ac8137228cd80d1148c622121eaecebcafb`。所有验证使用隔离的 D 盘工作树、SQLite/BlobStore、本地生成媒体或确定性模型边界；没有连接生产实例或在线模型服务，没有下载依赖或权重。

## 实际链路与根因

| 入口 / 阶段 | 可达实现 | 诊断与变更 |
| --- | --- | --- |
| 本地导入 | `local/routes/local_import.py:54` → `library/usecases/imports.py:34` → `sql_video_workspace.py:_import_paths` | 先计算源 SHA，再按 copy/hardlink/external_reference 入库。旧实现同步准备尾部索引/分片 MP4 的浏览器副本，阻塞导入完成。现在保存原始字节，使用已有 `get_video_preview_source` 的锁和派生制品路径按需准备预览。源 SHA 与 BlobStore 提交前完整性复验保留。 |
| 外链下载到处理 | `api/di/bootstrap.py:run_agent_video_job` → `library/usecases/linked_videos.py:DownloadLinkedVideo` → `attach_downloaded_file` / `relink_external_video` | 链接元数据在下载后仍存在。旧 handler 每次处理重试都重新下载并换成新 blob 路径，使按路径/mtime 标识的音频、ASR、总结缓存失效。现在先读取并校验已有 source；缺失或校验失败才重新下载。显式下载任务自身的语义保留。 |
| 运行时构建 | `video_summary_workflow.py:97,139` → `application_builders.py:90` → **`video_summary_runtime.py:132,174`** | 实际路径使用此运行时，并非旧 `runtime.py`。application 按设置/偏好/增强开关缓存；旧原生模型加载发生在首次构建或签名变化时，不是每个设置不变的任务都加载。 |
| 字幕选择 / ASR | `generation/usecases/generate_summary.py:285-405` → `asr/faster_whisper_transcriber.py` | 人工、SQL 已保存、内嵌/外部字幕及 ASR 缓存都可能绕过识别，但旧 transcriber 构造已加载权重。现在首次 `transcribe` 才构造原生模型；同一实例首次并发只构造一次，构造失败可重试。缓存身份、解码参数、语言、VAD、本地目录校验及错误形状保留。延后加载前再次校验目录。 |
| 字幕增强 / 总结 | `generate_summary.py:409-593` | 已有整段/分块增强缓存、总结 checkpoint、图像和引用校验保留；没有改提示词、reasoning、模型、上下文覆盖或输出长度。 |
| 重试继承 | `job_repository.py:checkpoint_job_id_for` → handler → `sql_generation_adapters.py:62-75` | 外链 `process_agent_video` 原来既不解析也不传 checkpoint。现纳入原有解析；第二次人工重试继承前一任务实际固定的目录，避免退回空目录。继承目标须同 workspace/actor/video/operation、failed/cancelled 且未发布；当前自动重试的 pin 不漂移。只继承直接目录，避免递归追溯丢失旧版本写在中间目录的成功阶段。 |
| 制品完成 / 发布 | `sql_generation_adapters.py:77-132`、`job_worker.py:340-399` | 保留 transcript/summary 校验、当前 job/worker/lease 发布身份、版本保护和后续思维导图/知识卡片流程。checkpoint 身份不替代发布租约。 |

## 同输入测量

使用既有 Python 3.11 运行时、FFmpeg 9.0.2，无安装。输入由 FFmpeg 本地生成后重复使用：

- 60 秒 1280×720 H.264/AAC、尾部索引 MP4：**50,986,958 bytes**，SHA-256 `bc2df596e26e55e2356d6744e3c24d0e21248865f55c3d3922846223e984d0df`。
- 120 秒、16 kHz 单声道 PCM WAV：**3,840,078 bytes**。
- 同机器、每种 storage mode 三轮，真实 SQL/BlobStore/FFmpeg；以下为中位秒数。测试机负载和文件缓存影响绝对时间，没有把这些数字外推成真实课程全链路加速比。

| MP4 模式 | 导入前 → 后 | 首次预览请求前 → 后 | 同轮“导入 + 首次预览”前 → 后 | 重复预览前 → 后 |
| --- | ---: | ---: | ---: | ---: |
| copy | 0.4135 → **0.1952** | 0.1652 → 0.5544 | 0.5788 → 0.7307 | 0.0503 → 0.1996 |
| hardlink | 0.5323 → **0.1686** | 0.1819 → 0.5367 | 0.7193 → 0.7105 | 0.0955 → 0.2113 |
| external_reference | 0.4766 → **0.0746** | 0.1407 → 0.5242 | 0.6173 → 0.5988 | 0.0554 → 0.1355 |

导入关键路径的准备调用由 **1 次变成 0 次**，50,986,958 bytes 的私有预览拷贝移到首次播放。hardlink/external_reference 的同等 staging 写入也移到首次播放；copy 仍将完整原件写入 staging。已有媒体校验、原始 SHA 计算和提交复验未省略。

这是有意的时间/存储取舍：copy 模式以前把无损重封装后的容器存成原件；现在保存字节完全相同的原件，播放时另外保存预览。因此 copy 的“导入 + 首次播放”与总存储可能增加，不能把导入提速写成所有工作总量减少。重复播放复用同一个预览，FFmpeg 准备仍总共一次；源/预览完整性校验与源格式探测仍有成本。计数仅覆盖 `shutil.copyfile`、`put_staging` 和准备调用，不代表全部磁盘 I/O（不含 FFmpeg 输出、哈希读和数据库 I/O）。

WAV 没有预览准备工作，copy/hardlink/external_reference 导入中位值分别为 **0.0350→0.0439、0.0338→0.0403、0.0227→0.0187 秒**；没有稳定的音频导入加速结论。

另外一次逐流解码哈希验证比较原视频/音频和实际派生预览，三个 storage mode 均保持解码内容、时长；新原件字节完全一致，硬链接/外部引用仍指向同一个文件，重复预览不生成第二份派生制品。既有 AV1/HEVC→H.264 兼容预览和失败保留旧制品的回归也通过。

## 模型准备与重试

实际复用了本机 `large-v3-turbo` 的 **1,617,884,929-byte** 权重，固定 **CPU / int8 / accurate / en**，只测构造，不运行识别。两次同进程构造的前/后结果分别为：

| 构造 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 进程内第一次（含 Python 包首次导入） | 3.1585 s，权重已加载 | 0.2166 s，权重未加载 |
| 进程内第二次（原生实例已释放） | 2.8648 s，权重已加载 | 0.0031 s，权重未加载 |

这是真实本地模型准备时间，并非在线 provider 延迟、GPU 测量、识别速度或语义质量评估。真正需要 ASR 时仍要承担首次加载和识别成本；包导入、设备解析和 readiness 检查仍保留。没有声称本机对 1.6 GB 权重做过完整 readiness 哈希：此既有模型没有远端 manifest，现有 readiness 使用结构校验。

确定性重试验证使用真实 linked handler、持久 SQL 元数据、DownloadLinkedVideo、BlobStore attachment、generation use case、总结 checkpoint 和临时制品 writer，仅下载器及模型端口离线替代。第一次及两次人工重试在写 summary artifact 时失败，第二次人工重试的自动 attempt 成功：

- 修复前：即使已接上相同 checkpoint，重复下载换 source path 仍导致 **4 次总结调用**。
- 修复后：四次处理共 **1 次下载、1 次抽音频、1 次 ASR、1 次总结调用**；源路径不变，完整字幕及小数时间戳保持。
- 删除源文件、再修改同长度源文件内容：分别触发校验失败后的重新下载和识别/总结，防止将损坏媒体当成缓存命中。
- 源校验期间取消：不下载、不生成、不固定 checkpoint；只读校验线程完成后退出。原生模型加载/解码本身仍不能中途强杀，原有取消和发布保护保留。

这组计数不是 provider 速度或语义质量证明。现有 `test_checkpoint_retry_lineage.py` 另覆盖真实 worker/adapter/workflow 下视觉阶段复用和当前租约发布；新 linked 测试不声称覆盖真实生产 MySQL/网络下载。

## 验证与复现

修复前基线：相关原有 7 个测试模块 **95 passed、78 subtests passed**。新增/改写用例先在旧实现失败，包含已有字幕提前加载模型、导入时改写容器/预建预览、linked checkpoint 未继承，以及真实重复下载导致 4 次总结调用。日志位于隔离工作树 `.cache/import-processing/`。

最终相关回归：**279 passed、319 subtests passed，1 条既有 LangChain 弃用 warning**（31.01 秒）。覆盖 media、模型 readiness、已保存字幕、增强缓存、重试谱系、generation checkpoints、summary pipeline/artifact jobs、取消/租约/状态和存储。没有前端变更，无须构建前端。

额外执行 checkpoint 身份特征测试时，`test_practice_checkpoint_identity` 在原始基线与本分支均失败：实际 `fb4540a3…06ae7a`、旧预期 `14f48bbd…f9be80`。它属于未修改的 practice 文件指纹，不以修改预期绕过。其余 5 个身份测试在扩展回归中通过。

完整离线套件尝试过，但未获得全绿结果：长运行在 38% 停止以改用最终受影响路径验证；随后 fail-fast 定位到子进程未继承测试 harness 的 PYTHONPATH。补齐 harness 环境后该独立子进程用例通过（1 passed）。没有把不完整的全套运行记为通过。

可复制的常规回归命令（使用短路径的非 C 盘 checkout，避免 Windows 260 字符临时文件限制；本次隔离长工作树通过测试 plugin 将模块 `TEST_ROOT` 指到 `D:\cache\vsum-ip-01M95DAX\t`）：

```powershell
$python = 'D:\event\vsummary\runtime\python.exe'
$env:PYTHONPATH = "$PWD\src;$PWD;D:\cache\pytest311"
$env:TEMP = 'D:\cache\vsum-ip-01M95DAX\tmp'
$env:TMP = $env:TEMP
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$env:LITELLM_LOCAL_MODEL_COST_MAP = 'True'
& $python -B -m pytest -q -p no:cacheprovider `
  tests/test_import_processing_latency.py tests/test_media_tools.py `
  tests/test_asr_model_readiness.py tests/test_explicit_summary_template_admission.py `
  tests/test_saved_transcript_regeneration.py tests/test_transcript_enhancer_workflow_cache.py `
  tests/test_checkpoint_retry_lineage.py tests/test_generation_checkpoints.py `
  tests/test_ai_summary_submission.py tests/test_ai_summary_pipeline.py `
  tests/test_ai_summary_pipeline_and_resume.py tests/test_ai_summary_artifact_child_jobs.py `
  tests/test_auto_generate_artifacts.py tests/test_auto_artifact_submission.py `
  tests/test_job_retry.py tests/test_job_access_cancel.py tests/test_job_status.py `
  tests/test_job_observability.py tests/test_local_storage.py `
  tests/test_generation_progress.py tests/test_asr_model_status_response.py
```

本次实际以 `.cache/import-processing/check.py` 执行上述文件集，加 Python audit guard 禁止外部连接/既有凭据读取及隔离目录之外的写入。Windows asyncio 的本进程 socketpair 允许连接本进程已绑定的 loopback socket。复用既有运行时、pytest 和 C 盘既有 FFmpeg（只读），所有新增临时目录、模型测量输出和日志均在 D 盘。

媒体基准在相同 `--inputs` 上分别选择基线和当前 repo，脚本拒绝 C 盘输出，禁止网络；已存在输入直接复用：

```powershell
& $python -B tools/benchmark_import_processing.py --repo D:\event\vsummary `
  --inputs D:\cache\vsum-ip-01M95DAX\inputs `
  --output-root D:\cache\vsum-ip-01M95DAX\bench --rounds 3
& $python -B tools/benchmark_import_processing.py --repo $PWD `
  --inputs D:\cache\vsum-ip-01M95DAX\inputs `
  --output-root D:\cache\vsum-ip-01M95DAX\bench --rounds 3
# 在上述命令附加以下参数，仅测已有权重的构造，不识别：
# --native-model D:\event\vsummary\data\models\faster-whisper\large-v3-turbo --rounds 2
```

原始结果：`benchmark-before.json`、`benchmark-after.json`、`benchmark-decoded-quality.json`、`native-before.json`、`native-after.json`。生产网络下载速度、上游 524/限流和真实模型生成仍可能主导总耗时；本轮没有变更这些上游约束，也没有通过减少内容、降低模型或跳过引用/视觉验证换取速度。
