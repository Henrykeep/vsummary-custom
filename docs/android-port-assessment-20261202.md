# Android 端可行性勘察与方案对比

日期：2026-12-02

范围：只读勘察 `D:\event\vsummary` 的前端、后端、API、存储与媒体链路；没有改业务代码，没有新增依赖，没有启动或部署服务。本文中的工作量均为工程预算，不是已完成实测。

## 结论摘要

**可以做，但不应把 Android 首版定义成“桌面工作台完整搬到手机”。** 更合理的 v1 是“学习端”：播放、字幕、练习、笔记、知识卡片、思维导图、流式对话；视频导入、模型下载、备份、旧数据迁移、Provider 密钥管理等桌面运维能力留在主机或管理端。

- **产品化首选 Capacitor 套壳。** 现有 React 19 + Vite + `workspace-ui` 已经通过 host 注入与 API transport 解耦，Capacitor 可以最大程度复用现有工作台，只需新建移动 host、替换资源 URL、补 Android 生命周期和少量原生插件。
- **先做 1–2 周 PWA 真机 spike。** 用同一份静态构建在真实 Android Chrome 上验证视频、字幕、思维导图、触控布局、SSE 和离线边界。PWA 是低成本验伪手段，不建议直接把它当最终产品形态。
- **不建议 v1 用原生 Kotlin/Compose 全量重写。** 那会把 169 个后端端点背后的完整学习工作台重做一遍；只有在“离线视频下载、原生播放器、后台任务”成为核心卖点时，重写才开始划算。
- **上手机前必须先补四件事：鉴权、局域网/公网安全、媒体上传、SSE 生命周期。** 当前后端没有登录/Token，Local 是单用户固定上下文；视频导入依赖桌面文件选择器和服务器绝对路径；流式对话在客户端断开时会取消，手机锁屏或切网会直接打断。
- **后端可以离开当前 Windows 本机，但目前不能“原样”离开。** 业务代码没有硬编码 `D:\`/`C:\` 数据路径，MySQL 也可换成外部 MySQL；但启动入口、数据库、Blob、checkpoint、缓存、FFmpeg、ASR 模型仍假设同一台机器有可写本地磁盘。容器化技术上可行，但需要新的 server composition、依赖清单、外部 MySQL、持久卷和 worker。
- **手机端无法本地跑当前后端。** Python 3.11 运行时约 2.09 GiB，另带 MySQL 8.4.13、FFmpeg 9.0.2 和本地 ASR/Embedding 模型；Android 上不应假设能直接嵌入这套服务。

建议路线：

| 阶段 | 时间预算 | 目标 |
|---|---:|---|
| PWA 真机验证 | 1–2 周 | 验证核心学习闭环和 SSE/媒体风险，不承诺产品化 |
| 后端上手机前置改造 | 2–4 周 | Token/账号、TLS、CORS、上传、SSE 恢复、部署拓扑 |
| Capacitor 产品壳 | 8–12 周 | 可安装 Android App，复用现有工作台，覆盖核心学习路径 |
| 原生 Kotlin/Compose 全量重写 | 24–36 周 | 仅在离线媒体/后台能力成为核心产品时启动 |

## 1. 勘察方法与计数口径

### 1.1 统计口径

- 后端按 FastAPI `@router.*` 装饰器加 `APIRouter(prefix=...)` 解析，排除 `GET /` 和 `GET /{full_path:path}` 两个静态 SPA fallback。
- 前端扫描 `src/frontend` 的生产源码，排除 `node_modules`、`dist*`、`tests`、`src/testing`、`src/dev`。
- 一个路由文件可以有多个方法；同一路径的 `GET/PUT`、`GET/POST` 等会合并为附录中的一行。因此：
  - **169 个业务端点（方法级）**
  - **153 个唯一路径模式**
  - **171 条原始路由记录**，扣除 2 条静态 fallback 后为 169
- 前端统计到 **134 个 `/api` 调用点、115 个唯一路径**。按路径匹配到后端：**86 个调用点命中 Core、44 个命中 Local、4 个未精确匹配**。

### 1.2 端点总览

| 指标 | 数量 | 说明 |
|---|---:|---|
| 业务端点 | 169 | 不含静态 SPA fallback |
| Core 端点 | 124 | 学习、媒体、Agent、练习、复习等 |
| Local 端点 | 45 | 桌面文件、模型下载、备份、迁移、密钥等 |
| 唯一路径模式 | 153 | 附录按路径合并后的行数 |
| GET | 82 | |
| POST | 68 | |
| PUT | 9 | |
| DELETE | 7 | |
| PATCH | 3 | |

最大路由文件：

| 文件 | 端点数 |
|---|---:|
| `src/backend/api/routes/videos.py` | 59 |
| `src/backend/local/routes/settings.py` | 17 |
| `src/backend/api/routes/practice.py` | 9 |
| `src/backend/api/routes/linked.py` | 9 |
| `src/backend/local/routes/chaoxing.py` | 8 |
| `src/backend/api/routes/agent.py` | 8 |

Core 与 Local 已经是两个应用组合：

- Core 应用入口：`src/backend/api/common/app.py:94`
- Local 在 Core 之上追加桌面路由：`src/backend/local/http/app.py:63`
- 前端 host 注入：`src/frontend/packages/workspace-ui/src/runtime/WorkspaceApplication.jsx:18`
- 当前桌面 host：`src/frontend/src/App.jsx:15`
- Local host 的 API 适配：`src/frontend/src/local-features/workspace/localHost.jsx:12`

这表示 Android 不需要直接照搬全部 169 个端点。移动端 v1 可以只接 Core 学习子集，Local 的 45 个桌面端点默认不进手机。

## 2. 前端对后端 API 的依赖面

### 2.1 依赖集中度

前端 134 个调用点中，约 **73%** 集中在两个文件：

| 文件 | 调用点 |
|---|---:|
| `src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js` | 60 |
| `src/frontend/src/local-features/api/localWorkspaceApi.js` | 38 |

其余较分散：`WorkspaceStoragePanel.jsx` 5、`workspaceToolExports.js` 5、`reviewApi.js` 4，其余文件 1–2 个。

按调用路径首段统计（调用点，不是唯一路径）：

| 域 | 调用点 |
|---|---:|
| `videos` | 39 |
| `series` | 11 |
| `linked` | 10 |
| `import` | 7 |
| `legacy-migration` | 7 |
| `agent` | 7 |
| `provider-settings` | 6 |
| `learning` | 6 |
| `jobs` | 5 |
| `storage` | 5 |
| `workspace` | 5 |
| `asr` / `reviews` / `rag` / `settings` | 各 4 |
| `application-update` / `backup` / `preferences` | 各 2 |
| `local` / `practice` / `chat-requests` / `health` | 各 1 |

**依赖面大，但边界清楚。** 学习闭环主要落在 `videos`、`series`、`learning`、`agent`、`reviews`、`practice` 和 `jobs`；`import`、`legacy-migration`、`storage`、`backup`、`asr`、`rag`、`settings` 大多是桌面安装级能力。

4 个未精确匹配的前端调用点需要单列：

- `src/frontend/src/local-features/api/localWorkspaceApi.js:168` 的 `/api/asr/:param/models/:param/download/progress`；
- 同文件 `:167` 的 `/api/rag/models/:param/download/progress`；
- `src/frontend/packages/workspace-ui/src/workspace/ui/workspaceToolExports.js:68` 的 `/api/videos/:param/:param/exports/:param`；
- 同文件 `:70` 的 `/api/videos/:param/:param/exports/:param.md`。

前两个是前端仍在订阅、但后端没有注册装饰器的进度流；后两个是前端生成的动态导出模板，对应后端的 `exports/{kind}` 与 `exports/{kind}.md` 路径族，不应误判为两个完全缺失的新接口。

### 2.2 鉴权

**当前没有应用层鉴权。** 扫描 `src/backend/api` 与 `src/backend/local/http` 未发现登录、Bearer Token、Session、CSRF 或 CORS 中间件；Core 应用的中间件只做 request id、日志和上下文绑定，见 `src/backend/api/common/app.py:113`。

具体事实：

- API 依赖从 `request.state` 或安装级 provider 取上下文：`src/backend/api/dependencies.py:17`
- Local 上下文固定为单工作区、`actor_id="local-user"`：`src/backend/local/composition.py:17`
- Local 服务启动时创建或复用 `owner_scope_id="local-installation"` 的工作区：`src/backend/local/http/server.py:211`、`:212`
- 前端 transport 只带 `credentials: "same-origin"`，没有 Authorization 头：`src/frontend/packages/workspace-ui/src/runtime/browserTransport.js:23`
- 默认监听 `127.0.0.1`：`src/backend/local/http/server.py:136`；`start.bat:61` 也显式传 `--host 127.0.0.1`
- 明文密钥接口只存在于 Local：
  - `GET /api/settings/asr-api-key`：`src/backend/local/routes/settings.py:223`
  - `GET /api/provider-settings/openai-api-key`：`src/backend/local/routes/settings.py:281`

**影响：**

- 同一台电脑的浏览器可以使用“无鉴权 + loopback”模型；手机通过局域网访问时会立刻变成“任何能访问该端口的人都能读写同一工作区”。
- Capacitor 或 PWA 跨 origin 访问 API 时，`same-origin` 不会自动携带 Cookie；当前也没有 Token 方案。
- Local 的 Provider/ASR 密钥查看接口不应暴露到局域网或公网。移动 v1 应只接 Core，密钥管理留在主机管理面。

移动端最低要求：认证 Token 或账号体系、TLS、明确的 CORS allowlist、速率限制；如果要多用户，还必须让 workspace/actor 从认证身份派生，而不是固定 `local-user`。

### 2.3 本机文件路径依赖

**Core 生产代码没有发现硬编码的 `D:\`/`C:\` 业务数据路径。** 全后端唯一的盘符示例是 `src/backend/local/persistence/managed_mysql.py:534` 的 `E:\Apps\cookie` 错误文案，不是实际数据路径。但这不等于 Core 不依赖本地文件系统。

实际依赖链：

- 启动脚本把数据与缓存放到项目目录：`start.bat:12` 的 `VSUMMARY_DATA=.vsummary`、`start.bat:13` 的 `VSUMMARY_CACHE=.cache`
- Local 强制数据/缓存位于非系统盘绝对路径：`src/backend/local/storage.py:28`、`:40`、`:64`
- Local 组合用 `FileBlobStore(data_root/"blobs")` 和 `cache_root=data_root/"cache"`：`src/backend/local/http/server.py:215`
- 视频源 DTO 带绝对 `source_path` 和 `output_dir`：`src/backend/video_summary/infrastructure/persistence/sql_video_workspace.py:239`、`:254`
- 生成 checkpoint 放在 `workspace.cache_root`：`src/backend/api/di/bootstrap.py:413`
- 预览、截图、封面、帧、导出视频都用 `FileResponse` 读本机文件：
  - 预览：`src/backend/api/routes/videos.py:1082`
  - 截图：`src/backend/api/routes/videos.py:292`
  - 封面：`src/backend/api/routes/videos.py:309`
  - 帧：`src/backend/api/routes/videos.py:322`
  - 导出视频：`src/backend/api/routes/videos.py:339`

**媒体导入是手机上最大的现实阻塞：**

- 桌面导入使用 tkinter/macOS 原生文件框，返回服务器本机绝对路径：`src/backend/local/desktop_media_picker.py:17`
- 本机选择、从绝对路径导入、重新链接均由 Local 路由提供：`src/backend/local/routes/local_import.py:18`、`:34`、`:53`、`:71`、`:85`
- 全后端只有一个人工 SRT 上传路由使用 `UploadFile`：`src/backend/api/routes/videos.py:1212`
- **没有视频/音频上传、分片上传或对象存储上传 API。**

手机选择的文件只能是手机本地 URI，不能成为后端桌面文件框里的绝对路径。因此“手机导入视频”必须新增移动上传链路，或者把 v1 定义为“只学习已在桌面导入并生成好的内容”。

浏览器播放也不是万能转码：

- 预览只对 MP4/M4V/MOV 做无损 faststart 重封装，不做通用转码：`src/backend/video_summary/infrastructure/media_tools.py:196`、`:246`
- 音频文件当前明确不支持预览：`src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoPlayer.jsx:118`

### 2.4 SSE/流式

当前有 4 类流式入口：

| 入口 | 方法/路径 | 证据 |
|---|---|---|
| 通用任务事件 | `GET /api/jobs/{job_id}/events` | `src/backend/api/routes/jobs.py:133` |
| 单视频生成进度 | `GET /api/videos/{series}/{video}/generate/progress` | `src/backend/api/routes/videos.py:1667` |
| 系列批量生成进度 | `GET /api/series/{series}/generate/progress` | `src/backend/api/routes/videos.py:1736` |
| Agent 对话流 | `POST /api/agent/chat/stream` | `src/backend/api/routes/agent.py:148` |

前端实现：

- 通用流式订阅使用 `@microsoft/fetch-event-source`：`src/frontend/packages/workspace-ui/src/runtime/browserTransport.js:39`
- Agent 对话流是手工解析 `ReadableStream`：`src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js:419`
- 通用任务流订阅：`src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js:622`

后端的可恢复基础比前端好：

- `/api/jobs/{id}/events` 支持 `after_sequence` 查询参数：`src/backend/api/routes/jobs.py:137`
- 每条事件带 `id: {sequence}`：`src/backend/api/routes/jobs.py:184`
- 但前端没有把 `after_sequence`/`Last-Event-ID` 做跨页面或跨进程持久化；手机 WebView 被回收后不能依赖流自动续上。

Android 的关键风险：

- **Agent 对话流断开会取消后端执行**：`src/backend/api/routes/agent.py:73`、`:77` 的 `listen_for_disconnect` 会设置取消事件。手机锁屏、切网、切换 App 都可能让对话停在半截，且没有“重放整轮回答”的 API。
- 任务 SSE 有 cursor 基础，但需要客户端保存 sequence、重进页面后带 `after_sequence` 重新订阅，并处理终态快照。
- 模型下载进度流有一个现存不一致：前端订阅：
  - `/api/asr/.../download/progress`：`src/frontend/src/local-features/api/localWorkspaceApi.js:167`
  - `/api/rag/models/.../download/progress`：同文件 `:168`
  - 但后端对应函数位于 `src/backend/local/routes/settings.py:505`、`:695`，没有路由装饰器，路由表中不存在这两个路径。

移动端不能把“前台 SSE 一直开着”当作产品机制。至少要：

1. 任务用 `job_id + sequence` 可恢复订阅；
2. Agent 消息落 SQLite/IndexedDB，断线后做“恢复会话/继续生成”；
3. App 退后台时停止或降级流，回前台按快照补齐。

### 2.5 静态前端与资源 URL

现有前端是 Vite 静态构建，FastAPI 可以直接服务 `dist/index.html`、`/assets` 和 SPA fallback：`src/backend/api/http/static_assets.py:83`、`:98`、`:102`。

这意味着：

- PWA 和 Capacitor 都可以复用同一份构建产物。
- 视频/截图/封面等资源 URL 由 transport 的 `resourceUrl` 生成：`src/frontend/packages/workspace-ui/src/runtime/browserTransport.js:16`、`workspaceApi.js:769`。
- Capacitor host 需要把 `baseUrl` 指向外部 API，并保证 `<video>`、`<img>` 使用的资源 URL 也能跨 origin 访问。

## 3. 后端能否脱离本机运行

### 3.1 路径、平台与运行形态

结论：**业务代码可迁移，当前启动组合不可直接迁移。**

- 没有 Dockerfile、Compose、`pyproject.toml`、`requirements*.txt` 或 Python lock；依赖实际固化在 `runtime/` 目录。
- 实测 `runtime/` 约 **2.09 GiB / 31,805 个文件**，包含 Python 3.11.18、MySQL 8.4.13、FFmpeg 9.0.2。
- `src/backend/api/http/server.py` 目前只是转调 Local composition，不是独立的服务器入口。
- Local 的 MySQL 是 loopback 受管实例：`src/backend/local/persistence/managed_mysql.py:210`、`:247`。
- Windows 下数据/安装路径要求 ASCII，见 `managed_mysql.py:526` 附近。
- 数据库凭据走 DPAPI/Keychain：`src/backend/local/persistence/local_credentials.py:25`。
- 生成、checkpoint、Blob、缓存、模型下载都假设同一台机器上的可写目录。

因此容器化不是“把现有 `start.bat` 塞进镜像”，而是：

1. 基于 `runtime/` 导出可复现的依赖清单；
2. 新增 server composition，显式从环境变量读取配置与密钥；
3. 使用外部 MySQL、持久卷/对象存储；
4. 把 API、生成 worker、索引/模型预热拆成可独立重启的进程；
5. 补健康检查、迁移步骤、日志与限流。

### 3.2 MySQL

可以换，但必须仍是 MySQL：

- URL 必须是 `mysql+pymysql`：`src/backend/video_summary/infrastructure/persistence/database.py:92`
- 明确拒绝 SQLite 隐式回退：同文件 `:65`、`:85`
- 有 **31 个 Alembic migration**：`src/backend/video_summary/infrastructure/persistence/migrations/versions/0001_control_plane.py` 到 `0031_ai_summary_structured_content.py`
- 模型和 SQL 使用 `LONGTEXT`、`JSON`、`ON DUPLICATE KEY UPDATE` 等 MySQL 方言：`models.py:13`、`:165`、`sql_video_workspace.py:706`

好消息是存在独立迁移 CLI：

- `python -m backend.video_summary.infrastructure.persistence.migrate --database-url ...`
- 入口见 `src/backend/video_summary/infrastructure/persistence/migrate.py:42`

这意味着服务器部署可以把现有 MySQL 换成外部 MySQL 8.4，但必须新写服务器启动组合；Local 的 loopback 受管 MySQL 不作为公网架构的一部分。

### 3.3 LLM、ASR 与 Embedding

**LLM：**

- 所有模型调用统一走 LiteLLM：`src/backend/shared/llm/litellm_gateway.py:276`
- 供应商配置来自 `OPENAI_PROVIDER`、`OPENAI_BASE_URL`、`OPENAI_MODEL`、`OPENAI_API_KEY`：`src/backend/video_summary/infrastructure/config/settings.py:1527`
- 当前 `.env` 指向一个自定义 OpenAI 兼容端点；本文不记录真实地址或密钥。
- 对移动端来说，LLM 调用应在服务器侧完成，手机只连业务 API；不要把模型 Key 打进 App。

**ASR：**

- 默认 `faster_whisper`，CPU、`large-v3-turbo`、int8：`config/settings.toml:1`
- 可选阿里云百炼 `paraformer-v2`：`config/settings.toml:17`
- 本地 ASR 适合桌面/服务器，不适合手机内嵌。

**Embedding/RAG：**

- 默认 `fastembed` + `BAAI/bge-small-zh-v1.5`：`config/settings.toml:45`
- 本地向量模型和索引同样假设服务器有模型缓存与可写 cache。

**Provider 配置是安装级的，不是用户级。** `settings_service.py` 的读写落到 `.env`，见 `src/backend/video_summary/infrastructure/config/settings_service.py:243`、`:714`。公网多用户部署不能继续使用全局 Provider 凭据，否则所有租户共享同一模型额度、同一密钥和同一计费口径。

### 3.4 容器化判断

| 项目 | 判断 | 说明 |
|---|---|---|
| Python/FastAPI | 可容器化 | 需要先固化依赖 |
| MySQL 8.4 | 可外置 | 现有 schema/迁移可用，需外部连接配置 |
| 本地 Blob/截图/checkpoint/缓存 | 可迁移 | 需要持久卷或对象存储；不能依赖容器临时层 |
| FFmpeg 抽帧/转封装 | 可容器化 | 镜像需带 FFmpeg；CPU/IO 较重 |
| faster-whisper | 可迁移但成本高 | 模型体积、CPU/内存和下载缓存要单独规划 |
| Embedding/RAG 索引 | 可迁移但需预热 | 索引目录要持久化，模型要可重复下载 |
| Local 桌面选择器/备份/升级 | 不建议容器化 | 这些是桌面产品边界，不是服务器 API |
| 公网多租户 | 尚未具备 | 当前固定 workspace/actor、无认证、全局 Provider 配置 |

### 3.5 部署矩阵

| 部署方式 | 能否跑当前后端 | 手机怎么连 | 主要代价 | 适用判断 |
|---|---|---|---|---|
| 当前 Windows 本机 | 是 | 默认不可，需改绑定并加安全层 | loopback、无鉴权、桌面文件选择器 | 只能作为个人桌面版 |
| 同一局域网直连 | 有条件可以 | `http(s)://<电脑IP>:端口` | 需 `0.0.0.0`、防火墙、TLS、CORS、Token；电脑必须开机 | 家庭个人可行，产品化不作为默认 |
| Tailscale/WireGuard 等私有网络 | 有条件可以 | 通过虚拟内网 IP 访问 | 设备要装 VPN，证书/鉴权仍要补 | 个人远程学习较稳，避免公网暴露 |
| 公网服务器/云 | 技术可行但需改造 | HTTPS 域名 | 鉴权、多租户、对象存储、worker、限流、备份 | 产品化长期方向 |
| 手机本地跑 Python/MySQL/ASR | 不可行 | 本机 | 运行时、模型、数据库和授权都不匹配 | 不建议作为近期路线 |

