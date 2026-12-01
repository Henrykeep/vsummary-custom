# cookie 继续完善：复核反馈可解释性

上一轮已完成部署、原资料保全和窄屏修正。本轮继续完整学习链，不把已经存在的逐点评分／可信薄弱点守卫重新包装成新功能。

## 本轮目标与验收

- [x] 从答案级结构化复核记录生成具体原因与逐点差异，不解析中文反馈猜测状态。
- [x] 默认一行原因加简短说明，展开已有初评／独立复评意见、本人原话、课程摘录及提取的题面条件；沿用用户暖色阅读纸界面。
- [x] 区分候选意见、字面可追溯和最终成绩；双评一致不证明正确。失败、缺失、未知、版本不匹配和历史资料不恢复当前分值。
- [x] 不依赖正式公共题目不存在的 rubric，使用服务器规范化的答案级 rubric 行配对；重复／其他题号不强行关联。
- [x] 纯卡片展开／折叠不新增 HTTP／评分／生成／保存或 AI 请求；选择题、未作答和无双评的旧版本不伪造独立复评。全应用背景请求和出处阅读记位另计。
- [x] 定向模型／界面测试、全量前端、边界、真实 Edge 几何／键盘／请求闸门通过，候选构建后原子发布前端，API／DB 不重启。
- [x] 不改生产资料；SELECT-only 后态核对原表／Blob 引用与 usage，不覆盖上一轮清单。独立源码／证据快照按下述显式 D 目标保存，不另做冷数据库备份。

## 质量对照的边界

成对语义案例本轮先写为代理草案，等待人工审核，不冒称人工金标准。不使用已用完的 20 次模型预算追加远程调用，不改旧 gold、响应或评测门来刷绿。原有短题生成、共同误判和 ROS 三态风险仍明确保留。

## 磁盘位置

新增依赖、模型、字体与系统安装均不需要。复用既有 D 项目 Python／MySQL、前端 node_modules 和既有 C Node／Edge，不搬迁旧程序。

- 测试／日志／只读核验／浏览器 profile：`D:\event\vsummary\.cache\quality-tests\cookie-review-feedback-20261122`。
- 新截图：`D:\event\vsummary\.cache\ui-ref\cookie-review-feedback-20261122`。
- workspace-ui 与 local 候选：`D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\workspace-ui` 和 `D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\local`。
- 当前命令临时目录、Node 编译和 npm 缓存分别在项目本轮 `temp`、项目 `.cache\node-compile` 和 `D:\cache\npm`；不运行包安装命令。
- 发布前独立旧前端快照：`D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\frontend-before`。
- 本轮源码／文档／验收补充快照：`D:\backups\vsummary\release-review-feedback-20261122`，不包含运行数据库或明文凭据；原冷备及补充清单不改。

最终名称、用途、版本（适用时）、路径、大小、时间点及包含关系另写本轮位置清单。目录总量不当作本轮新增量，既有 C 程序不冒称本轮安装；不扩大成整盘零写结论。

## 已发布的具体改进

2026-11-22 08:41:24（Asia/Shanghai）前端发布至 `http://127.0.0.1:4173/`，入口从 `/assets/index-ggmp133G.js` 切换为 `/assets/index-CGb0w-v5.js`。API PID 9116 与 MySQL listener PID 39656 保持原进程，不重启、不迁移 schema、不调用远程模型。

- 默认只说关键原因，例如「2 个要点的评分意见不同，暂不确认分数」；完整声明放展开顶部，避免用大警告块挤占阅读。
- 每个评分点顺序展示初评与独立复核，不平均、不取最低、不从理由文本推导成绩；`3+3` 对 `2+4` 即使总分同为 6，也显示两个逐点分歧。
- 候选数值必须标「评阅意见」。来源版本、题号、规范化评分行、两个原／校验后记录、逐点整数分及发布成绩不一致就不显示候选值。
- 原始 grounding 的类型、允许值、数组全部元素和长度都检查；合法 `supported → insufficient` 降级保留，不能用非法原记录或来源升级拼出可信意见。
- 0 分仍须绑定原始作答引文；原话被清空、伪造或类型错误不通过。评阅文字也绑定原记录；后端真实的「课程依据待复核」前缀和长原意见完整保留，不截断。
- 出处只使用保存的校验后摘录，时间与课程／视频关联合法才可跳转；明确非视频目标不生成可点链接。没有时间仍展示摘录，不编造定位。
- 长代码换行，数学公式只在自身区域滚动，页面不横向变宽；Escape 收起后焦点回到触发按钮。没有新增滚动条样式或大三角图标，不修改共享折叠控件。

