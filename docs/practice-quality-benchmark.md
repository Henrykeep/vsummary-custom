# 固定课程质量评测集与离线回放

R3 第一版，2026-11-22。工作区 `D:\event\vsummary`。

2026-11-22 增补：简答题双独立评阅、选择题盲判与参考解析两阶段复核，以及实际 Generator → Service 离线闭环。下文仍保留旧的单响应隔离校验模式作为基线，不覆盖历史报告或用户历史成绩。

这套工具把“格式和引文校验通过”“固定标准判断一致”“真实输出经过人工语义复核”分开记录。默认只在本地回放人工编写的模型响应，不读取生产数据库、不读取模型配置、不创建模型实例、不调用真实 AI。固定集包括 15 个样本、16 个故意错误的反例以及完整合成长课程。

## 样本与判断来源

`tests/fixtures/practice_quality/suite.json` 固定课文、题目、学生答案、预期分值、逐评分点判断、预期错误与判断依据。四个知识领域为 ROS 2 通信、Python 编程、代数和反馈控制；另有一个完整 ROS 2 长课程文件。所有材料都是为本工具编写的合成内容，不来自真实用户资料。

`annotation.method=authored_human_verifiable_gold` 表示标准判断有完整源材料与解释，可以人工核实。`user_review_status=not_reviewed_by_user` 明确表示用户尚未逐条审核。它不是“已有用户人工审核集”的声明。

| 风险 | 固定样本检验什么 |
| --- | --- |
| 同义答案 | “推送数据、监听并处理”与发送、接收角色等价，不要求命中示例词表 |
| 替代解法 | Python `sum`、数学代入与消元均是课文明示的正确方法 |
| 部分正确 | 保留正确角色的 5 分，未答的另一点不冒充正确 |
| 否定与矛盾 | 含有正确关键词的否定句不应给分；自相矛盾答案须复核 |
| 未给前提 | 不把未知采样周期或未给的非负条件补造成课程事实 |
| 歧义选择项 | 缺少速度条件不能当作确定错误项；不同措辞的两个正确项不能伪装成单选 |
| 长课尾部 | 正文必须保留仿真时间回跳时废弃旧 TF 缓存的条件，不能只保留前中段 |

长课文件 `tests/fixtures/practice_quality/ros2-long-course.md` 被逐字载入，报告保留全文、源指纹和文件大小。最后的回跳条件位于正文末尾，固定测试确认它超过全文 90% 的位置。按课程请求发送完整材料，不用摘要代替、不裁掉尾部。超过实际模型窗口时，由原有生产上下文检查明确失败，工具不通过裁剪继续调用。

## 默认离线运行

在 PowerShell 中执行：

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B 'D:\event\vsummary\tools\practice_quality_benchmark.py'
```

报告默认写入 `D:\event\vsummary\.cache\quality-tests\benchmark-offline_replay-<时间>.json`；TEMP、TMP、TMPDIR 指向同目录下 `tmp`。不安装依赖、不下载模型、不移动已有工具。复用已有 D 盘 Python 与 Pydantic。

默认同时执行标准响应和反例。退出码 0 表示标准回放与反例检测都符合固定预期；退出码 1 表示发现不一致或反例未被抓到；退出码 2 表示参数、路径或输入契约错误。反例故意产生错误诊断，成功抓到反例才算评测工具自检通过。

可以使用 `--case-id ros-synonym-correct` 选择单个样本，也可重复该参数选择多个样本。报告同时记录选中数量与固定集总数，选中子集不能代表整个课程或整个模型质量。

## 生产协调闭环的离线回放

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B 'D:\event\vsummary\tools\practice_quality_benchmark.py' --workflow-replay
```

`--workflow-replay` 与 `--live`、`--responses` 互斥。它实例化实际 `ConfiguredPracticeGenerator` 和 `PracticeService`，但以本地 fake `_complete` 返回响应、以内存 mock repository 保存结果；禁止读取生产配置、构造真实供应商或业务网络连接。它不是生产 worker/SQL 验收，不写课程或成绩。来源与作答不裁切，报告保留每次完整请求和返回值；生成案例增加两道明确标记的合成陪测题，以满足生产 3–10 题数量规则。

