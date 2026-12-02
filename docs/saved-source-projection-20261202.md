# 保存时原文的阅读投影（数据模型、降级策略与前端实现）

日期：2026-12-02  
对应路线图：`docs/cookie-practice-issues-and-roadmap-20261122.md` → **P2：保存时原文的阅读投影**  
落点范围：纯前端展示层改造（`src/frontend/packages/workspace-ui/` 与 `tests/frontend/`），不改动后端接口、不改动数据库存储结构、不新增依赖。

---

## 1. 背景与目标

在练习本人核对记录（`PracticeIssuePanel` → `PracticeIssueSnapshot`）中，当题目满足 `reference_visible === true` 且存在 `snapshot.source_snapshot` 时，原有界面通过 `CompleteSnapshot` 直接把完整的 `source_snapshot` JSON 铺给读者。读者第一眼看到的是 `series_id`、`video_id`、`transcript_version`、`range_includes_boundary_segments` 等机器字段，难以顺畅对照当时保存的原段落与时间位置。

本次改造在同一安静的折叠区（`完整来源快照`）内分为两层：

1. **第一层（阅读投影，展开即见）**：先展示人可读的核心对照信息——**保存时课名**、**来源版本**、**时间定位**与**原段落正文**。
2. **第二层（原始记录，按需展开）**：在同一折叠区底部保留次级折叠项 **「查看原始记录」**，展开后以 `<pre>` 原样展示未经改动的完整 `JSON.stringify(source_snapshot, null, 2)` 供追溯。

---

## 2. 后端已有契约与数据模型

后端在生成练习集时于 `practice_repository.py:_source()` 中将原文快照写入 `practice_sets.source_snapshot`，并在创建核对记录时由 `practice_issue_repository.py:_snapshot()` 深拷贝冻结到 `practice_issues.snapshot.source_snapshot`。当且仅当 `reference_visible === true` 时返回给前端，未作答/未完成评阅时返回 `null`。

典型 `source_snapshot` 结构：

```json
{
  "title": "第一课 · 发现与匹配",
  "series_id": "01...",
  "video_id": "01...",
  "source_version": 3,
  "transcript_version": 3,
  "segments": [
    {
      "id": "seg-1",
      "start_seconds": 12.5,
      "end_seconds": 18.2,
      "text": "发现成功只表示双方看到了彼此的元数据，并不代表任意 QoS 配置都能建立通信。"
    }
  ],
  "range_includes_boundary_segments": true
}
```

### 前端只读投影模型（`savedSourceProjection.js`）

`projectSavedSourceSnapshot(sourceSnapshot, { referenceVisible, fallbackCourseTitle })` 为纯函数，只读取字段并构造派生视图对象，输出结构如下：

| 投影字段 | 来源与解析规则 |
| --- | --- |
| `courseTitle` | 依次取 `sourceSnapshot.title` → `sourceSnapshot.video_title` → `sourceSnapshot.series_title` → `fallbackCourseTitle`（如 `saved.practice.title`）→ `null` |
| `courseTitleSource` | `"snapshot"` \| `"practice_fallback"` \| `"missing"` |
| `seriesTitle` | 若 `sourceSnapshot.series_title` 非空且与 `courseTitle` 不同则保留，用于辅助展示 |
| `sourceVersion` | `sourceSnapshot.source_version`（有效整数） |
| `transcriptVersion` | `sourceSnapshot.transcript_version`（有效整数，存在时附加展示） |
| `contentVersion` | `sourceSnapshot.content_version`（有效整数，存在且未与 `transcriptVersion` 重复时展示） |
| `rangeIncludesBoundarySegments` | `sourceSnapshot.range_includes_boundary_segments === true` |
| `timeRange` | 汇总所有具备有效时间戳段落的最早起点与最晚终点，生成只读区间文本（如 `00:12 - 01:45`）；无有效时间戳时为 `null` |
| `segments` | 按原顺序映射每条可读段落：`{ key, index, id, text, startSeconds, endSeconds, timeLabel }`；**`text` 原样保留，绝不截断或清洗** |
| `skippedSegmentCount` | `segments` 数组中非对象或 `text` 非字符串的条目数（用于诚实提示） |
| `degraded` | 当不存在任何可阅读文本段落时为 `true` |

---

## 3. 三条硬约束（代码与测试双重锁死）

1. **不得改动快照原字节**
   - 投影函数严格只读，不修改 `sourceSnapshot` 及其嵌套数组/对象（测试中对输入执行递归 `Object.freeze` 并断言前后 `JSON.stringify` 完全一致）。
   - 第二层「查看原始记录」直接序列化传入的原始 `sourceSnapshot` 对象，所有未知/扩展机器字段原样保留。
