# cookie 跨题核对与学习导航迭代

## 开始前的真实保护

前一版单题核对已发布，但最新运行检查发现正式 API 已退出，不能再称服务在线。2026-11-22 的发布快照实际完成于 `D:\backups\vsummary\pi-v2`，全部 1,720 个指定范围文件、100,320,339 B 已独立逐文件验证字节、SHA256、独立文件身份、single-link、权限与映射；快照自身另有清单及校验文件。

独立验收报告为 `.cache\quality-tests\cookie-practice-issues-20261122-v1\release\independent-source-snapshot-verification-v2.md`，19,773 B，SHA256 `bb806b8ca9dd43af895031159fbe3a4577e5b3852b396f86d495a9fac2fd82b5`。第一次长路径失败的部分文件与原始证据保留。

这是源码、前端资源及指定证据的独立快照，不是完整冷备，不包含运行时、依赖实体、模型、媒体、浏览器 profile 或凭据，也不能据此宣称防止同一物理磁盘损坏。后续源码修改不回写这个已验收的副本。

## 本次完整产品主线

1. 跨课程的本人核对清单：状态、课程、疑问对象和保存日期筛选；真正的后续分页、空态、失效和身份隔离，不只显示首二十条。
2. 回到确切原题：绑定本人、题集、题目、来源版本、原作答或明确的未提交状态及核对记录。历史材料只读，本人意见仍可主动继续编辑，不能用后来答案替换当时证据。
3. 可恢复的学习位置：单一 URL 入口，链接只带编号与工具，不带理由、答案或快照；浏览器后退、前进与返回清单使用同一草稿确认机制。
4. 草稿保护：可靠保存必须有写后读回证明；保存中、未确认受理和未保存是不同状态。接口、存储或本人切换及 A→B→A 不接纳旧请求。

这四项已落地到候选源码并完成下述离线、契约和隔离浏览器验证，但尚未部署到正式服务。原有暖纸、书架、中性色和胶囊导航保留；清单用一致行结构、细分隔线、留白和总览／详情分层，不复制广告、XP、大块红绿成绩卡或展开三角。本次实际 Mobbin 查询仅返回 All saved，所有屏幕、流程和区块数量为零，没有可读取的已保存案例；不能据此宣称看过或采用了 Mobbin 案例。

## 实际修复

- 普通练习索引回显认证账号与工作区，包含空索引；新前端显式发送预期身份，验证完成前不接纳本地任务恢复或启动生成、提交、取消。接口部分、重复或无效身份参数拒绝，不从题目或缓存猜账号。
- 原题入口绑定账号、课程、课节、题集、题目、来源版本、原作答或明确的 `none`。第 21 题之后仍可直达；后来完成的作答不会让旧快照多出当时未显示的参考回答或评阅。
- 浏览器历史使用本实例登记过的 key/index 台账，不信任任意 history state，不猜未知历史距离。后退、前进、连续跳转、StrictMode、卸载、账号及接口 A→B→A 都重新核对当前上下文与草稿权限。
- 旧提交回执只清除仍匹配冻结理由及操作的草稿，不擦掉另一窗口保存的新稿，也不改另一笔提交的 UUID/payload。写前第二次读取比较完整本地记录，冲突时不覆盖、保留原提交，可再次只读检查并合并。此为乐观冲突检测，不是跨进程原子锁。
- 日期筛选标签显示实际已应用的范围，不把取消或尚未应用的输入稿冒充当前筛选。
- 隔离浏览器模拟接口与真实契约对齐：后续依据追加事件而非覆盖初始疑问；课程的学习记录 GET 返回缺省记录对象，只有 resume 可以为空。没有放宽正式校验以迁就测试。

## 本轮请求调度与设置一致性修复（2026-11-23）

