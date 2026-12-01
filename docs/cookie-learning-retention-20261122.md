# cookie：学习留存与结果页迭代（2026-11-22）

## 产品判断

这轮属于教育技术产品的学习闭环优化：让用户知道下一步做什么，并且区分「刚刚答对」与「隔天仍能独立讲清」。增加页面数量、输出长度或漂亮的掌握率，不等于增加学习价值。

优先保留用户最新的暖中性色、阅读纸、书架与胶囊导航。内容质量优先，不以省钱为理由截断关键课程依据或长答案。默认界面可以简洁，但完整材料、原答案、逐点反馈和历史仍应可查看。

## 本轮已实现的边界

### 1. 人工判题校准基础流程

- `tools/practice_semantic_review.py` 提供 prepare / validate / seal，仅依赖既有 Python 标准库。
- 待审包保留完整课程材料、完整 A/B 题目与回答，以及审阅所需的原话证据。
- 十一组成对案例、二十二份回答仍待人工审阅；三十四个人工字段尚未填写。结构验证成功不代表已建立金标准，也不发布所谓模型正确率。
- 不能让 Agent 冒充人工审阅者签字；封存只证明材料和字段的完整性，不证明身份或语义正确。
- 操作说明见 `D:\event\vsummary\docs\practice-semantic-review-workflow-20261122.md`。

### 2. 自愿安排隔天检验

- 补弱（remediation）与留存检验（retention）是不同目的，不把所有复习都混成「错题」。
- 只有当前可靠、完整的作答才提供隔天检验安排；未作答、待复核和不完整题面不会冒充已掌握。
- 日期修改保留原目的、原作答和原来源。真正转换目的必须明确确认当前作答，并使用版本比较防止覆盖另一窗口的新修改。
- 留存安排绑定具体作答及来源版本。新作答或课程依据变化后，旧安排暂停，不偷偷换成新答案或自行复活。
- 先独立回忆，再按需打开原答和完整解释。回忆草稿不评分、不提交、不计为通过。
- 重复请求返回原收据；不确定的网络结果明确提示核对，不能把失败重试当第二次学习成果。

### 3. 结果页只突出一个下一步

| 当前情况 | 主要行动 | 为什么 |
| --- | --- | --- |
| 判题待复核 | 核对判断 | 先建立可靠依据，不把不确定当答错 |
| 有可靠薄弱点 | 换一个情景再练 | 检验能否迁移应用，而不只是背原题 |
| 可靠、完整作答 | 安排隔天检验 | 检验延迟后是否仍能独立回忆 |
| 尚未完整提交 | 继续草稿 / 再答一次 | 不跳过真实学习证据 |

次要解释、日期选择和历史按需展开，全文不删除。这是渐进披露（progressive disclosure）：降低初始界面负担，不降低内容质量。

### 4. 真实窄屏回归修复

真实 Edge 初测暴露了 320px 页面横向溢出。根因是共享 Markdown 组件缺少 `markdown-body`，新的练习与回忆上下文没有继承到代码块的约束样式；裸 `pre` 会把整页撑宽。

- 共享 Markdown wrapper 获得自己的布局约束，而非依赖特定祖先。
- 历史原答案和反馈原答案支持长词换行，内容不截断。
- 代码块允许在块内水平滚动，页面本身不被撑宽。没有用全页 overflow-hidden 掩盖问题，也没有改动数学的可访问层。

主要文件：

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\shared\WorkspaceMarkdownMessage.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspacePracticeView.jsx`
- `D:\event\vsummary\tests\frontend\workspace-markdown-layout.test.jsx`
- `D:\event\vsummary\src\backend\video_summary\practice\reviews.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\review_repository.py`
- `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\migrations\versions\0029_review_retention.py`

## 工程验收与边界

本轮证据独立存放于 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122`，不改写此前 transfer / review-feedback 的封存结果。

