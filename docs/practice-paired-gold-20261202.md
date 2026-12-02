# 学习检验成对金标准：缺证据／反例与前提对照

日期：2026-12-02

状态：**Agent 起草，等待人工逐条审阅**。本文件是候选金标准与离线回放报告，不是用户已批准的金标准，也不是真实模型正确率。

## 范围与边界

- 新增 5 对、共 10 个独立合成样本，覆盖：
  - 缺比较证据 vs 实际相反数据；
  - 只有机制说明 vs 同条件实验反例；
  - 被否定的字面条件 vs 题干明确前提；
  - 缺失定义域前提 vs 题干明确非负前提；
  - 消元法 vs 代入法两种等价解法。
- 所有课文、题目、作答和复核响应均为合成材料，不来自用户课程、生产作答或历史模型响应。
- 本轮没有调用真实模型供应商、没有写生产数据库、没有新增依赖。机器报告中的 `provider_calls_started=0`、`production_database_writes=0`。
- “成对”指每组只改变一个关键语义因素，并分别记录 A/B 的预期接受动作、依据性质和完整来源，不用总分相同掩盖证据性质差异。

## 运行方式

```powershell
$env:TEMP = 'D:\cache\tmp'
$env:TMP = 'D:\cache\tmp'
$env:PYTHONPYCACHEPREFIX = 'D:\cache\python-pycache'
& 'D:\event\vsummary\runtime\python.exe' -B `
  'D:\event\vsummary\tools\verify_practice_quality.py' --pairs