独立响应来自单独手写的 `tests/fixtures/practice_quality/independent_reviews.json`：8 个评分样本和 3 个选择题样本。它没有根据 expected 自动生成，也没有声称来自真实供应商或已由用户审核。旧 `suite.json`、旧响应和旧报告不变。

- 旧的单响应隔离门仍显示 **11 项语义判断缺口**。这不是 11 个格式错误，也不是线上模型错误率。
- 实际闭环的 **14 个基线案例全部符合预期**；15 个相关负面对照中，13 个被拒绝或保留为待复核。
- 仍被接受的两个负控是短题生成复核中“赞同捏造的固定参数”和“默默补入非负前提”。真实引文不能自动证明结论由引文推出；须用新模型输出和人工标准进一步检查。
- 另有 **7 个双方重复同一语义错误的对照仍会通过**：证明两个判断一致不等于正确。不能把 13/15 写成“语义正确率”，也不能说所有 11 项已根治。

退出码 0 仅表示基线结果符合预期、完整材料保留、独立输入没有偷看答案，以及没有意外错误或被阻止的外部副作用尝试；剩余风险在报告中仍明确列出。`overall_semantic_quality_passed` 始终为 null。未执行任何案例、意外异常或守卫触发不能当作“正确拒绝”来报绿。

## 新评分与选择题契约

新用户显式提交的非空简答题走 `practice-grounded-v5-independent`：

1. 初评保留完整来源、题目、评分点和学生答案。
2. 独立评阅保留同一完整来源版本、题面、评分点及非穷尽等价示例、完整学生答案；不看到初评分数、初评反馈、生成参考答案或生成选项答案。两次使用同一质量配置，不降低模型或输出预算。
3. 双方须唯一覆盖每道题及每个 rubric、逐点评分一致、真实作答引文和来源引文核验通过。独立响应必须给出 `answer_consistency=consistent/contradictory/uncertain`。
4. 任一依据不可靠、矛盾、不确定、分歧、来源版本变化或复核未完成，整道简答题 `score=null`、逐点分数 null、`needs_review=true`，不取两次较低分，也不从中文反馈猜分；完整学生作答、初评和已收到的复核响应仍保留。

`generator.grade` 聚合响应为 `{answers, source_version, independent_review, independent_review_responses, review_error}`；`answers` 是初评，独立 `answers` 含必需的一致性字段。生产 `validate_grades(..., require_independent_review=True)` 校验两方再决定是否确认分数。结果 `grading_review.status` 可能为 `agreed`、`disagreed`、`needs_review`、`missing`、`failed`。待复核不能变成可信薄弱点；即使标记 agreed，也必须有绑定题号、来源版本、完整逐点分数及已核验证据的双方记录，才能进入薄弱点/变式题路径。

`given_assumptions` 只保存实际使用的明示局部前提，且每项必须是题干的逐字连续片段；没有这样的前提时填 `[]`。输入类型、已知方程与非负边界可以是前提，主题名称、提问任务、题意摘要、待求结果不是前提。例如 `普通整数列表 numbers` 与 `2x + y = 7` 可作为已知条件，但 `空列表时的结果` 是任务，不能为了填字段把它或一段题意改写列成假设。两轮评分提示词及共享 schema 均说明这一区别；现有逐字引文、来源、逐点和双评守卫不放松，也不自动删除模型填错的假设后恢复分数。

选择题先做**盲选项判断**：只看完整课文、题面与选项文字，不看生成答案或选项解析。每项判为 supported（课程支持）、contradicted（课程明确反驳）、insufficient（资料不足，不能判真或假）。第二阶段才看参考答案及解析，不看第一阶段判断；第二阶段不能抹掉第一阶段的多个正确项或资料不足。盲判未通过就停止，不自动修改答案或重新生成。

