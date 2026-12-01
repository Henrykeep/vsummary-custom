# cookie 本地部署 · 2026-11-23

## 结果

用户已明确授权“部署”。本次发布已冻结并验收的 App 候选，启动正式本地 API 与正常后台 worker；访问地址为 `http://127.0.0.1:4173`。仅监听本机，没有配置公网访问、Windows 服务或开机自启。

- API：PID 19148，`127.0.0.1:4173`，真实健康检查 `{"status":"ok"}`。
- 原 MySQL：PID 39656，`127.0.0.1:63234`，8.4.13，仍使用 `D:\event\vsummary\.vsummary\mysql\data`；没有停止或重启旧数据库。
- 实际数据库已经是唯一目标 revision `0030_practice_issues`，48 个 InnoDB 表，`planned_upgrade_revisions=[]`；无需升级 DDL、降级或 stamp。
- 启动前没有待处理/活动任务和待投递 outbox；71 个旧任务为历史失败或成功。没有主动重试旧失败任务，也没有为部署验收发起 AI 生成或评阅。
- 课程库实际读取到 2 个系列、22 个视频；首页会把特殊收纳分开展示，因此主课程系列计数不一定等于 API 的原始系列数。

本次没有改动已冻结的产品源码，没有改变质量优先原则，没有删减必要 AI 输入材料来省钱；没有覆盖用户此前自行优化的暖纸/书架/中性配色版本。

## 安全发布流程

1. 用已验收清单逐项核对 741 个前端、后端与验证输入的大小和 SHA256；候选 App/库全部 139 个构建产物保持原指纹。
2. 确认原数据库端口、数据路径、实际 revision 与队列。先建立仅当前 Windows 用户和 SYSTEM 可访问的 D 盘备份/临时目录，再在内存解密既有 DPAPI 凭据。
3. 用现有 MySQL 8.4.13 客户端执行 `mysqldump --single-transaction --quick`。密码只进入受限 D 盘临时 cnf，不进入命令行或日志，finally 已移除该文件。
4. SQL 真实退出码 0，完成尾标记存在，48 个基础表集合完全匹配；配置、原凭据密文、旧前端逐字节核对，源码 zip 通过 CRC 检查。
5. 新 staging 以已验收 App 的 106 个文件为权威，保留 242 个旧哈希资源，避免旧标签页懒加载报 404。相同哈希 URL 内容不符会阻止发布。
6. API 离线时在同一 D 盘目录切换前端；原 312 个文件保留为回滚副本。Workspace UI 独立正式 dist 未修改，因为本地 API 只使用 App dist。
7. 使用现有项目 Python，以隐藏后台进程启动。实际监听 PID、HTTP 健康和真实功能读取通过后才判定部署完成。

SQL 是一致时间点的逻辑备份，不是停机物理备份或全部媒体备份；本次没有复制大量既有媒体，也没有执行恢复演练。前后 schema、行数和队列一致，不等于每一行内容都做了哈希。不能直接降级删除本人核对资料；需要恢复数据库时应走明确维护流程，而不是直接覆盖活跃数据目录。

## 真实验收

| 验收 | 实际结果 | 边界 |
| --- | --- | --- |
| 正式 HTTP 烟测 | 29 项 PASS，实际退出码 0 | 106 个候选资源和 242 个保留资源均经真实 HTTP 比对内容 SHA；JS/CSS MIME、gzip、immutable/304 缓存行为通过。 |
| 当前用户/工作区 | 阅读设置返回实际 scope，核对清单/复习队列/现有视频练习索引精确验证同一身份 | 不是从 health 猜账号；`resume` GET 可读不等于有已保存学习进度。 |
| 磁盘位置 | `/api/storage` 返回 26 个位置均在 D，警告 0 | 大目录大小是限时扫描，`complete=false` 的数值只是已统计下限。 |
| 正式浏览器行为 | Edge 158.0.4370.33：4 项 PASS，实际退出码 0 | 桌面 1440×960、手机 390×844；真实清单、日期控件、关闭与无横向溢出；页面错误、HTTP 失败、尝试写入均 0。 |
| 稳定画面 | 四张最终帧截图实际查看 | 对话框和遮罩 opacity 均等待到 1；不能用转场中半透明截图代表最终画面。 |

