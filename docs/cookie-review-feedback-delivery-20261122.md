# cookie 复核意见对照：最终交付与下一优先级

这是软件产品体验与教育技术优化。专业目标不是「多做几个按钮」，而是判断可靠、学习迁移与延迟保持：判得准，换情景会用，过几天还记得。

## 本轮实际交付

- 2026-11-22 08:41:24（Asia/Shanghai）已原子发布，地址 `http://127.0.0.1:4173/`，入口 `/assets/index-CGb0w-v5.js`。
- 新增答案级「复核意见对照」：默认一句具体原因；展开逐点评阅分歧、本人原话、两方意见、题面条件、课程摘录与合法时间出处。
- 严格绑定原／校验后记录与发布成绩，保留合法 0 分和长意见；待复核、失败、未知、历史与错配不恢复候选分，不平均或取两次较低分。
- 保留用户暖中性色与阅读纸布局；代码换行、公式局部滚动，320／390／1440 页面不横向溢出；Escape 收起并回焦。
- 不新调用模型，不减少输入材料；纯展开不发请求。优化根据证据和真实效果决定，不因一次主观否决直接撤回，也不为省钱牺牲质量。

源码、实现依据、全部边界见 `D:\event\vsummary\docs\cookie-review-feedback-20261122.md`。关键实现为 `practiceGradingReview.js`、`PracticeGradingReview.jsx`、`practiceGradingReview.css`，在既有 `WorkspacePracticeView.jsx` 集成。两份新前端测试及 4 个追加隔离 E2E 一起保留。

## 验收口径

- 全量前端 76 文件／1088 测试通过；新 model106、组件25及邻接38均是其中子集，不能重复相加。边界检查通过，两种候选构建通过。
- 实际 Python 验证器／公共题目输出 → 实际 JS adapter 的 15 个合成契约通过，0 SQL／0 AI。独立 26 个内存反馈反例通过，不混称模型准确率。
- 新隔离 Edge 4／4通过；合格图5张，0业务写请求／模型请求／pageError。236 GET、20 本地模拟启动 POST、2 本地模拟出处返回记位 PUT 如实分开；纯卡片展合0新增请求。
- 正式 HTTP18项通过、22 GET／HEAD；实时任务延迟1项未覆盖。主包819,047 B，实传gzip237,082 B，减少71.054%，解码字节相同；HEAD／ETag／Range通过。
- 正式 UI38项通过、135 GET／HEAD。6次预期背景POST发送前拦截，非策略网络失败、异常业务写、生成、外域、HTTP4xx／5xx、pageError为0，独立Edge已关闭。
- 正式 smoke **未覆盖新卡的生产评分资料**，也未测试保存／出题／重排／导出／会话恢复。新卡证据来自隔离已存合成记录；程序通过不证明模型语义正确。
- 08:43:23最后生产SELECT-only核对：45表与前态一致，原42业务表及204条Blob引用与receipt一致，两阅读偏好表空、usage95、未终止任务0。API9116、MySQL listener39656未重启。

## 新增内容、位置与大小

**依赖、运行时安装、字体、模型下载、系统服务新增：0。** 无包安装命令；所有主动新增产物在D。既有C Node26.3／Edge158未安装、搬迁；Python3.11.18／MySQL8.4.13及node_modules复用既有项目位置。

2026-11-22 08:59:08位置清单26项全部扫描完成：
`D:\event\vsummary\.cache\quality-tests\cookie-review-feedback-20261122\artifact-location-inventory-review-r2.json`。