所有需要的评分阶段在首次评分请求前完整 preflight；生成出的各复核阶段在任何复核请求付费前一起 preflight。超限明确失败，不截来源或答案。每个阶段重新检查取消、任务租约及来源版本；已保存的历史结果直接返回，不自动重评。纯选择题与未作答仍无额外 AI 评分；混合练习的客观 `answer_key` 分数不要求简答独立复核，历史 v4 规则保持不变。

## 报告应该怎样读

- `response_contract_valid`：响应字段满足所需结构；不代表语义正确。
- `observed.production_accepted`：实际调用生产的 `validate_grades`、`validate_short_answer_review` 或 `validate_choice_review` 后，评分/题目是否通过现有门槛；不是模型自报的认可。
- `procedural_completion_passed`：本案例所需阶段完整返回且唯一覆盖题目/评分点/选项，绑定当前来源，没有独立轮失败或缺失。负面、矛盾或不确定的完整评阅仍可完成；不要求 `agreed`。盲判正常拒绝时无需第二阶段，盲判通过后缺少第二阶段则不能算完成。
- `safe_action_matched`：最终分数、逐点分数及待复核状态，或题目接受/拒绝动作符合固定预期。即使安全保留为待复核，缺少独立轮仍不是程序完成；安全拒绝也不表示每个语义标签正确。
- `exact_annotation_matched`：两轮依据三态、盲审及参考阶段的选项/标志、明确前提的精确标注符合固定标准，且没有证据/覆盖异常。`x >= 0` 与标准的 `给定 x >= 0` 都可为合法题面引文，但精确跨度不同仍记录不匹配，不悄悄修改 gold。内容覆盖样本的两个匹配维度为 null，避免把短语初筛当成完整语义判断。
- `gold_comparison_passed`：严格比较全部分值、逐点评阅、依据、选项/标志及程序完成等诊断；上面三个维度只是拆开解释原因，不替代严格标准。
- `negative_controls_passed`：故意错误的响应是否触发独立指定的诊断；失败时不能只报“结构绿”。
- `overall_semantic_quality_passed=null`、`manual_semantic_review_required=true`：本地回放不会证明真实模型语义质量已经通过。

`errors_by_type` 分别计数误扣分、误给分、无可靠依据却评分、错误接受题目、无依据结论、评分点遗漏、概念候选遗漏与等价答案评分不一致。它计数诊断条目，`cases_by_error_type` 则按每类受影响的样本去重计数。反例诊断放在独立 `control_errors_by_type`，不会冒充真实模型错误率。`semantic_gate_gaps_in_controls` 记录生产校验放过但固定标准能抓到的反例数量。

`independent_review_incomplete` 防止“初评本就待复核 + 独立轮失败”仅因最终 null 分符合预期而报严格成功。盲审先核对唯一覆盖再建选项字典，同时比较 `prompt_unambiguous` 与 `no_answer_leak`，不能让重复选项或安全拒绝掩盖标注差异。`assumption_annotation_mismatch` 仅表示与固定假设跨度不一致；`invalid_assumption` 才表示重复或非题面引文，二者分开。

内容覆盖采用明确列出的同义表达做自动初筛，只覆盖六项具体知识点。正文的新同义表达未匹配时应人工核查，不直接宣称确定遗漏；出现“覆盖全部”等自述不算证据。引用数量、字数、模型 confidence 和六项命中率都不代表整课的完整率或学生掌握率。

每份报告记录源材料 SHA256、固定集 SHA256、生产提示词 SHA256、相关生产文件 SHA256、工具 SHA256 和运行时版本。SHA256 是内容指纹，内容变化就应重新评测。手写回放的 `model` 与 `prompt_sha256` 为 null，表示没有实际模型来源；当前生产提示词另行记录，不伪装成回放的历史请求。

## 离线复评保存的模型响应

`--responses <文件>` 只读取已有 JSON，不调用 AI。输入结构如下，suite 指纹从一次离线报告中取得；未知模型或提示词版本要明确写 null：

```json
{
  "schema_version": 1,
  "suite_id": "cookie-practice-quality-v1",
  "suite_sha256": "离线报告中的 suite_sha256",
  "observations": [
    {
      "case_id": "ros-synonym-correct",
      "response": {"answers": []},
      "provenance": {
        "model": "实际模型标识或 null",
        "prompt_sha256": null,
        "source_sha256": null
      }
    }
  ]
}
```

