# 学习工作台视觉改版 · 2026-11-20

## 目标与设计依据

用户希望前端更优雅，并明确允许整体改版。本轮选择重构视觉层级和阅读布局，而不是重写后端、改变学习内容或更换前端框架。已有数据、分屏布局、任务恢复和收费提交边界保留。

实际通过已连接的 Mobbin MCP 搜索四组流程，返回的产品不完全等于搜索词：阅读搜索返回 Evernote/Dropbox，练习搜索返回 Duolingo。最终下载并逐张查看五张 Linear、Notion、Duolingo 高分辨率页面，不把元数据当作图像审查。

| 参考 | 实际观察 | 本项目采用 |
| --- | --- | --- |
| [Linear · Project details](https://mobbin.com/flows/dbc027fe-6642-4cec-912b-0e05b83edca6) | 浅色侧栏、平面内容区、细分隔、紧凑工具栏 | 去掉巨大圆角浮岛和层叠阴影；分屏保留轻边界和焦点线 |
| [Linear · Projects](https://mobbin.com/flows/19e3bc58-a722-4a12-a643-10881a8f6f09) | 空状态只有一个主要入口，导航低视觉权重 | 减少空状态装饰与高度，保留清楚的下一步 |
| [Notion · Library](https://mobbin.com/flows/27283333-aea5-4b16-b9fa-cd5b9d6cdd92) | 文档用标题、段距和有限行宽组织；库用行列表 | 课程库从大图卡片改成封面行列表；AI概括和笔记去外框 |
| [Duolingo · Completing a practice test](https://mobbin.com/flows/5e392cc6-0fe7-4e97-ae40-ab60234b3bfd) | 题目与回答操作占据主要注意力 | 压缩练习介绍和导航，提早出现第一道题；不照搬计时或游戏化 |

只借鉴结构，不复制品牌、插图或整页设计；参考图不打包进应用。

## 已实现

- **统一设计变量**：暖灰底色、白色内容、深墨文字、克制的靛蓝强调色；深色使用低亮度石墨底和浅靛蓝。界面不下载新字体。
- **工作区**：侧栏与内容以单一分隔线衔接；收敛圆角、阴影和常驻高亮。分屏、拖动、键盘调整、引用返回及手机单面板机制保留。
- **课程库与工具索引**：改成紧凑列表，保留封面、真实生成数、搜索、排序、批量管理、活动任务和状态提示；移除装饰进度条，不取消真实下载进度。
- **学习检验**：紧凑页头、轻题号条、单层题面、结果摘要与轻量筛选；删除移至末尾。普通说明可展开，收费调用告知、未知请求、停止请求、来源过期、需复核警示仍在操作处可见。
- **文档阅读**：AI概括优先呈现正文，下一次生成设置默认折叠；恢复中的原设置自动展开。正文采用自然段落排版，修复 flex gap 与 Markdown margin 叠加造成的过大段距。
- **长文目录**：按面板宽度切换侧目录/展开目录；正文只有一个滚动容器，读到末尾时高亮最后一节，防止卡在倒数第二节。
- **AI对话**：助手回答改为直接阅读的段落，用户消息用轻底色，输入区降低阴影；发送、中断、IME输入和复制逻辑不变。
- **状态准确性**：修复视频聊天工具永远显示“读取中”；系列聊天按整个系列是否有已处理视频判断，不再受库刷新后残留的首视频选择误禁用。索引重建按钮移出导航按钮，避免嵌套交互。

主要源码：`src/frontend/packages/workspace-ui/src/styles.css`，`workspace/ui/WorkspacePage.jsx`、`WorkspaceToolbar.jsx`、`WorkspaceStudioPanels.jsx`、`WorkspaceReadingPane.jsx`、`WorkspaceLibraryHomePane.jsx`、`WorkspaceLibraryPanel.jsx`、`WorkspaceChatPanel.jsx`，`ui/views/WorkspacePracticeView.jsx`及三种反馈/作答组件，`WorkspaceAiSummaryView.jsx`、`WorkspaceNotesView.jsx`，`ui/shared/WorkspaceToolGrid.jsx`、`WorkspaceContentOutline.jsx`、`WorkspaceMarkdownMessage.jsx`。

## 验收与上线

最终单元测试 **203/203**、浏览器测试 **53/53**（3.0分钟）、共享界面和应用两个生产构建、workspace-ui边界检查及 `git diff --check` 均通过。覆盖桌面1440、手机390、深色1024、十题键盘导航、长文目录到底、引用返回、取消断网和重复提交保护。旧有Browserslist数据过期及主包大于500kB构建警告仍存在，没有通过更新依赖或隐藏警告冒充解决。

390×900隔离真实App测试中，首个选项输入顶端约 **438px**，页面宽390px，无横向溢出，可见滚动条保持隐藏。该读数对应三道混合题的固定验收材料，不代表所有题干、字号或手机高度；十题另做换行和键盘聚焦测试。浅色强调按钮前景对比约6.85:1、深色约7.96:1；对比值是选定变量配对，不是全站WCAG认证。

本轮仅前端改版。后台4173仍为既有Python PID10792，没有重启数据库或后台；前端重新构建可由该服务直接提供。上一轮尚未加载的后端保护不因前端更新而自动上线。

正式浏览器验收只读课程、已有练习和概括：拦截所有非 GET/HEAD/OPTIONS 请求，不发送出题、评阅或模型调用。拦截的会话恢复/用量POST是测试保护措施，不记作产品故障。

18:47（北京时间）正式1440桌面与390手机只读核验通过，没有页面脚本错误、失败GET或横向溢出；18:49复核 `/api/health` 正常，页面引用当前构建资源且均HTTP200。端口4174已释放，4173 PID10792未变。验收记录：`D:\event\vsummary\.cache\tests\elegance-live-browser-20261120.json`。

## 安装与磁盘

新增依赖、运行时、模型、字体：**0**；模型调用：**0**。复用已有Node、Edge及D盘项目依赖，不移动用户已有工具。测试TEMP/TMP、npm与Playwright缓存均显式定位D盘，不下载浏览器。

新参考图位于 `D:\event\vsummary\.cache\ui-ref\mobbin-elegance-20261120`，五张合计 **309,096 B**：Linear项目95,248 B、Linear项目列表40,556 B、Notion文档103,960 B、Notion库50,398 B、Duolingo练习18,934 B。下载Evernote参考时网络EOF，未得到有效文件，没有将其作为视觉依据。

其他产物均在 `D:\event\vsummary`：应用构建`src\frontend\dist`、共享界面构建`src\frontend\packages\workspace-ui\dist`；验收截图`.cache\ui-ref\elegance-*.png`；日志和布局测量`.cache\tests\elegance-*`。没有把Mobbin图片、用户课程或历史作答上传到其它服务。

| 最终产物 | 精确位置 | 大小 |
| --- | --- | ---: |
| 应用构建（替换旧构建，并非新增占用） | `D:\event\vsummary\src\frontend\dist` | 3,052,488 B |
| 共享界面构建（替换旧构建） | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 2,272,397 B |
| 17张本轮视觉验收截图 | `D:\event\vsummary\.cache\ui-ref\elegance-*.png` | 1,261,787 B |
| 5张可选Mobbin设计参考 | `D:\event\vsummary\.cache\ui-ref\mobbin-elegance-20261120` | 309,096 B |

既有Node/Edge安装在系统盘，本轮仅复用，没有新安装或迁移。不能据此声称Windows或Codex自身绝不写C盘；项目指定的新增下载、测试临时目录及构建路径均为D盘。

## 简短教学

- **视觉层级（visual hierarchy）**：不是每块都需要卡片。让标题、正文和主操作突出，框线只负责分组。
- **渐进展示（progressive disclosure）**：当前阅读不用的设置收起来，需要时再展开；风险和费用告知不能为了简洁而消失。
- **设计变量（design tokens）**：把颜色和表面规则集中定义，浅色、深色以及不同功能页才能一致，而不是各改各的。

下次可描述为：“减少嵌套卡片和装饰，提高正文优先级；按容器宽度适配，保留键盘、深色及重要状态反馈。”