- 学习记录首次读取原先会因初始化、选中课节和身份确认重复发送；现在首页只发一次 resume GET，首次课节只发一次课节 GET。普通重渲染不重复读取，实际课节、资源版本、已确认本人切换和真正返回首页仍会刷新。
- 同一代际的进行中学习读取合并；保存确认或重新连接需要新快照时，在旧请求之后安排一次 fresh GET，不用旧请求结果冒充写后读回。StrictMode 的第一次同步清理可阻止尚未发送的请求；旧响应和旧 finally 不能接纳数据或清除新请求的 loading。
- 初始 resume 确认本人与首个课节 GET 的本人冲突时，只在同一工作区内有界重读一次。已确认本人不匹配、错误工作区或第二次仍冲突保持明确失败，不无限重试，也不丢失原待保存 payload 和 mutation UUID。
- 模型清单等真实设置确认后，按实际 ASR provider 和运行能力读取。未打开设置的空闲首页延后 5 秒做一次发现，仍可找回重启前的活跃下载；空闲清单保鲜 60 秒，活跃下载按 1 秒检查，失败按 15 秒恢复。开关设置面板不重建进行中的轮询器，不伪造进度，不删后台下载发现。
- 设置读取和写入使用独立事件身份；begin、成功、失败和同步抛错都推进身份，任一写入尚未确认时暂停新的设置 GET。旧 GET 不能覆盖后来的保存，失败保存和未保存文本、API Key 草稿不会被轮询吞掉。
- 只拒收旧回包还不够：真实后端互斥锁只防同时写文件，不保证用户先后操作的提交顺序。因此同一本实例、同一设置类别的 PUT 按 FIFO 顺序发送，上一笔实际 settle 后才发送下一笔；失败释放队列，不中止已发送的 PUT，不同类别仍可并行，界面编辑无需等待网络。
- 八个实际设置写入口统一执行回包准入：旧成功和旧失败不更新当前界面；工作区与供应商响应只合并各自允许的实际返回字段，不再灌入旧整份 UI。入队时捕获不含文本或密钥内容的字段令牌，只有仍是当次保存的密钥草稿才清空，后来输入的新稿保持原样。
- 实际 API 的 runtime capabilities 内层是 snake_case；模型清单调度和成功保存后回读均兼容它与 camelCase。重置后按实际获准响应中的 provider 与能力读取，不用重置前的猜测值。

以上是请求数量、恢复可靠性和状态一致性优化，不是通过删减必要教学材料或降低 AI 输出质量来省钱。FIFO 只约束单实例中正常获得确认的同类请求；它不是跨标签页、跨进程的全局 CAS，也不保证网络超时后服务器是否已经提交这一未知结果。

## 本轮最新验收终态（2026-11-23）

本轮产品源码和测试已冻结；下列是修改完成后实际执行的新结果，不继承较早通过记录。学习、模型、设置和原生契约用例均包含在前端全量内，专项数量不重复相加。

| 验证 | 最新实际终态 | 证据与范围 |
| --- | --- | --- |
| 前端全量回归 | 96 文件，1,932/1,932 通过；Vitest 与启动会话均 exit 0；Vitest 187.06 秒 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\frontend-agent\all-frontend-after-performance-20261123-r2\verification.json`；731 个源码、配置、helper 和原生依赖输入前后字节与 SHA256 一致，Node/Python 二进制不变。沿用原 test include，不筛掉用例。 |
| 练习、本人核对与学习记录后端广回归 | 12 模块，380/380 通过；exit 0；unittest 37.412712 秒 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\backend-wide\backend-offline-practice-learning-history-20261123-r3\verification.json`；378 输入稳定，244 个 engine 均为内存 `sqlite://`。六项旧 clone 测试明确未选，不能称整个后端测试集通过。 |
| 学习读取调度与独立生命周期专项 | 6 文件，75/75 通过；exit 0 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\frontend-performance\learning-scheduling-r1\green-owner-2\summary.json`；11 输入稳定，含独立 25 项生命周期用例；当前 controller 为 `4A76727C8DBC5C43918FD2D973B2EBC71F3BCB5891124C5A9B035F11450FB39F`。专项是上述全量的子集。 |
| 最终模型／设置专项与相邻回归 | 56/56 专项通过，5 文件 105/105 相邻通过；两次 exit 0 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\frontend-performance\models-r1\green-settings-capability-contract-1\summary.json` 与 `green-adjacent-6\summary.json`；每次 24 输入稳定。独立只读复核最终五文件的 SHA/大小、FIFO、八个入口、草稿与真实能力字段，实际阻断为零。 |
| 隔离真实浏览器与画面 | r9 的 11/11 通过；exit 0；35.049 秒 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\browser\run-r9-result.json`；207 输入稳定，绑定最新 controller。桌面与手机两张截图均实际查看；该 fixture 不导入本地设置模块，因此设置修复由前述专项与全量验收，不能由浏览器结果替代。 |
| 加固 helper 的独立候选构建 | Workspace UI 与 App 均 exit 0 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\evidence-r2\summary.json`；231 个源码／配置输入、335 个既有发布文件前后不变，9 个实际配置列入清单；139 个新产物，共 6,478,702 B。没有替换正式资源。 |

