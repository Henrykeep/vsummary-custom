# P1 可返回、可分享的学习位置 — 实现与验收记录

日期：2026-12-02

## 1. 背景与目标

对照 `docs/cookie-practice-issues-and-roadmap-20261122.md` 中 P1「可返回、可分享的学习位置」：
- 在现有 `workspaceLocation.js` 与 `useWorkspaceLocationNavigation.js` 的 URL 导航层基础上，补齐个人笔记（`note`）和非疑问练习记录（`practice_record`）的可定位分享参数，覆盖课程、课节、学习工具、笔记、练习记录与练习疑问记录。
- 保证浏览器前进/后退回到上一个真实学习位置而不是退出应用。
- 完整复用现有 `useWorkspaceNavigationGuard` + `WorkspacePage.requestNavigation` 的未保存修改守卫，不新增第二套互相冲突的确认机制。
- 提供一键「复制链接」入口、清晰的已删除/失效记录空态以及严格的跨课程作用域隔离。

## 2. URL 参数契约

由 `src/frontend/packages/workspace-ui/src/workspace/model/workspaceLocation.js` 统一读写和校验：

| 位置类型 | URL 参数 | 校验约束 |
| --- | --- | --- |
| 课程库首页 | `?view=library` | 不允许混用 `series`/`video`/`tool`/`note`/`practice_*` |
| 练习疑问收件箱 | `?view=practice-issues` | 同上 |
| 课程级工具 | `?series=<seriesId>&tool=<seriesTool>` | `tool` 属于 `SERIES_TOOLS` |
| 课节级工具 | `?series=<seriesId>&video=<videoId>&tool=<videoTool>` | `tool` 属于 `VIDEO_TOOLS` |
| 课节个人笔记详情 | `?series=<seriesId>&video=<videoId>&tool=notes&note=<noteId>` | 仅限 `tool=notes` 且带 `videoId`；`noteId` 非空、无空白/控制字符、≤128 字符；禁止与 `practice_record`/`practice_*` 混用 |
| 课节练习记录 | `?series=<seriesId>&video=<videoId>&tool=practice&practice_record=<uuid>` | 仅限 `tool=practice` 且带 `videoId`；严格 UUID 校验；禁止与 `note`/`practice_*` 混用 |
| 练习疑问精确追溯 | `?series=<seriesId>&video=<videoId>&tool=practice&practice_set=...&practice_question=...&practice_attempt=...&practice_source=...&practice_issue=...&practice_mode=history` | 保持既有 6 字段严格校验不变，绝不静默降级或替换题目 |

所有可分享链接均通过 `buildShareableWorkspaceLocation(window.location.href, target)` 生成，仅包含资源标识，绝不泄露账号、草稿正文或私有文本。

## 3. 核心改动清单

- `src/frontend/packages/workspace-ui/src/workspace/model/workspaceLocation.js`
  - 扩展 `readWorkspaceLocation` / `writeWorkspaceLocation` / `workspaceLocationKey` 支持 `note` 与 `practice_record` 并增加互斥与重复参数校验。
  - 新增 `buildShareableWorkspaceLocation`。
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspaceNotesView.jsx`
  - 新增 `onSelectedNoteChange` / `onDismissMissingNote` 回调，将打开笔记详情、返回列表、新建、删除与 URL 同步。
  - 支持 `readingTarget.clearNote`（浏览器后退从笔记详情回到列表），避免重复弹窗。
  - 当链接指向的笔记已删除或不属于当前课节时，展示清晰空态卡片（「这条笔记已删除或不在当前课节」+「返回笔记列表」），不打开其他笔记或写入内容。
  - 校验 `readingTarget.seriesId` / `videoId` 防止跨课程串写。
- `src/frontend/packages/workspace-ui/src/workspace/model/useVideoPractice.js`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx`
  - 支持 `linkedRecordId` 精确打开指定练习记录；当记录已删除或不属于当前课节时，不静默回退到其他题集，展示清晰空态卡片（「这条练习记录已删除或不在当前课节」+「查看当前课节练习」）。
  - 切换练习记录时回调 `onSelectedSetChange` 同步 URL，并通过 `onActiveSetChange` 供一键复制链接包含当前练习记录编号（且不在切入练习页时产生多余历史记录导致后退死循环）。
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceReadingPane.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoScopePane.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx`
  - 维护作用域受限的 `selectedNoteLocation` / `selectedPracticeRecordLocation`，仅当 `identity`、`seriesId`、`videoId` 严格匹配当前课节时生效。
  - 扩展 `locationTarget` 与 `applyLocation` 处理笔记与练习记录的前进/后退。
  - 在专注模式顶栏操作区增加克制 ghost 样式的「复制链接」按钮。
- `tests/frontend/workspace-location-navigation.test.jsx`
- `tests/frontend/workspace-location-sharing.test.jsx`

## 4. 验收情况

- **复制链接直达**：单测与集成测试验证 `?series=...&video=...&tool=notes&note=...`、`?series=...&video=...&tool=practice&practice_record=...` 与「复制链接」按钮均可准确打开与复制目标位置。
- **浏览器后退/前进与草稿守卫**：验证「笔记详情 → 笔记列表 → 其他工具」的前进/后退均在应用内完成；编辑态存在未保存草稿时触发既有「离开未保存的编辑？」确认框，取消后草稿和 URL 保持不变，确认后正常返回。
- **失效/已删除记录空态**：验证已删除笔记、已删除练习记录、已删除课程/课节及非法参数均给出明确空态或提示，且不自动替换题目或发起生成。
- **跨课程隔离**：验证 A 课程笔记链接在 B 课程作用域下不会打开或写入 B 课程，从 B 课程打开 A 课程链接会严格切换到 A 课程后再执行写入。
- **自动化测试**：`npm run verify:workspace-ui-boundary` 通过；前端全量 Vitest `145/145` 文件、`2745/2745` 用例全部通过（0 失败）。

## 5. 未覆盖项与后续说明

- 分屏模式（`split`）下顶栏不重复展示单面板「复制链接」按钮，地址栏仍随当前聚焦面板同步更新，可直接从浏览器地址栏复制。
- 本次不修改后端接口，所有校验与状态恢复均基于前端 URL 导航层和现有后端读取接口完成。
