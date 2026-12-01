# cookie：生成内容读取恢复（A6）

## 本轮范围

修复“任务已生成成功，但前端读取某个结果失败后，其他内容也不显示或被误认为生成失败”的问题。保留用户最新的暖中性色书架/阅读版式，不改知识卡片、笔记、对话和正式服务。

## 原因

- 原完成刷新先 `Promise.all` 读取课程库与工具，然后串行读取逐字稿与 AI 概括。任一请求拒绝就终止整批刷新；调用方还静默忽略错误。
- 普通工具、逐字稿读取没有统一的视频、任务和请求身份；晚返回的读取可能覆盖新页面或新的重试。
- 重载逐字稿总选择第一章，打断正在阅读的章节。
- 工具元数据读取失败时，页面可能把已存在的逐字稿当成尚未生成，展示错误的生成入口。

## 有限的读取契约

`videoContentReadsByKey[seriesId/videoId]` 只记录当前任务的四类 GET 读取状态：`library`、`tools`、`summary`、`aiSummary`。每类有独立的 `requestId`、`status`、`error`。

- 四类读取并行启动，成功结果独立发布，不等其他 GET 完成。
- 任务完成状态和读取失败状态分开；读取失败不改生成任务的 `completed` 状态。
- 开始重新读取时保留原内容和原错误；只在当前请求真的成功后清除该类错误。
- 请求同时绑定视频、视频生成任务 ID、系列生成任务 ID、请求 ID和选择轮次。A → B → A、快速重复重试和旧任务晚返回不会覆盖当前阅读内容或局部错误。
- 课程库结果只合并目标视频，避免旧的整库快照覆盖其他视频刚更新的信息。
- 当前章节仍存在时继续留在该章节，只有该章节消失才回退第一章。
- 普通工具/逐字稿/AI 概括读取、完成刷新、工具轮询、AI 概括完成后的工具读取使用同一个只读入口。
- AI 概括存在较新的独立生成操作时，旧的通用读取不能夺走其内容/生成状态；匹配的已有内容读取也不停止该操作。
- 已确认工具元数据 `generated: false` 且可选内容 GET 返回 404 时记为不存在，不误报生成失败；500、网络错误等仍保留真实失败。

## 恢复界面

阅读工具页显示细窄的局部通知，不增加大卡片或重做布局。

- 已生成但不可读时明确写“已生成，但部分结果读取失败”。
- 逐字稿页只显示课程/工具/逐字稿相关失败；AI 概括页只显示课程/工具/概括相关失败。
- “重新读取”只重试当前页失败的 GET；不会 POST 生成、练习或评分。
- 重试期间旧错误仍可见，按钮显示“正在重新读取”。
- 已读到的逐字稿不因工具状态失败或后台重读而消失。没有内容且读取失败时，不展示让用户误点重新生成的空态。

## 文件

新增：

- `src/frontend/packages/workspace-ui/src/workspace/model/videoContentReads.js`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceContentReadNotice.jsx`
- `tests/frontend/workspace-content-read-recovery.test.jsx`

修改：

- `useWorkspaceDataEffects.js`、`useAiSummaryJob.js`：接入只读入口；视频进度订阅按任务 ID 区分。
- `workspaceReducer.js`、`workspaceState.js`：局部读取状态、过期请求保护、章节保留。
- `useWorkspaceController.js`、`workspacePageModel.js`、`WorkspaceVideoScopePane.jsx`、`WorkspaceReadingPane.jsx`：透传局部状态和只读重试。

## 验证

- 初始失败复现：6/6 用例失败。
- 第一轮绿色：读取恢复 6 + 原 AI 概括回归 37 = 43/43 通过。
- 扩充后定向回归：读取恢复 20 + AI 概括 + 思维导图读取 + 系列概览，共 4 文件、80/80 通过。
- workspace UI 模块边界检查通过。
- 全前端、隔离浏览器、正式 build/部署由根 agent 统一执行，本子任务不重启服务、不写 `dist`。

日志位于 `D:\event\vsummary\.cache\tests\cookie-content-read-*-20261121.log`。

## 磁盘与依赖

没有安装、下载或移动任何依赖。复用已有 Node.js 26.3.0（`C:\Program Files\nodejs\node.exe`）和项目 Vitest 4.1.2（`D:\event\vsummary\src\frontend\node_modules`）。当前命令临时目录指向 `D:\event\vsummary\.cache\test-temp`，npm 缓存指向 `D:\cache\npm`；新文件和日志全在 D 盘。

## 本轮关键词

- **部分成功（partial success）**：一个结果读取失败，不应该拖累其他已经读到的结果。
- **请求身份（request identity）**：用视频、任务和请求编号确认“这个返回值还属于现在这页和这次读取吗”。
- **只读重试（GET-only retry）**：重新取已经保存的结果，不等于重新调用 AI 生成，不能把二者混成一个按钮。