如果桌面机不能长期开机，PWA/Capacitor 也不能凭空完成生成。此时只有两条路：

- 先把课程/字幕/笔记/题目同步到手机，手机只做离线学习；
- 部署一台持续在线的服务器，手机通过 HTTPS 访问。

## 4. 移动端能力风险矩阵

| 能力 | 现有实现证据 | Android 风险 | v1 建议 |
|---|---|---|---|
| 视频播放 | `<video playsInline preload="metadata">`、`<track>`：`WorkspaceVideoPlayer.jsx:125`、`:131`、`:143` | **中高**：MP4/H.264 较稳；MKV/AVI/部分编码无转码；大文件流量、后台播放、WebView 全屏差异 | 先限定 H.264/AAC MP4；真机验证 1080p、横屏、锁屏 |
| 字幕 | VTT 路由 `videos.py:192`；`<track>` + 全屏字幕 hook：`useNativeFullscreenSubtitles.js:24` | **中**：Chrome/WebView 对 cue 样式和全屏事件不完全一致 | 保留 VTT；全屏字幕单独真机验收 |
| 练习 | 生成/提交 `202` 异步：`src/backend/api/routes/practice.py:71`、`:88`、`:102`；`request_id` 幂等：`practice_repository.py:394` | **中**：提交后需轮询/查回执；断网会留下未完成 attempt | 本地队列 + request_id 重放；明确“已提交，待评分” |
| 笔记 | textarea + Markdown：`WorkspaceNotesView.jsx:490`、`:497`；`expected_version`：`sql_video_workspace.py:1105` | **低到中**：键盘遮挡、长文编辑、冲突提示 | 先做纯文本/Markdown；本地草稿 + 版本冲突提示 |
| 知识卡片 | 卡片 JSON/导出路由：`videos.py:521`、`:543`、`:431` | **低**：主要是列表/详情和图片 | 可直接复用，缓存 JSON 与图片 |
| 思维导图 | markmap + d3 + SVG：`MindmapCanvas.jsx:108`、`:203`；缩放和 ResizeObserver | **中**：大图节点多时内存/触控手势变差，`foreignObject` 文本在 WebView 可能有字体差异 | 设节点/深度上限；小屏默认折叠；真机压测 500+ 节点 |
| 流式对话 | `POST /api/agent/chat/stream`，手工读流：`workspaceApi.js:419`；断连取消：`agent.py:73` | **高**：锁屏、切网、WebView 回收会截断；没有回答重放 | 消息落本地库；后台停止流；回前台恢复会话 |
| Mosaic 多面板 | `<1024px` 直接走窄屏单/双面板：`useNarrowViewport.js:6`；窄屏提前 return：`WorkspaceStudioPanels.jsx:207`；Mosaic 只在桌面分支：`:272` | **低**：不会因为 Mosaic 在手机上“崩”；实际是失去拖拽/多面板能力 | 接受单面板；不做桌面级拖拽 |
| Chart.js | 仅在用量分析：`WorkspaceUsageAnalytics.jsx:424` | **低**：不是学习主路径，最多是窄屏图表可读性 | 移动端可隐藏或只读 |
| 桌面导入/重链 | tkinter 文件框 + 绝对路径 API：`desktop_media_picker.py:17`、`local_import.py:18` | **高**：手机没有服务器文件系统路径；现有按钮在手机上无意义 | v1 不做手机导入；后续加上传或远程 URL |
| 模型下载/设置 | Local 17 个设置端点、明文 Key 接口：`settings.py:223`、`:281` | **高**：属于安装管理面，暴露后有安全风险 | 不进移动端，保留桌面管理 |
| 备份/旧数据迁移 | Local backup/legacy migration 路由 | **高**：备份路径、恢复和迁移需要桌面级权限 | 不进移动端 |