全前端两组原生契约保留原 literal Python 测试体，通过精确二进制、参数及 SHA allowlist 执行。每组实测一个 `sqlite://` engine 与一个 `:memory:` 原生连接，守卫阻断尝试为零、fatal error 为空；Python 审计额外拒绝任何非内存 `sqlite3.connect`。HTTP 传输、模型、凭据、旧 helper 内容和写入范围受测试守卫限制；这不是操作系统全网络／文件写入追踪，也不声称任意 raw socket 均被系统级拦截。

后端广回归导入旧 review 模块时，有一次明确允许的旧 clone helper `Path.is_file()` 元数据检查；没有读取该 helper 内容、执行它或改变旧 receipt。该例外记录在最新 verification 中，不能写成“零旧路径元数据访问”。

浏览器 r9 的 page error、console error 和禁止网络请求均为零；十一例共一次明确合成 append POST，没有学习记录写、模型调用、生成、评阅或旧任务恢复。桌面／手机面板与遮罩 opacity 均为 1，transform 为 identity，三点命中均属于对话框；手机内容宽度与 clientWidth 同为 316，scrollbar 为 0px，分页控件可达。十一组临时 profile/cache 退出后均删除，并独立检查剩余为零。r8、r7 与曾近透明的 r6 截图保留，不代替 r9。

加固候选 helper 的 25 项合成静态验证另有独立报告，未与产品测试数相加；ValidateOnly 不启动 Vite、不创建候选产物。最终 helper 为 16,221 B，SHA256 `EDF7DD49027A8703AECF8167C237025E9E86FFF61BFC4E1A8C08FF5520B8C6FA`。构建仍有既有 Browserslist、未使用 import 和大 chunk 提示；本轮减少了可复现的重复请求，但没有声称完成首屏性能实测，也没有提高 warning 阈值冒充性能优化。

## 本轮新增文件与位置

本轮没有安装、下载或移动任何依赖、运行时、SDK、模型或数据库；以下都是源码、测试 helper、证据或由已有依赖生成的候选产物，不是系统安装。历史 RED 与分阶段 GREEN 证据保留，目录大小包含它们，不冒充只有最终运行的增量。

