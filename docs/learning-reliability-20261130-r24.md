# r24 本机发布记录

本机 `http://127.0.0.1:4173/` 的前后端已经更新。实际入口是 `/assets/index-CAh8MObS.js`，发布工具逐一核验了 119 个文件。新 API 健康检查正常，数据库仍使用原数据目录和 `0030_practice_issues`，48 张表和作业计数与切换前一致。已验证的私有备份位于 `D:\backups\vsummary\learning-reliability-20261129-r24`。

桌面学习分屏将视频和控制条居中放在左侧，右侧的概括、原文和笔记可以独立滚动。手机改为视频在上、阅读在下。切换阅读工具保留播放器；从原文回看片段后，返回同一句并恢复展开状态和阅读位置。

本地 API 和作业共用模型排队机制，按服务、凭据和模型隔离。未知容量从保守值试探，持续成功后逐步放开，收到明确并发限制反馈时减少并行并退避。排队保留进度、可取消，并与等待模型返回区分。讲义正文完整接收并校验后发布；重试同一任务时复用已校验且仍匹配的步骤，未完成的结果不覆盖现有课程内容。画面证据经过校验后，可在输出未标注图片时补图。

前端全量回归 2,703 项，后端 1,667 项，均通过。发布后用实际 STM32 课程分别在 1440×900 和 390×844 以 1.5 倍速播放，切换到笔记再回概括时，播放时间持续前进。返回原句和切课场景共 12 项通过。正式页面使用模拟进度确认排队及获准发送两个状态在桌面和窄屏均可见，取消入口可操作；浏览器检查未调用付费模型或修改课程。

旧 STM32 失败涉及画面识别阶段的三次 HTTP 524，后两次未与其他模型请求重叠，没有明确的并发限流响应。一次隔离 DDS 讲义生成约 120 秒返回完整结果；内容复核仍发现部分操作步骤与引用定位需完善。这个结果不能证明同一 STM32 请求或其他模型不再超时。发布没有自动重跑旧失败任务。

证据目录：`.cache/deploy/learning-reliability-20261129-r24`。

- `frontend-publication.json`、`backend/database-before.json`、`backend/database-after.json`
- `frontend-regression-final.log`、`backend-regression-release.log`
- `video-study-layout/published-playback/checks.json`、`1440x900.png`、`390x844.png`
- `reading-return/published-r24/checks.json`、`reading-return/published-r24-safety/checks.json`
- `model-queue-browser/published/checks.json`、`live-handout/semantic-review.md`