- 最新前端全量：83 文件、1426 测试通过；早先旧弹窗可见性时序失败日志保留，未将其宣称为已修复的问题。
- 后端聚焦：9 模块、316 测试通过，主要是 SQLite / SQL 形状 / 模拟异常，不能代替真实 MySQL 竞态。
- API 到实际 JavaScript 契约桥接：138 次内存 TestClient HTTP、777 个 Python 断言、113 个实际 JavaScript 检查通过；十九个输入指纹在发布前复核一致。
- 真实 Edge 隔离验收：最终 21/21，通过且无重试、flaky、skip、页面错误或非静态网络请求。使用真实组件、内存 API，不连接正式业务数据，不调用真实模型。
- 正式候选：103 文件、3,465,190 B，入口 `/assets/index-DO97oBv_.js`；222 个源输入在构建前后及发布前一致。
- 生产迁移工具离线门禁 33/33，前端推广工具离线门禁 25/25；门禁通过不是正式发布证明。
- 本轮没有新增真实模型调用。以上结果证明工程合同和界面行为，不证明所有 AI 判题含义都正确。
- 新的 Mobbin 参考图下载未成功，不能将 metadata 或 timeout 描述成已经看过案例。

### 发布准备中发现的 Windows 进程识别问题

首次真实只读 guard 正确拒绝了发布准备，原因是同一个 Windows MySQL 同时有启动器和监听子进程。原检查将二者都当作独立数据库实例。这次拒绝发生在 SQL 备份、迁移和正式服务停止之前，没有修改业务数据。

`D:\event\vsummary\tools\workspace_backup.py` 现在仅在严格、唯一的两个 MySQL 父子进程满足完整可执行路径与命令逐字相同、明确 PID / 父 PID、无环或自指、有效带时区创建时间且父不晚于子时，返回监听子进程的候选身份。调用者仍必须独立核对监听端口、PID、创建时间及完整命令。多个无关实例或未知字段仍然拒绝，不能只因名称都是 MySQL 就合并。

通用 Windows 进程扫描也记录 ISO 创建时间。新增 `D:\event\vsummary\tests\test_mysql_process_identity.py` 的 28 个纯离线反例测试通过；原工具源码副本保留在 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\process-identity-before\workspace_backup.py`。四个已冻结 SQL helper、DDL helper 和前端推广 helper 未修改，旧封存证据未改写。最终真实 guard / 备份 / 演练仍须逐步通过，不能从模拟测试推断。

## 下一轮最值得增加的功能

### P0：持久化用户纠错闭环

在题目、参考答案和评分旁提供低干扰的「有疑问」入口，绑定原题、具体作答、来源版本和用户理由。处理状态区分待核对、确认问题和驳回，并允许生成新版本而不是覆盖旧记录。

这是优先级最高的新增项：现有 AI 复核能重看答案，但不等于产品已拥有可追踪的用户异议流程。不能在未审核前改成绩，也不能因投诉数量多就自动判断某题错误。

### P1：学习证据时间线

围绕稳定的课程知识目标串联首次作答、变式应用和延迟后的实际提交，分开呈现「读过」「讲清一次」「换情景讲清」「隔天仍讲清」「待复核」。

先解决知识目标如何跨题目保持身份，再展示时间线。读到哪儿、手动完成、回忆草稿和 AI 自报信心都不是通过证据；不使用虚构百分比。

### P2：应用内完整备份向导

先只读检查真实数据/缓存/模型路径、容量、版本及物理设备，再由用户明确选择非 C 盘目标。恢复默认演练到全新目录，不做一键覆盖。

学习包导出和 SQL 回退备份都不等于完整工作区备份。同一物理硬盘上的 D 盘副本只能减少误操作风险，不代表防硬盘损坏。

## 磁盘规则

本轮不安装依赖、不搬动既有工具或数据。Python 3.11.18 与 MySQL 8.4.13 复用项目内 `D:\event\vsummary\runtime`；既有 Node 与 Edge 在 C 上只复用，不重新安装。

候选构建：`D:\event\vsummary\.cache\build\cookie-retention-20261122\candidate-final`。
测试和浏览器证据：`D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122` 与 `D:\event\vsummary\.cache\ui-ref\cookie-retention-20261122`。
临时目录：`D:\event\vsummary\.cache\tmp`，工具另用各自已检查的 D 盘临时目录。
正式 MySQL 数据：`D:\event\vsummary\.vsummary\mysql\data`；实际服务器 tmpdir 已核验为 `D:\event\vsummary\.cache\tmp`。

正式 SQL 备份、隔离恢复演练、迁移收据的目标分别为 `D:\backups\vsummary\database-retention-20261122`、`D:\backups\vsummary\rehearsal-retention-20261122`、`D:\backups\vsummary\production-retention-20261122`。它们必须从全新目标开始、逐项通过后才算完成；真实状态与体积记录在本轮交付文档。

没有进行整盘 C 增长归因，也不宣称 Windows、系统浏览器或 Codex 自身绝对没有系统写入。
