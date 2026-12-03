<div align="center">

<img src="./assets/logo.svg" width="112" alt="cookie logo" />

# cookie

把视频变成可检索、可练习的本地知识库

![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=222)
![Vite](https://img.shields.io/badge/Vite-Frontend-646CFF?logo=vite&logoColor=white)
![MySQL](https://img.shields.io/badge/MySQL-8.4-4479A1?logo=mysql&logoColor=white)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)

</div>

cookie 是 [VSummary](https://github.com/alpha03123/vsummary) 的本地优先分支。
当前版本见 [`VERSION`](VERSION)。

## 项目简介

导入一段视频或一个系列后，cookie 会在本机完成转写、AI 概括、章节拆分、
思维导图、知识卡片和笔记，并支持围绕内容对话与学习检验。原始视频、转写、
笔记与检索索引都保存在本地目录；除模型调用、云端转写以及你启用的导入/联网
搜索等联网功能外，内容不会上传到第三方平台。

## 主要功能

- **多来源导入**：本地文件、Bilibili、抖音（F2 或 yt-dlp）、YouTube、超星课程。
- **本地转写**：faster-whisper（GPU/CPU）、whisper.cpp、阿里云百炼；可选 AI 字幕预处理。
- **内容整理**：AI 概括、章节与关键结论、思维导图、知识卡片、课堂笔记，引用可跳回原视频。
- **对话检索**：在单个视频或整个系列范围内提问，回答带来源编号。
- **学习检验**：单选、多选、简答与混合模式；两阶段评阅、成对评测草案（待人工核定）、本人核对清单。
- **备份与恢复**：完整工作区冷备、非系统盘预检、恢复演练；不做未校验的覆盖恢复。
- **自动化与扩展**：MCP 工具供 AI 助手创建系列、导入媒体、跟踪进度并导出 Markdown；
  B 站侧边栏浏览器扩展可直接查看当前视频的概括、导图、知识卡片与笔记。
- **本地优先**：数据、模型缓存和临时文件都放在项目所在非系统盘，避免占用 `C:`。

## 技术栈

| 层 | 组成 |
| --- | --- |
| 后端 | Python 3.11、FastAPI + Uvicorn、SQLAlchemy、MySQL 8.4（项目内托管实例） |
| 生成与检索 | LiteLLM（OpenAI 兼容供应商）、LangGraph、LlamaIndex、LanceDB |
| 转写 | faster-whisper、whisper.cpp、阿里云百炼 Paraformer |
| 前端 | React 19、Vite、Tailwind CSS |
| 测试 | 后端 unittest；前端 Vitest 与 Playwright |
| 分发与更新 | 自带 Python/MySQL 运行时、`start.bat`、`updater/` 自更新器 |

## 目录结构

```text
src/backend/          后端：api、agent、video_summary（含 practice）、local、mcp 等
src/frontend/         React 前端，workspace-ui 为独立工作区包
extensions/           Bilibili 侧边栏浏览器扩展
updater/              自更新器、安装状态与打包清单
tools/                备份恢复、质量评测与发版脚本
tests/                后端 unittest 与前端 Vitest/Playwright 测试
docs/                 设计、验收与运维文档，索引见 docs/README.md
runtime/              项目内 Python 与 MySQL（不入库，随安装包分发）
.vsummary/            本机数据根（不入库）
.cache/               本机缓存与临时文件（不入库）
```

## 快速开始（Windows）

1. 把项目放在非系统盘（`start.bat` 会拒绝从 `C:` 启动）。
2. 首次启动会自动把 `.env.example` 复制为 `.env`。编辑 `.env`，至少填写
   `OPENAI_API_KEY`，以及所用模型服务的 `OPENAI_BASE_URL` 与 `OPENAI_MODEL`。
3. 双击 `start.bat`。

启动器会使用项目内 `runtime\python.exe` 与 `runtime\mysql`，不依赖系统
Python/MySQL；数据写入 `.vsummary`，缓存写入 `.cache`，并固定 `TEMP`、`TMP`、
pip、npm 与 HuggingFace 等缓存目录。它会先占用并检查 HTTP 端口，再启动数据库
与应用；`/api/health` 通过后才打开浏览器（默认 `http://127.0.0.1:4173`）。

更新已安装版本使用 `update.bat`；发布与版本号流程见
[`docs/versioning.md`](docs/versioning.md)。

## 配置

### `.env`

模型与外部服务凭据，已被 `.gitignore` 排除，不要提交。常用项：

| 变量 | 说明 |
| --- | --- |
| `OPENAI_API_KEY` | 概括、笔记与对话使用的 OpenAI 兼容服务密钥，必填 |
| `OPENAI_BASE_URL` / `OPENAI_MODEL` | 模型服务地址与模型名 |
| `DASHSCOPE_API_KEY` | 仅当 ASR 选择 `aliyun_bailian` 时需要 |
| `TAVILY_API_KEY` / `EXA_API_KEY` | 可选联网搜索；未配置时回落 Bing RSS 或模型原生搜索 |
| `BILIBILI_COOKIE` / `YOUTUBE_COOKIE` / `DOUYIN_COOKIE` | 需要登录态的导入 |

### `config/settings.toml`

从 `config/settings.toml.example` 复制。控制 ASR 引擎、模型大小与精度、界面主题、
Agent 上下文策略等；应用内设置页的修改会写回该文件。

## 本地开发

先停止正在运行的 `start.bat` 实例，避免两个进程共用同一份托管 MySQL 数据目录。

后端（仓库根目录，使用自带运行时）：

```powershell
$env:PYTHONPATH='src'
$root = (Get-Location).Path
.\runtime\python.exe -m backend.api.http.server --host 127.0.0.1 --port 8001 `
  --managed-mysql-home "$root\runtime\mysql" --managed-data-root "$root\.vsummary"
```

前端（另开终端）：

```powershell
npm --prefix src/frontend ci
npm --prefix src/frontend run dev
```

Vite 默认监听 `127.0.0.1:4173`，并把 `/api` 与 `/mcp` 代理到
`http://127.0.0.1:8001`。需要 Node.js 20.19+ 或 22.12+（Vite 7 要求）。

生产构建：

```powershell
npm --prefix src/frontend run build
```

构建产物位于 `src/frontend/dist/`，由后端静态托管。

## 测试

```powershell
# 后端
$env:PYTHONPATH='src;.'
.\runtime\python.exe -m unittest discover -s tests -p "test_*.py"

# 前端
npm --prefix src/frontend test
npm --prefix src/frontend run verify:workspace-ui-boundary
```

## 数据与备份

- 默认数据根为 `.vsummary`，可用 `--managed-data-root` 或环境变量
  `VSUMMARY_DATA` 指定；必须是绝对路径且不在系统盘。
- 缓存默认在 `.cache`，可用 `VSUMMARY_CACHE` 指定。
- 备份与恢复优先使用应用内“完整备份与恢复”向导，或
  `tools/workspace_backup.py` 与 `tools/workspace_recovery.py`。恢复前会校验
  应用版本、归档完整性、容量与目标位置；详见
  [`docs/workspace-recovery-guide.md`](docs/workspace-recovery-guide.md)。

## 文档与发布

- 文档索引：[`docs/README.md`](docs/README.md)
- 版本与发布：[`docs/versioning.md`](docs/versioning.md)。`VERSION` 是唯一版本来源，
  使用 `tools/release_version.py check|bump` 校验与升级。
- 路线图：[`docs/roadmap-status-20261202.md`](docs/roadmap-status-20261202.md)

## 上游与许可证

本项目基于 [alpha03123/vsummary](https://github.com/alpha03123/vsummary)，
遵循 Apache License 2.0，见 [`LICENSE`](LICENSE)。
