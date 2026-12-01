# cookie 本轮交付与下一步价值排序

## 一句话结果

保留用户最新版的暖色书架／阅读纸界面，完善评分质量、复习节奏、私人摘录学习包、SQL 阅读偏好及恢复安全，并完成隔离 MySQL 27→28 和正式服务部署。[本机 cookie](http://127.0.0.1:4173/) 仍在运行；不是公网部署。

## 现在最值得继续的方向

| 优先级 | 增强 | 为什么值得做 | 具体验收 |
| --- | --- | --- | --- |
| P0 | 人工核对的小型质量金标准 | 能输出内容不等于能可靠判断，真实引文和双评一致仍可能一起错 | 正确同义与替代解法不误扣；缺比较证据不当事实反例；缺失／明确前提成对核验 |
| P1 | 具体复核差异卡 | “待复核不是答错”已实现，用户还应知道到底卡在哪一步 | 一行原因、所用条件与双方逐点意见按需展开；来自结构化字段，不解析中文反馈；查看不新增模型调用 |
| P2 | 同一薄弱点的变式前后对照 | 已有原作答链接、变式关联和可信点选择，应帮助用户看到思路变化 | 原解释／新情景解释／下次检查条件同屏对照；任一成绩待复核则只作历史对照，不自动宣布掌握 |
| P2 | 一个清楚的下一步与正文渐进呈现 | 优雅不靠堆面板；细节足够时仍应少找按钮、少受干扰 | 保留全文与出处，首页一次突出继续入口；主界面减少时区标识、导出字节／秒限额等工程说明，细节放帮助层；阅读与练习不被装饰挤占；用实际操作路径验证 |
| P1 | 独立设备恢复演练 | C、D 是同块物理盘，现有 D 副本防误改、不防整盘故障 | 用户明确指定非系统独立设备、匹配源码／MySQL、检查加密用户范围，在全新目录真实恢复 |

不优先新增排名、勋章、巨型知识图谱、额外向量数据库或更多模型选择。全文检索、继续学习、书签、跨课复习和待复核中立状态已存在，不再包装成缺失功能。

内容详细度不能只看字数。下一轮应逐课核对“核心规则 → 明确前提 → 推导步骤 → 例子／反例 → 应用边界”，检查遗漏和无依据扩写；保全完整来源、长课分段整合，而不是为了省钱只给模型看开头。

## 本轮具体改善

- 评分：新增完整材料独立复评，原始作答和历史记录保留；分歧待复核，不取较低分或自动反复生成。修正模型把任务摘要当明确前提造成正确解法被挡的问题；两阶段保留真实条件。
- 复习：下一题仅定位，明天／3／7 天按本地日历 09:00 安排；撤销只逆转已确认保存的版本，不覆盖另一窗口。MySQL 保存回执读取数据库实际时间精度。
- 摘录：标题／完整原文字面检索、私人课程／来源筛选、删除后回填防漏尾条；完整 Markdown＋JSON＋清单导出，不受已加载 20 条限制，失败不发布半个学习包。
- 阅读：正文的字号、行距、行宽、恢复默认；私人 SQL 持久化、明确保存、版本冲突与请求重放；不改变机器级模型设置，不新增 localStorage 应用资料。
- 安全：独立设备／版本／DPAPI 恢复前检查；隔离数据库可写文件启动前再核链接重定向与硬链接独立性。真实维护先确认未终止任务为 0，干净协议关停，旧归档不改。
- 焦点：保存按钮禁用后仍保持键盘在有效顶层弹窗，隐藏或脱离文档的容器不抢焦点。
- 窄屏细节：真实部署页发现复习筛选的“课程”被下拉框挤成竖排；短标签固定单行，长选择项承担收缩。390／320 长课程真实浏览器几何断言通过，不增加装饰或推翻用户最新版。

主要改动入口：

| 领域 | 文件 |
| --- | --- |
| 双评与前提契约 | `D:\event\vsummary\src\backend\video_summary\infrastructure\llm\practice_generator.py`、`D:\event\vsummary\src\backend\video_summary\practice\contracts.py` |
| 阅读偏好 SQL 与迁移 | `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\reader_preference_repository.py`、`D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\migrations\versions\0028_reader_preferences.py` |
| 完整摘录与学习包 | `D:\event\vsummary\src\backend\video_summary\infrastructure\persistence\reading_mark_repository.py`、`D:\event\vsummary\src\backend\local\study_pack_exports.py` |
| 阅读／复习／摘录前端 | `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReaderPreferences.js`、`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReviewQueue.js`、`D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReadingMarks.js` |
| 焦点恢复 | `D:\event\vsummary\src\frontend\packages\workspace-ui\src\shared\lib\useFocusTrap.js` |
| 窄屏复习筛选 | `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceReviewQueue.jsx`、`D:\event\vsummary\src\frontend\tests\e2e\workspace-app.spec.js` |
| 恢复与独立路径检查 | `D:\event\vsummary\tools\workspace_backup.py`、`D:\event\vsummary\tools\workspace_recovery.py` |
| 验收工具 | `D:\event\vsummary\tools\verify_cookie_continuation_mysql.py`、`D:\event\vsummary\tools\verify_cookie_release_http.py` |

## 验证范围

- 最后全量前端：74 文件／957 测试通过；边界检查通过，证据 `frontend-polish-final-20261122.log` 与 `frontend-polish-boundary-final-20261122.log`。最后全量隔离 Edge：124／124，无跳过、重试后成功或意外结果；复习布局定向 12／12、单元 24／24。暖色 320／390／1440、深色、选文／来源版本、键盘、复习冲突和摘录分页均有实际浏览器证据。
- 旧 123 项冻结及截图未覆盖；新冻结 `reader-review-source-freeze-polish-full-20261122.json` SHA `a67eb133cb831d4924009200d38e367704eb7cc898d83b8e6e871c031858ffa6`。29 份冻结文件仅 Queue 与 E2E 两份授权差异，另外 27 份不变。旧 258 张 UI 图 27,584,497 B 恢复原 SHA；fresh 副本 27,597,859 B 含未重拍的既有图，不能全部称为新增截图。
- 阅读 `CSS zoom 200%` 与设置 `720×500` 等效重排通过；**实际浏览器菜单 200% 未测**。这些范围不混称。
- 全量后端：955／955 通过，无失败、跳过、受保护写或业务网络；最后证据 `D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\backend-explicit-null-source-final-20261122.log`，包含 HTTP 去重目录契约反例，不能用旧验收计数替代。
- 真实冷备＋隔离 MySQL 27→28：42 张原业务表逐表数量／哈希和 Blob 引用不变；只新增两张空阅读偏好表。真实读取、无操作保存、UUID 重放、同版本并发唯一胜者、账号隔离、精度、复习旧版本撤销冲突均通过。
- 学习包真实验收：106 条跨默认 100 条批次；另一连接在第一批之后修改正文／删除来源／改变课程／删除摘录，一致快照仍保留开始时全部原文与来源版本；随后 105 条变化／缺失来源包完整保留原摘录，三个文件 SHA／大小、取消和限额均通过。
- 最后正式 HTTP：18 项通过，1 项实时任务 SSE 延迟未覆盖，22 次 GET／HEAD；没有新建出题、修改资料或生产导出。主包实际传输 819,000 B，gzip 237,076 B，减少 71.053%，解码字节一致；验证 HEAD、ETag、Range 与旧资源兼容。证据 `formal-http-acceptance-polish-20261122.json`，旧报告仍保留。
- 07:24:39 本地时间原子换前端入口为 `/assets/index-ggmp133G.js`，先复制独立旧包，再发布新资源，最后换入口；全部 160 个旧资源保留。API PID 9116 与 MySQL PID 39396／39656 的创建时间不变，没有为这次前端修正重启或迁移数据库。证据 `frontend-polish-promotion-20261122.json`；声明不替代实际 HTTP／资料核验。
- 最后正式资料核对：07:36:32 root SELECT-only 检查，schema28；45 张表与上次浏览器后态的行数／内容 SHA／列／主键逐表相同，其中原 42 张业务表与停机前 receipt 相同，204 条 Blob 引用相同；两新表空、usage 95、未终止任务 0。历史 47 成功／24 失败不作为改进后的失败率。证据 `source-after-polish-final-20261122.json` 与 `source-comparison-polish-final-20261122.json`；比较器不再次连 SQL，Blob 引用核对不冒称重扫原始文件字节。
- 实测模型：16＋4＝20 次实际供应商调用、合成课文、无生产 SQL；修复后 Python 替代算法和数学消元两个正例均正确 10 分。共同错的 7 个 fake 对照、短题生成 2 个残余及 ROS 三态错误仍须继续验证，不能宣称全模型质量通过。

最后正式浏览器 smoke：38 项检查通过，135 次真实 GET／HEAD；1440／390／320 三视口加载 `/assets/index-ggmp133G.js`，已存 DDS 摘要 2,860 字符、版本／文字 SHA 相同，阅读偏好 16／1.88／768／version0、复习与摘录真实空态同 scope。6 次预期背景 POST（usage context／session recover）在发送前拦截并单独记录，异常写入／生成／外域请求／HTTP4xx、5xx／pageErrors 为 0；人工拦截导致的 6 条 `ERR_BLOCKED_BY_CLIENT` 不混成产品异常。没有保存、生成、评分、重排、删除、导出或会话恢复验收，不用 mock 页替代正式页，也不把“拦住写入”说成“应用没有尝试写入”。报告 `deployed-ui-smoke-polish-report.json`，旧 smoke 仍保留。

四张新正式图 root 与前端代理均实际查看。390／320 复习标签 Range 只有一行，文字高 19px／行高 20px；课程控件分别 240px／170px，时间控件 102px，均可收缩且不越父边界。320 空态底部需要在弹窗内部纵向滚动，这是内容溢出的正常处理，不是横向越界；实际浏览器菜单缩放仍未测。

## 磁盘与新增内容清单

**新增依赖、系统安装、模型下载：0。** 所有本轮新增构建、缓存、截图、日志、源码快照、冷备与隔离导出均在 D 盘。复用现有 Python／MySQL、Node、Edge 与前端包；没有搬迁原有程序或删除旧副本。

| 名称／用途 | 精确位置 | 大小与范围 |
| --- | --- | --- |
| Python 3.11.18，必需后端，已有项目运行时 | `D:\event\vsummary\runtime\python.exe` | 93,184 B，仅 exe，非整运行时 |
| MySQL 8.4.13，必需数据库，已有项目 bundle | `D:\event\vsummary\runtime\mysql\bin\mysqld.exe` | 51,645,056 B，仅 exe；真实 SQL 版本 8.4.13 |
| Node 26.3.0，既有前端构建工具 | `C:\Program Files\nodejs\node.exe` | 102,592,328 B，仅 exe；本轮未安装／未搬迁 |
| Edge 158.0.4370.33，既有验证浏览器 | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | 5,316,936 B，仅启动 exe；新测试 profile／cache 在 D |
| 新阅读偏好数据，必需应用资料 | `D:\event\vsummary\.vsummary\mysql\data` | 新两张 SQL 表部署后为空；数据库文件增长不等于全是新业务资料 |
| 最终窄屏修正 local 候选，可重建产物 | `D:\event\vsummary\.cache\build\cookie-continuation-polish-20261122\local` | 102 文件，3,399,007 B |
| 最终窄屏修正 workspace-ui 候选，可重建产物 | `D:\event\vsummary\.cache\build\cookie-continuation-polish-20261122\workspace-ui` | 31 文件，2,667,924 B |
| 修正前 local 候选，保留旧证据 | `D:\event\vsummary\.cache\build\cookie-continuation-20261122\local` | 102 文件，3,398,836 B |
| 修正前 workspace-ui 候选，保留旧证据 | `D:\event\vsummary\.cache\build\cookie-continuation-20261122\workspace-ui` | 31 文件，2,667,717 B |
| 正式前端，含旧网页懒加载兼容资源 | `D:\event\vsummary\src\frontend\dist` | 189 文件，8,005,051 B；最终切换保留 160 个旧资源，不是重复下载依赖 |
| 窄屏修正前正式前端，独立字节回退副本 | `D:\event\vsummary\.cache\build\cookie-continuation-polish-20261122\frontend-before` | 161 文件，6,629,081 B |
| 本轮替换前前端，回退保全 | `D:\event\vsummary\.cache\build\cookie-continuation-20261122\frontend-before` | 127 文件，4,918,946 B；仅移动本轮旧产物，不动用户资料 |
| 新完整冷备，长期保全 | `D:\backups\vsummary\workspace-20261122-064000` | payload 430 文件，1,907,843,603 B；含清单总 432 文件，1,908,159,576 B |
| 匹配源码／测试＋旧／候选前端快照 | `D:\backups\vsummary\release-20261122-064000` | payload 932 文件，15,149,280 B；含快照清单总 933 文件，15,347,217 B；未明文复制 `.env` |
| 最终源码／文档／验收及前端补充快照 | `D:\backups\vsummary\release-supplement-20261122-polish` | 与旧归档分开；只复制指定源码、文档、验收和前端，不含数据库、明文凭据或浏览器 profile；逐文件大小／SHA 见 `release-supplement.json` 与最终 inventory |
| 最终 SELECT-only receipt | `D:\backups\vsummary\receipts\20261122-064000.json` | 153,126 B；规范化内容校验 `9cac3647645ab21c0f5b7ef84c3a3b611af497623e51a1c2f569ba2c6a6921b3`；整个文件字节 SHA `8b5e14053cbed824575e5c48c09654ca7d73f543b23fd0a847d07b906a418638`，两者不可混用 |
| 新隔离恢复／迁移演练，可重建证据副本 | `D:\restore-tests\vsummary\workspace-20261122-064000` | SQL＋Blob＋恢复配置＋验收种子；演练数据库已干净停止，最终总字节见 inventory |
| 真实 106 条学习包，仅隔离合成资料 | `D:\restore-tests\vsummary\workspace-20261122-064000\runtime\data\exports\study-packs\study-pack-20261121-224458-c85446d468ae4bc28e281dd66df7fc9c` | 3 文件，257,613 B，哈希验证 |
| 真实 105 条变化／缺失来源学习包，仅隔离合成资料 | `D:\restore-tests\vsummary\workspace-20261122-064000\runtime\data\exports\study-packs\study-pack-20261121-224459-fccee80b53ca4ddf988aa592cd9c9fef` | 3 文件，257,637 B，哈希验证 |
| 生产学习包目录，用户手动导出时使用 | `D:\event\vsummary\data\exports\study-packs` | 本轮没有生产导出，目录未创建，0 B；不是浏览器默认 Downloads |
| 评测／回归／运行证据 | `D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122` | 持续增长的时间点快照，最终 inventory 标明统计时间，不能将早期总数当冻结值 |
| UI 参考／验收截图 | `D:\event\vsummary\.cache\ui-ref\cookie-continue-20261122` | 隔离套件原 9 图合计 1,147,180 B；正式 smoke 图片另外统计 |
| 新正式 UI 四图 | `D:\event\vsummary\.cache\ui-ref\cookie-continue-20261122\deployed-polish-reader-1440.png`、`D:\event\vsummary\.cache\ui-ref\cookie-continue-20261122\deployed-polish-marks-390.png`、`D:\event\vsummary\.cache\ui-ref\cookie-continue-20261122\deployed-polish-reviews-390.png`、`D:\event\vsummary\.cache\ui-ref\cookie-continue-20261122\deployed-polish-reviews-320.png` | 分别 304,162／90,801／72,808／58,644 B，合计 526,415 B；已计入 UI 目录，不重复相加 |
| 新正式 smoke Edge profile／缓存 | `D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\deployed-polish-browser-temp\owned-edge-profile-zen9Zw` | 194 文件，8,330,090 B；所属浏览器已关闭，副本保留在 D；已计入质量目录 |
| 共用测试缓存 | `D:\event\vsummary\.cache\offline-backend-20261122`、`D:\event\vsummary\.cache\backup-preflight` | 本轮可重建缓存，不是永久业务资料；大小见最终 inventory |

磁盘清单：原 binary 位置／版本证据 `D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\component-location-inventory-20261122.json`；最终产物时间点统计 `D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\artifact-location-inventory-polish-20261122.json`。针对 9 个明确 C 盘缓存目录的旧时段有界检查未发现当日创建／更新的 ≥10 MiB 文件；最终统计不冒称重扫了 C 盘，旧程序／缓存保留。这不是整盘审计，不能证明 Windows、Edge、Codex 的小文件或系统日志零写入。各目录存在包含关系，不能把所有行相加当作本轮磁盘新增量。

现有全局 `C:\Users\zhish\.codex\AGENTS.md` 6,328 B 已含磁盘规则和依赖位置／大小报告规则，本轮仅确认，未修改。C、D 的物理设备相同，所以新冷备和隔离副本不提供整盘故障保护。跨用户／换机 DPAPI 重绑定仍未实现。学习包属于派生输出，不自动包含在 canonical 冷备里；需要保留某次导出应另选独立位置。

旧归档、旧恢复副本与旧失败验收报告保留，没有绕过此前删除拒绝。新 manifest 保持不可变；后续验收器修复与文档另保存补充快照，不篡改冷备指纹来冒充原版本。

最终补充快照的总文件／字节与 SHA 由目录内 `release-supplement.json` 记录，不把后生成的目录统计塞回旧快照。最后产物 inventory 有逐项统计起止时间、用途和包含关系，扫描限额或链接拒绝会明确标作下限；它不是整个 C／D 盘增长差分。

校验口径补充：cold manifest 的 `manifest_sha256` 及 `manifest.sha256` 旁文件保存规范化内容校验 `edeb0869731d5c2c4728720c80b3d821e738c7bc5ffcf5d4e1279809ca08dc3b`，不是 `Get-FileHash manifest.json` 的原样字节值（实际 `98fe2eab4f92c9156078662021e941aeca4553f60fe1ad72a351404aff389d75`）。最后的辅助比较器曾混用这两种口径而误报，已改为现有严格 receipt 校验加独立字节校验；失败诊断保存在 `receipt-hash-contract-diagnostic-20261122.json`。旧文件、seal 与阈值均未修改。

## Mobbin 借鉴与取舍

本次 MCP 检索正常返回案例元数据，但新图下载超时，没有根据应用名猜图；实际重看已有 D 缓存的 [Babbel 回顾](https://mobbin.com/screens/2b82718a-ea68-4be0-93a1-1829bf9da6e5) 与 [Circle 练习结果](https://mobbin.com/screens/b6376625-f021-4063-a45c-61c097d747da)。前者让结果与纠错／继续形成明确层级，后者保留课程定位与逐题反馈。只借鉴“下一步清楚”和信息层级，不照搬颜色、自动及格结论或重新推翻用户版式。

## 简短教学

- **是什么**：产品迭代（product iteration）补完整使用路径；验收边界（acceptance boundary）说明证据实际证明到哪里。
- **为什么**：按钮能点、JSON 能解析、双评相同都不证明学习反馈正确；文件路径不同也可能仍共享底层字节。
- **通常怎么解决**：先核真实路径与原资料，完整备份后在隔离副本验迁移；测试程序行为、真实数据库和语义质量分别报告。界面简洁用渐进展开，不削减原材料。
- **下次怎么描述**：“沿学习 → 检验 → 反馈 → 复习评审，按价值排序，分别验证代码、数据保全和语义；请不要把已有功能再次当新增，也不要为了绿色测试牺牲质量。”
