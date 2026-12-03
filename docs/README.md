# 文档索引

本目录存放产品迭代、实现说明与验收记录。文件目前平铺存放，按主题分组如下；
条目内日期对应文件名中的 `YYYYMMDD`。

约定：

- 新文档沿用 `<主题>-<YYYYMMDD>.md` 命名；同一天的补充记录加 `-delivery`、
  `-release` 等后缀。
- 新的验证报告后续优先放到 `docs/verification/`，历史文件不做一次性搬家。
- 发布与版本流程见 `docs/versioning.md`；当前路线图见
  `docs/roadmap-status-20261202.md`。

## 版本、发布与路线图

- `versioning.md` — VERSION 单一来源、`release_version.py` 校验与 bump 流程、tag 规则。
- `roadmap-status-20261202.md` — 路线图现状盘点与各条目的修复状态。
- `quality-and-practice-plan.md` — 内容质量与学习检验的路线规划。
- `android-port-assessment-20261202.md` — Android 端可行性勘察与方案对比。

## 产品与全局迭代

- `global-product-iteration-20261120.md` — 全局产品迭代与上线检查。
- `product-iteration-20261120.md` — 长课完整性、解释性评阅与状态恢复。
- `product-acceptance-20261120.md` — 产品可用性与真实模型验收。
- `product-audit-cookie-20261121.md` — cookie 产品审查与迭代建议。
- `cookie-next-iteration-20261122.md` — cookie 下一轮产品优化建议。
- `cookie-roadmap-delivery-20261122.md` — cookie 产品迭代交付与下一步建议。
- `cookie-continuation-20261122.md` — 质量优先的五条工作线。
- `cookie-continuation-delivery-20261122.md` — 本轮交付与下一步价值排序。
- `cookie-continuous-iteration-20261126.md` — 阅读恢复与生成可靠性持续迭代。

## AI 概括与生成流水线

- `ai-summary-pipeline-20261202.md` — AI 概括统一流水线的后端与前端合同；
  截图 `ai-summary-pipeline-progress-20261202.png`、`ai-summary-pipeline-retry-20261202.png`。
- `ai-summary-pipeline-real-model-verification-20261202.md` — 概括 + 课堂笔记模式真实模型端到端验证。
- `f2-resume-fix-20261202.md` — 断点续跑（F2/F3）修复与真实模型复验；含 summary/mindmap 边界。
- `knowledge-card-cache-20261202.md` — 知识卡片与练习生成提速验证。

## 学习流程与笔记

- `learning-evidence-timeline-20261202.md` — 学习证据时间线后端。
- `learning-evidence-timeline-frontend-20261202.md` — 学习证据时间线前端与对接边界。
- `learning-location-navigation-20261202.md` — 可返回、可分享的学习位置实现与验收。
- `learning-clock-audit-20261120.md` — 学习检验时间来源审计。
- `learning-reliability-20261120.md` — 学习检验可靠性迭代。
- `learning-review-20261122.md` — 跨课程复习与薄弱点变式练习。
- `lecture-detail-reliability-20261201-r32.md` — 详细图文讲义与来源回看发布记录。
- `note-detail-acceptance-20261125.md` — 深度详记验收基线。
- `notes-concurrency-cookie-20261121.md` — 笔记并发保存保护。
- `saved-source-projection-20261202.md` — 保存时原文的阅读投影数据模型与前端实现。
- `workspace-search.md` — 跨课程保存正文检索。
- `study-pack-exports.md` — 私有摘录搜索与完整学习包导出。
- `core-tools-20261129-r21.md` — 核心学习功能优化 r21。
- `core-tools-20261129-r22.md` — 课程学习与详细讲义 r22。
- `cookie-learning-clarity-20261126.md` — 学习流程与可靠性迭代。
- `cookie-learning-utilities-20261126.md` — 学习工具易用性迭代。
- `cookie-learning-retention-20261122.md` — 学习留存与结果页迭代。
- `cookie-learning-retention-delivery-20261122.md` — 本轮交付、验证边界与新增文件位置。
- `cookie-learning-transfer-20261122.md` — 学习迁移对照的实现与发布。
- `cookie-learning-transfer-delivery-20261122.md` — 学习迁移对照最终交付与优化建议。
- `cookie-detail-quality-verification-20261126.md` — 详细学习笔记验证。
- `content-quality-sample-review.md` — 旧课程笔记内容质量抽检。
- `import-success-open-course-20261202.md` — 导入成功页“打开刚导入的课程”入口核验。

