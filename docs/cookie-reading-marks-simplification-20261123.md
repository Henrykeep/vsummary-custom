# 摘录与书签：降低第一次使用门槛

日期：2026-11-23。已更新本机正式服务 `http://127.0.0.1:4173`；API PID 19148 保持运行，没有重启 API 或数据库，也没有修改数据库结构。

## 用户现在怎么用

1. 打开一节课，进入「概括」「原文」，或打开一条已保存的笔记。
2. 用鼠标选中想留下的文字，点浮动工具条的「保存摘录」。标题、文字和出处自动保存，不必填表。
3. 在成功提示中点「查看已保存」，再点「回看来源」返回正文。

摘录侧重留下内容，书签侧重记住回看位置。现有实现中，书签也从正文选段创建，并可能携带选段快照；本轮不改变其存储含义。拿不准时先保存摘录即可。提问动作仍只准备草稿，不自动调用 AI。

## 为什么要改

正式页面实际为零条保存，却先展示类型、搜索、课程、来源、整理方式、完整导出和技术安全上限，唯一的创建提示藏在中间一句话。用户还没完成第一次保存，就先被要求理解管理界面。这是信息层级和首次使用引导的问题，不是增加更多按钮能够解决的。

已实际查看 [Mobbin / Matter 的 Highlights 页面](https://mobbin.com/screens/c5558ab7-cc4d-4b8c-b07c-6049ccfcd7ef?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp)：主区域以保存内容条目为主，管理信息是次要层级。本次借鉴“先内容、后管理”，不照抄它的配色或导航，也不把该截图说成首次使用教程案例。

## 实际改动

- 空列表先显示三步引导与明确按钮：在课内回到当前阅读内容；其他场景回课程库。已经在阅读器里时只关闭弹窗，不切换或丢掉笔记草稿。
- 有记录时默认显示搜索、保存数量与记录列表；类型、课程、来源和分组移入「筛选与整理」。
- 筛选无结果与第一次使用分开，提供「清空筛选」，保留组件指定的固定课节范围。
- 导出入口收拢为「导出为文件」。完整结果、文件路径、JSON/Markdown、导出上限和校验不删除；只有主动展开才展示。空集合不再诱导导出。
- 选段工具条首先突出「保存摘录」，将「书签」改为动词「存为书签」，说明文字与位置的区别。
- 修正保存时仍显示“只准备草稿”的误导提示，区分正在确认出处、正在保存和准备提问。
- 摘录/书签成功后原位置显示可见提示和「查看已保存」，而不是只在阅读页顶端报告成功。

主要文件：

- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceReadingMarksPanel.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\views\WorkspaceReadingMarksDialog.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\shared\WorkspaceReadingSelectionToolbar.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\workspaceReadingMarks.css`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspacePage.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\ui\WorkspaceReadingPane.jsx`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReadingMarks.js`
- `D:\event\vsummary\src\frontend\packages\workspace-ui\src\workspace\model\useReadingSelection.js`

没有改动后端身份校验、原文版本/哈希、同一保存请求重试标识、删除确认、历史快照、来源失效提示或完整导出合同。没有批量改名、清空书签或重写历史内容。

## 验证与发布

| 项目 | 结果及边界 |
| --- | --- |
| 专项既有回归 | 6 文件、79 项通过，退出码 0 |
| 新增引导测试 | 18 项通过，含空态、错误、筛选、键盘、CTA、成功提示与不自动保存/调用 AI |
| 最终全量前端 | 97 文件、1952 项通过，退出码 0；见 `frontend-all-r2.log` |
| 生产构建 | Vite 7.3.1 成功，106 文件；保留已有大分包和 Browserslist 提示，没有为消除警告更新依赖 |
| 隔离浏览器 | 真实组件、合成数据：打开引导→选段→保存→查看→回看实际走通；未写入真实课程 |
| 手机布局 | 390×844 下空态 CTA 可见；列表文档宽度与视口均为 390，没有横向溢出。仅验证布局，不冒充真实手机长按测试 |
| 正式服务 | 106 个构建文件经真实 HTTP 返回逐个 SHA256/字节核对，JS/CSS MIME 正确；正式首页打开新引导、按钮返回课程库实际通过 |
| 独立审查 | 第二代理只读检查 8 个生产文件，未发现新增数据、身份、导航或空态阻塞 |

首轮全量有 1 个新测试失败：测试保存了已卸载的旧搜索输入框引用。修正为查询当前输入框后重新运行，最终全量通过。旧失败日志保留，不把失败轮算作成功。浏览器保存和回看使用内存夹具；生产只验了页面、入口和资源，不声称对真实用户数据做了新建/删除端到端测试。

发布采用先增加新哈希资源、最后原子替换 `index.html` 的方式，原 347 个哈希资源逐个保持原样，避免已打开标签页的旧懒加载资源失效。仅保留 573 B 的上一版入口用于回退，不再复制一整份旧前端。正式数据未被发布脚本读取或修改。隔离 Vite PID 39652 已停止。

## 依赖与磁盘位置

本轮新增依赖、包管理器、运行时、SDK、模型和下载组件均为 **0**。复用既有 Node.js 26.3.0（`C:\Program Files\nodejs\node.exe`，非本轮安装，未移动）及项目内 Vite/Vitest/React。测试与构建显式将 TEMP/TMP 指向 D，禁用 Node compile cache；未执行包安装命令。没有做全系统文件写入追踪，因此不宣称 Windows 或既有浏览器在 C 盘绝对零小量写入。

以下为报告写入前逻辑大小；子目录已经包含在父目录内，不重复相加：

| 产物 | 精确路径 | 大小 |
| --- | --- | --- |
| 测试/构建/发布与截图证据 | `D:\event\vsummary\.cache\quality-tests\reading-marks-20261123` | 125 文件，3,754,462 B |
| 其中的 App 构建候选 | `D:\event\vsummary\.cache\quality-tests\reading-marks-20261123\app` | 106 文件，3,594,089 B |
| 正式前端本轮增量 | `D:\event\vsummary\src\frontend\dist\assets` | 新增 34 个哈希资源，1,889,554 B；其余复用 |
| 正式前端合计 | `D:\event\vsummary\src\frontend\dist` | 382 文件，18,521,729 B；包含为旧标签保留的资源，不等于首屏下载量 |
| 旧首页入口 | `D:\event\vsummary\.cache\quality-tests\reading-marks-20261123\previous-index.html` | 573 B |
| 临时目录 | `D:\event\vsummary\.cache\tmp\reading-marks-20261123` | 0 文件，0 B |

真实上线截图：`D:\event\vsummary\.cache\quality-tests\reading-marks-20261123\released-onboarding-desktop.jpg`。
手机夹具截图：同目录 `fixture-empty-mobile.jpg`、`fixture-saved-mobile.jpg`。
发布清单：同目录 `publication.json`。

## 综合审查留待下一轮的事项

本轮被用户的新反馈收敛为摘录交互，不宣称以下问题已经修好：

1. 学习记录冲突提示只显示部分位置字段，两条记录看起来相同却要求选择；应显示实际冲突的工具与位置。后端已经按字段比较并接受同值 no-op，不能未经证实称数据丢失或纯 revision 误报。
2. 历史练习仍含“依据字幕”和裸 `point-1` 技术标签。最新出题规则已有禁用门禁；应区分历史质量版本与新生成质量，保留旧题旧答旧分，不偷偷重写历史。
3. 任务中心可以进一步区分“需用户处理”和“只是历史失败”，补充下次重试时间、将诊断字段移到次要层级。已有重试、退避、断点续传与任务历史，不需要再造一套。

## 教学

- **首次使用引导（Onboarding）**：帮助用户完成第一件有价值的事，而不是介绍所有功能。
- **渐进呈现（Progressive Disclosure）**：常用操作先显示，低频和高级选项需要时再展开。功能不减少，第一次需要理解的东西减少。
- 下次可以直接描述：“这个空状态没有明确下一步，主流程被高级选项淹没；请简化首次保存并让成功反馈可继续操作。”
