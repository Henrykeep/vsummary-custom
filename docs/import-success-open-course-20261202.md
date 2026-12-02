# 导入成功页「打开刚导入的课程」入口核验记录

日期：2026-12-02  
对应路线图：`docs/cookie-next-iteration-20261122.md` → **R5**（“导入成功页另补『打开刚导入的课程』，这是比增加新手教程更小、更直接的流程完善。”）  
结论：**入口已经存在并已接线、已有单测覆盖，本轮无需改代码。**

---

## 1. 现状确认（本来就有）

- 成功页底部操作区已有次级按钮 **「打开刚导入的课程」**（系列导入）或 **「打开刚导入的视频」**（单视频导入）。
  - 组件：`src/frontend/src/local-features/workspace/ui/WorkspaceImportModal.jsx:1000-1005`
  - 显示条件：`onOpenImportedContent` 存在且 `preview.target.seriesId / videoId` 有值。
  - 目标来源：导入结果写入 `setPreview({ target: ... })`（`WorkspaceImportModal.jsx:489-493`）。
- 成功页在单视频导入且存在下载/生成回调时，会进入 follow-up 分支，并在 `WorkspaceImportModal.jsx:908-911` 提供 **「打开刚导入的视频」**；多视频系列导入与超星课程导入则走底部 **「打开刚导入的课程」**。
- 实际接线：
  - `LocalPanels.jsx:66` 将 `onOpenImportedContent` 传入弹窗；
  - `WorkspacePage.jsx:1706` 将其接到 `openSavedContent(...)`，按 `series-overview` / `overview` 打开刚导入内容。
- 引入提交：`6c0db77 feat: checkpoint cookie learning workspace and r30 reliability work`。

## 2. 已有测试覆盖

| 测试 | 覆盖点 |
| --- | --- |
| `tests/frontend/workspace-import-modal.test.jsx:325` “offers the exact newly imported course without importing it again” | 超星导入成功后按钮可见，点击只调用 `onOpenImportedContent({ seriesId })` 一次，不重复导入 |
| `tests/frontend/workspace-import-modal.test.jsx:333` “…names its original series” | 单视频导入后按钮命名原始系列，导航被拒绝时保留目标 |
| `tests/frontend/workspace-import-autopilot.test.jsx:148` | follow-up 流程中的「打开刚导入的视频」入口 |

## 3. 本轮验证结果

- **定向 vitest**：`workspace-import-modal.test.jsx` + `workspace-import-autopilot.test.jsx`
  - `Test Files 2 passed (2)`，`Tests 28 passed (28)`。
- **构建**：`npm run build` 成功；主入口 `assets/index-Di6HRJiS.js` 为 488.17 kB（< 500 kB 边界）。
- **发布**：生产构建由 `vite preview` 发布到 `http://127.0.0.1:4173/`，首页返回 200。
  - 说明：同一时间 `/api/health` 因本地后端 `127.0.0.1:8001` 未运行而返回 500；本次截图用 Playwright 路由拦截 `POST /api/import/linked/preview` 与 `POST /api/import/linked/demo-preview-token/commit` 提供导入结果，不依赖真实后端、不写入用户数据。
- **截图**（1440×960，无 console/page error）：
  - `D:\event\vsummary\.cache\mobbin-learning-view-explore\live-4173-import-success-open-course.png`
  - 画面为「添加系列」成功页：绿色成功卡片「共 2 个视频 · 已导入」，底部依次为「继续添加 / 打开刚导入的课程 / 完成」。

## 4. 行为说明

- 该按钮是次级操作，不替换主操作「完成」；点击后会调用 `openSavedContent` 直接跳到刚导入系列的课程总览，弹窗本身保持打开，需用户自行「完成」关闭（与现有导航守卫一致）。
- 因此 R5 遗留项的实际状态为：**已实现、已接线、已测试**；不需要再补组件或测试。
