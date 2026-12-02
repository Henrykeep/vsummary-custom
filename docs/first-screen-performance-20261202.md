# 首屏加载性能优化实测与改动记录（2026-12-02）

## 背景与原则

对应 `docs/cookie-practice-issues-and-roadmap-20261122.md` 中的「P2：首屏加载性能」。纯前端改动，不触碰后端，不新增依赖，不调大 Vite 默认 `chunkSizeWarningLimit`（500 kB），不隐藏 loading 状态，不删减任何功能（练习、笔记、AI 对话、模型设置与完整材料保持原样）。

## 测量方法（同一设备、同一缓存条件）

- **测试对象**：本地 `http://127.0.0.1:4173/`（生产构建产物，uvicorn 托管，Edge 1440×900 无头浏览器）。
- **缓存条件**：每次运行使用全新 BrowserContext 并通过 CDP `Network.setCacheDisabled(true)` 关闭 HTTP 缓存（模拟真实冷启动首次访问），连续执行 5 次取中位数；另测从书架打开课节并进入练习（3 次取中位数）。
- **采集指标**：Resource Timing（真实 `transferSize` / `encodedBodySize` / `decodedBodySize`）、Navigation Timing（`domInteractive`、`domContentLoaded`、`loadEventEnd`）、Paint / LCP（`FCP`、`LCP`）、CDP `Performance.getMetrics`（`ScriptDuration`、`TaskDuration`、`JSHeapUsedSize`）及练习首次打开耗时。
- **原始日志**：
  - 基线：`.cache/mobbin-learning-view-explore/perf-baseline.json`（基线构建 `index-DA1PbiQ6.js`）
  - 优化后：`.cache/mobbin-learning-view-explore/perf-after-idle.json`（优化构建 `index-B-co0y6y.js`）

## 根因分析（基线主入口 `index-DA1PbiQ6.js` 952.78 kB / 278.83 kB gzip）

对基线 `index-DA1PbiQ6.js` 进行模块级体积审计，确认以下**书架首屏完全不需要**的模块被同步打入主入口：

1. **分栏拖拽布局引擎**（~347 KiB 未压缩 / ~137 kB 压缩后）：`WorkspaceStudioPanels.jsx` 同步引入 `react-mosaic-component`、`lodash-es`、`react-dnd`、`dnd-core`、`react-dnd-html5-backend`、`react-dnd-touch-backend`、`dnd-multi-backend`、`immutability-helper`、`redux` 以及 `react-mosaic-component.css`。该模块仅在用户进入课程并切到「自由分屏」时使用，书架首屏与默认专注阅读模式均不使用。
2. **KaTeX 数学样式**（`katex/dist/katex.min.css`）：在全局 `styles.css` 顶层引入，导致首屏 CSS 增大约 94 KiB（含公式字体声明）；实际仅 `WorkspaceMarkdownMessage`（已懒加载）渲染公式。
3. **课程内侧栏与 AI 对话抽屉**：`WorkspaceLibraryPanel`（31.9 kB）、`ChatDrawer` + `WorkspaceChatPanel`（~32 kB）仅在进入课程或打开对话时渲染，书架首屏不挂载。
4. **设置控件、字幕设置与按需 API Normalizer**：
   - `WorkspaceNativeSubtitleSettings` 同步引入 `WorkspaceSettingsControls`（11.4 kB）与自身（8.2 kB），且其常量 `DEFAULT_SUBTITLE_STYLE` 被 `WorkspaceVideoPlayer` 同步依赖。
   - `WorkspaceReadingPane` 同步引入 `WorkspaceReaderPreferencesControls`（仅点击「阅读设置」弹窗后渲染）。
   - `workspaceApi.js` 顶层同步引入 `learningEvidenceApi`（含 `learningEvidenceTimeline.js` 15.5 kB）、`practiceIssueApi`（含 `practiceIssueInbox.js`）、`reviewApi`（8.3 kB）、`workspaceSearchApi`；`localHost.jsx` 顶层同步引入 `localImportActions.js`。
5. **稳定运行时未独立缓存**：`react` / `react-dom` / `scheduler`（192.5 kB）与 `tailwind-merge`（19.9 kB）混在业务主入口中，每次业务发布都会使其浏览器缓存失效。

## 实施改动