| 名称 | 必需性与用途 | 确切路径 | 文件数／字节数 |
| --- | --- | --- | --- |
| local候选前端 | 构建验证，可重建 | `D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\local` | 103／3,414,793 B |
| workspace-ui候选 | 共用UI构建验证，可重建 | `D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\workspace-ui` | 31／2,687,009 B |
| 发布前前端副本 | 可选回退，不是依赖 | `D:\event\vsummary\.cache\build\cookie-review-feedback-20261122\frontend-before` | 189／8,005,051 B |
| 正式前端 | 服务当前需要，包含旧资源 | `D:\event\vsummary\src\frontend\dist` | 219／9,623,238 B |
| 测试／临时／浏览器资料 | 可重建验收证据及缓存 | `D:\event\vsummary\.cache\quality-tests\cookie-review-feedback-20261122` | 508／26,537,043 B，统计排除本轮正在写出的inventory及stdout |
| 截图及指标 | 可选视觉证据，包括失败诊断 | `D:\event\vsummary\.cache\ui-ref\cookie-review-feedback-20261122` | 24／1,577,799 B |
| 本轮独立源码／证据／前端快照 | 可选恢复参考，不是冷库或异机备份 | `D:\backups\vsummary\release-review-feedback-20261122` | 1374／34,054,660 B |

主项目Node编译缓存为 `D:\event\vsummary\.cache\node-compile`，隔离Edge runner另用 `D:\cache\node-compile`，npm缓存 `D:\cache\npm`；TEMP／TMP在本轮report的 `temp`、`browser-temp`及 `deployed-review-browser-temp`，浏览器下载缓存配置 `D:\cache\playwright`。它们不是本轮工具安装，其既有总量不当作新增量。

位置清单还逐项列出8个辅助脚本与6个实现／测试文件的用途、字节及父子关系，旧组件元数据保留原观测时间。各目录有重叠，不能简单相加；统计是逻辑文件总字节，不是分配空间／净新增量／原子文件系统快照。

没有整盘C扫描或整机零写证明；Windows、Codex或既有程序仍可能产生小文件。全局 `C:\Users\zhish\.codex\AGENTS.md` 已有磁盘及位置／大小报告规则，本轮未改。C与D是同物理设备，同盘快照不能防整盘故障。

## 证据保全

- 成功快照为08:54:43，manifest `release-review.json`原样文件SHA256为 `3da48c084a72ccad39ca5c186e9fa16c1f8e76f2fe4584eddb8ea422db6c8ada`。原业务源码及UI冻结一致；不包含数据库、模型、运行时、node_modules或明文凭据。
- 快照完成后的R2位置辅助脚本、位置JSON及本文在工作区另存，不倒写旧manifest，也不冒称快照含未来文件。快照stdout与首次失败stdout留在原report目录，未拷进快照。
- UI冻结 `grading-review-ui-freeze-r4.json`与独立大小附录保持原SHA，旧报告不覆盖；归档首次遇长路径停止，后改为只枚举必要顶层报告再成功。
- 长路径统计逐项重核祖先、拒绝链接／重定向／硬链接和不合法子名；有界静止目录测量仍不保证恶意并发置换免疫。未修改Windows设置或移动旧文件。

## 下一步真正值得做

1. **P0 语义校准：** 人工审核11组成对草案后固定版本，检验缺证据／明确反例、缺失／明确前提、等价解法与共同误判，分别报误扣／误放／待复核。现有程序测试、双评一致不能替代；本轮不追加已用完的远程模型预算。
2. **P1 变式前后思路对照：** 变式生成和原作答关联已经有，新增价值是看到原解释、新情景解释及补足的条件或步骤；不比较不同题的总分，不伪称掌握率。
3. **P1 延迟保持：** 现有到期队列只认weak，答对进入consolidated后不再算到期。增加用户自愿的答对题巩固与透明日期建议，检验几天后还能不能独立解释，保留人工改期。

继续做界面时借鉴已实际查看的Mobbin Circle／Babbel信息层级，保留用户新版风格；不为了装饰添加排行榜、徽章、巨型图谱或并行清单。

## 简短教学

- **是什么：** 产品体验／教育技术中的可解释反馈（explainable feedback）与学习效果验证。用白话说：告诉你哪里意见不同，再检验会不会用、记不记得。
- **为什么：** 总分相同不代表逐点相同，当次答对不代表几天后还记得，两次AI一致也可能一起错。
- **通常怎么做：** 先绑定完整证据与版本、用人工标准核语义，再换情景和隔天检验；详细材料按需展开而非截断。
- **下次怎么描述：** 「按判得准、能举一反三、长期记住优化，候选意见别当正式成绩，已有功能不要重新包装成新增。」