浏览器验收只允许真实本地 GET/HEAD/OPTIONS，阻断外部网络和修改请求，不用假 API 成功响应替换正式服务。首轮测试因定位器找 `button` 而实际元素显式角色是 `menuitem` 超时；仅在新 r2 helper 中修正定位和 Promise 等待，未改产品源码，原失败日志/回执保留。r2 行为截图仍可能处于 spring 转场，最终视觉证据另等待 opacity 1，未通过修改产品动画掩盖问题。

较早 HTTP 烟测完成时，前后所有表行数与队列一致。服务上线后已有实际客户端进入课程并保存学习记录、导入会话；最终只读诊断发现 `agent_session_snapshots` 从 2 增至 3、`learning_progress` 从 0 增至 1、`learning_progress_mutations` 从 0 增至 5。访问日志有对应成功的会话导入 POST 与五次学习保存 PUT；部署浏览器自身只有 GET。其余表、任务队列和 AI 用量未变，这是正常运行写入，不是数据丢失或旧任务重跑。

首次最终校验因假定在线数据库应永远不变而拒绝该快照，原失败回执保留。独立 r2 最终校验只允许上述有成功请求证据的正常记录增量，仍检查 schema/身份/队列/其他表数和来源指纹；没有删掉、恢复或覆盖这些新用户记录。准确的最终数值以 `database-final.json` 和 `final-deployment.json` 为准，不能再写成“上线后所有数据始终不变”。

既有离线验收仍绑定其原输入：前端 96 文件/1932 通过、后端 12 模块/380 通过、隔离浏览器 r9 的 11 例通过。不把它们或专项子集叠加成“本次生产全功能测试”，本次没有验证新的付费模型输出质量。

## 新增产物与精确位置

本次新增依赖、运行时、包管理器、SDK、模型、数据集安装与下载数量均为 **0**。下列大小为逻辑文件字节，不代表磁盘物理占用或去重后的增量。

| 名称/用途 | 位置 | 实测大小 |
| --- | --- | --- |
| 正式前端：发布文件，不是依赖安装 | `D:\event\vsummary\src\frontend\dist` | 348 文件，16,632,175 B；106 个新候选共 3,585,575 B，另 242 个旧兼容资源共 13,046,600 B |
| 原前端回滚副本：保留原目录 | `D:\event\vsummary\src\frontend\dist-before-cookie-20261123-r1` | 312 文件，14,741,628 B；目录重命名，不是又复制一份依赖 |
| SQL/配置/源码/旧前端备份 | `D:\backups\vsummary\cookie-deploy-20261123-r1` | 320 文件，23,819,679 B |
| 上表中的 SQL 单项 | `D:\backups\vsummary\cookie-deploy-20261123-r1\database.sql` | 7,343,871 B，SHA256 `9ee8343880ced0be127c5a25c54456d24a2810ba84eb397015946724443b2341` |
| 上表中的已核源码 zip | `D:\backups\vsummary\cookie-deploy-20261123-r1\validated-source.zip` | 1,583,681 B；已通过 CRC，不是整个工作区镜像 |
| 部署 helper/清单/截图/执行日志 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\release\deployment-20261123-r1` | 清理尝试后、最终报告写入前实测 648 文件，37,532,082 B；含下面保留的临时目录，不应重复相加，最终 receipt 按写入前测量重新登记 |
| 私密 dump 临时配置 | `D:\event\vsummary\.cache\tmp\cookie-deploy-20261123-r1\mysql-client.cnf` | 已移除，0 B 残留；父目录为空 |

受工具安全策略限制，本轮递归清理命令未执行，未改用另一种 shell/删除机制绕过。测试浏览器进程已全部退出；以下六个 D 盘临时目录仍保留，共 **35,201,003 B（约 35.2 MB）**。这不影响部署，且不在 C 盘；可以通过文件管理器仅删除这些已明确命名的目录，不要删除整个 release、`.cache`、数据库或正式 dist。

| 保留的临时目录（均在上述 release 下） | 文件数 | 字节 |
| --- | --- | --- |
| `browser-profile` | 190 | 7,563,406 |
| `browser-cache` | 20 | 7,154,055 |
| `browser-profile-r2` | 155 | 3,446,832 |
| `browser-cache-r2` | 21 | 6,471,464 |
| `browser-profile-visual` | 192 | 3,946,326 |
| `browser-cache-visual` | 22 | 6,618,920 |

## 复用的现有组件和运行数据

| 名称/版本 | 用途 | 精确位置/大小口径 |
| --- | --- | --- |
| Python 3.11.18（项目内置） | 必需：正式 API、worker；复用，无安装 | `D:\event\vsummary\runtime\python.exe`，执行器 93,184 B，不是整个 runtime |
| MySQL 8.4.13（项目内置） | 必需：现有持久化数据库 | `D:\event\vsummary\runtime\mysql\bin\mysqld.exe`，执行器 51,645,056 B；数据库仍在 `D:\event\vsummary\.vsummary\mysql\data` |
| mysqldump 8.4.13（项目内置） | 本次必需：升级前逻辑备份 | `D:\event\vsummary\runtime\mysql\bin\mysqldump.exe`，7,146,624 B，无新增安装 |
| Playwright 1.61.0（项目现有依赖） | 可选：本次自动浏览器验收，不是产品运行必需 | `D:\event\vsummary\src\frontend\node_modules\@playwright\test`，未补装或下载浏览器 |
| Node.js 26.3.0（既有系统组件） | 本次可选：浏览器测试 helper，非正式 Python API 必需 | `C:\Program Files\nodejs\node.exe`，既有执行器 102,592,328 B，本次新增 0 B；未移动旧工具 |
| Edge 158.0.4370.33（既有系统浏览器） | 本次可选：浏览器验收 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`，既有执行器 5,316,936 B，本次新增安装 0 B；测试 profile/cache 单独在 D |