| 新增／生成内容 | 精确位置 | 实际文件数与大小 |
| --- | --- | --- |
| 最终候选 App | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\app-r2` | 106 文件，3,585,575 B |
| 最终候选 Workspace UI 库 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\workspace-ui-r2` | 33 文件，2,893,127 B |
| 最新构建清单与日志 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\evidence-r2` | 8 文件，311,702 B |
| 最新全前端证据与守卫 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\frontend-agent\all-frontend-after-performance-20261123-r2` | 18 文件，1,444,756 B；其中六个准备 helper 共 25,640 B，不是安装包 |
| 最新后端广回归证据 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\backend-wide\backend-offline-practice-learning-history-20261123-r3` | 13 文件，278,378 B |
| 学习与设置专项全阶段证据 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\frontend-performance` | 189 文件，1,271,700 B；包含独立生命周期 RED/GREEN，设置子目录本身 151 文件、1,107,675 B，不能再重复相加 |
| r9 截图、请求账本与环境 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\browser\run-r9` | 29 文件，355,146 B；另有相邻 `browser-r9-before.json`、`browser-r9-after.json`、`browser-r9.log`、`run-r9-result.json` 四文件共 113,284 B |
| 新源码模块 | `D:\event\vsummary\src\frontend\src\local-features\workspace\model\settingsWriteLifecycle.js` | 4,909 B；产品源码，统一设置写生命周期与 FIFO |
| 学习调度回归测试 | `D:\event\vsummary\tests\frontend\workspace-learning-request-scheduling.test.jsx` | 10,502 B，11 例；不是运行时依赖 |
| 独立学习生命周期测试 | `D:\event\vsummary\tests\frontend\workspace-learning-request-lifecycle.test.jsx` | 31,602 B，25 例；不是运行时依赖 |
| 模型／设置生命周期测试 | `D:\event\vsummary\tests\frontend\workspace-model-inventory-lifecycle.test.jsx` | 58,498 B，56 例；不是运行时依赖 |

复用的执行器与现有组件：Python 3.11.18 的 `D:\event\vsummary\runtime\python.exe`（执行器文件 93,184 B，不是整个 runtime 大小）；Node.js 26.3.0 的 `C:\Program Files\nodejs\node.exe`（既有执行器 102,592,328 B）；Edge 158.0.4370.33 的 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（既有执行器 5,316,936 B，不是整个 Edge 大小）；Vite 7.3.1、Vitest 4.1.2 与 Playwright 1.61.0 均来自已有 `D:\event\vsummary\src\frontend\node_modules`。这些组件本轮新增安装大小均为零，没有为更新旧 Browserslist 提示而下载包。

临时目录为 `D:\event\vsummary\.cache\tmp`，npm 缓存为 `D:\cache\npm`；全量原生测试的 pip/uv/Python-user/HuggingFace/Torch/XDG 缓存均定向 D 盘，Python 字节码与 Node compile cache 禁用。已核对所有新产物、日志与 profile 目标在 D 盘；本轮没有在 C 盘新增安装依赖，但没有进行系统全进程写入追踪，不声称整个 C 盘毫无任何系统／既有应用变化。

最新状态必须区分：**源码修复完成、上述验证完成、候选构建完成；正式部署和服务恢复未执行。** 最后监听检查仍只有原 MySQL `127.0.0.1:63234` / PID 39656，4173、4176、8001 均无监听。本轮没有操作正式数据库、迁移、凭据、worker 或旧队列。正式部署仍需单独确认数据库写入与可能续跑任务／调用模型的范围，不能把隔离验收当作服务已经上线。

## 较早验证终态（不外推到本轮版本）

所有路径均位于 `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1`；旧失败和旧验收证据保留，新的运行使用独立 RunId。下表是较早版本的真实历史结果，只绑定各自运行的输入哈希，不当作 2026-11-23 请求调度和设置修复后的验收。

| 验证 | 实际终态 | 证据与范围 |
| --- | --- | --- |
| 前端全量回归 | 93 文件，1840/1840 通过，exit 0，200.29 秒 | `frontend-agent/all-frontend-after-cas-r1/summary.json`；712 个输入前后无增删或哈希变化。包含两组原生契约回放，不能将其项数另加到总数。 |
| 练习、本人核对与学习记录后端广回归 | 12 个模块，380/380 通过，exit 0，41.158 秒 | `backend-wide/backend-offline-practice-learning-history-20261122-r2/verification.json`；378 个输入稳定，244 次 engine 构造均为内存 `sqlite://`，HTTP、非内存数据库、模型及文件写入防线未被触发。六项会加载旧数据库 helper 的 clone 测试明确未选，不冒充整个后端测试集通过。 |
| 原生练习索引契约复验 | 72/72 通过，exit 0 | `index-contract/native-index-cas-20261122-r2/verification.json`；实际 FastAPI TestClient、内存 SQLite 与前端 API/hook 回放，10 个输入稳定。不是回执并发 hook 的验收替代。 |
| 练习索引后端专项 | 71/71 通过，exit 0 | 同一契约运行目录的 `backend-special.log`；身份验证、读取查询与 API integration，属于广回归子集。 |
| 独立前端复验 | 六套 170/170，另两套 32/32 通过 | `audit/independent-inbox-navigation-and-fixtures-audit-r2.md`；核对并发保稿、历史、索引、清单、页面与导航，不与全量项数相加。 |
| 真实浏览器行为与已测画面 | r7 的 9/9 通过，exit 0，35.5 秒 | `browser/run-r7-result.json`；207 个输入前后不变，实际 Edge。桌面 1440×960、手机 390×844 均查看截图并读取 opacity/transform/多点命中测试。 |
| 独立候选构建 | UI 库与 App 均 exit 0 | `build/evidence-r1/summary.json`；227 个源码输入、335 个既有发布文件均不变，未替换发布目录。 |