1. **分栏拖拽引擎按需加载**：
   - [`WorkspacePage.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx) 将 `WorkspaceStudioPanels`、`WorkspaceLibraryPanel`、`ChatDrawer`、`WorkspaceChatPanel`、`WorkspaceNativeSubtitleSettings` 改为 `React.lazy` 按需加载，均保留明确的 `<Suspense fallback={<WorkspaceSidePaneLoadingState ... />}>` 过渡态（不隐藏 loading，不出现空白）。
   - `ChatDrawer` 仅在首次打开时挂载并拉取分块，打开后保持挂载以保留退场动画与焦点归还。
   - 将 `react-mosaic-component/react-mosaic-component.css` 从全局 [`styles.css`](../src/frontend/packages/workspace-ui/src/styles.css) 移入 [`WorkspaceStudioPanels.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceStudioPanels.jsx)。
2. **KaTeX 样式随 Markdown 懒加载**：
   - 将 `katex/dist/katex.min.css` 从全局 [`styles.css`](../src/frontend/packages/workspace-ui/src/styles.css) 移入已懒加载的 [`WorkspaceMarkdownMessage.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceMarkdownMessage.jsx)。
3. **解耦轻量常量与按需控件**：
   - 抽出 [`subtitleStyle.js`](../src/frontend/packages/workspace-ui/src/workspace/model/subtitleStyle.js) 承载 `DEFAULT_SUBTITLE_STYLE`（[`WorkspaceNativeSubtitleSettings.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceNativeSubtitleSettings.jsx) 保持导入并重导出兼容）；[`WorkspaceLearningActionsMenu.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceLearningActionsMenu.jsx) 改为按需懒加载 `WorkspaceNativeSubtitleSettings`。
   - [`WorkspaceLazyExports.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLazyExports.jsx) 与 [`WorkspaceReadingPane.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceReadingPane.jsx) 改为按需加载 `WorkspaceReaderPreferencesControls`。
4. **按需动态 import 次级 API 与导入动作**：
   - [`workspaceApi.js`](../src/frontend/packages/workspace-ui/src/workspace/model/workspaceApi.js) 保持同步导出完全一致的方法名（确保功能检测 `Boolean(api.load*)` 不变），内部首次调用时再动态 `import` `learningEvidenceApi`、`practiceIssueApi`、`reviewApi`、`workspaceSearchApi`。
   - [`localHost.jsx`](../src/frontend/src/local-features/workspace/localHost.jsx) 延迟加载 `localImportActions`。
5. **长期缓存 Vendor 拆包**（[`vite.config.js`](../src/frontend/vite.config.js)）：
   - 新增 `vendor-react`（`react` / `react-dom` / `scheduler`）、`vendor-ui`（`tailwind-merge` / `clsx`）与 `vendor-mosaic`（`react-mosaic-component` / `react-dnd*` / `dnd-core` / `lodash-es` / `immutability-helper` / `redux`，仅在进入分屏时下载）。
   - `chunkSizeWarningLimit` 维持 Vite 默认 500 kB，构建已**零超限告警**。

## 前后实测对照表（5 次冷启动中位数，同一设备 `127.0.0.1:4173`）

| 指标 | 优化前（基线 `index-DA1PbiQ6.js`） | 优化后（`index-B-co0y6y.js`） | 变化 |
| --- | ---: | ---: | ---: |
| 主入口 `index-*.js`（原始 / gzip） | 930.45 KiB / 270.81 KiB | **475.52 KiB / 135.76 KiB** | **-48.9% / -49.9%**（清零 500 kB 告警） |
| 首屏 JS 总传输（transfer / decoded） | 331.26 KiB / 1,109.82 KiB | **261.05 KiB / 857.42 KiB** | **-21.2% / -22.7%**（-70.2 KiB 传输） |
| 首屏 CSS 总传输（transfer / decoded） | 44.15 KiB / 262.53 KiB | **27.74 KiB / 168.17 KiB** | **-37.2% / -35.9%**（-16.4 KiB 传输） |
| 首屏 JS + CSS 总传输 | 375.41 KiB | **288.79 KiB** | **-23.1%**（-86.6 KiB） |
| `domContentLoaded` / `loadEventEnd` | 76.8 ms / 76.9 ms | **63.0 ms / 63.2 ms** | **-17.9%** |
| FCP（First Contentful Paint） | 132.0 ms | **116.0 ms** | **-12.1%** |
| LCP（Largest Contentful Paint） | 356.0 ms | **352.0 ms** | **-1.1%** |
| V8 `ScriptDuration`（parse+eval） | 101.33 ms | **99.78 ms** | **-1.5%** |
| `TaskDuration` | 424.93 ms | **402.74 ms** | **-5.2%** |
| `JSHeapUsedSize` | 6.41 MB | **6.08 MB** | **-5.1%** |
| 书架进入课节后打开练习（3 次中位数） | 63.5 ms | **40.1 ms** | **-36.9%** |

> 说明：紧随高负载 4-worker Vitest + Vite 构建后立即测得的一次冷跑（`perf-after.json`）受本机 CPU 抖动影响 `ScriptDuration` 偏高（134.23 ms），静置后在同等空闲 CPU 条件下复测（`perf-after-idle.json`）为 99.78 ms。本地回环 `127.0.0.1` 几乎无网络 RTT，LCP（~352 ms）目前主要由 `/api/videos` 数据返回与课程封面图渲染决定；弱网或二次访问（`vendor-react` / `vendor-motion` / `vendor-icons` / `vendor-ui` 命中长缓存）下减少的 ~86.6 KiB 冷传输与 ~113 KiB 缓存复用收益会更明显。

## 验收核对

- **旧版本资源仍可访问**：发布保留了历史哈希产物，实测 `GET http://127.0.0.1:4173/assets/index-DA1PbiQ6.js` → **`HTTP 200`（952,783 B）**；新入口 `GET /assets/index-B-co0y6y.js` → **`HTTP 200`（486,930 B）**。
- **按需加载验证**：书架首屏仅加载 7 个基础 JS 分块（不含 `vendor-mosaic`、`WorkspaceStudioPanels`、`WorkspaceLibraryPanel`、`ChatDrawer`、`WorkspaceChatPanel`、`vendor-markdown`）；进入课程、切换「自由分屏」并打开「分析助手」抽屉后，上述分块按需拉取且无空白或状态丢失，`consoleErrors: []`、`pageErrors: []`。
- **线上截图**：
  - 书架首屏：[`.cache/mobbin-learning-view-explore/live-4173-perf-home.png`](../.cache/mobbin-learning-view-explore/live-4173-perf-home.png)
  - 课程分屏 + 对话抽屉按需加载态：[`.cache/mobbin-learning-view-explore/live-4173-perf-split-lazy.png`](../.cache/mobbin-learning-view-explore/live-4173-perf-split-lazy.png)
- **测试**：`npm run verify:workspace-ui-boundary` 通过；前端全量 Vitest（`npx vitest run --maxWorkers=4`）**148 / 148 文件，2,760 / 2,760 用例全部通过，0 失败**。

## 未覆盖项

- 当前主入口中仍保留了 `WorkspacePage.jsx`（含全部课程态状态钩子）、`workspaceReducer.js`、`workspaceContentActions.js` 与 `WorkspaceVideoPlayer`；若后续希望进一步把首屏 JS 总解码体积压到 500 KiB 以内，可将 `WorkspacePage` 拆为轻量 `WorkspaceLibraryShell` 与懒加载 `WorkspaceCourseShell` 两层路由壳（需同步评估 30+ 集成测试的挂载契约）。
- 本轮实测均在本地 `127.0.0.1` 无节流回环完成，未覆盖真实广域网弱网或低端移动设备的 LCP 采样。
- Pass 2 的 after 实测在收尾阶段由同一台设备、同一 `bench_first_screen_v2.mjs`（cold cache、5 次冷启动取中位数 + 3 次打开练习取中位数）补跑了一次，原始日志 `.cache/mobbin-learning-view-explore/perf-v2-pass2-after.json`；结果见下「Pass 2 同条件实测前后对比」。
- 打开练习（`openPracticeMs`）本轮出现回退（+15.7%），主因是练习页进一步按需拆分后首次进入需要额外拉取并解析 `WorkspacePracticeView` / `vendor-markdown` / `WorkspaceMarkdownMessage` 等分块（懒加载把解析成本从首屏挪到了首次进入练习这一时机），属于「首屏优先」的权衡，尚需后续专项优化，不能算作无代价。

---

## 第二轮按需拆分（Pass 2：2026-12-02 下午）

### Pass 2 改造前基线（`.cache/mobbin-learning-view-explore/perf-v2-pass2-baseline.json`，5 次冷启动中位数）

- **主入口**：`index-Di6HRJiS.js`（`488.17 kB` / `476.72 KiB` 解码，`136.10 KiB` gzip）
- **书架首屏**：7 个 JS 分块，JS 传输 **`261.54 KiB`**（解码 **`859.29 KiB`**），CSS 传输 **`27.77 KiB`**（解码 **`168.37 KiB`**），JS+CSS 总传输 **`289.32 KiB`**
- **首屏耗时**：`domInteractive` **`21.5 ms`**、`domContentLoaded` **`83.0 ms`**、`FCP` **`156.0 ms`**、`LCP` **`420.0 ms`**、`homeInteractive` **`370.9 ms`**、V8 `ScriptDuration` **`119.59 ms`**、`TaskDuration` **`453.10 ms`**、`JSHeapUsedSize` **`5.07 MB`**
- **打开练习（从课节概览首次点击「练习」）**：`openPracticeMs` **`407.2 ms`**、额外解析 `practiceScriptDeltaMs` **`67.81 ms`**、额外下载传输 **`210.71 KiB`**（解码 **`701.24 KiB`**，主要包含 `WorkspacePracticeView`、`vendor-markdown` 与 `ReviewScheduleControls`）

### Pass 2 实施改动（纯前端、零新增依赖）

1. **剥离课程内阅读区与学习进度组件**：
   - [`WorkspaceVideoScopePane.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoScopePane.jsx) 将 [`WorkspaceReadingPane`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceReadingPane.jsx) 改为 `React.lazy` 按需加载（独立分块 `WorkspaceReadingPane-*.js` `39.80 kB` / gzip `13.52 kB`），连带将 `useReadingSelection`、`WorkspaceReadingSelectionToolbar` 与 `readingMarksApi` 移出书架首屏主入口。
   - [`WorkspacePage.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx) 将 `WorkspaceLearningProgress` 改为 `React.lazy` 按需加载，并将 `readingMarksApi` 改为在 `prepareReadingQuestion` 内动态 `import`。
2. **拆出轻量身份校验模块**：
   - 新建 [`practiceIssueIdentity.js`](../src/frontend/packages/workspace-ui/src/workspace/model/practiceIssueIdentity.js) 承载 `normalizePracticeIssueId` / `normalizePracticeIssueScope` / `normalizePracticeIssueBinding`，[`practiceIssues.js`](../src/frontend/packages/workspace-ui/src/workspace/model/practiceIssues.js) 原样重导出兼容，[`workspaceLocation.js`](../src/frontend/packages/workspace-ui/src/workspace/model/workspaceLocation.js) 改从轻量模块引入，将 `practiceIssues`（`12.97 kB`）彻底移出主入口。
3. **延迟加载设置动作、SSE 客户端与对话抽屉出口**：
   - [`localHost.jsx`](../src/frontend/src/local-features/workspace/localHost.jsx) 保留同步面板开关，其余设置/模型下载/测试连接动作按需动态加载 `workspaceSettingsActions.js`（`11.69 kB`）。
   - [`browserTransport.js`](../src/frontend/packages/workspace-ui/src/runtime/browserTransport.js) 在首次调用 `subscribe()` 建立 SSE 流时再动态加载 `@microsoft/fetch-event-source`。
   - [`index.jsx`](../src/frontend/packages/workspace-ui/src/index.jsx) 与 [`WorkspaceLazyExports.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLazyExports.jsx) 将公共导出 `ChatDrawer` 改为懒包装，彻底消除 Vite 静/动态混用告警。
4. **练习页次级模块按需加载**：
   - 新建 [`WorkspaceLazyMarkdownMessage.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceLazyMarkdownMessage.jsx)（带原文纯文本 `<Suspense fallback>`，不空白、不隐藏加载态），在 [`WorkspacePracticeView.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePracticeView.jsx)、[`PracticeIssuePanel.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/PracticeIssuePanel.jsx)、[`PracticeRetentionActions.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/PracticeRetentionActions.jsx)、[`PracticeTransferComparison.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/PracticeTransferComparison.jsx) 中按需加载 Markdown 渲染器。
   - [`PracticeNextSteps.jsx`](../src/frontend/packages/workspace-ui/src/workspace/ui/views/PracticeNextSteps.jsx) 将 `PracticeRetentionActions`（含 `ReviewScheduleControls` `18.45 kB` + `reviewApi`）与 `PracticeReviewActions` 改为按需懒加载。

### Pass 2 前后产物与验证结果

| 对比项 | 最初基线 (`index-DA1PbiQ6.js`) | Pass 2 改造前 (`index-Di6HRJiS.js` / `index-CCfl9-5F.js`) | Pass 2 改造后 (`index-B2nIteY8.js`) | 相对 Pass 2 基线变化 | 相对最初基线变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 主入口原始大小 | 952.78 kB | 488.17 kB | **406.05 kB** | **-16.8%**（-82.12 kB） | **-57.4%**（-546.73 kB） |
| 主入口 gzip 大小 | 278.83 kB | 140.26 kB | **115.29 kB** | **-17.8%**（-24.97 kB） | **-58.7%**（-163.54 kB） |
| Vite >500 kB / 静动态冲突告警 | >500 kB 告警 | 2 条静动态冲突告警 | **0 条告警** | 清零 | 清零 |

### Pass 2 同条件实测前后对比（`bench_first_screen_v2.mjs`，cold cache，5 次冷启动中位数）

原始日志：改造前 `.cache/mobbin-learning-view-explore/perf-v2-pass2-baseline.json`；改造后 `.cache/mobbin-learning-view-explore/perf-v2-pass2-after.json`（两者均对本机 `127.0.0.1:4173` 用 CDP `Network.setCacheDisabled(true)` 冷启动采样，不是包体换算）。

| 指标 | Pass 2 改造前 | Pass 2 改造后 | 变化 |
| --- | ---: | ---: | ---: |
| 首屏 JS 传输（transfer） | 261.54 KiB | **237.97 KiB** | **-9.0%** |
| 首屏 JS 解码（decoded） | 859.29 KiB | **779.40 KiB** | **-9.3%** |
| 首屏 CSS 传输 / 解码 | 27.77 / 168.37 KiB | **25.33 / 152.09 KiB** | **-8.8% / -9.7%** |
| 首屏 JS+CSS 总传输 | 289.32 KiB | **263.30 KiB** | **-9.0%** |
| FCP | 156.0 ms | **116.0 ms** | **-25.6%** |
| LCP | 420.0 ms | **352.0 ms** | **-16.2%** |
| `homeInteractive` | 370.9 ms | **291.3 ms** | **-21.5%** |
| `domContentLoaded` | 83.0 ms | **60.9 ms** | **-26.6%** |
| V8 `ScriptDuration` | 119.59 ms | **91.81 ms** | **-23.2%** |
| `TaskDuration` | 453.10 ms | **386.14 ms** | **-14.8%** |
| 打开练习 `openPracticeMs` | 407.2 ms | **471.1 ms** | **+15.7%（回退）** |

> 结论：首屏（下载/解析/可交互）各项全部下降，主入口 488.17→406.05 kB、gzip 140.26→115.29 kB，首屏 FCP/LCP/homeInteractive 均明显好转；**但打开练习耗时不降反升**：改造前 5 次为 392.6–433.1 ms（中位 407.2 ms），改造后为 377.5–598.5 ms（中位 471.1 ms，离散度也变大）。原因是练习页把 `PracticeRetentionActions`/`Markdown` 等进一步懒加载后，首次进入练习要额外拉取解析这些分块（成本从首屏转移到了首次进入练习），下一轮需针对练习首次打开做预取/并行加载专项优化。

- **发布与历史哈希验证（`http://127.0.0.1:4173/`）**：
  - `GET /` → **`HTTP 200`**
  - `GET /api/health` → **`HTTP 200`**（`{"status":"ok"}`）
  - `GET /assets/index-B2nIteY8.js`（新入口）→ **`HTTP 200`**（`406,053 B`）
  - `GET /assets/index-DA1PbiQ6.js`（旧哈希 1）→ **`HTTP 200`**（`952,783 B`）
  - `GET /assets/index-B-co0y6y.js`（旧哈希 2）→ **`HTTP 200`**（`486,930 B`）
  - `GET /assets/index-CCfl9-5F.js`（旧哈希 3）→ **`HTTP 200`**（`488,165 B`）
- **边界校验**：`npm run verify:workspace-ui-boundary` 通过（0 违规）。
- **全量前端 Vitest（`npx vitest run --maxWorkers=4`）**：**151 / 152 文件通过，2,785 / 2,786 用例通过**；唯一失败为既有无关日期用例：`tests/frontend/workspace-review-conflict-freshness.test.jsx:216`（硬编码 `due_at: "2026-12-02T01:00:00Z"` 且断言 `is_due: false`，本机系统时钟已越过 `2026-12-02T09:00+08:00`）。`workspace-source-panel.test.jsx` 因本轮把 `WorkspaceReadingPane` 改为 `React.lazy` 产生的同步断言问题已在该用例内 `await screen.findByRole(...)` 修正（commit `df409e3`），6/6 通过。
