# 学习检验：人工语义审阅记录与版本封存

这是教育技术中的语义评测（Semantic evaluation）：不仅检查 JSON 是否合法，还检查问题、完整课程材料和整份回答之间的含义是否合理。程序可以检查格式和版本，不能代替有领域知识的人判断含义。

本轮只建立可用的人工审阅基础流程。**十一组成对草案仍未人工审核，未生成正式金标准，未发布模型正确率。** 没有调用模型、连接生产 SQL、读取生产配置、操作正式服务或安装依赖。

## 已新增

- `D:\event\vsummary\tools\practice_semantic_review.py`：只有 `prepare`、`validate`、`seal` 三个本地命令，仅使用 Python 标准库。
- `D:\event\vsummary\tests\test_practice_semantic_review.py`：完整材料、人工字段、严格评分结构、版本变更、路径和不覆盖等回归。
- 默认产物根目录：`D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review`。

旧的 `practice-review-contrast-cases-20261122.md`、quality fixture、模型响应、benchmark 工具和历史报告不修改。现有 suite 只是完整保留的审阅上下文，不声称它的十五个案例与新的十一组成对案例一一对应。

## 1. 生成空的待审包

```powershell
$env:TEMP='D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\tmp'
$env:TMP=$env:TEMP
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 `
  'D:\event\vsummary\tools\practice_semantic_review.py' prepare `
  --output 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1'
```

输出目录必须尚不存在；已有目录或 `.partial` 不会被合并、覆盖或删除。每次独立 prepare 生成新的 package ID。省略 `--output` 时仍在上述 D 盘根目录下创建带时间/随机后缀的新包。

包内有四个文件：

| 文件 | 用途 |
| --- | --- |
| `review-package.json` | 完整原草案、suite 原文本、外部完整来源、PC01–PC11 的 A/B 完整题目与回答，以及空审阅字段 |
| `human-confirmation.template.json` | 另行人工确认模板；默认全部 false，不构成授权 |
| `READ-ME.md` | 字段填写说明和证据边界 |
| `manifest.json` | 初始空模板文件的字节/哈希，不描述未来编辑的工作副本 |

来源、题目、代码回答和长来源末尾不摘要、不裁剪。每个源文件上限为 16 MiB；超过会明确拒绝，不截断后假装完整。PC01–PC11/A-B 标题必须完整且唯一，未知章节不凭文字相似度猜配。

## 2. 由人实际阅读并填写工作副本

不要让 Agent 代人签字，也不要编辑初始包里的 `corpus`。先将 `review-package.json` 另存为 D 盘工作副本；原包和 manifest 继续保留。

只填三个区域：

| 区域 | 必需内容 |
| --- | --- |
| `reviewer` | 审阅者自己填写的 ID、姓名、相关专业背景，以及包含时区的实际审阅时间 |
| `sample_reviews` | 每个 A/B 样本的判断、关注命题的证据关系、理由、评测权重、原话证据及明确评分边界 |
| `pair_reviews` | 每对是否应该改变判断/保持判断/改变证据性质，以及理由 |

### 样本字段

- `status`：尚未完成用 `pending`，真正完成该条审阅后由人改为 `confirmed`。状态词本身不是认证证明。
- `decision`：`correct` / `partially_correct` / `incorrect` / `undetermined`。不确定不是错误，更不自动当成零分。
- `claim_relation`：`supported` / `contradicted` / `insufficient` / `not_applicable`，描述与该样本关注命题的关系，不机械等同生产接口中的评分依据字段。
- `rationale`：人读完完整材料后的理由，不能只有一个状态词。
- `evaluation_weight`：1–100 的整数，表示该案例在未来评测中的重要程度，不是学生成绩或模型置信度。
- `evidence`：`field` 为 `source`、`question` 或 `answer`，`quote` 为该完整字段中的原话。完成样本审阅前至少保留来源与作答证据。

**原话真的存在，不代表它支持判断。** 否定句、隐藏前提、无关引用和自相矛盾的后半句仍需要人阅读；工具不根据自然语言声明自行判定语义正确。

### 评分边界