浏览器覆盖第二页第 25 题直达、返回筛选和焦点、真实后退／前进、reload/StrictMode、历史快照不泄露后来答案、保存失败保留编辑、真实延迟的合成提交回执、身份 A→B→A、失效游标显式重载与手机无横溢／隐藏滚动条／底部分页可达。

浏览器所有网络均被限制为隔离 Vite 的非 API GET；没有转发正式 API、模型或数据库请求。九项共只有一次明确测试的合成 append POST，没有生成、评阅、旧任务恢复或学习记录写请求；页面错误、console error、禁用网络请求均为零。它使用合成资料与内存存储，不等于实际生产数据库、多标签页共享持久化、所有屏幕宽度或真实模型质量均已验收。

r6 手机截图虽然行为测试通过，但拍摄时整个对话框近透明，未被接受为视觉通过。r7 复用正式 App 的 `MotionConfig reducedMotion="user"` 并等待面板与遮罩 opacity 1、变换为 identity、三点命中属于对话框后截图，实测背景不再穿字。没有以任意 sleep、动画 mock 或提高 z-index 掩盖问题；保留原异常截图。

## 较早候选构建与组件位置

本次复用现有 Node.js 26.3.0、Python 3.11.18、Vite 7.3.1、Edge 158.0.4370.33，没有安装或下载任何新组件。

| 名称 | 用途与属性 | 精确位置与本次新增大小 |
| --- | --- | --- |
| 候选 App 产物 | 由现有依赖生成，不是新安装；106 个文件 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\app-r1`，3,578,234 B |
| 候选 Workspace UI 库 | 可复用组件库构建产物；33 个文件 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\workspace-ui-r1`，2,891,521 B |
| 构建清单与日志 | 源码、旧发布资源及产物逐项 SHA256；8 个文件 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\build\evidence-r1`，309,021 B |
| r7 浏览器证据 | 截图、画面指标、请求账本与环境；23 个文件 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\browser\run-r7`，351,794 B |
| 后端广回归证据 | 一次性防护 helper、日志与逐项清单；7 个文件 | `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\backend-wide\backend-offline-practice-learning-history-20261122-r2`，269,536 B；其中 helper 10,990 B，不是安装的依赖 |
| 浏览器临时 profile/cache | 每项测试在独立 D: 子目录，退出后删除 | 位于对应 `browser/run-r7/<test>/browser-profile` 与 `browser-cache`；全部已验证不存在，环境记录保存删除前大小 |

新增 helper `D:\event\vsummary\tools\test_cookie_inbox_candidate.ps1` 拒绝覆写既有目标、检查 D: 完整路径与 reparse 祖先，再串行构建到新目录。不运行 `npm run build`，因为它会覆盖组件库与 App 的默认 dist。构建依然有旧 Browserslist 提示、未使用 import 与大 chunk 提示；不能把 warning 阈值调大冒充性能优化，首屏性能仍须实际测量。

