<div align="center">

<img src="./assets/logo.svg" width="128" alt="cookie logo" />

# cookie

视频AI总结，对话的本地知识库工具

本地产品名为 **cookie**，基于 VSummary；上游仓库、在线版链接与现有数据标识保持不变。

![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=222)
![Vite](https://img.shields.io/badge/Vite-Frontend-646CFF?logo=vite&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-Agent%20Workflow-1C3C3C)
![LlamaIndex](https://img.shields.io/badge/LlamaIndex-RAG-8A5CF6)
![faster--whisper](https://img.shields.io/badge/faster--whisper-Local%20ASR-2E8B57)
![LanceDB](https://img.shields.io/badge/LanceDB-Vector%20Search-FF6B00)
![License](https://img.shields.io/github/license/alpha03123/vsummary?label=License)

### [VSummary在线版](https://vsummary.net)

**不想自己部署？** 打开 [vsummary.net](https://vsummary.net) 就能用，无需手动安装环境，还有每天免费额度可以领取<br />
(还是早期开发版，有BUG欢迎反馈~)

<a href="https://vsummary.net"><img src="https://img.shields.io/badge/%E7%AB%8B%E5%8D%B3%E4%BD%93%E9%AA%8C-VSUMMARY%20CLOUD-2563EB?style=for-the-badge" alt="立即体验 VSummary Cloud" /></a>

<a href="https://vsummary.net"><img src="./assets/showcase-home.png" width="860" alt="VSummary Cloud 首页" /></a>

</div>


---

## 功能展示

### 视频工作区

一个视频处理完，会得到章节纪要和 AI 概括。其中编号对应原视频里的出处。

<img src="./assets/showcase-workspace.png" alt="视频工作区：章节纪要和 AI 概括" />

### 思维导图和知识卡片

同一个视频还能生成思维导图和知识卡片，面板可以左右或上下拆分。可以自由拆分多面板使用

<img src="./assets/showcase-mindmap-cards.png" alt="思维导图和知识卡片" />

### 系列问答

把几个视频放进一个系列，就能一起提问。回答会综合每个视频的内容，编号能够跳转原文位置

<img src="./assets/showcase-series-chat.png" alt="围绕整个系列提问" />

### 浏览器插件

在 B站 看视频时，侧边栏里直接显示视频的 AI 概括、章节、思维导图和知识卡片。安装方法见[浏览器插件教程](docs/browser-extension.md)。

<img src="./assets/showcase-browser-extension.png" alt="浏览器插件：在 B站 页面旁边看 AI 概括" />

<details>
<summary><b>MCP：让 AI 助手整理本地录音</b></summary>

<br />

接入 MCP 后，AI 助手可以创建系列、导入本地媒体、发起处理并导出 Markdown。下面是把两段录音整理成一份结构化总结的过程。

<img src="./assets/showcase-mcp-recording-summary.gif" alt="MCP 处理并总结本地录音" />

</details>

## 核心特性

- **把视频变成可检索的知识库**：导入本地视频后，自动整理出转写文本、概况、章节和关键结论。后续可以直接围绕内容提问，把视频作为自己的本地知识库。支持导出为MD。
- **按系列管理学习资料**：适合课程、讲座、播客、会议录像等成组视频。你可以在一个系列里批量处理视频，并从系列视角理解整体内容。
- **单个视频深度阅读**：每个视频都有独立工作区，可以查看原视频、AI 概况、章节摘要、思维导图、知识卡片和笔记，适合精读一段长视频。
- **学习检验**：在视频工具中选择「学习检验」，按课程或时间范围选择单选、多选与简答/应用题；默认混合检验辨别、完整理解与表达能力。选择题生成后独立校验答案、解析和出处，作答后按本组答案规则判分；简答逐项评阅。保留草稿、历史作答与原文回看，依据不足或内容更新时标记需复核，不把少量练习当作掌握程度证明。题型能力由后端声明，未更新的服务仍可使用旧简答练习。设计与边界见[混合题型学习检验](docs/mixed-practice-20261120.md)。
- **存储与缓存可见**：本地设置新增「存储与缓存」，列出模型、数据库、媒体、运行时和缓存位置；仅提供过期成功步骤检查点的预览确认清理。Windows 启动入口拒绝默认写入 C 盘大数据，运行缓存跟随 D 盘工程。
- **章节与转写一键跳转**：在 AI 概况中，**点击章节卡**或展开后的**任意转写段**即可直接跳到视频对应时间并自动播放，导航视频内容更直观。
- **AI 字幕预处理**：识别完成后结合视频标题与当前上下文，只校正高置信度的专业术语、英文缩写和近音错词；证据不足的候选保留原文。会额外消耗模型调用，可在设置页随时关闭。
- **围绕视频内容对话**：可以在单视频或整个系列范围内提问，让系统基于已经整理好的转写、摘要、笔记和知识卡片回答。
- **外部课程导入**：支持 Bilibili、抖音、YouTube 外链导入（抖音目前只支持单个视频，不支持合集）
- **MCP 自动化工作流**：通过 MCP 工具让 AI 助手创建和管理视频系列，导入本地媒体或 Bilibili 链接，跟踪处理进度，并导出 Markdown。
- **本地优先**：原始视频、转写结果、摘要、笔记和知识索引都保存在本地目录中；除了调用你配置的模型供应商外，不需要把视频上传到第三方平台。
- **低门槛启动**：提供 CPU / GPU 两种整合包，普通用户下载整合包解压后运行 `start.bat` 即可使用

---

## 快速开始

- 本地质量迭代的设计与验收边界见[内容质量与学习检验](docs/quality-and-practice-plan.md)。新练习首次使用需主动点击生成，进入页面不会自动调用付费模型；已有笔记不会自动重写。
- 最新全链路状态见[全局产品迭代与上线检查](docs/global-product-iteration-20261120.md)：长课详记完整分批、未知提交恢复、正文与证据原子保存。代码和模拟回归已完成不代表正式服务已上线，数据库升级与真实课程质量需分别验收。
- 学习检验后续可靠性见[请求恢复、完整评阅与发布校验](docs/learning-reliability-20261120.md)：断网后恢复同一个原请求，不裁切长答案；练习时间使用明确来源，发布前再次核验课程版本，避免旧内容被当作新结果保存。
- 出题与反馈的进一步质量约束见[题面与反馈语义](docs/practice-prompt-and-feedback-20261121.md)：题干直接询问知识点，字幕用于可回看的证据；未作答、可靠评分、需复核和来源更新分别呈现。旧练习不自动改写。
- 最新验收见[任务可控、课程依据与真实模型测试](docs/product-acceptance-20261120.md)：已知练习任务可停止、活动任务完整分页、简答逐点评分依据复核、B站共享冷却，以及使用合成资料的真实模型小样本。上线状态与测试边界单独说明。
- 最新前端结构改版见[纸本学习空间重构与验收](docs/frontend-editorial-redesign-20261120.md)：课程书封、专注阅读、独立工具导航与统一折叠控件；保留自由分屏、草稿、引用返回、键盘及无可见滚动条。
- [安装、硬件与 ASR 配置](docs/installation.md)：Windows NVIDIA、Windows AMD、macOS 的环境、模型与启动方式。

### 源码版 MySQL

本机的 `start.bat` 使用项目内的 `runtime\python.exe` 和 `runtime\mysql`，不安装或依赖 Windows MySQL 服务。脚本将数据放入项目的 `.vsummary`，缓存与临时文件放入 `.cache`，Windows 工程须位于 D 盘等非系统盘。

启动时先预留 HTTP 端口，再启动私有数据库与应用；只有 `/api/health` 成功才自动打开浏览器。若端口被占用或健康检查失败，会给出错误并清理本次启动的资源，不自动杀掉其它程序。诊断与验证边界见[启动链路修复](docs/startup-reliability.md)。

macOS / Apple Silicon 可按[安装说明](docs/installation.md#macos--apple-silicon)从源码运行，使用 whisper.cpp / Metal 转写；通过 `start.command` 启动本地网页和专用 MySQL。

### 抖音解析

抖音链接默认用 [F2](https://github.com/Johnserf-Seed/f2) 解析和下载（yt-dlp 访问抖音经常被拒绝）。整合包已自带 F2；源码版装完依赖后还要单独装一次 F2：

```bat
python -m pip install --no-deps -r requirements.nodeps.txt
```

不想装 F2 时，可以在 `config/settings.toml` 里改回 yt-dlp：

```toml
[external_import.douyin]
source = "ytdlp"   # 默认 "f2"
```

两种方式都需要先在导入界面点「获取 Cookie」登录抖音。

## 浏览器插件

cookie 提供 Chrome 浏览器插件。观看 Bilibili 视频时，可以直接在浏览器侧边栏中查看 AI 概况、章节、思维导图、知识卡片和笔记，并围绕当前视频提问。

Windows 整合包解压后，插件位于 `extensions/bilibili-sidepanel`。启动 cookie 后，在 Chrome 的扩展程序页面选择“加载已解压的扩展程序”，然后选择这个文件夹即可。

- [浏览器插件安装与使用教程](docs/browser-extension.md)

## 数据目录

- `%LOCALAPPDATA%\VSummary\blobs/`：当前版本的视频和二进制制品；设置 `VSUMMARY_DATA` 时使用指定的数据根目录
- `videos/`、`workspace/`：旧版本的原始视频和工作产物；旧目录导入由“设置 → 应用更新 → 旧版数据迁移”启动
- `data/models/`：本地模型文件




## 常见问题

常见问题见 [docs/questions.md](docs/questions.md)。
## 沟通和联系
- QQ群:点击链接加入群聊【vsummary交流沟通群】：https://qm.qq.com/q/nxKBApDVF

<img src="./assets/qq-group-qrcode.jpg" width="240" alt="vsummary 交流群二维码" />
