# 练习与复习：真实接口 → 前端契约桥接

## 这份检查证明什么

这是跨层契约测试（contract test）：在内存中建立合成课程，调用当前真实 FastAPI 练习、复习路由，再把原始 HTTP JSON 交给当前真实 `reviewApi.js` 和 `reviewRecall.js`。它检查双方对账号、用途、作答记录、来源版本及暂停状态的理解是否一致。

它不是模型准确率测试，不是人工审核后的标准答案（gold），也不是生产数据库、MySQL 并发锁或线上服务验证。所有评分内容由明确标记的 fake generator 提供；两遍合成评阅一致不能证明教学判断正确。

## 工具与安全边界

- `D:\event\vsummary\tools\practice_frontend_contract_bridge.py`：真实路由与工程断言、保存原始响应、运行已有 esbuild/Node。
- `D:\event\vsummary\tools\practice_frontend_contract_bridge.mjs`：导入实际前端模块；既验证规范化，又核对真实 API wrapper 的路径和请求体。
- 复用现有 `tests.test_practice` / `tests.test_learning_reviews` 内存 fixture，不修改这两份文件。
- SQLAlchemy engine 创建被限制为 SQLite memory-only；持久数据库 URL 明确拒绝。HTTP 网络 transport 与真实模型入口被阻断。
- 不启动或重启应用，不安装依赖，不下载模型，不读用户练习数据，不执行迁移，不删除或移动文件。
- 输出必须是 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\contract-bridge` 下一个全新目录。拒绝覆盖、`..`、重解析点及 C 盘输出。
- 临时目录及 Node 编译缓存都在该次 D 盘输出目录；Python 不生成 `.pyc`。

## 覆盖的真实业务状态

1. 未作答、可靠薄弱题、可靠巩固候选、明确加入补弱或隔天检验、POST 幂等重放。
2. 新作答等待评阅时暂停提醒；仅改变日期、重放旧 POST 均不恢复提醒。
3. 新成功作答不能偷偷替换旧基线；明确用途 + attempt + 最新版本后才转换或重新绑定；过期版本返回 409 当前 receipt。
4. 隔天检验与补弱之间的显式转换；薄弱点响应保留实际 `queued_purpose` 与安排时的原 attempt。
5. 合成最新任务 payload 不匹配时，真实队列返回 `attempt_id: null`、pending、inactive；前端接受暂停记录，却拒绝把 null 当可靠结果或到期提醒。
6. 来源版本改变后的历史投影、原记录对照、同工作区另一账号的空队列与访问拒绝；不泄漏其他账号的冲突 receipt。
7. 简答、单选、多选三种实际题型；原题、原作答、参考解释、反馈及草稿的正确关联。
8. 约 46 KiB 完整来源材料，以及包含 CRLF、中文、Unicode、emoji、Markdown code fence 的长答案；材料与提交全文逐字核对，短证据引文不代替原文。
9. 合成 scoped DELETE 确认，删除安排不改变原课程 snapshot、原提交和原评分记录。

派生的 malformed latest / 自相矛盾状态反例在报告中另行标记，不冒充后端真实响应。

## 已运行结果

通过记录：`D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\contract-bridge\synthetic-v2\manifest.json`。

- 90 个真实内存 HTTP 响应，454 条 Python 工程断言通过。
- 前端 83/83 通过，其中 26 份 queue、17 份 receipt、7 份 focus、8 次原记录 recall；5 个独立 recall 身份。
- fake generation 2 次、fake grading 4 次；真实模型 0 次、持久数据库 0、应用服务操作 0、新安装 0。
- 两份完整来源为 46,480 / 46,529 UTF-8 字节。长简答每份 6,684 UTF-8 字节、4,185 个 UTF-16 单元；选择题保存其完整规范化选项序列。
- 原文件摘要在运行前后相同。`http-contract.json` 保存真实响应与合成全文；`esbuild-metafile.json` 标明实际打包输入；`frontend-results.json` 保存逐项结果。
- `synthetic-v1` 只因合成 fixture 错误地创建第二份同视频 Transcript，违反已有主键约束而失败；已修 fixture 后运行 v2。失败证据保留，不算产品缺陷。

### 本次复用与磁盘位置

没有新增依赖。Python 使用 `D:\event\vsummary\runtime\python.exe`；esbuild 0.27.4 使用 `D:\event\vsummary\src\frontend\node_modules\esbuild\lib\main.js`。复用既有 `C:\Program Files\nodejs\node.exe`（v26.3.0），没有在 C 盘安装或迁移 Node。

v2 产物（含本次 Node 编译缓存）共 12 个文件、2,027,579 字节，都在 D 盘。v1 保留 2 个失败证据文件、10,891 字节。这不是全 C 盘增长归因审计，不据此宣称 C 盘零写入。

## 自己如何复查

在 PowerShell 中用一个尚不存在的新输出目录运行，例如：

```powershell
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:NPM_CONFIG_CACHE = 'D:\cache\npm'
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 `
  'D:\event\vsummary\tools\practice_frontend_contract_bridge.py' `
  --output 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\contract-bridge\synthetic-v3' `
  --node 'C:\Program Files\nodejs\node.exe'
```

先看 `manifest.json` 的 status、真实/合成调用次数和源码摘要是否保持；若失败，再看 `failure.log` 或 `frontend-results.json` 的具体项。源码在运行中发生变化时，应换一个新目录重跑，而不是沿用旧证据。

可以这样描述同类问题：“后端合法返回了暂停复习的 null latest attempt，但前端把它当格式错误；请补真实接口到前端的契约回归。”先核对身份和字段含义，再判断状态，不用猜测或自动重提请求来掩盖错误。