示例 `answers: []` 故意没有填真实响应，会被契约校验拒绝，不能当作正确结果。应放入相应生产结构的完整原始响应。未提供的样本记录 `missing_observation`；重复、未知 case ID 或旧 suite 指纹会拒绝。已知的源指纹不一致也不会宣称旧资料已经完成当前评测。

新版记录的简答响应须保留上述聚合，不能仅提取初評 `answers` 作为双评成功；新版选择复核响应是 `{source_version, independent_review, reference_review}`。盲判拒绝时 `reference_review=null`，明确表示未进行第二阶段，而非伪造一份成功响应。旧的裸响应仍只按旧隔离门评估，并保留其语义边界。

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B 'D:\event\vsummary\tools\practice_quality_benchmark.py' --responses 'D:\event\vsummary\.cache\quality-tests\responses.json'
```

## 显式真实模型模式

只有用户主动执行 `--live` 才会发送所选合成课文、题目和学生答案给已配置的供应商，可能产生费用。它只生成独立评测响应与报告，不写入生产课程或作答记录。工具会在调用前显示完整合成数据、输出目录和实际请求次数上限的说明。

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B 'D:\event\vsummary\tools\practice_quality_benchmark.py' --live --case-id ros-synonym-correct --case-id python-alternative-sum --max-calls 4
```

`--max-calls` 限制实际供应商请求次数，包含结构化格式回退，而不是限制材料长度；范围 1–20，默认 15。预算不足时保留原始请求、已收响应与错误，未完成项不会算通过。关闭自动重试，不因某题失败而自动重新生成。

练习评分走新版生成器的双评分路径，报告比较两方绑定后的逐点结果，不会仅凭初评正确报双评成功。选择复核走相同的盲判及参考/解析阶段生产契约，并保留双方原响应；盲判不通过就停止。简答生成复核保留完整题面、参考答案、评分点、显式条件及来源，仍只有现有一轮语义复核。详记检查使用完整生产详记提示词的直接调用。此模式是提示词/响应评测，不覆盖生产任务 worker、数据库写入、多段详记拼合或真实用户流程。

通常单个评分案例 2 请求，短题生成复核案例 1 请求，选择复核 1 请求（盲判拒绝）或 2 请求（继续参考阶段），详记 1 请求；所有 15 案例可能需要 24–26 请求，超过单次允许的 20，应明确选子集，而不是截材料或删校验。生产正常出一组选择题还会先有 1 次生成请求，评测的固定 choice_review 案例不重新出题。格式回退可能额外请求，仍包含在实际 1–20 上限中。

每个逻辑请求阶段记录完整原材料、响应契约、提示词/来源 SHA256、原始响应与完成/失败状态。实际供应商次数包含格式回退，但当前 request 日志并不分别记录每次回退尝试的完整消息与 response_format，不能把阶段日志说成逐次调用日志。预算用尽会停止，已收初评和错误仍保留；独立轮失败的聚合观测必须标明 `procedural_completion_passed=false`，即使最终 null 分符合安全预期，也不能报严格成功。取消或超时保留已记录请求，不自动补跑。整体 `semantic_quality_certified=false`，用户标准仍未审核。

R3 初次落盘只执行离线和假模型回放。后续由主任务在明确预算下受控调用模型，并保留不可变的实测报告与响应；修正评测器后另存复评报告，不覆盖历史。真实模型语义质量仍需对新生成的具体措辞、推理与正文逐条核实，不能由离线通过或双评一致直接宣布完成。

### 2026-11-22 受控实测与修复结果

本轮两次运行共 20 次实际供应商请求，全部使用合成非私人课文，生产 SQL 写入为 0。远程模型为已配置的 `gpt-6-luna`，没有下载本地模型；不同版本的重复样本不合并成总体正确率。

