# 全站后端联调验收记录（2026-12-02）

验收时间：2026-12-02 06:10–06:17（Asia/Shanghai）

验收对象：`http://127.0.0.1:4173`（本地常驻后端 + 前端 dist）

验收边界：只读 GET，不触发真实模型生成，不执行备份/恢复，不修改产品源码。

## 结论摘要

- 当前 HEAD：`560ca1a perf(practice): reuse checkpoints, cache validated responses, and tighten grounding`（2026-12-02 06:09:05 +08:00）。
- 后端已按 `start.bat` 等价环境重启：监听 PID **33460**，`/api/health` 返回 `{"status":"ok"}`，活动任务数 0。
- 本次要求的接口全部在线：健康检查、学习证据时间线、核对清单、流水线状态、备份 preflight、前端首页均返回 200；没有“未上线”项。
- 前端为最新构建：`index-DnLVHQmB.js`，dist 构建时间 2026-12-02 05:29:02；首页与全部 6 个静态资源均为 200，浏览器加载 0 失败、0 页面错误。
- 未验证：真实模型生成与生成质量、真实中断后的续跑、核对清单有数据时的 `navigation_status` / `answer_status`、真实备份与恢复。

## 一、提交与工作区状态

HEAD 及近期 main 提交：

| Commit | 时间（+08:00） | 说明 |
| --- | --- | --- |
| `ac6c24e` | 2026-12-02 03:52:55 | 学习证据时间线后端（含 `GET /api/learning/evidence-timeline`） |
| `565b753` | 2026-12-02 04:39:40 | AI 概括统一流水线 + `class_notes` 课堂笔记 + checkpoint 续跑（23 个后端/测试文件） |
| `7a67a3e` | 2026-12-02 05:00:11 | 前端首屏拆包 |
| `1a05d2a` | 2026-12-02 05:17:36 | 前端对象键流水线合同 |
| `ce8b760` | 2026-12-02 05:22:51 | 备份与恢复演练向导 UI |
| `c8e9af8` | 2026-12-02 05:38:04 | 备份 preflight / restore preview 后端 |
| `560ca1a` | 2026-12-02 06:09:05 | practice 检查点复用与缓存（验收时 HEAD） |

说明：

- 任务开始时提到的备份 preflight 在途文件（`src/backend/local/backup_preflight.py`、`src/backend/local/routes/backup.py`）已在 `c8e9af8` 进入 main，不再是未提交状态。
- 验收时 `git status --short` 为空，无其他 agent 的在途改动混入工作区。

## 二、后端重启记录

重启方式：使用项目现有的 `.cache/start-vsummary-hidden.ps1`，其环境与 `start.bat` 等价（`VSUMMARY_DATA=.vsummary`、`VSUMMARY_CACHE=.cache`、`PYTHONPATH=src`、端口 4173、`--managed-mysql-home runtime/mysql`、`--managed-data-root .vsummary`）。数据目录不变，MySQL 未重装，未执行破坏性迁移。

| 项目 | 重启前 | 重启后 |
| --- | --- | --- |
| 监听 PID | 25332（python，启动 2026-12-02 04:06:52） | **33460**（python，`D:\event\vsummary\runtime\python.exe`，启动 2026-12-02 06:10:51） |
| `/api/health` | `{"status":"ok"}` | `{"status":"ok"}` |
| 任务统计（succeeded / failed / cancelled） | 43 / 33 / 7 | 43 / 33 / 7 |
| 活动任务数 | 0 | 0 |
| 根页面 index | `index-DnLVHQmB.js` | `index-DnLVHQmB.js` |
| MySQL PID | 18616（`127.0.0.1:63815`） | 18616（未重启） |

- 旧进程启动于 04:06:52，早于 `565b753`（04:39）、`7a67a3e`（05:00）、`1a05d2a`（05:17）、`c8e9af8`（05:38）、`560ca1a`（06:09），未加载这些提交的代码；重启后的 33460 启动于 06:10:51，晚于 HEAD，运行的是当前 main。
- 启动日志：`logs/server-20261202-061051.out.log`、`logs/server-20261202-061051.err.log`，其中记录 `Started server process [33460]` 与 `cookie ready at http://127.0.0.1:4173`（06:10:59）。
- 中间曾出现临时子进程 29636（06:04:06 启动），已在最终重启时停止；最终对外监听的是 33460。

