# cookie 可靠性修复与本地部署验收

日期：2026-11-22。工作区：`D:\event\vsummary`。

## 结果

本轮已完成审查报告 A1–A6 的六类可靠性修复，以及截图中的 AI 概括坏图片问题，并更新正在运行的本地应用。保留用户最新的暖中性色、书架、阅读纸、胶囊导航与专注/分屏布局；不是重新覆盖用户自行优化的前端。

- 地址：`http://127.0.0.1:4173/`。
- 当前应用进程：30024，Python 来自 `D:\event\vsummary\runtime\python.exe`。
- 旧应用进程 20072 已结束；没有创建 Windows 服务。
- 原 MySQL 进程 19336 继续监听 `127.0.0.1:55613`，没有停止或重建数据库实例。
- 正式前端主资源从 `/assets/index-B9AaNINp.js` 更新为 `/assets/index-r3Y7J8oU.js`。HTTP 返回字节的 SHA-256 与部署文件一致：`F83B86600736FAD9B7521DE4398442D2D5FC12CE6D53A22A0657B95F45AD60C3`。
- 健康检查成功；2 个底层系列、22 个视频、40 条历史任务保持不变，更新前后无活动任务。
- 没有新增依赖、运行时、模型、字体或设计参考下载，也没有新数据库迁移。
- 没有调用真实 AI 生成、发送问题、评阅练习或修改真实笔记。正式页面验收仅允许读取接口；会话恢复和用量检查虽然使用 POST，但都是读取操作。

## 截图中的图片为什么坏了

正式资料中，第 14 节 DDS 的 AI 概括确实包含两条无效 Markdown：

```markdown
![ROS 2 架构示意](此处不插入图片标记)
![命令行 QoS 演示](此处不插入图片标记)
```

括号内必须是图片地址，模型却写了占位句。这次问题不是已经证实的下载中断、代理故障或模型文件不完整；不要通过重下模型解决它。

修复分为三层：

1. 生成提示只允许真正能取到课程画面的 `[[IMG:mm:ss]]` 标记，不允许编造 Markdown/HTML 图片地址。
2. 保存新的 AI 内容前校验图片语法与时间标记。代码、数学公式、普通链接和正文不应被图片清理误删。
3. 旧资料的前端渲染过滤已知占位图片；正常图片保留，加载失败时给出重新加载/回看来源动作。

独立复查还纠正了清理器的块边界：残缺图片语法、多行图片说明、普通段落中的伪引用定义均保守保留；重复引用定义遵循 CommonMark 的“第一次定义有效”。

正式 DDS 正文仍为 3,023 字符，更新前后 SHA-256 都是 `11561798B3A236CB835C83E0A0BA1CD3009B1C8C3E3571A381B0D1D7EEFE33E0`。没有重写数据库里的旧正文，只是不再把那两条占位句渲染成坏图片。

关键文件：

- `D:\event\vsummary\src\backend\video_summary\library\markdown_citations.py`
- `D:\event\vsummary\src\backend\video_summary\library\usecases\ai_notes.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\llm\prompts\notes.py`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\markdownImages.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\shared\WorkspaceMarkdownMessage.jsx`

## 六类修复

### A1：知识卡片属于正确视频

提交、进度、结果读取都绑定系列、视频、操作和任务身份。切到 B 时，A 的结果最多更新 A 的缓存，不能进入 B。返回 A 能继续同步原任务；读取失败只重读原结果。快速重复点击不会重复提交。

额外修复 SSE 已确认完成、旧 GET 却迟到返回 running/failed 的竞态：成功完成状态不能倒退。同步订阅立即返回终态时也能正确释放订阅。

关键文件：`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\knowledgeCardsState.js`、`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useKnowledgeCardsJob.js`。动作、reducer、controller、page model 与卡片视图完成相应接线。

### A2：笔记保存先比较版本

笔记返回已有 `row_version` 对应的 `version`，保存必须提交编辑开始时的 `expected_version`。数据库在一条 UPDATE 中原子比较版本；不匹配返回 409，草稿保持，展示已保存版本供对比。只有明确确认后才提交合并稿，合并期间保存版再变仍会继续冲突。

详细文件、协议与验证：`D:\event\vsummary\docs\notes-concurrency-cookie-20261121.md`。本机资料目前没有持久化手动笔记，正式服务只核对读取接口；409 和实际两个客户端保存由隔离测试验证，不制造真实资料覆盖。

### A3：会话目录、草稿与清空可靠

数据库能够按课程/视频列出已有会话，浏览器索引幂等迁移并保留原 ID、正文与时间。新草稿按会话 ID 分开保存，刷新恢复；只有对应回答完成，且草稿版本仍匹配，才清除原草稿。目录加载、存储失败、切话题、切资源、切宿主均有边界保护。

清空使用持久清除标记（tombstone）：已经清空的旧话题不能被迟到回答写回复活；首次回答还没保存时也能先建立标记。最终 SQL 写入再次原子校验，不能只靠前端判断。MySQL upsert 将 payload 放在最后，保证所有保护条件基于写入前的行判断。

旧话题工具事件自动跳转播放位置时携带原系列/视频/话题身份，切到另一课或新话题后不跳转当前播放器；旧回答仍能归档到原话题。

关键文件：

- `D:\event\vsummary\src\backend\agent\session\directory.py`
- `D:\event\vsummary\src\backend\api\routes\agent.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\sql_agent_session_store.py`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useChatDrafts.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useChatSessionDirectory.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useChatSessionRecovery.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\workspaceChatActions.js`

