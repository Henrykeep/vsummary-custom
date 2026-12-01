# cookie：以用户最新版为基准的前端精修

## 基准与边界

2026-11-21。本轮先检查用户自己优化后的当前工作区，再进行精修，不恢复前一版，也不另做一套风格。保留暖中性色、衬线标题、书籍式课程封面、浮层阅读纸、黑色主要操作和桌面右侧／手机底部胶囊导航。

- 不缩减概括、解析、参考回答或课程出处，不调整模型输入量或生成质量来换取视觉简洁。
- 不改练习评分语义、草稿、历史作答、原请求恢复、取消保护、未保存编辑守卫或出处返回路径。
- 不安装依赖、字体、浏览器或模型，不调用付费 AI，不提交 Git，也不创建新分支。
- 当前工作区原有大量未提交改动；本轮仅处理前端精修、用户要求的本地品牌名称及对应测试和说明。

## 精修内容

1. **阅读与练习优先**：工具页将 AI 概括和学习检验作为主要入口，其他功能以紧凑索引展示；每个入口只渲染一次，禁用原因与状态仍完整保留。
2. **练习单阅读列**：移除重复的课程侧栏，题号自然换行，题目、答案、解析与出处按阅读顺序排列。正文和选项提高到 15px，题目 18–20px；参考回答与逐项依据仍可展开。
3. **必要文字可读**：课程搜索、目录、状态及导航标签提高字号／对比度。手机长课名独立一行、最多两行，导出与布局模式置于下一行，保留布局按钮文字。
4. **导航与键盘一致**：桌面竖向 dock 使用上下方向键，手机横向 dock 使用左右方向键；方向键移动焦点，显式激活才切换内容。激活后正文标题获得焦点，窗口尺寸变化不丢失已聚焦的导航按钮。
5. **预览状态真实**：媒体不可预览时明确显示“暂无可预览媒体”，不再让已禁用入口声称“随时可查看”。

## 浮层根因与修复

截图发现原导出菜单用 `absolute right-0 w-44` 按按钮右侧定位：靠左的手机按钮会使菜单越出视口，阅读纸与 Mosaic 的 `overflow:hidden` 还会裁切菜单。仅移动手机按钮或把祖先 overflow 全改为 visible，不能解决所有消费点。

- 导出复用既有 `WorkspaceOverflowMenu`，通过 portal 挂到 body，用 fixed 定位脱离祖先裁切。
- 水平方向留 16px 边距，上下根据可用空间翻转；短窗口限制菜单自身高度，不强制 96px 最小高度造成越界。
- 宽度用实际布局宽度，高度包含滚动内容与边框，避免开场缩放动画和限高菜单误导测量。
- 滚动、resize、菜单内容改变后重新测量；监听在关闭时清理。
- 原生下载链接、地址、download 属性、禁用原因与独立 ARIA 名称保留。打开后聚焦可用项，方向键跳过禁用项；Escape 回到按钮，Tab／Shift+Tab 关闭后沿浏览器正常顺序离开。
- 浏览器验收检查菜单四边完整留在视口，而不是仅用“部分进入视口”的 `toBeInViewport()`。

## 品牌改名

用户指定产品显示名为小写 **cookie**。通过本地主机已有的品牌插槽接入，不改变共享 UI 包默认品牌或其他主机定制。

- 本地主界面、浏览器标题、嵌入页不支持／加载／失败状态统一使用 cookie。
- B 站扩展的 manifest 名称、说明、工具栏提示、页面标题、iframe 无障碍标题、失败提示和 SVG title 同步。
- 本地说明、启动／更新的系统盘提醒及就绪日志同步显示名。
- `VSUMMARY_*` 环境变量、`.vsummary` 数据目录、数据库与用户名、凭据、包名、仓库／更新地址、storage key、postMessage 协议全部保留。旧版 VSummary 迁移说明仍指向原产品。
- 已有扩展只需在扩展管理页重新加载；不创建另一份扩展，不换目录，不改变版本、权限、host URL 或脚本入口。

嵌入页验收还发现旧入口直接用 React.lazy 加载只有命名导出的模块，实际浏览器会空白。现明确将命名组件映射为 lazy 所需的 default 字段；真实入口测试能够进入不支持页面，并显示 cookie。原来的 eyebrow 属性不被共享状态组件渲染，现改由本地状态包装实际显示品牌，不用无效属性冒充可见结果。

## Mobbin 学习与取舍

MCP 本轮恢复检索，新增参考图从返回的高分辨率 image_url 下载到 D 盘，并逐张查看。检索元数据不是视觉验收结果；没有把品牌图片嵌进产品，也没有直接照抄参考配色。

