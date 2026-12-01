# R4：跨课程保存正文检索

## 使用契约

- `GET /api/workspace/search?q=关键词&page=1&page_size=20`。
- 输入以空白拆分，最多 8 个不重复关键词；总长最多 512 字，单词最多 128 字。关键词采用字面子串匹配，英文大小写不敏感，中文无需额外分词。
- 所有关键词必须出现在同一份保存文档中，可以分布在不同字幕段、总结章节或笔记标题/正文。不会跨不同课程、视频或笔记拼凑命中。
- 每份文档只显示一条结果：课程标题、视频标题、每视频完整逐字稿、每视频结构化总结、每视频 ready AI 总结、每份 manual 手写笔记。片段中可以只显示部分关键词，因为其他词可能在该文档的另一位置。
- 空查询返回空集合，不枚举或加载正文。分页每页最多 50 条，按来源类型、课程位置、课程 ID、视频 ID、文档 ID 确定性排序。

## 真实性与边界

SQL 在完整正文上匹配，随后只向 Python / 浏览器投影最多 320 个字符的原文片段（两端可以追加省略号）。不是先截取开头再搜索，也不把每门课程的完整大 JSON 下载进 Python。原生 SQL 的 `LIKE` 参数使用绑定值并转义 `%`、`_`、`!`，避免把用户输入当通配符或 SQL。

结构化总结检索当前 `Summary.markdown`、`Summary.title`、以及真实 `SummaryPayload` 的人类正文字段：`title`、`one_sentence_summary`、`core_problem`、章节 `title` / `summary` / 兼容 `body` / `key_points`、`key_takeaways`。当前版本 `SummaryChapter` 的标题、正文、要点也被覆盖。JSON 键名、章节 ID、时间、私有元数据、截图文件名不会作为正文命中。旧导入的空 Markdown 总结仍能由 JSON 正文命中。JSON 文本在 SQL 中逐项解码，不使用可能按默认长度截断的 `GROUP_CONCAT`。

逐字稿的 SQL 权威形态是 `Transcript` 头记录及 `TranscriptSegment` 全部正文，没有单独的正文 Markdown 列。现有 Markdown 编辑入口经 `parse_transcript_markdown`、staging、原子发布，将手写 Markdown 正文替换为当前 segments；导出的 Markdown 是 segments 的展示形式。测试真实执行这个编辑入口并验证超过 140,000 字符位置的尾部命中。没有成功入库的裸文本、旧工作目录的孤立 Markdown、原始媒体或缓存文件不属于本接口的保存正文。

仅搜索经过认证的 `WorkspaceContext` 所绑定工作区：删除的工作区/课程/视频/笔记、未发布导入课程、非 ready AI 总结、隐藏 agent 笔记均排除。源课程文本是工作区共享资料，没有 actor 字段；不把 actor 错误要求为 workspace owner。actor 私有的练习答案、评分细则、会话、阅读标记等不进入检索源。

直接读取当前源数据：编辑、删除、再生成后的下一次查询即时生效。不调用 LLM，不建立额外派生索引，不修改源数据、真实数据库、schema 或服务进程。现有全表 / 文本扫描成本仍取决于工作区正文规模；这是无新增迁移的字面检索，不是 BM25、语义向量检索或生产规模性能承诺。客户端中止请求不会承诺数据库驱动已经停止执行中的 SQL。

## 原文定位

结果包含 `source_kind`、课程/视频身份、`note_id`、真实 `excerpt`、可用的章节 `anchor` / `start_ms` / `end_ms`，以及 `reference`：

- `field` 指明实际匹配字段，例如 `segments.text`、`payload.chapters.key_points`、`payload.core_problem`、`markdown`、`content` 或 `title`。
- `ordinal` 为当前字幕段或结构化章节/收获条目的 0 基序号；`segment_id` 为实际当前字幕段 ID。
- `match_offset`、`excerpt_offset` 为所选完整原文字段的 0 基字符位置，不是字节位置，也不是整篇 JSON 的位置。
- `part_id` 标识当前具体字段片段，区分同一章的多个要点；它只供引用比较，不是可执行的 SQL 或 JSON 路径。
- `source_version` 使用原文表自身版本：当前 transcript / summary 的 `content_version`、manual note 的 `row_version`。不能要求它恒等于 `Video.content_version`。AI 总结表尚无独立版本列，其附带的视频版本只作定位提示；原文打开仍应核验当前文本。

`WorkspaceSearchDialog({ open, api, onClose, onSelect, scopeKey, returnFocusRef, initialQuery='', initialPage=1 })` 的 `onSelect(result, { query, page })` 把结果和返回检索种子交给 Page。返回 `false` 时保留弹窗，让根导航门闩处理未保存稿；异步失败原地提示。种子只在初次 mount 使用，供从原文“返回搜索结果”时重新查询；api 或工作区/actor scope 切换时不复用。关键词和结果只保存在本次 React 内存中，不写 localStorage。