**结论：真正会“崩”的不是 react-mosaic-component，也不是 Chart.js。** Mosaic 在 1024px 以下已经绕开；Chart.js 只是边缘分析。最需要担心的是视频容器/编码、手机导入、Agent SSE 生命周期、大思维导图和 WebView 存储回收。markmap 不是必然崩，但需要做上限和真机压测。

## 5. 缓存与离线

### 5.1 现状

当前只有 `localStorage` 级别的持久化：

- 布局：`workspaceLayout.js:23`、`:44`
- 处理模式/会话状态：`workspaceState.js:9`、`:156`、`:218`
- 没有 IndexedDB、Cache Storage、Service Worker 或媒体缓存。
- `src/frontend/index.html` 只有 viewport meta，没有 manifest、图标、Service Worker 注册。

所以现状不能称为“离线可用”，只能称为“有少量 UI 偏好和会话 ID 的浏览器持久化”。

### 5.2 建议的本地分层

| 层 | 数据 | PWA | Capacitor | 原生 Kotlin |
|---|---|---|---|---|
| L0 | 主题、布局、阅读偏好 | localStorage | Preferences/DataStore | DataStore |
| L1 | 课程/视频目录、内容版本 | IndexedDB | SQLite | Room |
| L2 | 字幕、笔记、卡片、思维导图 JSON、练习集、学习进度 | IndexedDB | SQLite | Room |
| L3 | 封面、截图、帧、卡片图片 | Cache Storage（有配额） | Filesystem | Filesystem/Coil 缓存 |
| L4 | 视频 | 只缓存小片段或不做 | Filesystem + Media3 | Media3 + 文件系统 |
| L5 | 对话消息、任务快照、SSE cursor | IndexedDB | SQLite | Room |
| L6 | 待提交作答、笔记变更、进度变更 | IndexedDB 队列 | SQLite 队列 | Room WorkManager |