- 正常给分：`scoring.mode=scored`，填完整 `max_points`、`awarded_points` 和全部 `rubric_points`。每点有唯一 ID、描述、最大/实际分数、理由及原材料证据；逐点和数必须与总分一致。
- `correct` 需完整分；`partially_correct` 需严格介于零分与完整分；`incorrect` 的明确评分为零。不得用布尔值、NaN、重复点或缺行凑出有效分数。
- 无法确定：`decision=undetermined`、`mode=withheld`，写 `withheld_reason`；分数为 null、评分点为空。待复核不能伪装成确定零分。
- 原草案中的具体权重和部分分没有批准，本工具不擅自填默认 10 分或复制草拟预期作为正式判断。

每对的 `expected_relationship` 可选 `judgment_changes`、`judgment_equivalent`、`evidence_changes` 或 `other`。PC04/05 这种「没有证据」与「有明确反例」可能都不是完整正确，但理由和证据性质不同，因此不能只比较总分。

## 3. 检查结构与当前材料版本

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 `
  'D:\event\vsummary\tools\practice_semantic_review.py' validate `
  --package 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\working-review.json' `
  --require-complete
```

- `draft_incomplete`：原材料/结构可核对，但仍有未填条目。默认 validate 退出 0 只代表结构有效；加 `--require-complete` 时退出 3，明确尚未具备封存条件。
- `self_attested_review_fields_complete`：字段已完整，仍只是填写人的自我声明，不证明身份或判断正确。
- `refused` / 退出 2：版本、身份、字段类型、时间、原话、评分边界或路径不符合契约。原文件仍保留，不自动重写。

原草案、suite 或任意外部全文改变后，旧包验证会拒绝。应保留旧包并 prepare 新版本，不把旧审阅复制成新材料已经被审核。校验不会读取网络、生产数据库或模型。

## 4. 只有实际完成审阅的人另行确认后才封存

不要直接使用默认 false 的确认模板。人在完成全部样本/成对审阅后，另存 `human-confirmation.json`，并填写：

- `package_sha256`：**编辑后的工作副本文件字节** SHA256，使用 `Get-FileHash -LiteralPath '完整D盘路径' -Algorithm SHA256` 查看。初始模板的旧 SHA 不能授权改过的文件。
- `reviewer_id`：与工作副本审阅者一致。
- `declared_role=human_domain_reviewer`、`statement_code=self_attested_human_review_of_exact_package`。
- `confirmed_at`：包含时区、不得早于审阅完成时间。
- 每一条 `acknowledgements` 都由人实际确认，包括「人填写，不是 Agent 代签」与「完整性封存不等于身份或语义认证」。

之后人可以显式执行：

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 `
  'D:\event\vsummary\tools\practice_semantic_review.py' seal `
  --package 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\working-review.json' `
  --human-confirmation 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\human-confirmation.json' `
  --output 'D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\integrity-record-v1'
```

**seal 是完整性封存（Integrity seal），不是批准金标准的证书。** 输出永久明确：

```json
{
  "state": "integrity_sealed_self_attested_review",
  "human_identity_verified": false,
  "semantic_correctness_verified": false,
  "gold_eligible": false,
  "model_correctness_rate": null
}
```

软件只能确认「这些字段和确认文件绑定同一份字节」；不能证明填写者是真人、真的读过材料或判断正确。声明的 role/human checkbox 不会升级为认证。当前工具不生成 gold、不接入旧 benchmark、不跑盲评、不修改生产评分。将来采用人工标准仍需用户/领域人员的真实审核和独立受控评测。

## 磁盘与安全边界

- 所有默认产物、测试临时目录和日志都在 D。Windows 下 C、相对路径、整盘根目录、`..`、symlink/junction/reparse 和硬链接输入都拒绝。
- 输出独立 `.partial`，逐文件写入后校验原字节，最后发布新目录。失败留诊断 partial，不删除或覆盖旧数据。
- 原来源在读前/读后以及发布前重核；这是一组有界静态文件完整性检查，不声称防御恶意并发路径替换，也不是异机备份。
- 人的姓名/背景是审阅者主动填写的本机记录，不发送外部。不采集密码、Token、联系方式或生产配置。
- 本轮安装/下载依赖、模型、字体、浏览器、服务：0。仅复用已有 `D:\event\vsummary\runtime\python.exe`。

## 验证口径

本轮初次定向回归 59/59 通过（2.999 秒、0 skip），证据 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\semantic-review-unit-r1.log`。

