# cookie：图片预览、摘录练习与阅读工具栏

发布于 2026-11-23 22:27:49（Asia/Shanghai）。正式服务 `http://127.0.0.1:4173`；本轮只发布前端，不重启 API/MySQL。

## 已完成

### 图片点击行为统一

- AI 概括、对话和笔记的 Markdown 图片，以及原文页章节截图，点击图片打开共享图片预览，不再优先跳到视频。
- 支持适应窗口、逐级放大至 300%、缩小、滚动查看、Esc 关闭与关闭后还焦。比例相对适应窗口尺寸，不是原始像素比例。
- 回看视频使用独立按钮；保留来源时间、章节标题和原有回调优先级。附带链接图片的链接也与点图预览分开。
- 图片保持原比例，不裁边；原文页移除重复的私有灯箱实现。
- 缩略图晚到加载错误不会卸载已经打开的预览，也不会在重试缩略图时隐式重开。预览自身有独立失败提示和重试。
- 实际浏览器发现并修正默认窄弹窗样式覆盖预览宽度的问题；1280px 视口下弹窗约 1229px 宽。

主要文件：

- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceImagePreview.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/workspaceImagePreview.css`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceMarkdownMessage.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspaceOverviewContent.jsx`

### 新手真正练习一次

- 空收藏展示内存练习：选中示例 → 保存示例摘录 → 回看示例原文；完成后进入真实课程。
- 示例明确标记“不会写入课程”，不调用 AI、不保存真实摘录、不写 localStorage。
- 支持拖选、按钮选中、跳过、关闭和再次练习；已有收藏可从“如何保存”重新进入。
- 阅读页的帮助入口展开当前正文引导，能够区分加载、读取失败、无正文和未保存笔记，并指出可选正文。
- 导航保留未保存草稿保护；空库提供导入入口，已有课程优先选择已处理课节；不自动生成资料。
- 鼠标/笔在普通正文中拖选时，等待释放再发布候选，避免引导提前变化把正在选择的文字挤动。取消、容器外释放、卸载、键盘与触摸相关分支有回归测试。
- 退出收藏弹窗时，观察祖先的 inert 状态变化，避免误报正文不存在。

主要文件：

- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspaceReadingMarksTutorial.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/readingMarksTutorial.css`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspaceReadingMarksPanel.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingGuide.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/workspaceReadingGuide.css`
- `src/frontend/packages/workspace-ui/src/workspace/model/useReadingSelection.js`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx`

### 减少阅读页顶部杂乱

- 专注模式中的概括、原文和笔记，将学习状态、摘录、阅读设置、帮助和手动完成合成一行工具栏；正式桌面浏览器实测约 42px 高。
- 不再常驻两段教学说明；完成规则保留为按钮辅助描述和悬停提示。保存失败、冲突、待同步与重试仍明确显示。
- 摘录指导只在用户主动进入时展示，并放在可滚动正文内，不挤占固定阅读高度。
- 分屏和其他工具保留单一学习状态栏，不重复放置完成按钮。缺少学习状态时仍可使用阅读操作。

主要文件：

- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceReadingToolbar.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/workspaceReadingToolbar.css`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceLearningProgress.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceReadingPane.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoScopePane.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/workspaceLearning.css`

## 验证

| 验证 | 结果 |
| --- | --- |
| 最终全量前端 | 103 个文件，2106/2106 通过，实际退出码 0；`frontend-full-r2.json` |
| 生产构建 | Vite 7.3.1 成功，109 个文件；`build-r1.log` |
| 发布完整性 | 109 个文件经实际 HTTP 逐一核对 SHA256/长度，JS/CSS MIME 正确 |
| 桌面图片 | 原文真实截图、AI 概括真实截图均打开预览；概括图实测 150%、Esc、还焦，不切换到看课 |
| 正式阅读栏 | 用户截图对应的第 21 课 AI 概括已显示合并后的工具栏；长说明不再占位 |
| 正式教学 | 选中示例、保存示例、回看、回到本课、关闭指导实际通过；只操作示例，不新增真实摘录 |
| 隔离保存闭环 | 合成正文真实拖选 → 保存 → 查看 → 回看并定位原文，使用内存 API，无真实业务请求 |
| 小屏 | 390×844 预览/教学布局通过，文档宽度为 390，无横向溢出；不冒充真机触摸测试 |
| 源码检查 | `git diff --check` 通过；现有换行风格提示未扩大处理 |

测试中发现的旧“点图直接 seek”预期已改为新行为；异步图片错误先补失败回归再修复。首次导航专项两处时序失败、首次指针取消边界失败的日志均保留，不作为成功轮计算。构建存在既有大分包与 Browserslist 数据过旧提示，未为消除警告下载/更新依赖。

最终版本入口：`index-BU3_HCqS.js`。旧 381 个哈希资源保留原样，新加 37 个资源后原子替换首页；保存 573 B 旧首页入口以便回退，不再复制完整 dist。发布脚本不读写数据库。浏览真实课节可能按产品既有行为更新最近学习位置，不宣称浏览验收完全零业务写入；未生成题目、调用付费 AI、修改原文/笔记、删除或新建真实摘录。

隔离 Vite 4182/PID 10768 已核对身份并停止，正式 4173 健康状态仍为 ok。开发预览曾因未配置正确 API 代理返回 500；未作为正式服务故障或验收成功。最终业务页验收在发布后的正式服务完成。

## 磁盘和依赖

本轮新安装依赖、包管理器、运行时、SDK、模型、数据库与外部下载组件：**0**。

复用既有 Node.js 26.3.0（`C:\Program Files\nodejs\node.exe`，不是本轮安装、未移动），以及项目中的 Vite 7.3.1、Vitest 4.1.2、React 19.2.4（均位于 `D:\event\vsummary\src\frontend\node_modules`）。未执行安装命令、未改包锁文件。

本轮命令明确设置 TEMP/TMP 到项目 D 盘，NPM_CONFIG_CACHE 指向 `D:\cache\npm`，主任务关闭 Node compile cache。部分代理诊断缓存也显式落在以下 D 盘证据目录内。没有做全系统写入追踪，不宣称 Windows/既有浏览器在 C 盘绝对零小量写入。

以下为报告写入前逻辑大小，子目录已经包含在父目录内，勿重复相加：

| 产物 | 位置 | 大小 |
| --- | --- | --- |
| 测试、构建、代理缓存、截图与发布证据 | `D:\event\vsummary\.cache\quality-tests\reading-guide-image-20261123` | 778 文件，9,030,889 B |
| 其中的构建候选 | `D:\event\vsummary\.cache\quality-tests\reading-guide-image-20261123\app` | 109 文件，3,618,051 B |
| 正式资源本轮增量 | `D:\event\vsummary\src\frontend\dist\assets` | 37 文件，1,913,516 B |
| 正式前端合计（含兼容旧标签资源） | `D:\event\vsummary\src\frontend\dist` | 419 文件，20,435,245 B |
| 旧首页回退入口 | `D:\event\vsummary\.cache\quality-tests\reading-guide-image-20261123\previous-index.html` | 573 B |
| 临时目录 | `D:\event\vsummary\.cache\tmp\reading-guide-image-20261123` | 0 文件，0 B |

发布收据为证据目录内 `publication.json`。正式截图：`released-image-preview.jpg`、`released-ai-summary-preview.jpg`、`released-reading-toolbar.jpg`、`released-tutorial.jpg`。隔离合成截图文件名不带 `released-`，不能当作正式业务证据。

## 边界与后续

- 此次不修改摘要内容、模型输入策略和历史题目质量；简化界面不是删功能或降低 AI 输出质量。
- 手机本轮只验响应式布局及按钮路径，尚未以真实手机完成长按/双指手势验收；预览缩放通过明确按钮操作。
- 鼠标拖选增强目前排除交互按钮；按钮内包装的原文段落需另行验证，与普通正文拖选不应混为一项已完成结论。

## 简短教学

- 灯箱（Lightbox）是覆盖当前页面的大图查看器；点击图片和跳转视频应拆成两个明确动作。
- 信息层级（Visual Hierarchy）是让正文、状态、操作有主次；渐进呈现（Progressive Disclosure）让说明需要时再出现，不是移除功能。
- 下次可描述：“点图只预览，回看用独立按钮；固定工具栏只保留必要状态，帮助按需展开。”
