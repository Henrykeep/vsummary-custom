from dataclasses import replace
import json
import unittest

from pydantic import ValidationError

from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.note_quality_review import NoteQualityReviewer, NoteQualityReviewPayload
from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO, GeneratedVideoAiNoteDTO, TranscriptSegmentDTO, VideoTranscriptDTO


def _note(content="# 课程\n\n现有事实保持不变。[1]\n\n所有模式不同都不能通信。"):
    return GeneratedVideoAiNoteDTO(content, "off", 0, 5)


def _transcript(text="实现都符合标准，但性能仍有差异。\n本次只有发布者尽力传输、订阅者可靠模式的组合失败。"):
    return VideoTranscriptDTO("series", "video", "课程", 120, [TranscriptSegmentDTO(0, 60, text)])


def _data(request):
    data = json.loads(request.messages[0]["content"].split("\n审查材料JSON：\n", 1)[1])
    data["draft"] = data["prefix"] + "".join(block["text"] + block["suffix"] for block in data["paragraphs"])
    return data


def _receipt(data, *, patches=None, status="covered", paragraph_id=None, remaining=None):
    paragraph_id = paragraph_id or data["paragraphs"][-1]["paragraph_id"]
    evidence = [{"source_id": data["sources"][0]["source_id"]}]
    issues = [{"kind": "material_omission", "paragraph_id": paragraph_id, "detail": value,
        "disclosure_quote": "", "evidence": evidence} if isinstance(value, str) else value for value in remaining or []]
    return NoteQualityReviewPayload(draft_sha256=data["draft_sha256"], coverage=[{
        "source_id": source["source_id"], "status": status, "paragraph_ids": [paragraph_id] if status != "noninstructional" else [],
        "reason": "" if status == "covered" else "逐项核对本批次的条件、步骤和验证结果。",
    } for source in data["sources"]], patches=patches or [], claim_reviews=[{
        "claim_id": claim["claim_id"], "status": "supported", "evidence": evidence,
        "attribution_quote": "", "scope_quote": "", "scope_explanation": "离线测试中的已验证条件，不表示真实语义审查。", "patch_indexes": [],
    } for claim in data["claims"]], remaining_issues=issues)


def _patch(data, *, kind="add_after", before="", text="各实现都遵守标准，但性能可能不同。", paragraph_id=None):
    return {"kind": kind, "paragraph_id": paragraph_id or data["paragraphs"][-1]["paragraph_id"],
        "exact_before": before, "replacement_lines": [text], "evidence": [{
            "source_id": data["sources"][0]["source_id"],
        }]}


def _workflow(note=None, transcript=None, *, window=100000, reserve=2000, additional=""):
    return NoteQualityReviewer(window, reserve).review_requests(note=note or _note(), transcript=transcript or _transcript(),
        template="detailed", additional_evidence=additional)