关键文件：

| 文件 | 用途 |
| --- | --- |
| `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\practiceGradingReview.js` | 保存的逐点意见展示适配器，不修改原结果 |
| `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\PracticeGradingReview.jsx` | 原话／意见／条件／出处的渐进展开 |
| `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\practiceGradingReview.css` | 仅该区域的窄屏和长内容样式 |
| `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspacePracticeView.jsx` | 放在「你的回答」之后，原成绩及业务动作守卫保留 |
| `D:\event\vsummary\tests\frontend\workspace-practice-grading-review-model.test.js` | 严格绑定及负面对照 |
| `D:\event\vsummary\tests\frontend\workspace-practice-grading-review.test.jsx` | 真实适配器／Markdown／键盘与原守卫测试 |
| `D:\event\vsummary\src\frontend\tests\e2e\workspace-app.spec.js` | 仅追加 4 个隔离已存记录场景，不改变旧 124 项 |

## 本轮验证与限制

所有证据位于 `D:\event\vsummary\.cache\quality-tests\cookie-review-feedback-20261122`，旧报告和失败诊断未覆盖。

- 全量前端：76 文件／1088 测试通过，`frontend-review-full-r1.log`。其中新 model 106 项、组件 25 项；组件加 38 项邻接为 63 项。这些都是全量中的子集，不能再相加。边界检查退出 0。
- 真实 Python `validate_grades` 和正式 `_public_question` 生成的 15 个合成契约，经实际 JS adapter 全部通过，`backend-review-contract-acceptance-r3.json`；0 SQL、0 AI、未启动 HTTP。R1 工具关闭时的依赖扫描竞态诊断保留；R2／R3 在辅助 SSR 禁用扫描后干净结束，应用配置未改。
- 独立只读内存反例复审 26／26，覆盖原反馈毒值、伪造校验后意见、2000／2001 Unicode 长度、合法长诊断及历史非计分。它不是 Vitest 计数或真实模型验收。
- 新隔离 Edge：4／4，15.3 秒，`grading-review-edge-r4.json`，1440／390／320、深色、0 分、缺复核、失败、无定位、选择题、未作答、Escape 回焦。R1–R3 是新测试入口／可变 locator／阅读记位归因错误，诊断保留；未降低分数门或修改产品来刷绿。
- 卡片及 panel 宽度分别 768／358／288 px，`scrollWidth == clientWidth`；页面和 body 等于对应视口。代码区域 755／345／275 px 换行；公式 824 px 在自身区域实际滚动 `0 → 69／479／549 → 0`，未裁掉尾部。
- 合格模拟数据图 5 张共 526,418 B，指标 9 份共 37,303 B。root 与 UI agent 逐图查看。`grading-review-ui-freeze-r4.json` 的聚合空值在独立 `grading-review-ui-freeze-r4-totals.json` 补充，原清单及逐项哈希不改。
- 隔离模拟全应用共 236 GET、20 本地模拟启动 POST、2 本地模拟出处返回／退出记位 PUT；没有真实后端／模型调用。纯卡片展合新增 GET／POST／PUT 为 0；不能把源码出处跳转或全应用启动称为「所有请求仅 GET」。
- 两种候选 build 均通过。旧 188 个非入口资源按字节保留；新增 30 个资源、入口原子切换。正式 dist 219 文件／9,623,238 B，旧前端回退快照 189 文件／8,005,051 B。
- 正式 HTTP：18 项通过，22 次 GET／HEAD，`formal-review-http.json`；实时任务 SSE 延迟 1 项未覆盖，没有为此新建任务。主包实际 819,047 B，gzip 237,082 B，减少 71.054%，解码字节相同；HEAD／ETag／Range 均通过。
- 正式 UI：38 项、135 GET／HEAD，4 张新图，`deployed-review-ui-smoke-report.json`。6 次预期背景 POST 在发送前拦截；非策略网络失败／异常业务写／生成／外域／HTTP4xx、5xx／pageErrors 均为 0，owned Edge 已关闭。真实 DDS 正文 2,860 字符在三视口版本及文字 SHA 相同，阅读偏好仍 16／1.88／768／version0。
- **正式 smoke 没有练习评分资料，没有验证新卡的真实生产评分或保存。** 新卡的 UI 证据来自隔离已存合成 GET 响应；实际 Python→JS 契约也不代表模型语义正确。
- 发布前后 SELECT-only 各核对 45 表：原 42 张业务表行数／内容 SHA／列／主键与冷备 receipt 相同，两阅读偏好表仍空，204 条 Blob 引用不变，usage95、未终止任务0。后态 `source-after-review.json`；未重扫原始 Blob 字节，不冒称整盘零写。