草稿只存当前浏览器的站点存储，不是服务器正文。换浏览器能发现服务器历史，但没有承诺草稿跨浏览器同步。

### A4：所有来源参加标题搜索

普通系列、B 站收纳、单个视频与别名用同一个结果集合。视频命中展示其所属课程，直接定位该课；无结果提示不再与收纳卡矛盾。Escape 清除查询，恢复书架。

### A5：练习时间范围提前校验

已知时长时默认范围为 `0–min(300, 时长)`，视图和提交逻辑均校验总时长；切视频重置范围。无效范围不先创建恢复记录或提交生成。未知时长明确说明，后端继续做最终校验。

A4/A5 文件与报告：`D:\event\vsummary\docs\cookie-title-search-practice-range-20261121.md`。

### A6：生成完成不等于读取一定成功

课程状态、工具状态、逐字稿、AI 概括分别读取和结算。一个 GET 失败不拖累其他成功结果，也不能把生成状态改成失败。保留旧内容与当前章节，相关页面显示局部恢复通知，“重新读取”只重试 GET，不重新调用 AI。

每次读取校验视频、任务、请求及选择轮次，防止 A→B→A、旧任务与快速重试的迟到覆盖。详细报告：`D:\event\vsummary\docs\cookie-content-read-recovery-20261121.md`。

## 验证证据

| 验证 | 最终结果 | 证据位置 |
| --- | --- | --- |
| 完整前端 Vitest | 57 个文件、739/739 通过 | `D:\event\vsummary\.cache\tests\cookie-reliability-frontend-final-20261122.log` |
| Edge 隔离浏览器 | 104/104 通过 | `D:\event\vsummary\.cache\tests\cookie-reliability-browser-final-20261122.log` |
| 相关后端 | 14 个测试文件、230 项不同测试通过 | `D:\event\vsummary\.cache\tests\cookie-reliability-backend-core-20261121.log` 与 `D:\event\vsummary\.cache\tests\cookie-reliability-backend-final-20261122.log` |
| 原生 MySQL 8.4.13 | 9 项行为检查及测试表删除检查通过 | `D:\event\vsummary\.cache\tests\cookie-chat-mysql-fence-20261122.log` |
| 前端库、正式应用构建 | 两项成功 | `D:\event\vsummary\.cache\tests\cookie-workspace-ui-final-build-20261122.log` 与 `D:\event\vsummary\.cache\tests\cookie-frontend-final-build-20261122.log` |
| 模块边界、git diff --check | 通过 | 终端验证；没有提交或创建分支 |
| 正式 HTTP 与正文完整性 | 健康、资源哈希、资料数量、正文哈希一致 | `D:\event\vsummary\.cache\tests\cookie-deployment-verification-20261122.json` |
| 正式 Edge 页面 | 无 JS 错误、无写入尝试、无占位图片请求，手机不横向溢出 | `D:\event\vsummary\.cache\tests\cookie-deployed-ui-20261122.json` |

230 是相关后端测试的去重数量，不是整个后端测试库。会话目录早期 13 项已由最终 22 项替代，不把旧轮次重复累计。浏览器第一轮 103/104，通过目录排序后旧同时间 fixture 的顺序假设不再成立；给 fixture 合理时间后定向 5/5、最终全量 104/104，保留了原键盘和会话身份断言。

原生 MySQL 验证复用了既有 D 盘实例的应用账号，没有提升权限、改凭据或建新实例。仅创建本次独立表 `vsummary.cookie_chat_qa_20261122_7b284c91`，不写真实会话表，finally 删除并确认不存在。

测试先复现缺陷，再修复。独立审查额外发现并修复图片误删正文、任务终态倒退、清空复活和迟到视频跳转，并用实际状态处理/生产 recorder 验证，不以已有测试全绿替代复查。

## 新增、复用组件及磁盘位置

本轮新增依赖为 **0**。下面组件全部是原先已存在、此次复用，不是本轮安装：