### 5.3 哪些内容应离线，哪些不承诺

**应缓存：**

- 课程/视频元数据、封面 URL 映射、内容版本；
- VTT 字幕、transcript、AI 摘要、笔记、知识卡片、思维导图 JSON/Markdown；
- 练习集、历史 attempt、复习项、学习进度；
- 最近对话消息和 session 目录；
- 用户未提交的作答/笔记草稿/进度 mutation。

**可选缓存：**

- 截图/帧/卡片图；按需下载，设总配额和 LRU；
- 视频：Capacitor/原生可做显式下载；PWA 不应对大文件离线做产品承诺。

**不应承诺离线：**

- 新的 LLM 生成、Agent 对话、ASR、视频处理；
- 服务器尚未返回的练习评分；
- 未预取的视频和截图；
- 模型下载/更新/备份/旧数据迁移。

### 5.4 同步与冲突

现有后端已经提供了很好的幂等和版本基础，移动端应复用，而不是另造一套：

- 练习 attempt：`request_id` 回执，见 `practice_repository.py:394`
- 学习进度：`mutation_id + expected_version`，见 `learning_progress_repository.py:53`、`:115`、`:145`
- 笔记：`expected_version`，见 `sql_video_workspace.py:1105`
- 复习：`expected_version`，见 `review_repository.py:282`

建议：

1. 本地 mutation 记录“内容版本/row version + request_id + 发送时间”；
2. 网络恢复后按幂等键重放；
3. 收到 409 冲突时进入“保留本地草稿/展示服务器版本”的明确 UI；
4. 课程内容用 `content_version` 做缓存失效，不用文件 mtime。

## 6. 方案对比

### 6.1 总表