2. **不得跳到最新正文**
   - 投影层不渲染任何 `<a href>`、播放跳转按钮或回看最新正文入口，不调用 `onSeek` / `onSelectVideo` / `onOpenReference`，也不发起任何网络请求读取最新字幕或课程内容。
   - 顶部与段落上的时间定位均为纯展示文本（`tabular-nums`），即使当前课程已更新至更高版本（`stale: true`），也只展示保存当时冻结的版本与段落。
3. **不得突破未答遮蔽**
   - `PracticeIssueSnapshot` 仅在 `saved.reference_visible && saved.source_snapshot` 时挂载投影组件。
   - `projectSavedSourceSnapshot` 与 `SavedSourceSnapshotProjection` 自身也双重校验 `referenceVisible === true`：只要为 `false` 或缺失，立刻返回 `null`，未作答/未出评阅时绝不泄露参考答案或原文快照。

---

## 4. 降级策略

| 异常 / 缺省场景 | 展示降级策略 |
| --- | --- |
| `source_snapshot` 缺少 `title`（如早期或精简快照） | 优先回退展示 `saved.practice.title` 并轻标注「沿用练习标题」；若仍缺失则诚实显示「未记录课名」，不编造标题 |
| 段落缺少 `start_seconds`/`end_seconds` | 兼容读取毫秒字段 `start_ms`/`end_ms` 换算为秒；若均无有效非负有限数值，则诚实显示「未记录时间定位」，不展示 `00:00` 或 `NaN` |
| `segments` 为空或包含非文本条目 | 保留顶部元信息并显示安静提示「快照未包含可阅读的原文段落，可展开下方『查看原始记录』核对完整字段」，若仅部分条目不可读则注明跳过条数；第二层完整 JSON 始终可追溯 |
| 外层折叠区收起后再次打开 | 自动复位第二层「查看原始记录」为折叠态，确保读者下次展开时先看到人可读的第一层投影 |

---

## 5. 实现与验证记录

### 改动文件清单
- 新增：`src/frontend/packages/workspace-ui/src/workspace/model/savedSourceProjection.js`
- 新增：`src/frontend/packages/workspace-ui/src/workspace/ui/views/SavedSourceSnapshotProjection.jsx`
- 新增：`src/frontend/packages/workspace-ui/src/workspace/ui/views/savedSourceSnapshotProjection.css`
- 修改：`src/frontend/packages/workspace-ui/src/workspace/ui/views/PracticeIssuePanel.jsx`
- 新增测试：`tests/frontend/workspace-saved-source-projection.test.jsx`
- 新增文档：`docs/saved-source-projection-20261202.md`

### 测试与构建结果
1. **包边界校验**：`npm run verify:workspace-ui-boundary` 通过（0 违规）。
2. **新增与相关测试**：
   - `tests/frontend/workspace-saved-source-projection.test.jsx`：**5 / 5 通过**（逐条锁死原字节不变、不跳最新正文、未答遮蔽不破、缺省降级与 `PracticeIssuePanel` 集成）。
   - `tests/frontend/workspace-practice-issues.test.jsx`：**59 / 59 通过**。
   - `tests/frontend/workspace-practice-issue-history.test.jsx`：**76 / 76 通过**。
3. **前端全量 Vitest（`npx vitest run --maxWorkers=4`）**：**151 / 152 文件通过，2,781 / 2,782 用例通过**；唯一失败项为既有无关测试 `tests/frontend/workspace-review-conflict-freshness.test.jsx:216`（该测试硬编码了 `due_at: "2026-12-02T01:00:00Z"` 且继承 `is_due: false`，因当前本机系统时钟已越过 `2026-12-02T09:00+08:00` 导致预期偏差，未擅自修改无关测试）。
4. **生产构建与发布**：
   - `npm run build:workspace-ui` + `npx vite build` 均成功退出（exit code 0），主入口 `index-CCfl9-5F.js` 为 `488.17 kB`（gzip `140.26 kB`），零 `>500 kB` chunk 告警。
   - 原子发布至 `http://127.0.0.1:4173/`（保留旧哈希资源），`curl /` 与 `curl /api/health` 均为 `200`。
5. **线上 3 状态截图核验（0 console error / 0 page error）**：
   - 折叠态：`.cache/mobbin-learning-view-explore/live-4173-saved-source-collapsed.png`
   - 展开第一层（人可读投影）：`.cache/mobbin-learning-view-explore/live-4173-saved-source-layer1.png`
   - 展开第二层（完整原始 JSON）：`.cache/mobbin-learning-view-explore/live-4173-saved-source-layer2-json.png`