旧 Node／Edge 路径、构建的 500 kB 提醒、Browserslist 资料较旧均如实保留。本轮不为消除警告安装工具或提高阈值，不修改未相关的后端。

归档辅助首次递归扫描报告目录，触及 Windows 长路径测试附件后停止，尚未创建快照。已改为只枚举必要的顶层报告，深层测试缓存不进源码快照；位置统计用原生长路径逐项检查，仍拒绝链接／目录重定向／硬链接，不修改 Windows 设置或移动旧文件。原失败日志保留，不能当成功归档证据。

## 下一步：按学习价值而非功能数量排序

1. **P0：人工校准语义质量。** 11 组成对草案仍需人工审核。优先「缺证据／明确反例」「缺失／明确前提」、等价解法与双方共同误判，固定标准版本后才受控实测；分别统计误扣、误放和待复核。`practice-quality-benchmark.md` 已记录的短题生成与 ROS 三态残余风险，不能用 1088 项程序测试替代。
2. **P1：变式练习前后思路对照。** 定向变式和原作答关联已有；真正缺的是「原解释、新情景解释、补足的条件或步骤」对照。按关联目标展示，不比较不同评分尺子的总分，无可靠成绩仍可核对历史解释，不自动宣称掌握。
3. **P1：答对后的延迟保持检验。** 目前到期判断只接受 `weak`，当次答对进入 `consolidated` 后不再计入到期。增加用户自愿的巩固复习与透明日期建议、人工改期，检验几天后是否仍记得；准备安排不调用 AI，明确提交新练习才调用。
4. **P2：继续收敛下一步的视觉层级。** 保留用户最新版阅读纸，首页一次突出一个下一步，精确反馈按需展开。Mobbin 借鉴本轮实际重看已有 D 缓存的 Circle／Babbel 结果页的信息层级，不声称本轮新下载案例或照搬其及格判断。

优化方案不因一次主观否决就简单撤回，也不以省钱为由缩短原材料；用完整来源、分段处理、独立验证和实际结果决定取舍，质量优先。人工标准、独立设备恢复、跨用户 DPAPI 重绑定、实际浏览器菜单缩放与实时 SSE 仍是后续边界。

## 教学关键词

- **是什么：** 属于软件产品体验与教育技术。候选判断（candidate judgment）是评阅意见，不是最终成绩；渐进披露（progressive disclosure）是先展示重点、再展开细节。
- **为什么：** 两个评阅总分相同也可能逐点不同，甚至一起误判。找到引用只证明能追溯，不证明推导有理。
- **通常怎么解决：** 按题号／版本／每个评分点绑定记录，分别验证程序契约和语义；长内容按需展开，不裁课程材料。
- **下次怎么描述：** 「请展示逐点分歧及所用前提，候选意见不要当正式成绩；再检验换情景会不会用、过几天还记不记得。」