| 维度 | PWA | Capacitor 套壳 | 原生 Kotlin/Compose 重写 |
|---|---|---|---|
| 验证成本 | 最低，1–2 周 | 中，先壳后产品 | 最高，先搭骨架再追功能 |
| 产品化工作量 | 3–6 周 | 8–12 周（含后端/发布） | 24–36 周 |
| 复用前端 | 几乎 100% | 几乎 100%，另建移动 host | 0%，只复用 API 契约 |
| 复用后端 | 100% API（需改造安全/上传） | 100% API（同上） | 100% API（同上） |
| 必须放弃 | 后台流、可靠大文件离线、原生集成 | 桌面导入/管理面、部分 Mosaic 拖拽、稳定后台 SSE | 现有 React 工作台、Markmap/Markdown/Mosaic 生态 |
| 后端部署 | 局域网 HTTPS / Tailscale / 公网 | 同左 | 同左 |
| 发布 | Web，无需商店 | Google Play/企业分发 | Google Play/企业分发 |
| 主要风险 | 安全上下文、浏览器存储回收、WebView/Chrome 差异 | WebView 兼容、CORS/TLS、插件、生命周期 | 成本、双端漂移、重做交互 |
| 适合场景 | 快速验证、内部试用 | v1 产品化、学习端 | 离线媒体/后台任务成为核心 |

### 6.2 PWA

**能复用：**

- 同一 `src/frontend` 构建产物；
- 现有 React 工作台、学习页、练习、笔记、卡片、导图；
- 现有 API 客户端与 `workspace-ui` 包。

**必须接受：**

- Service Worker 需要 HTTPS（localhost 例外）；
- 浏览器缓存可能被系统回收；
- 不能可靠后台执行 SSE/LLM；
- 大视频离线缓存不可控；
- 没有原生文件系统、后台下载和可靠本地数据库；
- 不能依赖“安装到桌面”替代应用商店分发。

**后端部署：**

- 个人：局域网 HTTPS 或 Tailscale 私有网络；
- 产品：HTTPS 公网服务 + Token/账号；
- 桌面机不在线时，PWA 只能读已缓存内容。

**建议：** 作为 1–2 周验证工具；如果验证通过且产品接受“浏览器级离线”，可以继续产品化，否则转 Capacitor。

### 6.3 Capacitor

**能复用：**

- React 19 + Vite + `workspace-ui` 全部 UI；
- `createBrowserTransport({baseUrl, headers, resourceUrl})` 的 API 注入点；
- 现有 Core API 与学习交互；
- Android 原生插件：Preferences、Filesystem、Network、App 生命周期、分享、通知（按需）。

**必须新增：**

- 新的移动 host（不要直接把 Local desktop host 打进 App）；
- API base URL、Token/刷新、CORS 与 TLS；
- Android WebView 生命周期处理；
- 视频资源 URL 与本地下载策略；
- 任务/对话断线恢复；
- 可选的原生文件选择/上传桥接。

**必须放弃或隐藏：**

- Local 模型下载、Provider Key、备份、升级、旧数据迁移；
- 桌面文件选择器与“服务器绝对路径”导入；
- 桌面 Mosaic 多面板拖拽体验；
- “后台 SSE 永不掉线”的假设。

**后端部署：**

- 与 PWA 相同，必须有一个手机可达的 API；
- 局域网直连需要 Android cleartext 配置或受信任证书；生产应直接 HTTPS；
- 公网则需要认证、限流、对象存储和 worker。

**风险：**

- Capacitor WebView 不是 Chrome 的完全等价环境，视频/字幕/存储/剪贴板都要真机测；
- 跨 origin 的 fetch、CORS preflight、`<video>` 资源请求需要统一处理；
- 后台任务仍不能靠 WebView SSE 解决，必须用 job 快照或原生前台服务；
- 如果保留 Local 桌面管理面，容易把明文密钥接口带进移动攻击面。

**建议：** 产品化 v1 的首选。先用 1–2 周只做壳和网络，再用 6–10 周补学习闭环、离线、发布。

### 6.4 原生 Kotlin/Compose

**能复用：**

- 后端 API 契约、数据库/业务规则；
- Markdown/字幕/JSON 数据格式；
- 现有测试与接口文档。

**不能直接复用：**

- React 组件、Mosaic、Tailwind 样式、Markmap/D3、React Markdown；
- 现有 `workspace-ui` 的交互状态机；
- 现有前端 API 客户端。

**必须重写：**

- 导航、书架、视频工作台、阅读面板、练习、笔记、卡片、导图、对话；
- 练习/进度/笔记冲突处理；
- 主题、字体、Markdown、数学公式、代码块；
- 本地缓存与同步队列。

**后端部署：**

- 与 Capacitor 相同；原生并不会让后端更容易部署。
- 唯一明显优势是 Media3/WorkManager 适合离线视频、后台下载和可靠本地库。

**风险：**

- 24–36 周是“追平核心学习闭环”的预算，不含长期双端维护；
- 每次产品迭代都要双端同步；
- 思维导图/富文本/Markdown 很容易出现 Android 与 Web 的渲染差异。

**建议：** 不作为 v1。只有在离线视频下载、原生播放器、后台任务成为最关键卖点，且已有 Capacitor 版本验证需求后，再单独立项。

## 7. 1–2 周真机 spike 清单

不写业务代码也可以先做验证环境；以下是未来 spike 的验收项：

1. 将现有静态构建通过 HTTPS 暴露给同一局域网 Android 手机，确认 PWA 可安装、Service Worker 可注册。
2. 用临时 Token/反代验证跨 origin fetch、CORS preflight、`<video>` 资源和截图资源。
3. 真机播放 1080p H.264/AAC MP4，检查 `playsInline`、横屏、全屏、VTT、锁屏/切后台后的恢复。
4. 打开一个 500+ 节点思维导图，记录首屏时间、内存、缩放/拖拽、字体和 `foreignObject` 渲染。
5. 完成一次练习提交，断网后重开，验证 202 回执、request_id 查回和本地队列。
6. 编辑笔记并制造版本冲突，确认 `expected_version` 冲突提示不会覆盖服务器内容。
7. 开始 Agent 流式对话，锁屏/切网/杀 WebView，记录断连后后端是否取消、前端是否留下半截消息。
8. 触发一个长任务，断开 SSE，重进页面用 `after_sequence` 恢复，验证 sequence 快照。
9. 预取一门课的字幕/笔记/卡片/导图/练习，飞行模式下重开，确认可读内容和不可用功能的边界。
10. 记录首屏 JS 体积、内存峰值、流量、耗电和冷启动时间；再决定是否需要 Capacitor 原生缓存层。

## 8. 证据索引

