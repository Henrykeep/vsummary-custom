# Cookie 阅读页：把阅读操作条移到正文下方

日期：2026-11-24  
范围：`D:\event\vsummary` 前端学习工作区  
正式服务：`http://127.0.0.1:4173`

## 问题

AI 概括、原文和笔记页顶部原本有一整行“学习同步状态 + 摘录 + 阅读设置 + ? + 标记已学完”。
这行控件把正文整体向下推，而且和标题栏形成两层顶部信息，阅读时视线需要先越过工具再进入内容。

## 方案

- 把阅读工具条从 `.workspace-reading-body` 之前移到之后，成为面板底部固定操作栏。
- 正文从课节标题栏结束处直接开始，滚动区不包含操作栏。
- 操作栏与正文之间用一条细分割线区分，保留同步状态、摘录、阅读设置、帮助和学完确认。
- 底部工具条不覆盖正文：它与滚动区是并列的 flex 项，正文高度自动扣除操作栏高度。
- 学习记录无数据时，右上角“更多阅读操作”组仍然右对齐。
- 窄屏允许状态独占第一行，操作组与“标记已学完”在第二行分列左右，避免挤压。

## 结果

正式站真实 Chromium 测量：

- 1440 × 900 AI 概括：标题栏 `45px`，正文从 `y=95` 开始；底栏 `y=839–888`，高度 `49px`。
- 底栏在滚动区之外，正文最后一行不会被操作栏覆盖。
- 分屏 AI 面板：操作组 `x=1147.8–1330`，与面板右边缘对齐；底栏高度 `41px`。
- 390 × 844：无横向溢出；底栏高度 `78.6px`，状态与操作分行但均保持在面板底部。
- 阅读设置弹层可正常打开并恢复焦点。
- 无控制台错误；视频预览请求的 `ERR_ABORTED` 仅为切换分屏时的正常取消。

## 测试

- 阅读进度/布局定向测试：`18/18 PASS`
- 全量前端测试：`107` 个文件，`2175/2175 PASS`
- 正式发布校验：`109` 个文件哈希与 MIME 全部通过
- 发布回执：`.cache\quality-tests\workspace-reading-actions-20261124\publication.json`

## 证据

- 候选构建：`.cache\quality-tests\workspace-reading-actions-20261124\app`
- 正式桌面截图：`.cache\quality-tests\workspace-reading-actions-20261124\published-ai-focus.png`
- 正式分屏截图：`.cache\quality-tests\workspace-reading-actions-20261124\published-ai-split.png`
- 正式窄屏截图：`.cache\quality-tests\workspace-reading-actions-20261124\published-ai-narrow.png`
- 正式验证：`.cache\quality-tests\workspace-reading-actions-20261124\published-verification.json`
- 全量测试日志：`.cache\quality-tests\workspace-reading-actions-20261124\frontend-test.log`
- 回退入口：`.cache\quality-tests\workspace-reading-actions-20261124\previous-index.html`

## 依赖与位置

- 本轮新增依赖：`0`。
- npm 缓存指向 `D:\event\vsummary\.cache\quality-tests\workspace-reading-actions-20261124\npm-cache`。
- 构建、测试、截图、回退产物均在 `D:\event\vsummary\.cache\quality-tests\workspace-reading-actions-20261124`。
- 正式前端产物在 `D:\event\vsummary\src\frontend\dist`。
- 没有新增 C 盘依赖或缓存，没有修改数据库，没有重启 API/MySQL。