## 三、接口实测结果

环境：`http://127.0.0.1:4173`；工作区 `01M7N0MS7DNC7Y1W5GMKP458EJ`；actor `local-user`；全部为只读 GET。原始响应快照见 `.cache/acceptance-20261202/fresh-check.json`（本地验收缓存，不提交）。

| # | 接口 | 路径 | 状态码 | 新字段 / 响应形状 | 备注 |
| --- | --- | --- | --- | --- | --- |
| 1 | 健康检查 | `/api/health` | 200 | `{"status":"ok"}` | 重启前后一致 |
| 2 | 学习证据时间线 | `/api/learning/evidence-timeline?expected_workspace_id=01M7N0MS7DNC7Y1W5GMKP458EJ&expected_actor_id=local-user&state=all&limit=5` | 200 | 顶层 `scope, items, limit, has_more, next_cursor`；返回 5 条；item 含 `target_id, family_id, link_status, objective, question_excerpt, series_id, series_title, video_id, video_title, source_version, source_versions, current_source_version, source_status, first_seen_at, last_evidence_at, anchors, states, stale_evidence, practice_evidence, superseded, superseded_by, changes_to_successor, changes_from_predecessor, same_anchor_targets` | 实测样例 `source_status=stale`、`superseded=false`；`states` 含 `read / explained_once / applied_in_new_scenario / retained_next_day / pending_review`；`anchors` 含 `start_seconds, end_seconds, quote_excerpt, quote_sha256`；`same_anchor_targets` 每项含 `target_id, objective_excerpt, first_seen_at, source_version`，无关时为空数组 |
| 3 | 核对清单 | `/api/practice/issues?expected_workspace_id=01M7N0MS7DNC7Y1W5GMKP458EJ&expected_actor_id=local-user&state=all&limit=5` | 200 | `{"scope":{"workspace_id":"01M7N0MS7DNC7Y1W5GMKP458EJ","actor_id":"local-user"},"items":[],"limit":5,"has_more":false,"next_cursor":null}` | 当前 0 条记录，`navigation_status` / `answer_status` 未在真实响应中观测；字段由代码确认：`practice_issue_repository.py:400` 计算 `answer_status`，`:425` 与 `:470-471` 保证每条 item 合并 `navigation_status` / `answer_status` |
| 4 | 流水线状态 | `/api/videos/01M7N9SDTAZRBK69ES7QMD7SHC/01M7N9SDTKS0FJN2DBH9CAZ4AY/ai-summary/pipeline/status` | 200 | `job_id=null, status=idle, job_status=null, template=null, current_stage=null, progress=0.0, complete=false, attempt_count=null, has_failed_stage=false, completed_stages=0, total_stages=3`；`stages` 为对象键 `summary / mindmap / knowledge_cards`，每阶段含 `id, label, status, progress, detail, error, result, started_at, finished_at`；`results` 同为这三个键且均为 `null` | 无历史 pipeline job（`GET /api/jobs?operation=generate_video_ai_summary_pipeline` total=0），因此只验证了路由存在与 idle 响应形状，未新建 job、未触发模型 |
| 5 | 备份 preflight（正常目标） | `/api/backup/preflight?destination=D:\cache\acceptance-backup-20261202` | 200 | `state=ready_for_cold_backup, executes_backup=false, writes_performed=false, model_calls=0`；`checks=12, blockers=0, warnings=1` | 全只读；唯一 warning 为备份目标与原始数据在同一块物理磁盘上，无法防范整盘损坏 |
| 6 | 备份 preflight（应用目录内目标，安全反例） | `/api/backup/preflight?destination=D:\event\vsummary\acceptance-backup-probe` | 200 | `state=blocked, executes_backup=false, writes_performed=false, model_calls=0`；`checks=12, blockers=1` | blocker 为“源与目标相同或互相包含，拒绝操作”，嵌套目标被正确拦截 |
| 7 | OpenAPI 路由清单 | `/openapi.json` | 200 | 6 条目标路径均存在 | 包括 `/api/health`、`/api/learning/evidence-timeline`、`/api/practice/issues`、`/api/videos/{series_id}/{video_id}/ai-summary/pipeline/status`、`/api/backup/preflight`、`/api/backup/restore-preview` |
| 8 | 前端首页 | `/` | 200 | HTML 736 字节，`<title>cookie</title>`，挂载点 `#root` | 静态资源见下一节 |