| 结论 | 证据路径 |
|---|---|
| Core/Local 分离 | `src/backend/api/common/app.py:94`、`src/backend/local/http/app.py:63` |
| 前端 host 注入 | `src/frontend/packages/workspace-ui/src/runtime/WorkspaceApplication.jsx:18`、`src/frontend/src/App.jsx:15` |
| API 调用集中 | `src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js:20`、`src/frontend/src/local-features/api/localWorkspaceApi.js:1` |
| 无鉴权/固定 Local 用户 | `src/backend/api/dependencies.py:17`、`src/backend/local/composition.py:17`、`src/backend/api/common/app.py:113` |
| 仅 loopback | `src/backend/local/http/server.py:136`、`start.bat:61` |
| 明文 Key | `src/backend/local/routes/settings.py:223`、`:281` |
| 任务 SSE 与 cursor | `src/backend/api/routes/jobs.py:133`、`:137`、`:160` |
| Agent 流断连取消 | `src/backend/api/routes/agent.py:73`、`:77`、`:148` |
| 前端 SSE 客户端 | `src/frontend/packages/workspace-ui/src/runtime/browserTransport.js:39`、`workspaceApi.js:419`、`:622` |
| 缺失的模型进度路由 | `src/frontend/src/local-features/api/localWorkspaceApi.js:167`、`src/backend/local/routes/settings.py:505`、`:695` |
| 桌面文件选择器 | `src/backend/local/desktop_media_picker.py:17`、`src/backend/local/routes/local_import.py:18` |
| 唯一 UploadFile | `src/backend/api/routes/videos.py:1208`、`:1212` |
| 预览/截图/封面/帧/导出 | `src/backend/api/routes/videos.py:1082`、`:292`、`:309`、`:322`、`:339` |
| 仅重封装 MP4 家族 | `src/backend/video_summary/infrastructure/media_tools.py:196`、`:246` |
| checkpoint/cache | `src/backend/api/di/bootstrap.py:413`、`src/backend/local/http/server.py:215` |
| MySQL 强制与迁移 | `src/backend/video_summary/infrastructure/persistence/database.py:92`、`migrate.py:42` |
| 31 个 migration | `src/backend/video_summary/infrastructure/persistence/migrations/versions/0031_ai_summary_structured_content.py` |
| LLM 网关 | `src/backend/shared/llm/litellm_gateway.py:276`、`src/backend/video_summary/infrastructure/config/settings.py:1527` |
| ASR/Embedding 默认 | `config/settings.toml:1`、`:45` |
| 窄屏绕过 Mosaic | `src/frontend/packages/workspace-ui/src/shared/lib/useNarrowViewport.js:6`、`src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceStudioPanels.jsx:207` |
| 视频/字幕实现 | `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoPlayer.jsx:118`、`:125`、`:143`、`useNativeFullscreenSubtitles.js:24` |
| Markmap | `src/frontend/packages/workspace-ui/src/workspace/ui/MindmapCanvas.jsx:108`、`:203` |
| 当前持久化 | `src/frontend/packages/workspace-ui/src/workspace/ui/workspaceLayout.js:23`、`src/frontend/packages/workspace-ui/src/workspace/model/workspaceState.js:156` |
| 幂等/版本 | `practice_repository.py:394`、`learning_progress_repository.py:53`、`sql_video_workspace.py:1105`、`review_repository.py:282` |
| 无 manifest/SW | `src/frontend/index.html:1`、`src/frontend/package.json:1` |

## 附录 A：后端 HTTP 路由清单

说明：本表按路径合并方法，共 153 行；`GET/PUT`、`GET/POST` 等表示同一路径有多个方法。`Core` 为通用业务 API，`Local` 为桌面安装级 API。行尾为源码入口，便于逐项核对。

