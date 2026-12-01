# Cookie 学习工作区：第四轮顶部信息层级重构

日期：2026-11-24  
范围：`D:\event\vsummary` 前端学习工作区  
正式服务：`http://127.0.0.1:4173`

## 问题

第三轮已经把顶部高度压下来，但控件数量仍然偏多，视觉上没有真正的层级：

- 课节编号是独立方框，标题、编号、学习状态互相争抢注意力。
- “标记学完”、导出、字幕设置、专注/分屏并排，形成一排同等权重的按钮。
- 全局工具栏保留了六个并列图标，低频入口和搜索、AI 助手混在一起。
- 窄屏第二行会把 `⋯` 留在左边，把“专注/分屏”推到最右边，视线上被拉散。

## 方案

- 标题区统一为轻量文本层级：`01 | 课程标题`，取消方框编号。
- 学习状态移到标题旁，只保留一个 check ring 和“学完”，完整状态说明留在无障碍树中。
- 导出与“字幕设置”收进课节级 `⋯` 菜单，不再与高频操作抢位置。
- “专注/分屏”改为无图标的紧凑分段控件，只表达布局状态。
- 全局工具栏从六个入口收敛为三个：搜索、AI 助手、更多应用操作。
- “更多应用操作”菜单统一收纳复习安排、摘录与书签、本人核对清单、处理任务、用量统计、设置。
- 窄屏下把 `⋯` 和“专注/分屏”放在右侧同一组，不再左右分散。
- 菜单仍支持键盘导航、Escape 关闭和焦点恢复；异常与待同步提示不隐藏。

## 结果

在真实 Chromium 中验证正式站：

- 1440 × 900：课节标题栏高度 `45px`，内容从 `y=95` 开始；标题与“学完”在左，`⋯ + 专注/分屏` 在右。
- 课节菜单只保留“视频导出”“字幕设置”两项；字幕设置弹层可打开并恢复焦点。
- 全局“更多应用操作”包含 6 个入口，均可正常打开。
- 分屏模式不再显示课节级 `⋯`，两个面板独立工作。
- 1024px 分屏无横向溢出。
- 390 × 844：`⋯` 与“专注/分屏”同排，间距 `8px`，无横向溢出。
- 无控制台错误；切换布局时视频预览请求的 `ERR_ABORTED` 属于正常取消，不是资源加载失败。

## 测试

- 定向布局测试：`7` 个文件，`89/89 PASS`
- 全量前端测试：`107` 个文件，`2175/2175 PASS`
- 正式发布校验：`171` 个文件逐一校验通过，新增 `93` 个内容寻址资源，共 `5,437,696` 字节
- 发布回执：`.cache\quality-tests\workspace-density-20261124-r4\publication.json`

## 证据

- 构建目录：`.cache\quality-tests\workspace-density-20261124-r4\app`
- 候选验证：`.cache\quality-tests\workspace-density-20261124-r4\candidate-verification.json`
- 正式站验证：`.cache\quality-tests\workspace-density-20261124-r4\published-verification.json`
- 全量测试日志：`.cache\quality-tests\workspace-density-20261124-r4\frontend-test.log`
- 正式桌面截图：`.cache\quality-tests\workspace-density-20261124-r4\published-focus.png`
- 正式课节菜单：`.cache\quality-tests\workspace-density-20261124-r4\published-course-menu.png`
- 正式全局菜单：`.cache\quality-tests\workspace-density-20261124-r4\published-app-menu.png`
- 正式窄屏截图：`.cache\quality-tests\workspace-density-20261124-r4\published-390.png`
- 回退入口：`.cache\quality-tests\workspace-density-20261124-r4\previous-index.html`

## 依赖与位置

- 本轮新增依赖：`0`。
- 使用的 Node.js、npm、Playwright、Chrome 均为机器已有组件，没有重新安装。
- npm 缓存显式指向 `D:\event\vsummary\.cache\quality-tests\workspace-density-20261124-r4\npm-cache`。
- 构建、测试、截图和回退产物均在 `D:\event\vsummary\.cache\quality-tests\workspace-density-20261124-r4`。
- 正式前端产物在 `D:\event\vsummary\src\frontend\dist`。
- 没有新增系统级安装，没有修改数据库，没有重启 API/MySQL 服务。