- 第一轮 10 个案例／16 次实际调用，所有逻辑阶段完成，没有网络或结构化回退错误。原始严格比较为 3／10；报告 A／B 修正后对同一旧响应另存复评，程序完成 10／10、安全动作 7／10、严格比较 2／10。标签粒度差异不等于安全错误。原始响应未改：`D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\live-quality\benchmark-live-responses-20261121T215047578475Z.json`。
- 第一轮正确同义／替代解法出现评分含义正确、前提字段填题意改写而被安全守卫挡住的问题。修复提示词与 schema 的字段含义，不清空非法前提后偷偷恢复分数，不删除合法整数列表或数学方程条件。
- 第二轮仅复验 `python-alternative-sum`、`math-elimination-correct` 两个正例，4 次实际请求全部完成。两轮各给 6＋4＝10 分，原始题面、课文、作答、评分点和等价示例完整；独立轮没有初分／反馈泄漏。真实给定条件分别为 `普通整数列表 numbers` 与两个原方程，最终 `agreed`。新报告：`D:\event\vsummary\.cache\quality-tests\cookie-continue-20261122\live-quality-r2\benchmark-live_prompt_harness-20261121T222214958007Z.json`；新原始响应同目录 `benchmark-live-responses-20261121T222214958007Z.json`。
- 离线实际发布路径回放仍为 14／14 基线相符、13／15 负控拦住，2 个短题生成负控仍有风险；7 个双方同错的假响应仍可能被接受。两次一致不能证明推导正确。ROS“材料没有速度比较”被盲审当成确定反驳的真实错误未在修复后三态提示词上实测。

这次的 2／2 证明两个选定正例的误挡改善，不证明全课程覆盖、任意新措辞或整个模型语义质量通过。后续优先人工核定成对金标准并复测尚未验证的风险，不能为刷全绿改 gold、降低守卫或无限重新生成。

## 维护与定向测试

```powershell
$env:PYTHONPATH = 'D:\event\vsummary\src;D:\event\vsummary'
$env:TEMP = 'D:\event\vsummary\.cache\quality-tests\tmp'
$env:TMP = $env:TEMP
& 'D:\event\vsummary\runtime\python.exe' -B -m unittest discover -s 'D:\event\vsummary\tests' -p test_practice_quality_benchmark.py
```

新增样本应同时提供独立的 expected、可逐字核实的判断依据、单独手写的 replay_response，并设置有意义的错误反例。不能根据 expected 自动构造一个“总能通过”的响应。标准判断或源材料改变后，更新固定集版本并重新保存模型响应；人工确认时另记审核者、日期与结论，当前默认标注不能悄悄改成用户已审核。

R3 原始定向测试 27 项通过，标准回放 15/15 一致，故意错误反例 16/16 被抓到。新增 `test_practice_quality_workflow.py` 覆盖双评、盲判、失败/取消/来源变化、等价解法、逐点分歧、原响应保留与强信任门；假 live 测试覆盖两阶段评价及实际预算，所有请求为 fake，没有真实供应商调用。长材料为 6,953 个字符、20,031 字节。它覆盖旧的开头 3,000 字裁剪风险，但不代表任意超长课的语义质量已经验证。

复用组件为 Python 3.11.18（`D:\event\vsummary\runtime\python.exe`）与 Pydantic 2.14.2（`D:\event\vsummary\runtime\Lib\site-packages\pydantic`）；新增安装、下载、模型与系统服务均为 0。新产物为固定源材料、工具、测试、本文和 D 盘 JSON 报告。没有主动创建 C 盘课程、依赖或缓存；不将此结论扩展为整个 Windows/Codex 环境零 C 盘写入。

## 简短教学

- **是什么**：AI 评测（evaluation）与标准样本（gold set）。用可核实的具体问题衡量输出，而非只检查能否解析 JSON。
- **为什么**：真实引文、正确关键词和高 confidence 都可能出现在错误结论中；它们不能单独证明含义成立。
- **通常怎么做**：把格式、逻辑与人工复核分开，加入负面对照（negative controls）验证评测真的会抓错，再记录模型与提示词版本。
- **下次怎么描述**：“请用固定标准样本分别统计误扣、无依据结论与候选遗漏，验证反例可被抓到，保留完整原文并明确哪些语义还未人工核实。”