| 方法 | 路径 | 范围 | 源文件 |
|---|---|---|---|
| POST | `/api/agent/chat` | Core | `src/backend/api/routes/agent.py:101` |
| POST | `/api/agent/chat/stream` | Core | `src/backend/api/routes/agent.py:148` |
| POST | `/api/agent/context/usage` | Core | `src/backend/api/routes/agent.py:239` |
| GET | `/api/agent/memory/status` | Core | `src/backend/api/routes/agent.py:284` |
| POST | `/api/agent/series` | Core | `src/backend/api/routes/linked.py:30` |
| POST | `/api/agent/series/{series_id}/process` | Core | `src/backend/api/routes/linked.py:40` |
| POST | `/api/agent/session/clear` | Core | `src/backend/api/routes/agent.py:340` |
| POST | `/api/agent/session/recover` | Core | `src/backend/api/routes/agent.py:300` |
| GET | `/api/agent/sessions` | Core | `src/backend/api/routes/agent.py:363` |
| POST | `/api/agent/sessions/import` | Core | `src/backend/api/routes/agent.py:371` |
| GET | `/api/application-update` | Local | `src/backend/local/routes/settings.py:42` |
| POST | `/api/application-update/apply` | Local | `src/backend/local/routes/settings.py:51` |
| GET | `/api/asr/{provider}/models` | Local | `src/backend/local/routes/settings.py:401` |
| POST | `/api/asr/{provider}/models/{model_id}/download` | Local | `src/backend/local/routes/settings.py:432` |
| POST | `/api/asr/{provider}/models/{model_id}/download/cancel` | Local | `src/backend/local/routes/settings.py:482` |
| GET | `/api/backup/preflight` | Local | `src/backend/local/routes/backup.py:63` |
| GET | `/api/backup/restore-preview` | Local | `src/backend/local/routes/backup.py:87` |
| GET | `/api/capabilities` | Core | `src/backend/api/common/capabilities.py:14` |
| GET | `/api/chat-requests/{request_id}` | Core | `src/backend/api/routes/chat_queue.py:9` |
| POST | `/api/chat-requests/{request_id}/cancel` | Core | `src/backend/api/routes/chat_queue.py:17` |
| GET | `/api/health` | Core | `src/backend/api/routes/health.py:17` |
| POST | `/api/import/linked/preview` | Core | `src/backend/api/routes/import_preview.py:25` |
| POST | `/api/import/linked/{token}/commit` | Core | `src/backend/api/routes/import_preview.py:41` |
| POST | `/api/import/local/playground/from-paths` | Local | `src/backend/local/routes/local_import.py:71` |
| POST | `/api/import/local/select` | Local | `src/backend/local/routes/local_import.py:18` |
| POST | `/api/import/local/series/from-paths` | Local | `src/backend/local/routes/local_import.py:53` |
| POST | `/api/import/local/series/{series_id}/from-paths` | Local | `src/backend/local/routes/local_import.py:85` |
| DELETE | `/api/import/previews/{token}` | Core | `src/backend/api/routes/import_preview.py:54` |
| GET | `/api/jobs` | Core | `src/backend/api/routes/jobs.py:49` |
| GET | `/api/jobs/stats` | Core | `src/backend/api/routes/jobs.py:63` |
| GET | `/api/jobs/{job_id}` | Core | `src/backend/api/routes/jobs.py:69` |
| POST | `/api/jobs/{job_id}/cancel` | Core | `src/backend/api/routes/jobs.py:125` |
| GET | `/api/jobs/{job_id}/events` | Core | `src/backend/api/routes/jobs.py:133` |
| GET | `/api/learning/evidence-timeline` | Core | `src/backend/api/routes/learning_evidence.py:54` |
| GET/PUT | `/api/learning/reader-preferences` | Core | `src/backend/api/routes/reader_preferences.py:38,44` |
| GET | `/api/learning/reading-marks` | Core | `src/backend/api/routes/reading_marks.py:65` |
| GET | `/api/learning/resume` | Core | `src/backend/api/routes/learning_progress.py:38` |
| POST | `/api/legacy-migration/inspect` | Local | `src/backend/local/routes/legacy_migration.py:50` |
| GET | `/api/legacy-migration/latest` | Local | `src/backend/local/routes/legacy_migration.py:86` |
| POST | `/api/legacy-migration/runs` | Local | `src/backend/local/routes/legacy_migration.py:58` |
| GET | `/api/legacy-migration/runs/{run_id}` | Local | `src/backend/local/routes/legacy_migration.py:78` |
| POST | `/api/legacy-migration/runs/{run_id}/cancel` | Local | `src/backend/local/routes/legacy_migration.py:91` |
| POST | `/api/legacy-migration/runs/{run_id}/start` | Local | `src/backend/local/routes/legacy_migration.py:68` |
| POST | `/api/legacy-migration/select-source` | Local | `src/backend/local/routes/legacy_migration.py:45` |
| POST | `/api/linked/bilibili/cookie/init` | Local | `src/backend/local/routes/cookie_login.py:21` |
| POST | `/api/linked/bilibili/inbox/resolve/video` | Core | `src/backend/api/routes/linked.py:217` |
| POST | `/api/linked/bilibili/resolve/series` | Core | `src/backend/api/routes/linked.py:95` |
| POST | `/api/linked/bilibili/resolve/video` | Core | `src/backend/api/routes/linked.py:182` |
| GET | `/api/linked/chaoxing/chapters/{chapter_key}/videos` | Local | `src/backend/local/routes/chaoxing.py:97` |
| GET | `/api/linked/chaoxing/courses` | Local | `src/backend/local/routes/chaoxing.py:79` |
| GET | `/api/linked/chaoxing/courses/{course_key}/chapters` | Local | `src/backend/local/routes/chaoxing.py:88` |
| POST | `/api/linked/chaoxing/import/course` | Local | `src/backend/local/routes/chaoxing.py:106` |
| POST | `/api/linked/chaoxing/import/course/{job_id}/cancel` | Local | `src/backend/local/routes/chaoxing.py:136` |
| POST | `/api/linked/chaoxing/init` | Local | `src/backend/local/routes/chaoxing.py:64` |
| POST | `/api/linked/chaoxing/init/cancel` | Local | `src/backend/local/routes/chaoxing.py:73` |
| GET | `/api/linked/chaoxing/status` | Local | `src/backend/local/routes/chaoxing.py:55` |
| POST | `/api/linked/{provider}/cookie/init` | Local | `src/backend/local/routes/cookie_login.py:30` |
| POST | `/api/linked/{provider}/resolve/series` | Core | `src/backend/api/routes/linked.py:233` |
| POST | `/api/linked/{provider}/resolve/video` | Core | `src/backend/api/routes/linked.py:249` |
| POST | `/api/local/study-packs/reading-marks` | Local | `src/backend/local/routes/study_packs.py:21` |
| GET | `/api/practice/issues` | Core | `src/backend/api/routes/practice_issues.py:74` |
| GET/PUT | `/api/preferences` | Core | `src/backend/api/routes/preferences.py:19,32` |
| GET/PUT | `/api/provider-settings` | Local | `src/backend/local/routes/settings.py:251,297` |
| POST | `/api/provider-settings/models` | Local | `src/backend/local/routes/settings.py:380` |
| GET | `/api/provider-settings/openai-api-key` | Local | `src/backend/local/routes/settings.py:281` |
| POST | `/api/provider-settings/test` | Local | `src/backend/local/routes/settings.py:341` |
| GET | `/api/provider-settings/usage` | Core | `src/backend/api/routes/usage.py:20` |
| GET | `/api/rag/models` | Local | `src/backend/local/routes/settings.py:538` |
| POST | `/api/rag/models/{model_key}/download` | Local | `src/backend/local/routes/settings.py:612` |
| POST | `/api/rag/models/{model_key}/download/cancel` | Local | `src/backend/local/routes/settings.py:660` |
| GET/POST | `/api/reviews` | Core | `src/backend/api/routes/reviews.py:38,48` |
| DELETE/PATCH | `/api/reviews/{review_id}` | Core | `src/backend/api/routes/reviews.py:62,55` |
| DELETE/PATCH | `/api/series/{series_id}` | Core | `src/backend/api/routes/videos.py:1578,1607` |
| GET | `/api/series/{series_id}/exports/{export_kind}.zip` | Core | `src/backend/api/routes/videos.py:1556` |
| POST | `/api/series/{series_id}/generate` | Core | `src/backend/api/routes/videos.py:1296` |
| POST | `/api/series/{series_id}/generate/cancel` | Core | `src/backend/api/routes/videos.py:1367` |
| GET | `/api/series/{series_id}/generate/progress` | Core | `src/backend/api/routes/videos.py:1736` |
| GET | `/api/series/{series_id}/generate/status` | Core | `src/backend/api/routes/videos.py:1749` |
| GET | `/api/series/{series_id}/mindmap` | Core | `src/backend/api/routes/videos.py:1477` |
| GET | `/api/series/{series_id}/mindmap/export` | Core | `src/backend/api/routes/videos.py:1540` |
| POST | `/api/series/{series_id}/mindmap/generate` | Core | `src/backend/api/routes/videos.py:1485` |
| GET/PUT | `/api/settings` | Local | `src/backend/local/routes/settings.py:80,150` |
| GET | `/api/settings/asr-api-key` | Local | `src/backend/local/routes/settings.py:223` |
| POST | `/api/settings/asr/test` | Local | `src/backend/local/routes/settings.py:229` |
| GET | `/api/storage` | Local | `src/backend/local/routes/storage.py:19` |
| POST | `/api/storage/cleanup` | Local | `src/backend/local/routes/storage.py:29` |
| GET | `/api/storage/cleanup-preview` | Local | `src/backend/local/routes/storage.py:24` |
| GET | `/api/videos` | Core | `src/backend/api/routes/videos.py:84` |
| DELETE/PATCH | `/api/videos/{series_id}/{video_id}` | Core | `src/backend/api/routes/videos.py:1623,1650` |
| GET/PUT | `/api/videos/{series_id}/{video_id}/ai-summary` | Core | `src/backend/api/routes/videos.py:649,921` |
| GET | `/api/videos/{series_id}/{video_id}/ai-summary/checkpoint` | Core | `src/backend/api/routes/videos.py:657` |
| POST | `/api/videos/{series_id}/{video_id}/ai-summary/generate` | Core | `src/backend/api/routes/videos.py:741` |
| POST | `/api/videos/{series_id}/{video_id}/ai-summary/pipeline` | Core | `src/backend/api/routes/videos.py:778` |
| POST | `/api/videos/{series_id}/{video_id}/ai-summary/pipeline/generate` | Core | `src/backend/api/routes/videos.py:779` |
| POST | `/api/videos/{series_id}/{video_id}/ai-summary/pipeline/retry` | Core | `src/backend/api/routes/videos.py:857` |
| GET | `/api/videos/{series_id}/{video_id}/ai-summary/pipeline/status` | Core | `src/backend/api/routes/videos.py:814` |
| GET | `/api/videos/{series_id}/{video_id}/ai-summary/pipeline/{pipeline_job_id}` | Core | `src/backend/api/routes/videos.py:835` |
| GET | `/api/videos/{series_id}/{video_id}/cards` | Core | `src/backend/api/routes/videos.py:521` |
| GET | `/api/videos/{series_id}/{video_id}/cover` | Core | `src/backend/api/routes/videos.py:309` |
| POST | `/api/videos/{series_id}/{video_id}/download` | Core | `src/backend/api/routes/linked.py:290` |
| POST | `/api/videos/{series_id}/{video_id}/download/cancel` | Core | `src/backend/api/routes/linked.py:316` |
| GET | `/api/videos/{series_id}/{video_id}/exports/ai-summary.md` | Core | `src/backend/api/routes/videos.py:262` |
| GET | `/api/videos/{series_id}/{video_id}/exports/knowledge-cards.md` | Core | `src/backend/api/routes/videos.py:431` |
| GET | `/api/videos/{series_id}/{video_id}/exports/mixed.md` | Core | `src/backend/api/routes/videos.py:403` |
| GET | `/api/videos/{series_id}/{video_id}/exports/notes.md` | Core | `src/backend/api/routes/videos.py:456` |
| GET | `/api/videos/{series_id}/{video_id}/exports/subtitles.srt` | Core | `src/backend/api/routes/videos.py:389` |
| GET | `/api/videos/{series_id}/{video_id}/exports/summary-with-screenshots.zip` | Core | `src/backend/api/routes/videos.py:276` |
| GET | `/api/videos/{series_id}/{video_id}/exports/summary.md` | Core | `src/backend/api/routes/videos.py:238` |
| GET | `/api/videos/{series_id}/{video_id}/exports/transcript.md` | Core | `src/backend/api/routes/videos.py:364` |
| GET | `/api/videos/{series_id}/{video_id}/exports/video` | Core | `src/backend/api/routes/videos.py:339` |
| GET | `/api/videos/{series_id}/{video_id}/frames/{filename}` | Core | `src/backend/api/routes/videos.py:322` |
| POST | `/api/videos/{series_id}/{video_id}/generate` | Core | `src/backend/api/routes/videos.py:1104` |
| POST | `/api/videos/{series_id}/{video_id}/generate/cancel` | Core | `src/backend/api/routes/videos.py:1269` |
| GET | `/api/videos/{series_id}/{video_id}/generate/progress` | Core | `src/backend/api/routes/videos.py:1667` |
| GET | `/api/videos/{series_id}/{video_id}/generate/status` | Core | `src/backend/api/routes/videos.py:1701` |
| GET | `/api/videos/{series_id}/{video_id}/knowledge-cards` | Core | `src/backend/api/routes/videos.py:543` |
| POST | `/api/videos/{series_id}/{video_id}/knowledge-cards/generate` | Core | `src/backend/api/routes/videos.py:570` |
| GET/PUT | `/api/videos/{series_id}/{video_id}/learning-progress` | Core | `src/backend/api/routes/learning_progress.py:44,51` |
| GET | `/api/videos/{series_id}/{video_id}/mindmap` | Core | `src/backend/api/routes/videos.py:481` |
| GET | `/api/videos/{series_id}/{video_id}/mindmap/export` | Core | `src/backend/api/routes/videos.py:503` |
| POST | `/api/videos/{series_id}/{video_id}/mindmap/generate` | Core | `src/backend/api/routes/videos.py:1421` |
| GET/POST | `/api/videos/{series_id}/{video_id}/notes` | Core | `src/backend/api/routes/videos.py:628,942` |
| DELETE/PUT | `/api/videos/{series_id}/{video_id}/notes/{note_id}` | Core | `src/backend/api/routes/videos.py:1032,984` |
| GET | `/api/videos/{series_id}/{video_id}/practice` | Core | `src/backend/api/routes/practice.py:57` |
| POST | `/api/videos/{series_id}/{video_id}/practice/generate` | Core | `src/backend/api/routes/practice.py:67` |
| GET | `/api/videos/{series_id}/{video_id}/practice/requests/{request_id}` | Core | `src/backend/api/routes/practice.py:74` |
| POST | `/api/videos/{series_id}/{video_id}/practice/variants` | Core | `src/backend/api/routes/practice.py:84` |
| DELETE/GET | `/api/videos/{series_id}/{video_id}/practice/{set_id}` | Core | `src/backend/api/routes/practice.py:119,91` |
| POST | `/api/videos/{series_id}/{video_id}/practice/{set_id}/attempts` | Core | `src/backend/api/routes/practice.py:98` |
| GET | `/api/videos/{series_id}/{video_id}/practice/{set_id}/attempts/{attempt_id}` | Core | `src/backend/api/routes/practice.py:112` |
| GET/POST | `/api/videos/{series_id}/{video_id}/practice/{set_id}/issues` | Core | `src/backend/api/routes/practice_issues.py:82,90` |
| GET | `/api/videos/{series_id}/{video_id}/practice/{set_id}/issues/requests/{request_id}` | Core | `src/backend/api/routes/practice_issues.py:97` |
| GET | `/api/videos/{series_id}/{video_id}/practice/{set_id}/issues/{issue_id}` | Core | `src/backend/api/routes/practice_issues.py:107` |
| POST | `/api/videos/{series_id}/{video_id}/practice/{set_id}/issues/{issue_id}/events` | Core | `src/backend/api/routes/practice_issues.py:114` |
| GET | `/api/videos/{series_id}/{video_id}/practice/{set_id}/review-focus` | Core | `src/backend/api/routes/practice.py:105` |
| GET | `/api/videos/{series_id}/{video_id}/preview` | Core | `src/backend/api/routes/videos.py:1082` |
| POST | `/api/videos/{series_id}/{video_id}/reading-marks` | Core | `src/backend/api/routes/reading_marks.py:71` |
| DELETE | `/api/videos/{series_id}/{video_id}/reading-marks/{mark_id}` | Core | `src/backend/api/routes/reading_marks.py:78` |
| GET | `/api/videos/{series_id}/{video_id}/reading-source` | Core | `src/backend/api/routes/reading_marks.py:56` |
| POST | `/api/videos/{series_id}/{video_id}/relink` | Local | `src/backend/local/routes/local_import.py:34` |
| GET | `/api/videos/{series_id}/{video_id}/screenshots/{filename}` | Core | `src/backend/api/routes/videos.py:292` |
| GET | `/api/videos/{series_id}/{video_id}/subtitles.vtt` | Core | `src/backend/api/routes/videos.py:192` |
| GET/PUT | `/api/videos/{series_id}/{video_id}/summary` | Core | `src/backend/api/routes/videos.py:101,123` |
| GET | `/api/videos/{series_id}/{video_id}/summary/markdown` | Core | `src/backend/api/routes/videos.py:144` |
| GET | `/api/videos/{series_id}/{video_id}/tools` | Core | `src/backend/api/routes/videos.py:1061` |
| GET/PUT | `/api/videos/{series_id}/{video_id}/transcript` | Core | `src/backend/api/routes/videos.py:154,206` |
| GET | `/api/videos/{series_id}/{video_id}/transcript/markdown` | Core | `src/backend/api/routes/videos.py:175` |
| POST | `/api/videos/{series_id}/{video_id}/transcript/restore-auto-and-generate` | Core | `src/backend/api/routes/videos.py:1245` |
| POST | `/api/videos/{series_id}/{video_id}/transcript/srt-and-generate` | Core | `src/backend/api/routes/videos.py:1208` |
| POST | `/api/workspace/index/refresh` | Core | `src/backend/api/routes/jobs.py:37` |
| GET | `/api/workspace/index/status` | Core | `src/backend/api/routes/jobs.py:23` |
| GET | `/api/workspace/search` | Core | `src/backend/api/routes/workspace_search.py:16` |
| POST | `/api/workspace/search/source-preview` | Core | `src/backend/api/routes/workspace_search.py:37` |