| 组件/版本 | 用途 | 位置 | 已核对大小 |
| --- | --- | --- | --- |
| Python 3.11.18、FastAPI 0.162.0、SQLAlchemy 2.1.8、PyMySQL 1.2.3 等既有后端包 | 必需：服务及数据库 | `D:\event\vsummary\runtime`；Python 二进制 `D:\event\vsummary\runtime\python.exe` | 运行时树逻辑大小 2,248,229,299 B；Python exe 93,184 B |
| Vite 7.3.1、Vitest 4.1.2、Playwright 1.61.0 等既有前端包 | 构建与测试 | `D:\event\vsummary\src\frontend\node_modules` | 206,609,683 B |
| MySQL 8.4.13 | 必需：原数据库 | `D:\event\vsummary\runtime\mysql`；数据 `D:\event\vsummary\.vsummary\mysql` | MySQL 运行时树 603,443,287 B（已包含在 runtime 总数中）；数据目录接口完整扫描约 283,517,113 B，持续运行会变化 |
| Node.js 26.3.0 | 复用现有工具，没有移动/重装 | `C:\Program Files\nodejs\node.exe` | 102,592,328 B；文件写入时间早于本轮 |
| Microsoft Edge 158.0.4370.33 既有安装 | 浏览器验收 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | exe 5,316,936 B，写入时间早于本轮；没有下载 Playwright 浏览器 |
| 既有本地模型 | 此轮未下载或改动 | `D:\event\vsummary\data\models` | 存储接口完整扫描 2,846,559,028 B |

测试进程显式设置 TEMP/TMP 到 `D:\event\vsummary\.cache\test-temp`，浏览器临时 profile 也出现在此处；npm 缓存 `D:\event\vsummary\.cache\npm`，Node 编译缓存 `D:\cache\node-compile`。正式服务另用 `D:\event\vsummary\.cache\tmp`，HF、Torch、pip、uv、XDG 路径全部指向 D。`/api/storage` 确认所有应用位置 `system_drive=false`，warnings 为空。其限时扫描值标有 complete=false 时只是已统计下限，不冒充完整大小。

本轮构建与验收文件（2026-11-22 00:42 左右逻辑大小快照）：

| 产物 | 位置 | 大小 |
| --- | --- | --- |
| 正式前端构建 | `D:\event\vsummary\src\frontend\dist` | 90 文件，3,223,925 B |
| 共享 UI 构建 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 23 文件，2,447,032 B |
| 旧前端备份 | `D:\event\vsummary\.cache\backups\cookie-frontend-20261122-before-reliability` | 90 文件，3,182,322 B |
| 本轮写入/更新的测试日志及证据 | `D:\event\vsummary\.cache\tests` | 约 549 KB，后续报告文件会继续少量增长 |
| 本轮写入/更新的截图 | `D:\event\vsummary\.cache\ui-ref` | 96 文件，9,718,550 B；含既有截图的覆盖更新，不全是新文件 |
| 新服务标准输出/错误日志 | `D:\event\vsummary\logs\cookie-server-20261122-reliability.stdout.log` 与 `D:\event\vsummary\logs\cookie-server-20261122-reliability.stderr.log` | 验收时约 13 KB，随运行增长 |
| 可复用 MySQL 检查脚本 | `D:\event\vsummary\tools\check_cookie_chat_mysql.py` | 6,631 B |
| 正式页面只读检查脚本 | `D:\event\vsummary\tools\check_cookie_deployed_ui.mjs` | 4,171 B |

没有新的大文件写入 C 盘；C 上复用的是既有 Node/Edge。不能据此保证 Windows、Codex 或浏览器自身的一切系统日志完全不写 C，应用和工具能够控制的数据/缓存路径已明确核对。

全局教学和磁盘规则已存在于 `C:\Users\zhish\.codex\AGENTS.md`，本轮检查确认继续生效，没有另建重复规则。没有擅自迁移用户原有工具或删除旧数据。

## 仍待下一轮的内容

没有把后续产品建议冒充已经完成：继续学习的跨重启保存、错题复习队列、跨课程全文检索、统一任务中心、工作区备份仍待独立迭代。

构建仍提示主 JS 超过 500 KB，以及 Browserslist 数据较旧、一个既有未使用图标。它们不是构建失败；本轮没有为了去掉警告安装新包或混入大规模性能重构。按需加载、静态资源缓存和空闲轮询降频仍有优化价值。

AI 质量优先不变。本轮没有缩短课程正文或压低生成详细度来省钱；内容输入优化应保留材料，以完整分段、可追溯引用和结果校验解决上下文限制，而不是机械撤回合理方案或随意截短。

## 教学：这次最重要的三个概念

- **是什么**：软件前端与数据可靠性。图片地址属于 Markdown 图片语法；异步结果的“所属课程/视频”叫作用域（scope）；保存时比较底稿版次叫乐观并发控制（optimistic concurrency）。
- **为什么发生**：占位句被当成地址；晚到结果缺少身份校验；两个编辑窗口不知道自己拿的是旧版本。检查最终写入才发现仅靠页面保护不能拦住旧任务。
- **通常怎么解决**：验证内容结构，给请求/结果带资源和任务身份，数据库原子比较版本并保留清除标记，再用乱序、断网、多窗口测试验证。
- **下次这样描述**：“生成成功但结果 GET 失败，需要只读重试；切视频后旧结果不能串页；旧版本保存返回 409 并保留草稿。”遇到坏图先检查括号里是不是地址，不先重新下载所有依赖。
