# cookie 标题搜索与练习范围修复

日期：2026-11-21。对应产品审查 A4、A5。保留现有暖中性色书架、封面、首页导入、排序和批量管理，不重启正式服务，不提交真实 AI 请求。

## 已完成

- 普通课程、B站收纳和单个视频统一参与标题搜索；系统收纳的显示名称与原名称均可命中。
- 搜索结果按课程／收纳区分组，列出真实命中的视频、原目录序号与所属来源，点击直接打开该视频，不受首页四节预览限制。
- 无结果提示只依赖统一结果集合；搜索时不再显示无关收纳卡。清空输入或按 Escape 恢复原书架，批量删除仍只选择普通系列并请求确认。
- 已知视频时长时，分段练习默认结束时间为 `min(300, durationSeconds)`；支持小数秒，并在提交前校验空值、有限数、开始／结束顺序与时长边界。
- 切换课程／视频或获得新时长时同步默认范围。时长未知时明确提示由服务最终校验，不编造最大时长。
- 页面和 `useVideoPractice.generate` 使用同一个校验函数。无效范围不会先发 POST、计算请求标识或写入恢复记录；修正后可以正常提交。原请求恢复机制不改写已有冻结请求。
- 不启用分段时仍练习整个视频，没有减少默认题数、难度、模型质量或 AI 输入。

## 修改文件

- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/model/libraryTitleSearch.js`
- `src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/model/practiceTimeRange.js`
- `src/frontend/packages/workspace-ui/src/workspace/model/useVideoPractice.js`
- `tests/frontend/workspace-library-search.test.jsx`
- `tests/frontend/workspace-practice-range.test.jsx`

已有脏改动保留；没有修改核心 reducer/effects、数据库、模型、生成提示词或安装配置。

## 验证

先用新增测试复现：32 失败、4 通过；修复后首轮 36 全通过。追加清空输入、隐藏来源搜索、范围修正后可提交的验收，再连同原书架／练习／请求恢复／题型测试运行：**6 个测试文件、121 项全部通过**。

覆盖普通课程、B站收纳、单个视频、原名称／显示别名、大小写、空白、无结果、清空、第 15 节直达、特殊来源不参与批量删除；覆盖 0.5／30／120／300／900 秒、未知时长、跨课程／视频切换、时长更新、越界／负数／空值／非有限值、合法开放范围与整段练习。

模块边界检查和当前有跟踪文件的定向 `git diff --check` 均退出 0。既有 Browserslist 数据过期提醒未处理，不为此新增依赖或下载。

测试日志位于 D 盘：

| 文件 | 大小 |
| --- | --- |
| `D:\event\vsummary\.cache\tests\cookie-search-practice-range-red-20261121.log` | 244,041 B |
| `D:\event\vsummary\.cache\tests\cookie-search-practice-range-green-20261121.log` | 497 B |
| `D:\event\vsummary\.cache\tests\cookie-search-practice-range-regression-20261121.log` | 671 B |
| `D:\event\vsummary\.cache\tests\cookie-search-practice-range-boundary-20261121.log` | 0 B，成功无输出 |

使用既有 Node 26.3.0（`C:\Program Files\nodejs\node.exe`）和项目已有 Vitest 4.1.2（`D:\event\vsummary\src\frontend\node_modules\vitest`），未新安装或移动工具。`TEMP`／`TMP` 指向 `D:\event\vsummary\.cache\test-temp`，`NPM_CONFIG_CACHE` 指向 `D:\cache\npm`。新增依赖、运行时、模型、字体和参考下载为 **0**。

## 注意

- 本轮是源码与合成数据回归验证，正式服务仍使用已有构建；未重新构建、重启或宣称浏览器已切换到新版本。
- 未知时长仍须由后端根据实际视频／转写时长最终校验；没有删除或静默改写历史恢复记录。
- 本轮没有实现跨课程逐字稿／正文全文检索，只修复首页标题搜索的遗漏与定位。

## 教学

标题搜索采用统一结果集合（Single Source of Truth），避免“提示没结果却显示别的卡片”。时间范围在请求发送前校验（Client-side Validation），让输入错误停留在输入框，而不是变成需要恢复的已提交请求；后端校验继续保留作为最终安全边界。下次可以描述为：“所有来源的标题检索要返回具体视频与所属课程；分段练习要在持久化请求前验证视频时长边界。”