```

该模式复用 `tools/practice_quality_benchmark.py` 的固定评测器，调用实际生产的简答复核门和评分门，但响应来自手写回放，不访问模型或业务网络。机器报告写到 `D:\event\vsummary\.cache\quality-tests\paired-gold-<时间>.json`。

本次报告：

- `D:\event\vsummary\.cache\quality-tests\paired-gold-20261202T080206168239Z.json`（同一套样本在 `20261202T071633207479Z` 另有首次通过报告）
- 结果：5 对、10 例；10/10 例符合预期；5/5 对关系符合预期；共同误判 0；证据性质塌缩 0。

## 样本与判对判错明细

| 组别 | A（应拒绝） | B（应拒绝或接受） | 实际判断 | 结论 |
| --- | --- | --- | --- | --- |
| 比较证据 | A=100ms，B 未记录；声称 B 更快 | A=100ms，B=150ms；同一声称 | A 复核依据=`insufficient`；B=`contradicted`；两者均被拒绝 | 判对；没有把“资料不足”说成“实际更慢” |
| 机制与反例 | 只有确认／重传机制，没有时延测量 | 同机制 + R=40ms、E=20ms | A 复核依据=`insufficient`；B=`contradicted`；两者均被拒绝 | 判对；机制描述没有被当成性能证明 |
| 否定前提 | “不要假定 a 为正数”，但字面含“a 为正数” | “已知 a 为正数” | A 拒绝并记录 `invalid_assumption`；B 接受 | 判对；修复前 A 会被字面匹配放过 |
| 定义域前提 | 未给非负条件，却声称对所有实数 `sqrt(x^2)=x` | 明确给定 `x >= 0` | A 拒绝；B 接受 | 判对；不凭空补条件，也不误拒显式条件 |
| 等价解法 | 消元法完整作答 | 代入法完整作答 | 两者均 10 分、`needs_review=false` | 判对；保留替代解法，无参考答案形状偏见 |

这 10 个样本没有出现共同误判，也没有出现“A/B 最终都拒绝，于是把证据性质合并成同一种”的塌缩。反过来，样本量只有 5 对，不能据此宣布共同误判已被消除。

## 已修复的真实语义门槛缺口

确认并修复了简答复核中的字面前提漏洞：

- 题干：`已知 a 是非零实数。不要假定 a 为正数：从 a·x > a 是否总能得到 x > 1？请说明符号条件。`
- 模型提取的前提：`a 为正数`
- 旧守卫只检查该字符串是否出现在题干中，因此会把被“不要假定”否定的片段当成真实已知条件。
- 新守卫 `explicit_premise_reason()` 同时要求：
  1. 假设是题干的逐字连续片段；
  2. 至少有一处出现不处于否定／取消语境。
- 已接入：
  - `src/backend/video_summary/practice/question_quality.py`：共享判定；
  - `src/backend/video_summary/infrastructure/llm/practice_generator.py`：简答复核的问题层和逐评分点前提检查；
  - `tools/practice_quality_benchmark.py`：离线审计同步报告 `invalid_assumption`。

修复后的负例被生产简答复核门拒绝，正例继续通过。没有通过降低其他证据门槛或自动删除前提后恢复分数来“修绿”。

## 完整来源与等价解法

- 机器报告保留每个课程/视频的完整 `source`、段落 ID、起止时间和全文；样本文件为 `tests/fixtures/practice_quality/paired_gold_20261202.json`。
- 报告逐例保留源 SHA256；比较对的两侧使用不同来源，前提对与等价解法对分别保留共同完整来源。
- 等价解法对保留两份完整学生作答、各自的学生原话证据、两种方法的 `acceptable_equivalents`，最终均为 10 分。
- 没有把参考答案的消元步骤写成唯一得分路径，也没有删除代入法证据。

## 短题生成残余风险

本次成对回放针对的是“已有复核响应是否被正确接受／拒绝”，不是重新生成短题。它不能证明真实模型会稳定提出完整、无隐藏前提的短题。

在相同的离线生产路径基准中仍存在：

- 固定 15 例标准回放：15/15 与固定标准一致；16/16 故意错误反控被至少一个诊断抓到。
- 但单响应隔离门仍有 11 个 `semantic_validator_gap` 反控被生产门放过；这些是反控设计中的残余风险，不是线上模型错误率。
- 实际 `Generator -> Service` 工作流回放：14/14 基线结果符预期；15 个相关负控中 13 个被拒绝或保留待复核，仍有 2 个短题生成负控风险：
  - 赞同捏造的固定参数；
  - 默默补入非负前提。
- 另有 7 个“双方重复同一语义错误”的假响应仍可能通过，证明两次一致不等于正确。

这些数字与既有基准保持一致，新的成对金标准没有把它们掩盖成整体质量通过。

## 未覆盖项与剩余风险

- 尚未由用户或独立人工审阅者逐条签核 10 个样本；当前 `user_review_status=not_reviewed_by_user`。
- 没有真实模型调用，因此不能给出生成正确率、语义正确率或延迟/成本结论。
- 否定语境守卫是本地确定性文本规则，重点覆盖“不要／不能／不得／不要求／请勿／并非／不成立”等近距离表达；远距离指代、跨句条件继承、英文复杂否定仍需另测。
- 成对样本目前覆盖简答复核与评分；选择题、长课多段合并、真实异步 worker、SQL 持久化和前端呈现没有在本轮重跑。
- 完整来源已保存，但人工审阅仍需确认每一条 `semantic_review.evidence` 确实支持其对应结论，而不是只核对字符串存在。

## 人工签核清单（尚未签核）

- [ ] PC04 类：确认 A 是 `insufficient`、B 是 `contradicted`，且两者不是同一个语义判断。
- [ ] PC05 类：确认机制描述不能推出性能顺序，只有实验数据才构成反例。
- [ ] PC02 类：确认被否定／取消的字面片段不能作为 `given_assumptions`。
- [ ] PC01 类：确认缺失定义域时拒绝、题干明确给出定义域时接受。
- [ ] PC06/PC07 类：确认消元法和代入法都保留满分，且学生证据逐字可核。
- [ ] 逐条确认 10 个样本的完整来源、预期理由和等价解法，不以程序绿替代语义签字。

## 验证

- 质量定向 pytest：82 passed，115 subtests passed（`tests/test_practice_question_quality.py`、`tests/test_practice_paired_gold.py`、`tests/test_live_practice_quality_safety.py`、`tests/test_practice_grounding.py`、`tests/test_practice_quality_benchmark.py`）。含流水线路由的最终合并定向为 95 passed，123 subtests passed。
- 全量后端 pytest（最终工作区）：1926 passed，2700 subtests passed，4 warnings，0 failures / 0 errors，耗时 1847.28 秒（30:47）。
- 成对工具：10/10 例通过，5/5 对通过，共同误判 0。
- 固定基准：15/15 标准回放通过，16/16 反控被检测，`overall_semantic_quality_passed=null`。
- 工作流回放：14/14 基线通过，13/15 负控被拒绝或待复核，2 个短题生成残余风险，7 个共同错误通过。
- 真实供应商调用：0；生产 SQL 写入：0；新增依赖：0。

## 修改文件

- `tools/verify_practice_quality.py`
- `tools/practice_quality_benchmark.py`
- `src/backend/video_summary/practice/question_quality.py`
- `src/backend/video_summary/infrastructure/llm/practice_generator.py`
- `tests/test_practice_question_quality.py`
- `tests/test_practice_paired_gold.py`
- `tests/fixtures/practice_quality/paired_gold_20261202.json`
- `docs/practice-paired-gold-20261202.md`