补充：`/api/backup/restore-preview` 只在 `/openapi.json` 中确认已注册，未实际调用（避免读取不存在的备份路径产生误导性结果）；按要求，本次备份只验收 preflight，没有执行备份或恢复。

## 四、前端加载验收

dist 构建目录：`src/frontend/dist`，最后写入时间 2026-12-02 05:29:02（晚于 `7a67a3e` 05:00:11 与 `1a05d2a` 05:17:36，覆盖本轮前端提交；`560ca1a` 不含前端改动）。

| 资源 | 状态码 | 大小 |
| --- | --- | --- |
| `/assets/index-DnLVHQmB.js` | 200 | 488,165 bytes |
| `/assets/index-BeVCQ4_7.css` | 200 | 154,342 bytes |
| `/assets/vendor-react-Dj04zrcb.js` | 200 | 192,520 bytes |
| `/assets/vendor-ui-BxlSfXgK.js` | 200 | 19,874 bytes |
| `/assets/vendor-icons-DnkJ60pI.js` | 200 | 24,918 bytes |
| `/assets/vendor-motion-CmS8nMmV.js` | 200 | 126,174 bytes |

- 首页 HTML 为 `index.html` 最新构建，引用的 6 个资源全部 200，无 404。
- 无头 Chromium 实际打开 `http://127.0.0.1:4173/`：HTTP 200，页面标题 `cookie`，`#root` 渲染出书库（3 个系列 / 24 个视频）；**0 个失败响应、0 个请求失败、0 个页面错误、0 个 console error**。
- 截图：`.cache/acceptance-20261202/frontend-loaded.png`（本地验收缓存，不提交）。

## 五、明确未验证项

1. **未触发真实模型生成**：`summary -> mindmap -> knowledge_cards` 的真实执行、`class_notes`（课堂笔记）结构化内容质量、阶段结果 `results`、单阶段失败后的重试，均未在线上验证；流水线接口只验证了 `idle` 状态形状。
2. **未验证真实中断续跑**：进程重启 / 网络 / 取消后的 checkpoint 续跑语义由代码与单元测试覆盖，本次验收没有制造真实中断，也未启动生成任务。
3. **核对清单数据为空**：`/api/practice/issues` 返回 0 条，`navigation_status` / `answer_status` 只做了代码级确认，未观测真实 item。
4. **未执行备份 / 恢复**：只调用只读 preflight；`restore-preview` 未调用，实际备份文件生成、恢复演练均未验证。
5. **未做并发、负载、长时间运行与真实前端交互测试**：前端只验证了首页加载和静态资源，没有逐页点击或提交表单。

## 六、复现入口

- 健康检查：`Invoke-RestMethod http://127.0.0.1:4173/api/health`
- 原始接口探测快照：`.cache/acceptance-20261202/fresh-check.json`
- 前端无头浏览器检查脚本：`.cache/acceptance-20261202/check-frontend.cjs`
- 启动 helper：`.cache/start-vsummary-hidden.ps1`（等价于 `start.bat` 的环境设置）

## 验收结论

当前 main 上的后端提交已全部在 4173 进程生效；本次要求的只读接口全部返回 200，前端为最新构建且加载无错误，备份 preflight 已上线且能正确拦截不安全目标。无“未上线”项。真实模型生成、断点续跑、备份恢复，以及核对清单有数据时的导航字段，仍属于后续联调需要覆盖的范围。