现有 `D:\event\vsummary\src\frontend\scripts\verify-workspace-ui-boundary.mjs` 已用既有 Node 执行，exit 0。它只读 AST 检查组件库的导入边界，不替代构建、功能测试或运行时验收。

## 服务状态与恢复边界

最后一次运行状态检查：原 API PID 38404 已不存在，4173/8001 无监听；原 MySQL 实例仍在运行。日志和有限 Windows 事件中未找到可归因的退出栈，所以退出原因未知，没有声称崩溃已修好或服务已恢复。

常规入口会迁移、引导 Workspace、启动 worker/outbox，可能认领旧任务及调用模型；部分 GET 也会生成 preview、插入 Artifact、初始化配置或物化缓存。因此不以“只发 GET”或“跳过迁移”替代隔离边界，不运行常规启动命令，不偷偷搭临时桥接。完整恢复需要独立部署阶段，明确正式数据库连接、写入、迁移及旧任务权限后再受控验证。

只读诊断报告：`service-audit/service-exit-and-safe-startup-readonly-r1.md` 与 `audit/independent-frozen-readonly-route-risk-audit-r1.md`。本次未连接正式 SQL、读取或解密 DPAPI 凭据、启动 API、停止或重启数据库、改动旧发布 helper、快照或 receipt。

## 验证与磁盘边界

没有安装新依赖、运行时或模型。复用 `D:\event\vsummary\runtime\python.exe`、项目现有 Node 依赖和既有 `C:\Program Files\nodejs\node.exe`；后者是既有组件，不是本次新增或移动。

新测试输出放在 `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1`，临时目录为 `D:\event\vsummary\.cache\tmp`，npm 缓存为 `D:\cache\npm`。离线验证只用合成资料、Mock/Fake 与独立内存数据库，不调用真实产品模型、不补跑旧任务、不操作正式数据库、不重启正式服务。候选构建只写上述独立 D 盘目标，验证通过也不自动替换正式资源。

## 质量原则

清单仅缩短预览，不删原题或材料。本人“已确认”不是系统判定答案正确，也不改成绩或复习资格。游标分页固定首屏时间边界，但状态成员随实际后续处理变化，不能冒充跨请求冻结快照。

后续的学习证据时间线、完整备份向导、阅读快照投影和首屏实测性能仍属于整体路线，不因这次主线而取消。

## 2026-11-23 独立正式部署阶段

用户随后明确授权“部署”，已完成独立的正式本地发布。此前“未部署/未操作正式数据库”的描述属于各自旧验证阶段，保留为历史边界，不再代表当前服务状态。

当前 API PID 19148 正常监听 `http://127.0.0.1:4173`；原 MySQL PID 39656/63234 未停止或重启。真实 schema 已是 `0030_practice_issues`，无需升级 DDL。先完成受限 D 盘逻辑 SQL/配置/源码/旧前端备份，再发布候选 App；正式共 106 个候选文件和 242 个旧兼容哈希资源，旧 App 单独保留。

正式 HTTP 29 项 PASS/exit 0；真实 Edge 桌面/手机 4 项 PASS/exit 0，最终帧四张截图实际查看；26 个存储位置全在 D。没有为本次部署发起新 AI 生成/评阅、主动重试旧失败任务或安装依赖。服务正常启用后台 worker，不以只发 GET 声称生命周期无副作用。备份与后续校验是时间点逻辑备份和 schema/行数/队列稳定，不外推为全行内容哈希、物理/全媒体备份或恢复演练。

私密 cnf 已删除；工具安全策略拒绝本轮递归清理命令，六个浏览器临时目录约 35.2 MB 仍明确保留在新 D 盘 release 下，浏览器进程已退出。没有声称清理成功，也未换工具绕过。

完整部署、组件位置、大小、限制与教学见 `D:\event\vsummary\docs\cookie-deployment-20261123.md`；执行证据见 `D:\event\vsummary\.cache\quality-tests\cookie-practice-inbox-20261122-v1\release\deployment-20261123-r1`。已验收产品源码和原验证回执保持不变。