包括材料完整性、合法 Python 代码答案不摘要、20 KiB 级长来源末尾、pending、假测试确认、声明 role 为 agent 的拒绝、精确文件 SHA、权重/布尔/NaN/缺点/和数、不同分数边界、待复核无分、未知/重复 ID、C/遍历/硬链接、失败 partial、旧目录不覆盖以及 CLI 退出码。

测试里的“完整审阅/确认”明确标为 **synthetic structural test only**，只存在于隔离 D 临时目录，故意不代表真实语义标签，完成后测试目录清理；没有把测试生成的 seal 留成正式 gold。人工校准尚未完成，结构测试数量不是模型正确率。

### 实际空待审包与拒绝证据

已使用原始三份合成材料生成真实的空包，没有代填判断或人工确认：

- 目录：`D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1`。
- Package ID：`cookie-semantic-review-8df33102e6f74ba9bcd7db6efe18c908`。
- `review-package.json` 的 SHA256：`1f63eb4f04cd30b0121b6af494fa1c9264070d1b86e06428868a84ebbe604f74`。
- 22 个样本和 11 对的审阅状态全为 `pending`，审阅者身份留空。34 项未填包括审阅者信息、22 个样本、11 对关系；不是 34 项运行故障。

| 实际命令 | 退出码与结果 | 证据日志 |
| --- | --- | --- |
| `prepare` | 0，空待审包成功生成 | `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\semantic-review-prepare-v1.log` |
| `validate` | 0，`draft_incomplete`，11 对／22 样本／34 项未填 | `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\semantic-review-validate-v1.log` |
| `validate --require-complete` | 3，明确未完成；不是生产功能失败 | `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\semantic-review-require-complete-v1.log` |
| 空包加默认 false 模板的 `seal` | 2，`refused`，无封存目录、无 partial | `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\semantic-review-incomplete-seal-refused-v1.log` |

未创建的封存测试目标为 `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\incomplete-seal-refusal-check-v1`；它只是拒绝验证的目标名称，不是已完成的人审产物。这个实际拒绝来自未填字段；默认确认模板的 false/角色/SHA 拒绝另由隔离单元测试覆盖。

实际包占用 **158,484 字节**，其中四个文件如下。独立使用 PowerShell 核对了 manifest 所列三个内容文件的长度和 SHA256，均一致；manifest 自身不递归宣称拥有自己的哈希。

| 实际新增文件 | 字节 |
| --- | ---: |
| `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1\review-package.json` | 154,665 |
| `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1\human-confirmation.template.json` | 501 |
| `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1\READ-ME.md` | 2,357 |
| `D:\event\vsummary\.cache\quality-tests\cookie-retention-20261122\semantic-review\pending-review-20261122-v1\manifest.json` | 961 |

四份新 CLI 日志共 9,551 字节；加上原定向测试日志 10,830 字节，日志合计 20,381 字节。代码与测试分别为 `D:\event\vsummary\tools\practice_semantic_review.py`（36,424 字节）和 `D:\event\vsummary\tests\test_practice_semantic_review.py`（30,762 字节）。父目录的总占用不能再与其中的子包重复相加；文件哈希证明本次保留了同一份材料，不证明语义判断已经正确。

所有实际命令的 `gold_eligible=false`，没有真实人工评审、模型正确率或可用金标准；用户或领域审阅者接下来仍需真实填写 D 盘工作副本。没有安装、下载或迁移依赖，仍复用原 D 盘 Python；未增加正式数据库、配置或服务操作。

## 简短教学

- **是什么：** 语义评测（Semantic evaluation）检查含义；完整性封存（Integrity seal）检查同一版本的字节没被改。
- **为什么：** 真引用可能无关，AI 一致可能一起错，文件有哈希也不能证明观点正确。
- **通常怎么做：** 保留完整材料，由合适的人逐条解释判断与评分边界，再固定版本，最后独立评测；不把 Agent 草案直接当金标准。
- **下次怎么描述：** 「先做人审可填写记录和来源/版本绑定，未批准就保持待审；封存只证明完整性，不认证语义或发布正确率。」
