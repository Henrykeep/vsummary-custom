# 练习评阅具体复核差异

## 背景

按 `docs/cookie-continuation-20261122.md` 的第 2 条，练习结果不再只显示一条“需复核”警告。评分无法确认时，页面直接列出两次评阅的具体差异：缺少哪项题干前提、哪处证据不足，以及哪条评分点与课程原文冲突，并标出差异由哪一次评阅提出。

## 数据契约

`validate_grades()` 返回的每个答案同时写入：

- `review_differences`：供结果页直接读取。
- `grading_review.review_differences`：随完整评阅审计信息持久化，供历史记录和问题上报读取。

每项差异包含 `kind`、`rubric_id`、`summary`、`observed_by`、`sources`、`citations`，并按类型附带：

| 类型 | 展示字段 | 含义 |
| --- | --- | --- |
| `missing_premise` | `required_premise`、`missing_from` | 一次评阅使用了题干中的哪个具体前提，另一次未采用 |
| `insufficient_evidence` | `evidence_gap` | 哪处原文、作答证据或整体一致性不足 |
| `rubric_conflict` | `conflicting_rubric` | 哪条评分点与课程原文或另一次给分意见冲突 |

后端继续执行原有严格复核。任一次评阅需要复核、缺少绑定当前来源版本的独立复核、复核输出无效、前提或 grounding 判断不同、逐点给分不同，都不会发布候选分。只有逐点一致且证据校验通过时才返回 `agreed` 和空差异数组。

## 页面行为

`PracticeRubricFeedback` 在“逐项评分依据”内按评分点展示差异，披露标签同时给出差异数量。每条差异显示提出方，并按类型展示所用前提、未采用方、证据缺口、涉及评分点、原文摘录和可跳转出处。

未作答的答案仍直接遮蔽整个反馈区域。旧记录没有 `review_differences` 时保持原有显示，不推断或补造差异。前端只接受已知类型、当前评分点绑定和长度有界的文本；引用必须同时匹配差异中的原文摘录、时间槽和视频信息，否则保留可读摘录但不生成跳转。候选分值不会因差异文本而显示为成绩。

## 验证

- 后端 practice 定向：499/499 通过。
- 前端本任务 rubric 定向：`workspace-practice-rubric.test.jsx` 22/22 通过。
- 当前并发树的全练习文件范围：24 个文件、847/850 通过。3 项失败都在并行任务改动的 `workspace-practice-feedback-rendering.test.jsx`，原因是该测试等待的懒加载 Markdown 容器没有渲染；这些文件与本次复核差异实现无交集，未修改。
- 后端全量：1919 项中 1918 项通过。唯一失败是 `tests/test_note_visual_prefetch.py` 的 `test_partial_failure_keeps_validated_groups_and_retry_only_misses`，期望缓存响应数为 2、实际为 1；该用例单独复跑 1/1 通过，属于并行全量中的时序抖动，与练习评阅无交集，未修改。
- 前端全量：2785/2786 通过；唯一失败是 `tests/frontend/workspace-review-conflict-freshness.test.jsx` 的固定时间期望 `is_due=false`，当前实际为 `true`。该文件属于复习队列，与本次练习评阅改动无交集，未修改。
- 生产构建：`npm run build` 退出码 0，主入口 `dist/assets/index-yK9nK2B2.js`，主样式 `dist/assets/index-0Ifgf4YX.css`，练习懒加载块 `dist/assets/WorkspacePracticeView-CEhz5hm0.js`。Vite 两个阶段均报告 `✓ built`。
- 浏览器验收：使用 4173 的生产 bundle，对练习结果读取做隔离注入，未生成题目、未提交作答、未写生产 SQL。1440×1000 与 390×844 均显示三类差异，页面无 JavaScript 错误、无横向溢出。
- 4173 使用标准 `backend.api.http.server` 启动，PID 3528；`/api/health` 返回 HTTP 200 和 `{"status":"ok"}`，真实 `/api/videos` 也返回 200。

截图与报告：

- `.cache/ui-ref/practice-review-diff-20261202/review-diff-1440.png`
- `.cache/ui-ref/practice-review-diff-20261202/review-diff-1440-detail.png`
- `.cache/ui-ref/practice-review-diff-20261202/review-diff-390.png`
- `.cache/ui-ref/practice-review-diff-20261202/review-diff-390-detail.png`
- `.cache/ui-ref/practice-review-diff-20261202/review-diff-390-conflict.png`
- `.cache/tests/practice-review-diff-20261202/review-diff-acceptance.json`

## 剩余问题

- 旧评阅记录没有保存两次评阅的差异材料，无法回溯生成具体差异；只能对新评阅或重新评阅展示。
- 差异仍来自模型评阅与程序的证据校验，不代表人工金标准已确认其语义正确。
- 当前并发树的全练习文件范围仍有上述 3 项懒加载 Markdown 测试失败，归属并行任务文件。
- 前端全量中的复习队列时间断言失败是独立问题，需要由对应模块维护者处理。