class NoteQualityReviewTests(unittest.TestCase):
    def test_claim_selection_checks_plain_scope_around_inline_code_but_not_protected_or_bare_future(self):
        note = _note("# 所有标题\n\n随后会介绍示例。\n\n只有 `mode_a` 与 `mode_b` 一样才可以通信。\n\n"
            "若条件成立则输出通过。\n\n```text\n所有模式一定失败\n```\n\n$必须相同$\n\n| 只有 | 一样 |\n|---|---|")
        workflow = _workflow(note)
        data = _data(next(workflow))
        paragraphs = {block["paragraph_id"]: block["text"] for block in data["paragraphs"]}
        texts = [paragraphs[claim["paragraph_id"]] for claim in data["claims"]]
        self.assertEqual(texts, ["只有 `mode_a` 与 `mode_b` 一样才可以通信。", "若条件成立则输出通过。"])
        workflow.close()

    def test_inline_comparison_and_pipe_code_do_not_hide_visible_claim_words(self):
        note = _note("# 课程\n\n当 `x > 0` 时，所有线程都保证成功。\n\n使用 `A | B` 后所有操作一定成功。")
        workflow = _workflow(note)
        data = _data(next(workflow))
        paragraphs = {block["paragraph_id"]: block["text"] for block in data["paragraphs"]}
        self.assertEqual([paragraphs[claim["paragraph_id"]] for claim in data["claims"]], [
            "当 `x > 0` 时，所有线程都保证成功。", "使用 `A | B` 后所有操作一定成功。"])
        workflow.close()

    def test_hidden_or_code_disclosures_do_not_satisfy_uncertainty_or_claim_attribution(self):
        for hidden in ("<!-- 年份待核验 -->", "`年份待核验`", "[说明](https://example.test/年份待核验)"):
            workflow = _workflow(_note("# 课程\n\n年份为2004年。" + hidden))
            data = _data(next(workflow))
            issue = {"kind": "source_uncertainty", "paragraph_id": data["paragraphs"][-1]["paragraph_id"],
                "detail": "年份无法确认。", "disclosure_quote": "年份待核验", "evidence": [{
                    "source_id": data["sources"][0]["source_id"]}]}
            with self.assertRaises(UserVisibleError):
                workflow.send(_receipt(data, remaining=[issue]))
        for field in ("attribution_quote", "scope_quote"):
            workflow = _workflow(_note("# 课程\n\n所有组合无法执行。<!-- 讲者认为，本次演示 -->"))
            data = _data(next(workflow))
            payload = _receipt(data)
            payload.claim_reviews[0].status = "attributed_and_limited"
            payload.claim_reviews[0].attribution_quote = "讲者认为"
            payload.claim_reviews[0].scope_quote = "本次演示"
            with self.subTest(field=field), self.assertRaises(UserVisibleError):
                workflow.send(payload)

    def test_visible_disclosure_next_to_inline_code_remains_acceptable(self):
        workflow = _workflow(_note("# 课程\n\n命令 `A | B` 的拼写待核验，保留已确认步骤。"))
        data = _data(next(workflow))
        issue = {"kind": "source_uncertainty", "paragraph_id": data["paragraphs"][-1]["paragraph_id"],
            "detail": "命令拼写无法确认。", "disclosure_quote": "的拼写待核验", "evidence": [{
                "source_id": data["sources"][0]["source_id"]}]}
        with self.assertRaises(StopIteration):
            workflow.send(_receipt(data, remaining=[issue]))

    def test_claim_receipts_cannot_be_missing_duplicated_or_out_of_scope_in_every_batch(self):
        for kind in ("missing", "duplicate", "out_of_scope"):
            with self.subTest(kind=kind):
                workflow = _workflow()
                data = _data(next(workflow))
                payload = _receipt(data)
                if kind == "missing":
                    payload.claim_reviews = []
                elif kind == "duplicate":
                    payload.claim_reviews *= 2
                else:
                    payload.claim_reviews[0].status = "out_of_scope"
                    payload.claim_reviews[0].evidence = []
                with self.assertRaises(UserVisibleError) as caught:
                    workflow.send(payload)
                self.assertEqual(caught.exception.code, "ai_note_review_claims_missing")

    def test_claim_fix_requires_local_patch_and_recheck_cannot_keep_needs_fix(self):
        for invalid in ("missing_patch", "foreign_paragraph", "second_round"):
            with self.subTest(invalid=invalid):
                workflow = _workflow()
                data = _data(next(workflow))
                claim = data["claims"][0]
                patch = _patch(data, kind="exact_replace", before="所有模式不同都不能通信。",
                    text="讲者将本次组合失败概括为模式不同不能通信，其他方向未演示。")
                payload = _receipt(data, patches=[patch])
                payload.claim_reviews[0].status = "needs_fix"
                payload.claim_reviews[0].patch_indexes = [0]
                if invalid == "missing_patch":
                    payload.claim_reviews[0].patch_indexes = []
                elif invalid == "foreign_paragraph":
                    payload.patches[0].paragraph_id = data["paragraphs"][1]["paragraph_id"]
                else:
                    second = _data(workflow.send(payload))
                    payload = _receipt(second)
                    self.assertTrue(payload.claim_reviews)
                    payload.claim_reviews[0].status = "needs_fix"
                with self.assertRaises(UserVisibleError):
                    workflow.send(payload)

    def test_attributed_claim_requires_exact_attribution_and_scope_not_just_speaker_words(self):
        note = _note("# 课程\n\n讲者认为所有组合都会失败，本次只演示其中一个方向。\n\n其他事实保持。")
        for attribution, scope, valid in (("讲者认为", "本次只演示其中一个方向", True),
                ("", "本次只演示其中一个方向", False), ("讲者认为", "", False),
                ("作者声称", "本次只演示其中一个方向", False)):
            workflow = _workflow(note)
            data = _data(next(workflow))
            payload = _receipt(data)
            review = payload.claim_reviews[0]
            review.status = "attributed_and_limited"
            review.attribution_quote = attribution
            review.scope_quote = scope
            with self.assertRaises(StopIteration if valid else UserVisibleError):
                workflow.send(payload)

    def test_disclosed_source_uncertainty_is_nonblocking_but_fake_disclosure_and_material_issues_block(self):
        note = _note("# 课程\n\n具体命令拼写待核验，保留已确认步骤。")
        for kind, disclosure, valid in (("source_uncertainty", "具体命令拼写待核验", True),
                ("source_uncertainty", "已确认所有细节", False),
                ("unsupported_claim", "具体命令拼写待核验", False)):
            workflow = _workflow(note)
            data = _data(next(workflow))
            issue = {"kind": kind, "paragraph_id": data["paragraphs"][-1]["paragraph_id"],
                "detail": "原材料未提供完整可确认语法。", "disclosure_quote": disclosure,
                "evidence": [{"source_id": data["sources"][0]["source_id"]}]}
            with self.assertRaises(StopIteration if valid else UserVisibleError):
                workflow.send(_receipt(data, remaining=[issue]))

    def test_demonstrative_group_scope_is_visible_specific_and_not_generic_praise(self):
        valid_quotes = ("在这几种通信模型里", "上述几种通信模型中", "下列三种通信模型之内")
        invalid_quotes = ("", "优势比较明显", "在世界上", "这几种通信模型", "上述内容", "这几种通信模型非常好。普遍结论里",
            "这几种设备来自中国", "上述三种方案质量里程碑", "这几种通信模型中文文档很完整")
        for scope, valid in [(quote, True) for quote in valid_quotes] + [(quote, False) for quote in invalid_quotes]:
            with self.subTest(scope=scope):
                workflow = _workflow(_note(f"# 课程\n\n讲者据此认为，所有比较对象中，{scope}优势比较明显。\n\n其他细节保留。"))
                data = _data(next(workflow))
                payload = _receipt(data)
                review = payload.claim_reviews[0]
                review.status = "attributed_and_limited"
                review.attribution_quote = "讲者据此认为"
                review.scope_quote = scope
                with self.assertRaises(StopIteration if valid else UserVisibleError):
                    workflow.send(payload)
        for hidden in ("<!-- 在这几种通信模型里 -->", "`在这几种通信模型里`", "[说明](https://example.test/在这几种通信模型里)"):
            with self.subTest(hidden=hidden):
                workflow = _workflow(_note("# 课程\n\n讲者据此认为，所有模型都更好。" + hidden))
                data = _data(next(workflow))
                payload = _receipt(data)
                review = payload.claim_reviews[0]
                review.status = "attributed_and_limited"
                review.attribution_quote = "讲者据此认为"
                review.scope_quote = "在这几种通信模型里"
                with self.assertRaises(UserVisibleError):
                    workflow.send(payload)

    def test_inline_code_and_multisentence_paragraph_keep_bytes_during_local_claim_replacement(self):
        original = _note("# 课程\n\n第一句原有操作。模式为 `alpha`，所有组合都无法执行。[7]第二句验证原样保留。")
        workflow = _workflow(original)
        data = _data(next(workflow))
        patch = _patch(data, kind="exact_replace", before="所有组合都无法执行。",
            text="讲者只展示本次条件的失败，其他组合未验证。")
        payload = _receipt(data, patches=[patch])
        payload.claim_reviews[0].status = "needs_fix"
        payload.claim_reviews[0].patch_indexes = [0]
        second = _data(workflow.send(payload))
        self.assertIn("第一句原有操作。模式为 `alpha`，", second["draft"])
        self.assertIn("[7]第二句验证原样保留。", second["draft"])
        with self.assertRaises(StopIteration):
            workflow.send(_receipt(second))

    def test_review_contract_prioritizes_semantic_teaching_not_rhetorical_completeness(self):
        workflow = _workflow()
        request = next(workflow)
        prompt = request.messages[0]["content"]
        self.assertIn("按语义而不是逐句逐字覆盖", prompt)
        self.assertIn("不升级原稿的评价强度", prompt)
        self.assertIn("这种合理未知不阻止发布", prompt)
        self.assertIn("来源中出现同样措辞不等于它已被证明", prompt)
        workflow.close()

    def test_clean_note_returns_unchanged_without_rewrite_or_unneeded_second_round(self):
        original = _note()
        workflow = _workflow(original)
        request = next(workflow)
        data = _data(request)
        self.assertEqual(data["draft"], original.content)
        self.assertEqual(data["sources"][0]["text"], _transcript().segments[0].text)
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(data))
        self.assertIs(completed.exception.value, original)

    def test_append_and_exact_replacement_preserve_other_content_and_recheck_original(self):
        original = _note()
        workflow = _workflow(original)
        first = _data(next(workflow))
        replacement = _patch(first, kind="exact_replace", before="所有模式不同都不能通信。",
            text="讲者将本次组合失败概括为模式不同不能通信；其他方向未在本次演示验证。")
        addition = _patch(first, paragraph_id=first["paragraphs"][1]["paragraph_id"])
        second = _data(workflow.send(_receipt(first, patches=[addition, replacement], status="missing")))
        self.assertEqual(second["round"], 2)
        self.assertEqual(second["original_draft"], original.content)
        self.assertIn("现有事实保持不变。[1]", second["draft"])
        self.assertIn(addition["replacement_lines"][0], second["draft"])
        self.assertIn(replacement["replacement_lines"][0], second["draft"])
        self.assertNotIn("\n\n所有模式不同都不能通信。", second["draft"])
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(second))
        result = completed.exception.value
        self.assertEqual(len(result.citations), 2)
        self.assertEqual(result.visual_evidence, original.visual_evidence)
        self.assertEqual(result.note_visual_mode, original.note_visual_mode)
        self.assertTrue(all(citation.slots[0].start_seconds == 0 for citation in result.citations))
        self.assertTrue(all(citation.slots[1].text == _transcript().segments[0].text for citation in result.citations))

    def test_missing_or_duplicate_source_receipts_are_rejected(self):
        for mode in ("missing", "duplicate"):
            with self.subTest(mode=mode):
                workflow = _workflow()
                data = _data(next(workflow))
                payload = _receipt(data)
                payload.coverage = [] if mode == "missing" else payload.coverage * 2
                with self.assertRaises(UserVisibleError) as caught:
                    workflow.send(payload)
                self.assertEqual(caught.exception.code, "ai_note_review_coverage_missing")

    def test_foreign_evidence_in_claim_patch_or_issue_never_changes_draft(self):
        for evidence_kind in ("claim", "patch", "issue"):
            with self.subTest(evidence_kind=evidence_kind):
                workflow = _workflow()
                data = _data(next(workflow))
                payload = _receipt(data, patches=[_patch(data)], remaining=["尚未解决"] if evidence_kind == "issue" else [])
                targets = {"claim": payload.claim_reviews[0], "patch": payload.patches[0]}
                if evidence_kind == "issue":
                    targets["issue"] = payload.remaining_issues[0]
                target = targets[evidence_kind]
                target.evidence[0].source_id = "不存在的来源"
                with self.assertRaises(UserVisibleError):
                    workflow.send(payload)

    def test_evidence_contract_rejects_model_generated_quotes_and_indexes(self):
        workflow = _workflow()
        data = _data(next(workflow))
        for field, value in (("quote_index", 0), ("quote", "不应生成的来源原文")):
            with self.subTest(field=field):
                patch = _patch(data)
                patch["evidence"][0][field] = value
                with self.assertRaises(ValidationError):
                    _receipt(data, patches=[patch])
        payload = _receipt(data).model_dump()
        payload["coverage"][0]["source_quotes"] = [data["sources"][0]["text"]]
        with self.assertRaises(ValidationError):
            NoteQualityReviewPayload.model_validate(payload)
        workflow.close()

    def test_evidence_uses_exact_complete_source_once_without_regenerating_text(self):
        workflow = _workflow()
        data = _data(next(workflow))
        patch = _patch(data)
        patch["evidence"] *= 2
        payload = _receipt(data, patches=[patch])
        second = _data(workflow.send(payload))
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(second))
        self.assertEqual(len(completed.exception.value.citations), 1)
        self.assertEqual(completed.exception.value.citations[0].slots[1].text, data["sources"][0]["text"])
        schema = NoteQualityReviewPayload.model_json_schema()["$defs"]["ReviewEvidence"]["properties"]
        self.assertEqual(set(schema), {"source_id"})

    def test_covered_reason_is_optional_but_other_statuses_require_specific_reason(self):
        workflow = _workflow()
        data = _data(next(workflow))
        payload = _receipt(data).model_dump()
        del payload["coverage"][0]["reason"]
        with self.assertRaises(StopIteration):
            workflow.send(NoteQualityReviewPayload.model_validate(payload))
        for status in ("missing", "noninstructional", "unclear"):
            with self.subTest(status=status):
                workflow = _workflow(_note("# 课程\n\n具体命令待核验。\n\n其他已确认事实保留。"))
                data = _data(next(workflow))
                payload = _receipt(data, status=status, paragraph_id=data["paragraphs"][1]["paragraph_id"], patches=[_patch(data)])
                payload.coverage[0].reason = " \t"
                with self.assertRaises(UserVisibleError) as caught:
                    workflow.send(payload)
                self.assertIn("原因", str(caught.exception))

    def test_input_keeps_single_lossless_draft_and_recheck_keeps_original(self):
        content = "\r\n \t\r\n# 课程\r\n\r\n所有条件必须相同。[1]\r\n\r\n```python\r\n    value = 1\r\n\r\n    result = value\r\n```\r\n\r\n最后原有细节。  \r\n \t"
        workflow = _workflow(_note(content))
        request = next(workflow)
        raw = json.loads(request.messages[0]["content"].split("\n审查材料JSON：\n", 1)[1])
        self.assertNotIn("draft", raw)
        self.assertNotIn("original_draft", raw)
        self.assertEqual(_data(request)["draft"], content)
        self.assertTrue(all(set(claim) == {"claim_id", "paragraph_id"} for claim in raw["claims"]))
        second_request = workflow.send(_receipt(_data(request), patches=[_patch(_data(request))]))
        second_raw = json.loads(second_request.messages[0]["content"].split("\n审查材料JSON：\n", 1)[1])
        self.assertNotIn("draft", second_raw)
        self.assertEqual(second_raw["original_draft"], content)
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(_data(second_request)))
        self.assertEqual(_data(second_request)["draft"], completed.exception.value.content)
        self.assertIn("```python\r\n    value = 1\r\n\r\n    result = value\r\n```", completed.exception.value.content)

    def test_fit_budget_counts_complete_request_and_schema(self):
        workflow = _workflow()
        request = next(workflow)
        serialized = json.dumps(request.messages, ensure_ascii=False) + json.dumps(NoteQualityReviewPayload.model_json_schema(), ensure_ascii=False)
        estimated = (len(serialized.encode("utf-8")) + 2) // 3 + 512
        self.assertFalse(NoteQualityReviewer(estimated + 1000, 1000)._fits(request.messages))
        self.assertTrue(NoteQualityReviewer(estimated * 2 + 1000, 1000)._fits(request.messages))
        workflow.close()

    def test_stale_hash_and_old_first_round_replay_are_rejected(self):
        workflow = _workflow()
        data = _data(next(workflow))
        invalid = _receipt(data)
        invalid.draft_sha256 = "stale"
        with self.assertRaises(UserVisibleError):
            workflow.send(invalid)
        workflow = _workflow()
        data = _data(next(workflow))
        first = _receipt(data, patches=[_patch(data)])
        workflow.send(first)
        with self.assertRaises(UserVisibleError):
            workflow.send(first)

    def test_ambiguous_missing_whole_document_and_protected_anchors_are_rejected(self):
        cases = [
            ("# 课\n重复句。\n重复句。", "重复句。"),
            ("# 课\n正文。", "不存在。"),
            ("整篇只有正文。", "整篇只有正文。"),
            ("# 标题\n正文。", "标题"),
            ("# 课\n```python\nrun()\n```", "run()"),
            ("# 课\n公式 $x+y$ 在此。", "x+y"),
            ("# 课\n| 名称 | 数值 |\n|---|---|\n| 参数 | 2 |", "参数"),
            ("# 课\n正文[12]。", "[12]"),
            ("# 课\n[[IMG:01:02]]", "IMG"),
            ("# 课\n![图](https://example.test)", "!"),
            ("# 课\n`没有闭合的代码", "没有闭合"),
        ]
        for content, before in cases:
            with self.subTest(content=content):
                workflow = _workflow(_note(content))
                data = _data(next(workflow))
                block = next((item for item in data["paragraphs"] if before in item["text"]), data["paragraphs"][-1])
                patch = _patch(data, kind="exact_replace", before=before, paragraph_id=block["paragraph_id"])
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=[patch]))

    def test_replacements_cannot_cover_every_body_block_or_rewrite_multiple_sentences(self):
        for content, phrases in (("# 课程\n\n原有第一句。\n\n原有第二句。", ["原有第一句。", "原有第二句。"]),
                ("# 课程\n\n唯一正文。", ["唯一正文。"]),
                ("# 课程\n\n第一句。第二句。\n\n其他保留。", ["第一句。第二句。"])):
            with self.subTest(content=content):
                workflow = _workflow(_note(content))
                data = _data(next(workflow))
                patches = [_patch(data, kind="exact_replace", before=phrase,
                    paragraph_id=next(block["paragraph_id"] for block in data["paragraphs"] if phrase in block["text"]))
                    for phrase in phrases]
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=patches))

    def test_new_citations_images_links_timecodes_and_markdown_in_patches_are_rejected(self):
        for text in ("伪引用[2]", "数组下标arr[1]", "[[IMG:abc]]", "![图](url)", "[链接](url)", "https://example.test",
                "www.example.test", "file://D:/secret", "回看01:02", "<script>bad</script>", "# 标题", "- 列表", "`command`", "$x$", "\\frac{a}{b}"):
            with self.subTest(text=text):
                workflow = _workflow()
                data = _data(next(workflow))
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=[_patch(data, text=text)]))

    def test_add_after_cannot_insert_inside_code_heading_or_multiline_math(self):
        for content, anchor in (("# 课程\n\n```python\n# code comment\nrun()\n```", "# code comment"),
                ("# 课程\n\n$$\nx+y\n=z\n$$", "x+y")):
            with self.subTest(content=content):
                workflow = _workflow(_note(content))
                data = _data(next(workflow))
                block = next(item for item in data["paragraphs"] if item["text"] == anchor)
                self.assertFalse(block["insertable"])
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=[_patch(data, paragraph_id=block["paragraph_id"])]))

    def test_unfragmented_sources_have_stable_short_ids_and_blank_groups_do_not_block_review(self):
        transcript = VideoTranscriptDTO("series", "video", "课程", 180, [
            TranscriptSegmentDTO(0, 60, "  \n\t"), TranscriptSegmentDTO(61, 120, "  实质内容保留空格  "),
        ])
        workflow = _workflow(transcript=transcript)
        data = _data(next(workflow))
        self.assertEqual(data["sources"][0]["source_id"], "transcript-1")
        self.assertEqual(data["sources"][0]["text"], "  实质内容保留空格  ")
        with self.assertRaises(StopIteration):
            workflow.send(_receipt(data))

    def test_patch_cannot_create_indented_code_or_control_character_boundaries(self):
        for text in ("    缩进代码", "\t缩进代码", "普通\x00隐藏字符", "普通\t制表符"):
            with self.subTest(text=text):
                workflow = _workflow()
                data = _data(next(workflow))
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=[_patch(data, text=text)]))

    def test_html_container_body_cannot_be_modified_or_used_as_insertion_anchor(self):
        for kind in ("add_after", "exact_replace"):
            workflow = _workflow(_note("# 课程\n\n<div>\n容器里的正文。\n</div>\n\n普通正文保持。"))
            data = _data(next(workflow))
            block = next(item for item in data["paragraphs"] if item["text"] == "容器里的正文。")
            self.assertFalse(block["insertable"])
            with self.assertRaises(UserVisibleError):
                workflow.send(_receipt(data, patches=[_patch(data, kind=kind, paragraph_id=block["paragraph_id"],
                    before="容器里的正文。" if kind == "exact_replace" else "")]))

    def test_patch_overlap_and_duplicate_insertions_are_rejected(self):
        for patches_kind in ("overlap", "duplicate"):
            with self.subTest(kind=patches_kind):
                workflow = _workflow()
                data = _data(next(workflow))
                if patches_kind == "duplicate":
                    patches = [_patch(data), _patch(data)]
                else:
                    patches = [_patch(data, kind="exact_replace", before="所有模式不同都不能通信。"),
                        _patch(data, kind="exact_replace", before="模式不同都不能通信")]
                with self.assertRaises(UserVisibleError):
                    workflow.send(_receipt(data, patches=patches))

    def test_citation_ids_avoid_all_numeric_syntax_and_keep_protected_original_bytes(self):
        protected = '```python\nvalue=arr[2]\n```\n\n$$x[3]$$\n\n[4](https://example.test)\n\n[[IMG:00:05]]'
        note = _note("# 课程1\n\n正文。\n\n" + protected)
        workflow = _workflow(note)
        data = _data(next(workflow))
        block = next(item for item in data["paragraphs"] if item["text"] == "正文。")
        data = _data(workflow.send(_receipt(data, patches=[_patch(data, paragraph_id=block["paragraph_id"])])))
        self.assertIn(protected, data["draft"])
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(data))
        self.assertEqual(completed.exception.value.citations[0].id, "6")

    def test_unresolved_or_unpatched_missing_content_never_publishes(self):
        for payload_kind in ("remaining", "missing", "recheck_patch", "recheck_missing"):
            with self.subTest(kind=payload_kind):
                workflow = _workflow()
                data = _data(next(workflow))
                if payload_kind == "remaining":
                    payload = _receipt(data, remaining=["还有未解决的问题"])
                elif payload_kind == "missing":
                    payload = _receipt(data, status="missing")
                else:
                    data = _data(workflow.send(_receipt(data, patches=[_patch(data)])))
                    payload = _receipt(data, patches=[_patch(data)] if payload_kind == "recheck_patch" else [],
                        status="missing" if payload_kind == "recheck_missing" else "covered")
                with self.assertRaises(UserVisibleError) as caught:
                    workflow.send(payload)
                self.assertEqual(caught.exception.code, "ai_note_review_incomplete")

    def test_unclear_requires_existing_grounded_disclosure_not_permanent_asr_failure(self):
        for disclosure in (False, True):
            workflow = _workflow(_note("# 课程\n\n年份未给出完整数字，待核验。" if disclosure else "# 课程\n\n年份为2004年。"),
                _transcript("年份转写为204年。"))
            data = _data(next(workflow))
            with self.assertRaises(StopIteration if disclosure else UserVisibleError):
                workflow.send(_receipt(data, status="unclear"))

    def test_too_small_window_fails_without_yielding_truncated_draft_or_source(self):
        workflow = _workflow(_note("# 大笔记\n" + "必须完整保留" * 10000), window=5000, reserve=1000)
        with self.assertRaises(UserVisibleError) as caught:
            next(workflow)
        self.assertEqual(caught.exception.code, "ai_note_review_context_too_small")

    def test_all_raw_source_characters_survive_grouping_and_splitting(self):
        original = "  起始\n" + "保持原样English🙂\n" * 600 + "结尾  "
        workflow = _workflow(transcript=_transcript(original), window=20000, reserve=1000)
        seen = []
        request = next(workflow)
        while True:
            data = _data(request)
            self.assertEqual(data["draft"], _note().content)
            for source in data["sources"]:
                self.assertLessEqual(len(source["text"]), 1400)
                self.assertEqual((source["start"], source["end"]), (0, 60))
                seen.append(source["text"])
            try:
                request = workflow.send(_receipt(data))
            except StopIteration:
                break
        self.assertEqual("".join(seen), original)

    def test_second_pass_rechecks_untouched_batches_after_all_patches(self):
        transcript = VideoTranscriptDTO("series", "video", "课程", 600,
            [TranscriptSegmentDTO(index * 60, (index + 1) * 60, f"来源{index} " + "原始细节" * 250) for index in range(8)])
        workflow = _workflow(transcript=transcript, window=17000, reserve=1000)
        request = next(workflow)
        first_sources = []
        second_sources = []
        patched = False
        while True:
            data = _data(request)
            target = first_sources if data["round"] == 1 else second_sources
            target.extend(source["text"] for source in data["sources"])
            patches = []
            if not patched:
                patches = [_patch(data)]
                patched = True
            if data["round"] == 2:
                self.assertIn("各实现都遵守标准", data["draft"])
            try:
                request = workflow.send(_receipt(data, patches=patches))
            except StopIteration:
                break
        self.assertEqual("".join(first_sources), "".join(second_sources))
        self.assertEqual(len(first_sources), 8)

    def test_verified_visual_facts_and_other_evidence_are_preserved_without_new_vision_claims(self):
        note = replace(_note(), visual_evidence=(AiSummaryVisualEvidenceDTO(12, "已核验画面事实"),))
        workflow = _workflow(note, additional="历史核验材料")
        data = _data(next(workflow))
        self.assertEqual(data["verified_visual_facts"], [{"timestamp_seconds": 12, "text": "已核验画面事实"}])
        self.assertEqual(data["additional_evidence"], "历史核验材料")
        self.assertIn("visual", {source["source_type"] for source in data["sources"]})
        with self.assertRaises(StopIteration) as completed:
            workflow.send(_receipt(data))
        self.assertEqual(completed.exception.value.visual_evidence, note.visual_evidence)


if __name__ == "__main__":
    unittest.main()