## 练习与质量评测

- `practice-frontend-contract-bridge-20261122.md` — 真实接口到前端契约的桥接。
- `practice-prompt-and-feedback-20261121.md` — 练习出题与反馈语义。
- `practice-quality-benchmark.md` — 固定课程质量评测集与离线回放。
- `practice-review-contrast-cases-20261122.md` — 成对语义对照评测草案。
- `practice-review-diff-20261202.md` — 练习评阅具体复核差异。
- `practice-semantic-review-workflow-20261122.md` — 人工语义审阅记录与版本封存。
- `practice-paired-gold-20261202.md` — 学习检验成对金标准（缺证据/反例与前提对照）。
- `practice-issue-inbox-backend-20261202.md` — 本人待核对清单后端。
- `cookie-practice-inbox-development-20261122.md` — 跨题核对与学习导航迭代。
- `cookie-practice-issues-and-roadmap-20261122.md` — 本人核对记录与下一阶段取舍。
- `cookie-practice-issues-release-20261122.md` — 本人核对记录发布记录。
- `cookie-card-content-review-20261126.md` — DDS 知识卡内容独立审查。
- `cookie-quality-provider-verification-20261125.md` — 内容质量与模型兼容验证。
- `cookie-review-feedback-20261122.md` — 复核反馈可解释性完善。
- `cookie-review-feedback-delivery-20261122.md` — 复核意见对照与最终交付。
- `mixed-practice-20261120.md` — 混合题型学习检验。
- `quality-iteration-verification.md` — 质量优先迭代的实现与验收。

## 备份、恢复与部署

- `backup-wizard-preflight-20261202.md` — 完整备份向导后端与全量回归修复。
- `backup-wizard-ui-20261202.md` — 应用内完整备份与恢复演练向导前端实现与验收。
- `restore-preview-facts-20261202.md` — 恢复预览的容量、版本与凭据事实展示。
- `workspace-backup-20261122.md` — 完整工作区冷备与隔离恢复。
- `workspace-recovery-guide.md` — 安全恢复与独立设备备份向导。
- `cookie-deployment-20261123.md` — cookie 本地部署记录。
- `startup-policy-diagnosis-20261120.md` — 启动拒绝的原始证据与处理状态。
- `startup-reliability.md` — 本地启动链路修复与验收。
- `asr-model-integrity.md` — 本地 ASR 模型完整性与修复。

## 前端与界面

- `frontend-editorial-redesign-20261120.md` — 纸本学习空间前端结构重构与验收。
- `frontend-elegance-20261120.md` — 学习工作台视觉改版。
- `frontend-redesign-20261128.md` — 整站前端改版与发布记录。
- `frontend-polish-20261128-r16.md` — 前端体验优化 r16。
- `frontend-polish-20261128-r17.md` — 前端体验优化 r17。
- `frontend-polish-20261129-r18.md` — 前端体验优化 r18。
- `frontend-polish-20261129-r19.md` — 前端体验优化 r19。
- `frontend-polish-20261129-r20.md` — 前端体验优化 r20。
- `frontend-refinement-cookie-20261121.md` — 以用户最新版为基准的前端精修。
- `cookie-workspace-density-20261124.md` — 学习工作区顶部信息层级重构。
- `cookie-reading-actions-footer-20261124.md` — 阅读操作条移到正文下方。
- `cookie-reading-guide-image-preview-20261123.md` — 图片预览、摘录练习与阅读工具栏。
- `cookie-reading-marks-simplification-20261123.md` — 摘录与书签降低首次使用门槛。
- `cookie-reading-recovery-release-20261126.md` — 摘录恢复与发布核验。
- `cookie-content-read-recovery-20261121.md` — 生成内容读取恢复（A6）。
- `cookie-title-search-practice-range-20261121.md` — 标题搜索与练习范围修复。
- `first-screen-performance-20261202.md` — 首屏加载性能实测与改动记录。

## 可靠性、性能与验收

- `checkpoint-lineage-r30-release-20261201.md` — Checkpoint lineage r30 发布记录。
- `learning-reliability-20261130-r24.md` — r24 本机发布记录。
- `transcript-latency-20261129-r23.md` — 字幕校正耗时与重复生成修复。
- `cookie-reliability-20261122.md` — 可靠性修复与本地部署验收。
- `integration-acceptance-20261202.md` — 全站后端联调验收记录。