| 实际查看的参考 | 借鉴与不照搬的内容 | 本地文件／大小 |
| --- | --- | --- |
| [Circle 练习结果](https://mobbin.com/screens/b6376625-f021-4063-a45c-61c097d747da) | 一个主要结果区域，逐题清楚展示；不照搬自动及格结论 | `D:\event\vsummary\.cache\ui-ref\mobbin-20261121\circle-results.webp`，39,196 B |
| [Babbel 练习回顾](https://mobbin.com/screens/2b82718a-ea68-4be0-93a1-1829bf9da6e5) | 概况与“纠错／继续练习”形成层级；保留本项目课程出处与复杂简答解析，不仅展示对错 | `D:\event\vsummary\.cache\ui-ref\mobbin-20261121\babbel-results.webp`，50,120 B |
| [Unity 课程检验结果](https://mobbin.com/screens/c9b5d568-5452-460d-9d02-6b4fe1d55524) | 学习结果与后续行动分开；不虚构 XP、通过率或精确掌握程度 | `D:\event\vsummary\.cache\ui-ref\mobbin-20261121\unity-results.webp`，64,146 B |

## 第一阶段验收证据

- 新导出单元测试覆盖 portal、ARIA 关联、禁用项、箭头／Home／End／Escape／Tab、外部手势、下载属性、320px 左边缘、160px 短视口、嵌套滚动和 resize。
- 新本地品牌测试验证真实 host、原 storage namespace、扩展权限／版本／地址不变，以及嵌入页三个早退状态实际 DOM。
- 浏览器覆盖桌面、320／390 手机、1024 深色、1440 短分屏、1100×240 菜单；还验证长文只有一个正文滚动容器、原分屏树保留、未保存确认、草稿刷新恢复、请求恢复与取消边界。
- 一项旧恢复测试曾间歇失败：只等回调“被调用”，未等界面“恢复完成”就点击清除。修正测试同步，新增可控制 Promise 的用例证明恢复中清除禁用且完成后仍需确认；未削弱生产请求保护，也未靠 sleep 隐藏失败。
- 最终 Vitest：34 个文件、389 项全部通过，18:00:54 开始、12.95s；记录在 `D:\event\vsummary\.cache\tests\cookie-final-vitest-20261121.log`。
- 最终 Playwright：61 项全部通过，含新增真实 embed 入口，耗时 3.0 分钟；记录在 `D:\event\vsummary\.cache\tests\cookie-final-playwright-20261121.log`。
- 本地启动回归：17 项通过；两份生产构建成功；共享 UI 边界与 `git diff --check` 通过。最后构建记录在 `D:\event\vsummary\.cache\tests\cookie-final-build-20261121.log`，主入口为 `/assets/index-blgy_kVJ.js`，HTML title 为 cookie。
- 既有未使用 import、Browserslist 数据较旧与主 chunk 大于 500kB 的构建警告仍保留，没有为了消除警告安装或升级依赖。

## 第一阶段磁盘清单

本轮新增依赖 **0**；以下是参考、代码与构建／测试产物，不是新的系统安装。

| 类型 | 精确位置 | 用途与大小 |
| --- | --- | --- |
| 新 Mobbin 参考 | `D:\event\vsummary\.cache\ui-ref\mobbin-20261121` | 新增 3 张 153,462 B；加上既有 4 张，目录共 7 张 489,308 B；仅设计参考 |
| 基准截图备份 | `D:\event\vsummary\.cache\ui-ref\refinement-20261121` | 本轮复制 12 张，1,258,481 B；用于不覆盖用户基准的对比 |
| 最终前端构建 | `D:\event\vsummary\src\frontend\dist` | 90 文件，3,158,908 B；替换同一构建目录，不累计版本副本 |
| 共享 UI 构建 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 23 文件，2,374,798 B；项目内发布产物 |
| 最终验收截图 | `D:\event\vsummary\.cache\ui-ref` 中 `refinement-*.png`、三尺寸 `redesign-*.png`、`redesign-long-document-1440.png`、`cookie-embedded-390.png` | 22 张，2,347,611 B；覆盖并更新同名截图，不代表目录所有历史图片 |
| 测试日志 | `D:\event\vsummary\.cache\tests` 中本轮 `*20261121.log` | 12 文件，约 71kB；含失败诊断和最终结果，最终结论只取 final 日志 |
| 临时文件 | `D:\event\vsummary\.cache\test-temp` | 全部测试 TEMP／TMP；浏览器退出后共 1,544 文件、11,943,819 B，含既有缓存与本轮 Python 缓存，不当作全量新增 |
| 浏览器验收输出 | `D:\event\vsummary\.cache\tests\practice-playwright` | 最后成功运行只保留 45 B 状态文件；失败截图由同一输出目录替换，不重复累计 |
| 包／浏览器缓存 | `D:\cache\npm`、`D:\cache\playwright` | 显式设置，禁止自动下载新浏览器；无本轮安装 |
| Node.js | `C:\Program Files\nodejs\node.exe` | 复用既有 26.3.0；未新装或移动 |
| Edge | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | 复用既有 158.0.4370.33，隔离临时 profile 在 D 盘；不访问用户浏览器 profile |
| Python | `D:\event\vsummary\runtime\python.exe` | 复用项目整合包 3.11.18；本地启动回归测试 17 项通过 |

没有新增 C 盘依赖／数据目录，也没有搬迁既有工具；Windows 或现有浏览器自身可能写系统日志，不能据此宣称 C 盘绝无系统写入。

## 第一阶段部署边界

本轮 Playwright 的 4174 是隔离验收服务，使用模拟 API，不代表正式后端启动，也不会触发付费请求。生产 dist 构建已更新；不能把“构建完成”写成“正式服务正在运行”。最后查询 4173、4174、8001 无监听：临时验收服务已退出，正式应用本轮未启动。已有浏览器扩展需要用户重新加载才能采用新名称；未通过另一份扩展或进程绕过重载／运行边界。

## 第二阶段：内容工具与交互一致性

继续以用户最新版为设计基准，不另换风格。简洁通过布局与操作层级实现，而不是删减学习内容、降低模型输入或减少解析。

- **知识卡片**：改按卡片所在容器的实际宽度决定列数。窄桌面分屏与手机保持单列，长标题与长单词不再撑破面板；正文与复制内容保持完整。
- **笔记**：列表预览通过已有 Markdown AST 提取可读文字，保留链接标签、图片说明和代码内容，去掉列表预览中的格式标记与截图占位符。详情、编辑、保存仍使用原始 Markdown，不把预览当成内容清洗器。截图标记解析使用独立正则实例，避免全局 lastIndex 相互影响。
- **笔记键盘焦点**：新建与编辑的四个字段均显示主题一致的焦点圈。原 ring-offset-surface 没有生成对应 Tailwind CSS，改为实际可编译的主题变量，并通过已有 PostCSS/Tailwind 内存编译验证。
- **AI 对话**：会话切换与新建主题合并到既有单层 portal 菜单，长标题换行，选中状态与键盘导航明确。用户消息保留换行与完整长链接，窄分屏不横向溢出；复制、助手 Markdown、出处与原有请求恢复流程不变。
- **设置与导图工具**：选择器 Escape 只关闭当前弹层，Tab／Shift+Tab 回到正常浏览器焦点顺序，不阻止默认跳转；四个设置开关补齐名称。导图工具折叠与展开保留同一个按钮 DOM，避免焦点丢失；手机系列工具与视频工具统一 40px 操作尺寸。
- **导图读取恢复**：视频与系列分别记录 GET 读取错误、重试修订号和请求编号；失败不污染生成、下载、笔记等状态。切换课程、重复选择当前系列和旧请求迟到均有保护。重试只读取已有内容，不触发新的 AI 生成；旧图在重新读取过程中保持可用，正常系列 404 仍表示尚未生成。

第二阶段增加的主要文件是 `notePreview.js`、`noteImageMarkers.js` 和内容／会话／选择器／导图读取与控制回归测试。修改范围为既有 Workspace 视图、共享操作菜单的消费点、状态／读取 effect／属性链和本地设置标签，没有改评分语义或已有请求恢复协议。

### 品牌收尾

cookie 本地主机品牌、正式网页标题、嵌入状态、扩展和正常就绪提示已验证。在此基础上，将更新器两处 CLI 帮助、MySQL 三处启动失败提示和纯英文路径示例同步为 cookie；只改展示文案，不修改更新、锁定、数据库验证或重启逻辑。

新增品牌用例确认这些文案实际存在，同时确认数据库、用户、凭据与 lock 文件名未变。现有 workspace.title 属于用户数据中的展示元数据，当前正式前端未渲染；没有为改名更新既有记录或重新创建工作区。共享包默认品牌、旧版迁移提示、上游服务名称和兼容标识保持原样。

### 新 Mobbin 参考

以下三张参考由 MCP 返回的 image_url 获取并实际查看，均保留在 D 盘；只借鉴阅读优先、干净预览与单层操作，不复制品牌色，也不把参考图加入产品资源。

| 参考 | 借鉴 | 文件与精确大小 |
| --- | --- | --- |
| [Pi 对话](https://mobbin.com/screens/108fd711-b466-44c2-95f5-39eb0cbee151) | 消息正文优先，管理操作收敛 | `D:\event\vsummary\.cache\ui-ref\mobbin-tools-20261121\pi-conversation.webp`，55,268 B |
| [Evernote 编辑器](https://mobbin.com/screens/e91d3c8f-257d-4b9f-b604-238ddde44ad2) | 预览与原文编辑分开，保持阅读层级 | `D:\event\vsummary\.cache\ui-ref\mobbin-tools-20261121\evernote-editor.webp`，129,812 B |
| [Superlist 编辑器](https://mobbin.com/screens/594d8623-c421-4b66-916d-ea49642a39b0) | 单层菜单与低干扰操作 | `D:\event\vsummary\.cache\ui-ref\mobbin-tools-20261121\superlist-editor.webp`，56,368 B |

### 导图截图的真实原因

最初手机截图显示节点重叠在左上角，不能据此直接修改生产画布。独立真实 Chrome 复现确认：Markmap 的 setData Promise 在节点 D3 动画结束前就返回，早期标签透明度约 0.004、相机接近 identity；排版稳定后四个标签正常、完整可见。减少动画、零尺寸隐藏后显示、390→1440→390 和全图取景均正常，没有持续布局故障。

浏览器用例现等待节点实际 transform 对齐布局 rect、标签透明度至少 0.99、文字高度至少 14px，并验证本次四节点图完整留在画布内。没有使用固定 sleep，也不把工具栏出现或 CSS animations: disabled 当成 JavaScript 动画已完成。大导图的初始阅读视角可以保留可读字号，不要求默认缩小到整张图入框。

40px 工具按钮验收改用实际布局 offsetWidth／offsetHeight：移动动画中的 getBoundingClientRect 曾返回 39.999984，这属于浮点误差，不是按钮实际少于 40 CSS 像素。两张手机导图验收截图已更新并逐张查看。

## 第二阶段最终验收（历史）

- Vitest：**39 文件、472 项全部通过**，19:57:24 开始，13.85s。品牌测试从 9 项增加到 10 项；完整记录为 `D:\event\vsummary\.cache\tests\cookie-tools-final-vitest-20261121.log`。
- Playwright 隔离前端全套：**69 项全部通过**，3.5 分钟；包含新增 8 项内容工具验收。覆盖手机／桌面、深色、窄分屏、短窗口、原始笔记／聊天、会话键盘顺序、视频／系列 GET 重试和原有草稿、请求、取消、出处、未保存编辑保护。记录为 `D:\event\vsummary\.cache\tests\cookie-tools-final-playwright-20261121.log`。
- MySQL 生命周期模拟测试 **20 项**、本地服务器启动测试 **17 项**全部通过；两个更新器 --help 实际输出 cookie，未执行更新、下载或重启。记录为 `D:\event\vsummary\.cache\tests\cookie-tools-local-startup-20261121.log`。
- 独立真实浏览器选择器验证 **4 项**、导图生成／读取交叉验证 **6 项**通过；另有真实画布初始化、隐藏显示、resize／fit 独立复核。详细记录保留在 D 盘 tests 日志目录。
- 两份生产构建与共享 UI 边界验证退出码均为 0。主 HTML title 为 **cookie**，当前入口为 `/assets/index-BU-KtlaT.js`，CSS 为 `/assets/index-CQaAMyJL.css`。日志为 `cookie-tools-final-build-20261121.log` 与 `cookie-tools-boundary-20261121.log`。
- 既有未使用 import、Browserslist 数据较旧、主 chunk 大于 500kB 和 LangGraph 待弃用警告仍如实保留；没有通过安装、升级、改业务保护或增加 sleep 消除警告。

模拟 API 的新增内容读取路由限制 GET，非预期生成 POST 会记录并拒绝；部分历史通用 fixture 尚未限制所有方法，不宣称整个 fixture 能检测每一个非 GET 请求。历史 AI 生成回调的完整跨课程作用域重构也不属于本轮读取安全修复范围。

## 第二阶段磁盘清单（历史）

第二阶段新增依赖、运行时、SDK、模型和浏览器安装均为 **0**。以下是本轮参考与验证产物；第一阶段数字保留为历史记录，不冒充当前目录大小。所有新输出在 D 盘。

| 类型 | 位置 | 用途与精确大小 |
| --- | --- | --- |
| 新 Mobbin 参考 | `D:\event\vsummary\.cache\ui-ref\mobbin-tools-20261121` | 可选设计参考，3 文件、241,448 B |
| 内容基准截图 | `D:\event\vsummary\.cache\ui-ref\content-before-*.png` | 17 文件、2,152,138 B；保留本轮修改前对照 |
| 内容最终截图 | `D:\event\vsummary\.cache\ui-ref\content-refined-*.png` | 24 文件、2,602,558 B；同名覆盖更新，不累计运行副本 |
| 独立画布截图 | `D:\event\vsummary\.cache\ui-ref\cookie-map-isolated-*.png` | 3 文件、40,835 B；初始化／稳定／全图对比 |
| 当前主构建 | `D:\event\vsummary\src\frontend\dist` | 项目内生产产物，90 文件、3,166,048 B；替换同一目录 |
| 当前共享 UI 构建 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 项目内发布产物，23 文件、2,384,072 B |
| 本轮 cookie 验证日志 | `D:\event\vsummary\.cache\tests\cookie-*20261121.log` 中 18:10 后写入的文件 | 清单统计时 19 文件、188,824 B；包含失败诊断，不把 red 日志当最终结果 |
| 对话验证日志 | `D:\event\vsummary\.cache\quality-tests\chat-*20261121.log` | 2 文件、59,481 B |
| 验收 TEMP／TMP | `D:\event\vsummary\.cache\test-temp` | 当前存量 1,440 文件、6,686,487 B；含既有编译／转换缓存，不称为全量新增 |
| Playwright 输出 | `D:\event\vsummary\.cache\tests\practice-playwright` | 最终成功运行 1 文件、45 B；浏览器临时 profile 已退出清理 |
| 包与浏览器缓存 | `D:\cache\npm`、`D:\cache\playwright` | 命令显式设置，禁止下载浏览器，无新增安装 |

继续复用既有 Node 26.3.0／npm（`C:\Program Files\nodejs`）、Edge 158.0.4370.33（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）和独立复核使用的既有 Chrome 157.0.8103.79；它们不是本轮安装，也没有搬迁。Python 3.11.18 与前端 node_modules 分别仍位于项目 D 盘 runtime 和 src/frontend/node_modules。没有创建新的 C 盘依赖或应用数据目录，不据此宣称 Windows／浏览器不会写自身系统日志。

## 第二阶段运行边界（历史）

最终检查 4173、4174、8001 无监听，隔离验收服务已经退出。本轮没有启动正式后端、真实数据库工作队列或付费 AI 生成。已更新的生产 dist 不等于服务正在运行；已有扩展需要在原扩展管理页面重新加载，产品网页需使用更新后的构建。

## 第三阶段：导入、设置与弹层精修

继续沿用用户最新版的暖中性色、衬线标题、黑色主操作与浮层纸张，不再另换设计语言。简洁来自信息分组和一致的操作位置，不来自删减内容、缩小 AI 上下文或降低模型质量。产品展示名仍为全小写 **cookie**；数据库、凭据、环境变量、存储键、共享包与仓库标识不作全局替换。

### Mobbin 参考与取舍

本阶段使用 MCP 返回的参考图，下载到 D 盘后实际查看。只借鉴结构，不复制品牌、配色或页面资源；这些图片不进入生产包。

| 参考 | 采用的原则 | 本地文件与大小 |
| --- | --- | --- |
| [Teachable 内容导入](https://mobbin.com/screens/38f8a761-116d-45ce-ad0c-b2d5f89c7e98) | 来源选择清楚，底部主操作位置稳定；不增加与本项目无关的售卖步骤 | `D:\event\vsummary\.cache\ui-ref\mobbin-preferences-20261121\teachable-import.webp`，45,150 B |
| [Kajabi 上传](https://mobbin.com/screens/e3ea1d3f-0cfe-413f-9168-b581c0618c0d) | 上传主体独立滚动，状态与操作分区；不编造平滑进度 | `D:\event\vsummary\.cache\ui-ref\mobbin-preferences-20261121\kajabi-upload.webp`，22,298 B |
| [n8n 设置](https://mobbin.com/screens/e582e1a4-0d75-495e-9de7-6c4819857b8a) | 分类导航与正文分开，减少卡片套卡片；保留本项目完整设置 | `D:\event\vsummary\.cache\ui-ref\mobbin-preferences-20261121\n8n-settings.webp`，42,156 B |
| [Assembly 偏好设置](https://mobbin.com/screens/6dc02edb-c16e-41fd-a099-fc4c2ee81bd9) | 标签、说明、控制器有清晰层级；不照搬团队账号侧栏 | `D:\event\vsummary\.cache\ui-ref\mobbin-preferences-20261121\assembly-settings.webp`，37,928 B |

### 实际修改

- **导入窗口**：复用共享 Dialog，固定标题、关闭与底部操作，只让正文滚动。为“导入设置”和“待导入视频”提供明确区域。完整长标题换行，搜索说明隐藏的已选项，下次选择不继承上次搜索。
- **进度语义**：登录、预览、待选择、提交、任务创建、课程导入和最终列表刷新分别描述。不再用假的 8% 代替等待；已知百分比同时驱动文字、进度条和 ARIA，真实 0% 保持 0%，未知百分比不伪造数字。“请求取消”与“后台已确认取消”分开。
- **关闭与迟到响应**：每次操作有独立身份，忙碌时锁定来源与设置。关闭后迟到的预览 token 会清理，迟到的超星 job ID 会发送一次真实取消；关闭已提交且不可撤回的本地／链接导入时，明确提示后台可能继续，既不重复提交，也不假称撤销成功。
- **超星断流恢复**：订阅被拒绝或关闭后，通过已有 `coreApi.loadJob` 立即 GET，随后每 4 秒单请求轮询。读取原始 job 契约与 `failure_detail`，不根据缺失字段虚构实时进度、事件序号或 detail。503 继续恢复；401／403／404／无效响应停止界面等待并解释访问问题，不声称后端停止。取消与终态清理定时器、忽略迟到 GET；更新的 SSE 不被旧 GET 覆盖。
- **设置布局**：七类设置保持完整，分类与关闭固定，正文独立滚动。分类支持方向键、Home／End、循环和自动激活，活动项完全滚入可视范围，切换后正文从顶部开始。恢复默认入口只保留一次，更新与重置各自使用确认弹层。
- **密码草稿根因**：云 ASR 输入原来把旧密钥的遮罩状态当作可编辑值，逐字输入会被覆盖，甚至可能保存遮罩。现在 `value` 绑定真实草稿，由 `type="password"` 负责隐藏；旧状态只读展示。浏览器用原生逐字输入验证模拟保存收到完整测试 key，而不是旧遮罩；不读取或写入真实密钥。
- **存储与模型状态**：存储预览复用共享 Disclosure，不再使用原生三角展开控件；预览 token、手动确认和删除保护完整保留。模型进度统一规范已知／未知值，未知操作不冒称“正在下载”。
- **共享弹层**：焦点陷阱按顶层所有权处理 Tab／Escape，支持父子同时挂载与关闭，关闭后沿入口链返回并释放滚动锁。Dialog 增加插槽、描述和视口边界；选项菜单通过 portal 脱离裁切，统一翻转／边缘限位和层级，Tab 保持原生顺序。共享 SettingRow 提供默认可访问名称，显式名称优先，分段按钮说明选中状态。
- **减少动画**：设置分类不再在 reduced-motion 下模糊、缩放或过渡。真实浏览器复核还定位到菜单首次 `visibility:hidden` 时聚焦失败却提前记为成功的竞态；未定位菜单改用透明且不可点击，实际聚焦成功才记账，最多一帧可取消重试，关闭时不再碰旧 DOM。
- **对话抽屉功能对齐**：最终原生浏览器回归发现会话管理搬到阅读标题栏后，侧边抽屉没有相应入口。抽屉标题栏现复用同一 `WorkspaceChatSessionManager`，保留选中会话、历史切换与新建话题；Escape 只关当前菜单，下一次才关抽屉，Tab 返回正常顺序。

主要涉及 `WorkspaceImportModal.jsx`、`localImportActions.js`、`WorkspaceImportSelection.jsx`、`WorkspaceSettingsPanel.jsx`、`WorkspaceStoragePanel.jsx`、`ModelDownloadProgress.jsx`、`workspaceSettings.css`、共享 `useFocusTrap.js`／`floatingPosition.js`／Dialog／SettingsControls／OverflowMenu、`WorkspacePage.jsx`、`ChatDrawer.jsx` 及相应单元和真实浏览器测试。`vite.config.js` 的 framer-motion 别名仅用于项目外测试解析，指向已有 D 盘 node_modules，不安装依赖，也不改变生产解析。

### 回归方法与不冒充的结论

- 先用红测试复现具体问题，再以原生浏览器验证实际焦点、命中目标、菜单层级和窗口边界；不靠任意 sleep 掩盖时序。
- 短窗口存储菜单的第一轮完整回归曾误判：菜单本身完整在窗口内，但最后一个“复制”选项位于菜单滚动区下方。测试改为用 End 原生导航到该项、验证焦点与实际点击命中后再选择；不放开窗口边界、不取消命中检查，也不修改生产滚动规则。
- 共享弹层独立 Chrome 验证覆盖 1440×800／390×440 与正常／减少动画四种组合。另做 9 组关闭顺序和 StrictMode 只读复核，检查父先关保留子、子先关、同时关闭、自动聚焦与回焦链，没有发现需要再改源码的问题。
- 设置只读审计确认 32 处回调、30 个不同设置键与原有质量参数保留；没有用省 token、少解析或更弱模型换取页面简洁。
- 所有浏览器请求由隔离 fixture 模拟，新增导入／设置路由限制方法。真实 key、平台登录、模型下载、数据库队列和付费 AI 没有参与本轮；历史通用 fixture 的方法约束不完全，不能宣称检测了所有可能的非 GET 请求。

## 第三阶段最终验收

以下是最新冻结源码的结果，不能与第一、第二阶段历史数字相加冒充同一次完整运行。

- **Vitest 全套：49 文件、584 项通过**，21:33:16 开始，17.88s，退出码 0。最终日志：`D:\event\vsummary\.cache\tests\cookie-preferences-final-vitest-20261121.log`。
- **Playwright 隔离前端全套：101 项通过**，4.7 分钟，退出码 0。最终日志：`D:\event\vsummary\.cache\tests\cookie-preferences-final-playwright-recheck-20261121.log`。前一轮同范围 100 通过／1 失败保留在 `cookie-preferences-final-playwright-20261121.log`，原因是存储菜单测试没有先滚到最后一项，不当作最终全绿证据。
- **重点红→绿验证**：抽屉缺失的会话入口用真实浏览器普通／减少动画两项复现并修复，19 项相邻单元测试通过；短窗口存储选择修正后独立用例通过，再重新跑完整 101 项，不用多次定向结果拼成全套。
- **交叉范围**：手机／桌面、短窗口、深色、减少动画、导入全部来源与目标、完整标题与选中 ID、登录和提交迟到响应、超星 GET 恢复、设置全部分类、更新／重置／清理保护、原生密码输入、portal 菜单层级、Tab／Escape／回焦链；第一、第二阶段的内容、练习、出处、历史、草稿、恢复、取消与未保存导航继续通过。
- **生产构建**：共享与主前端两份构建退出码 0，最终日志 `D:\event\vsummary\.cache\tests\cookie-preferences-final-build-20261121.log`。HTML title 为 cookie；主入口 `/assets/index-B9AaNINp.js`（800,240 B），CSS `/assets/index-BBP5YKR5.css`（217,492 B）；两个 preload 和共享 `index.js`／`style.css` 均存在。
- **边界与空白**：`verify:workspace-ui-boundary` 退出码 0，日志 `cookie-preferences-final-boundary-20261121.log`；前端／测试的 unstaged 与 staged `git diff --check` 通过。
- **保留提醒**：Browserslist 数据已 8 个月、既有 `FolderKanban` 未使用、主入口大于 500 kB，以及四个旧改动文件的 LF→CRLF 提醒。没有为清除提醒安装／升级依赖或修改不相关业务。

本轮没有重新跑真实后端全链路。第二阶段 MySQL／本地启动的模拟测试数字仅是历史记录，不写成第三阶段新结果。构建成功、隔离浏览器通过不代表平台登录、真实下载或付费生成已经验收。

## 第三阶段磁盘清单

依赖、运行时、SDK、模型、字体和浏览器的新增安装均为 **0**。下表是本阶段参考与验证产物；字节数在最终浏览器退出后重新统计。复用目录含历史文件时明确标为存量，不宣称全部是新增。

| 类型 | 精确位置 | 用途与大小 |
| --- | --- | --- |
| Mobbin 参考 | `D:\event\vsummary\.cache\ui-ref\mobbin-preferences-20261121` | 可选设计资料；4 文件、147,532 B，具体文件见第三阶段参考表 |
| 修改前截图 | `D:\event\vsummary\.cache\ui-ref\preferences-before-*.png` | 15 文件、1,350,733 B；保留修改前对照 |
| 最终偏好／导入／抽屉截图 | `D:\event\vsummary\.cache\ui-ref\preferences-refined-*.png` | 26 文件、2,016,959 B；同名覆盖更新，不累计每次运行副本 |
| 主前端构建 | `D:\event\vsummary\src\frontend\dist` | 项目内发布产物；90 文件、3,182,322 B，替换同一目录 |
| 共享 UI 构建 | `D:\event\vsummary\src\frontend\packages\workspace-ui\dist` | 项目内共享发布产物；23 文件、2,393,004 B |
| cookie 回归日志 | `D:\event\vsummary\.cache\tests\cookie-*20261121.log` 中 20:00 后写入的文件 | 当前 39 文件、655,945 B；含失败诊断与少量第二阶段收尾记录，不称为严格新增量 |
| 设置回归日志 | `D:\event\vsummary\.cache\quality-tests\settings-*20261121.log` | 6 文件、142,581 B；包含旧缺陷复现，结论只用最终日志 |
| 独立浏览器结构证据 | `D:\event\vsummary\.cache\tests\cookie-shared-modal-browser-20261121.json` | 1 文件、5,747 B；窗口、焦点、菜单命中与返回检查 |
| 已退出 Chrome 隔离配置 | `D:\event\vsummary\.cache\tmp\cookie-shared-modal-chrome-20261121` | 214 文件、12,609,802 B，约 12.03 MiB；只用于独立验证，未触碰用户配置 |
| 验收 TEMP／TMP | `D:\event\vsummary\.cache\test-temp` | 当前存量 1,466 文件、7,206,223 B；包含既有编译／转换缓存，不当作全部新增 |
| Playwright 输出 | `D:\event\vsummary\.cache\tests\practice-playwright` | 最后成功运行只剩 1 文件、45 B，失败截图由同一输出目录替换 |
| 包与浏览器缓存 | `D:\cache\npm`、`D:\cache\playwright` | 所有验证命令显式设置，浏览器自动下载禁用；没有本轮安装 |

Chrome 隔离配置的清理请求被工具策略拒绝，未换另一种 shell 或脚本绕过；因此如实保留并报告这份 D 盘 12.03 MiB 临时目录，没有声称已经清空。Playwright 最后一次实际进程的 `--user-data-dir` 已核对位于 `D:\event\vsummary\.cache\test-temp\playwright_chromiumdev_profile-*`，退出后这些 profile 按原流程清理。

使用的都是既有组件：Node 26.3.0 在 `C:\Program Files\nodejs\node.exe`，npm 11.16.0 在 `C:\Program Files\nodejs\node_modules\npm`；Edge 158.0.4370.33 在 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`；独立 Chrome 157.0.8103.79 在 `C:\Program Files\Google\Chrome\Application\chrome.exe`，也不是本轮安装。已有 framer-motion 12.38.0、Vitest 4.1.2、Playwright Test 1.61.0 位于 `D:\event\vsummary\src\frontend\node_modules`，未变更 package manifest／lock 或另装副本。

未新增 C 盘依赖或应用数据目录，未迁移已有工具。现有 Windows／浏览器仍可能写自身系统日志，所以不宣称系统盘完全零写入。

## 第三阶段运行边界

最终 4173、4174、8001 均无监听，隔离 Edge／Chrome 验证进程已退出。4174 只是使用模拟 API 的临时 Vite 验收服务，**不是正式后端或成品服务正在运行**。生产 dist 已更新，真实服务本轮没有启动；原扩展仍需在扩展管理页重新加载才使用 cookie 名称，不重新创建扩展或改权限。

第三阶段已完成本轮验收，但整体“继续优化前端、多学 Mobbin”的目标不据此标为全部完成。后续以当前用户版本和已验证行为为基准，继续按问题证据迭代。

## 正式启动补充：2026-11-21 21:56

用户询问部署情况后，按既有本地部署要求启动正式应用。此段是最新运行状态；第三阶段“未启动”描述的是前一轮验收结束时的历史状态。此前持续优化目标已由用户清除，不自动创建或恢复。

- 服务在 21:54:05 就绪，21:56:33 再次 `/api/health` 返回 200 与 `status: ok`。入口 `http://127.0.0.1:4173/`，应用 PID 20072；私有 MySQL 监听 `127.0.0.1:55613`，监听进程 PID 19336。两者均仅本机访问。
- 只读课程 API 正常返回已有 2 个系列、22 个视频；运行中与排队任务均为 0。没有发起生成、下载、提交练习或其他业务 POST。
- 独立只读复核：首页、主 JS、CSS 与两个 preload 全为 200，响应字节数和 SHA256 与 D 盘当前 dist 全部一致，HTML title 为 cookie。主入口 `/assets/index-B9AaNINp.js` 为 800,240 B，SHA256 `5C7C4DADA54BC8B69D8C22A8FA4A30975A96D40D3F543A4E3C7AB0CAA6FEE738`。
- 复用 `D:\event\vsummary\runtime\python.exe` 与 `D:\event\vsummary\runtime\mysql\bin\mysqld.exe`，新增依赖、运行时、模型下载为 0。服务在后台运行，无新增 Windows 服务或自动启动项；后续手动启动入口仍为项目 `start.bat`。
- 运行时 storage API 确认数据库与媒体在 `D:\event\vsummary\.vsummary`，模型在 `D:\event\vsummary\data\models`，运行缓存和临时文件在 `D:\event\vsummary\.cache`，所有返回位置均非系统盘，系统盘警告为 0。
- 本次启动日志：`D:\event\vsummary\logs\cookie-server-20261121-215354.stdout.log`（21:56:33 统计 2,078 B）与 `D:\event\vsummary\logs\cookie-server-20261121-215354.stderr.log`（1,054 B）；日志随运行继续增长。数据库自身日志位于 `D:\event\vsummary\.vsummary\mysql\logs\mysqld.err`。

以上确认正式服务健康、已有资料可读取并使用最新发布资源，没有把这些只读检查当作真实 AI 生成质量的新验收。