独立 hook 管理 250 ms debounce、`AbortController`、单调请求序号、api/scope/open 所有权。输入更改同步使旧响应失效，即使旧 transport 忽略 abort、稍后成功或失败也不会覆盖新结果。清空、关闭、卸载、身份切换都会取消并移除旧结果。共用 `WorkspaceDialog` 的顶层 focus trap、Esc 和入口回焦；结果支持上下箭头和 Enter。

## 无法在阅读视图定位的保存字段

`POST /api/workspace/search/source-preview` 接收 `{ result_id, query, source_version, reference, expected_excerpt }`。来源类型、结果 ID、字段、序号、字幕 ID、part ID、字符位置都受固定契约约束；请求不能指定任意 SQL、私有 JSON 路径或扩大读取长度。服务先用当前公开可见性核验源身份，再复用限定到该课程/视频/笔记的全文命中 SQL，每次最多投影一个 2,500 字符窗口。

响应包含查询 echo、`available`、`changed`、`notice`、当前 `match`、`window_text`、`window_offset`、所选保存字段的 `field_length` 和前后边界。比较原请求的版本、字段、序号、part、字幕 ID、位置和原片段；变动时明确提示读的是当前窗口，而不是旧版本。仍存在但已不含原关键词时窗口失效，不返回旧摘录；删除、未发布、非 ready、隐藏 agent 或跨空间来源一律 404。源文本不从响应缓存兜底。

`window_hash` 是返回窗口 UTF-8 字符串的 SHA-256，仅校验这个片段，不能证明完整源文档没变。尤其 AI 总结没有独立 SQL 版本字段，窗口以外的改动不应被 `changed=false` 夸成完整版本证明。

`WorkspaceSearchSourceNotice({onOpen})` 明确说明当前 DOM 未精确定位。`WorkspaceSearchSourcePreview({api,result,query,open,onClose,returnFocusRef,scopeKey})` 调用 `api.loadWorkspaceSearchSourcePreview({result,query,signal})` 展示只读原文窗口；Markdown / HTML 按保存文本原样显示，不注入 HTML。根 Page 可保留 `target.searchResult` / `target.searchQuery` 并集中管理这个弹窗，ReadingPane 不必重复读取完整来源。该窗口不调用 AI，不生成全文、不提供编辑或自动回填；失败可手动重新读取。身份、查询、来源变化和关闭/卸载会取消并移除旧窗口。

## 验证

现有 bundle Python 及 frontend 依赖即可，不安装任何新组件。所有临时目录位于 `D:\event\vsummary\.cache\search-tests`；测试只写隔离内存 SQLite，不连接真实 MySQL。

```powershell
$env:PYTHONPATH='D:\event\vsummary\src'
$env:PYTHONDONTWRITEBYTECODE='1'
$env:TEMP='D:\event\vsummary\.cache\search-tests\temp'
$env:TMP=$env:TEMP
& 'D:\event\vsummary\runtime\python.exe' -m unittest discover -s tests -p test_workspace_search.py -v

Set-Location 'D:\event\vsummary\src\frontend'
& 'C:\Program Files\nodejs\node.exe' node_modules/vitest/vitest.mjs run ../../tests/frontend/workspace-fulltext-search.test.jsx ../../tests/frontend/workspace-search-source-preview.test.jsx ../../tests/frontend/workspace-dialog-focus.test.jsx ../../tests/frontend/workspace-library-search.test.jsx --maxWorkers=1
```

后端覆盖六类源、中文/大小写/多词/字面通配符、完整长文尾部、最大合法关键词窗口、真实 Markdown 编辑发布、当前版本、权限/删除/发布可见性、确定性分页、固定查询数和有界投影。前端覆盖编码与 signal、乱序响应、取消/重试/清空、关闭/卸载/身份切换、一次性种子、焦点与键盘、原文选择元数据和导航拒绝。

截至本次独立验证：后端 31/31；新全文搜索与原文窗口 UI 36/36，加既有 focus / 标题搜索回归共 60/60。没有安装组件、启动真实数据库或调用 AI。Node 可执行文件使用已有系统运行时（没有移动或新增），Python 使用已有 D 盘 bundle；构建缓存与测试临时目录均在项目 D 盘。

MySQL 分支的 SQLAlchemy 语句编译测试只能验证生成 SQL 结构；不能证明 MySQL 8.4 的实际 `JSON_TABLE` 语法、长字符串与字符偏移。交付前根集成必须在明确隔离的测试/还原库实际运行，不能把 SQLite green 宣称为真实 MySQL 验证。禁止借此连接生产库执行迁移。

## 初学者关键词

- 全文检索（full-text search）：在全部保存正文中查找，不只搜标题或开头。
- 投影（projection）：数据库只把所需的小字段或片段传给程序，避免整篇大文档搬来搬去。
- 请求竞态（request race）：先发请求可能后返回；取消加请求序号保证新结果不被旧响应盖住。

下次可描述：“按当前工作区，字面 AND 检索完整保存正文，返回有界原文片段和可验证定位；检查长文尾部、版本更新、删除隔离与乱序响应。”