应用数据 `D:\event\vsummary\.vsummary`、媒体 `D:\event\vsummary\.vsummary\blobs`、模型 `D:\event\vsummary\data\models`、下载 `D:\event\vsummary\data\downloads`、普通日志 `D:\event\vsummary\logs`、本次 stdout/stderr 在上述 release。包缓存/临时目录使用 `D:\event\vsummary\.cache`；HuggingFace 使用 `D:\event\vsummary\.vsummary\cache\huggingface`。Python 字节码和 Node compile cache 禁用，CUDA/TRITON/NUMBA/Matplotlib 等缓存显式指向 D。没有移动其他现有软件或数据。

实际环境路径与限时大小详见 `storage-locations.json`。没有执行系统全进程文件写入追踪，因此不能保证 Windows 或既有 C 盘应用没有任何小量日志/系统写入；本轮没有安装新组件到 C。

## 使用与证据

- 访问：`http://127.0.0.1:4173`。新功能入口：顶部“学习记录与复习”菜单 → “本人核对清单”。
- 当前服务已运行；以后关闭/重启电脑后可双击 `D:\event\vsummary\start.bat`。本轮未创建 Windows 服务或开机自启。
- 本次正式部署证据位于上述 release：`backup-verification.json`、`frontend-publication.json`、`server-readiness.json`、`http-smoke-result.json`、`browser-smoke-r2-result.json`、`browser-visual-final.json`、`temporary-cleanup-retained.json`、`final-deployment.json`。
- 最终视觉截图：`verified-home-desktop.png`、`verified-home-mobile.png`、`verified-inbox-desktop.png`、`verified-inbox-mobile.png`。此前失败和转场中截图仍保存，只以最终帧为视觉验收依据。

## 教学：本次关键词

- **本地部署（Local Deployment）**：把已验证版本发布到本机并运行；不等于别人能从外网访问。`127.0.0.1` 只能代表当前电脑。
- **就绪检查（Readiness Check）**：进程存在不说明软件能用；要同时验证 HTTP 健康、真实接口和页面。测试定位器超时也不自动等于产品故障，先核对元素角色和名称。
- **逻辑备份（Logical Backup）与回滚（Rollback）**：SQL 保存数据库逻辑内容，旧前端副本保存原发布文件；两者解决不同问题，不能用重命名前端代替数据库恢复，也不能把 SQL 当全部媒体镜像。

下次可以说：“部署到本机、备份现有数据、所有新增数据和缓存放 D 盘，并验收实际就绪与组件位置。”
