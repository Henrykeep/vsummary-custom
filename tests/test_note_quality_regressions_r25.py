from __future__ import annotations

import unittest

from backend.core.citations import CitationReference, CitationSlot
from backend.core.errors import UserVisibleError
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryCitationPayload,
    AiSummaryEvidencePayload,
    AiSummaryPayload,
    _NoteSource,
    _finalize_ai_summary_images,
    _note_part_result,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
    _validated_visual_evidence,
)
from backend.video_summary.infrastructure.llm.prompts.notes import (
    build_ai_note_part_prompt,
    build_ai_note_prompt,
    build_ai_note_visual_prompt,
)
from backend.video_summary.library.markdown_citations import numeric_citation_markers
from backend.video_summary.library.models import (
    AiSummaryVisualEvidenceDTO,
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.note_images import parse_note_image_markers


def _transcript() -> VideoTranscriptDTO:
    return VideoTranscriptDTO(
        "series-1",
        "video-1",
        "测试课程",
        120,
        [
            TranscriptSegmentDTO(10.0, 20.0, "第一段原始讲解。"),
            TranscriptSegmentDTO(20.0, 30.0, "第二段原始讲解。"),
        ],
    )


def _transcript_citation(**changes) -> AiSummaryCitationPayload:
    values = {
        "citation_id": 1,
        "source_type": "transcript",
        "timestamp_seconds": 10.0,
        "source_id": "transcript-1",
    }
    values.update(changes)
    return AiSummaryCitationPayload.model_validate(values)


def _conversion_options() -> dict[str, object]:
    return {
        "transcript": _transcript(),
        "allowed_timestamps": (),
        "note_visual_mode": "off",
        "note_max_images": 0,
        "note_image_min_gap_seconds": 5.0,
    }


def _visual_reference(citation_id: int, timestamp: float, text: str) -> CitationReference:
    return CitationReference(
        id=str(citation_id),
        label="测试课程",
        source_type="visual",
        search_scope="visual",
        slots=[
            CitationSlot(
                slot=1,
                target_type="video",
                video_id="video-1",
                video_title="测试课程",
                start_seconds=timestamp,
                end_seconds=timestamp,
                text=text,
            )
        ],
    )


class CitationAndVisualQualityRegressionTests(unittest.TestCase):
    def test_one_declaration_can_support_repeated_legal_markers(self):
        markdown = "# 测试课程\n\n第一处结论 [1]。\n\n同一来源支持的第二种定位 [1]。"
        payload = AiSummaryPayload(
            markdown=markdown,
            citations=[_transcript_citation()],
        )
        errors: list[str] = []

        converters = (
            ("primary", _to_generated_note),
            ("degraded", _to_generated_note_with_degraded_citations),
        )
        for label, convert in converters:
            try:
                note = convert(payload=payload, **_conversion_options())
            except (ValueError, UserVisibleError) as error:
                errors.append(f"{label}: {type(error).__name__}: {error}")
                continue

            self.assertEqual(
                [marker.citation_id for marker in numeric_citation_markers(note.content, {1})],
                [1, 1],
                label,
            )
            self.assertEqual([citation.id for citation in note.citations], ["1"], label)
            self.assertEqual(
                note.content,
                markdown,
                f"{label} 路径不应改写合法正文或删除重复角标",
            )

        if errors:
            self.fail("同一引用的合法重复角标未被接受：" + "；".join(errors))

    def test_distinct_visual_facts_at_same_timestamp_are_both_retained(self):
        evidence = _validated_visual_evidence(
            [
                AiSummaryEvidencePayload(
                    timestamp_seconds=28.642,
                    text="画面左侧展示发布者节点。",
                ),
                AiSummaryEvidencePayload(
                    timestamp_seconds=28.642,
                    text="画面右侧展示订阅者节点。",
                ),
            ],
            (28.642, 31.2),
        )

        self.assertEqual(
            [(item.timestamp_seconds, item.text) for item in evidence],
            [
                (28.642, "画面左侧展示发布者节点。"),
                (28.642, "画面右侧展示订阅者节点。"),
            ],
        )

    def test_repeated_visual_marker_receives_at_most_one_real_image(self):
        content = (
            "# 测试课程\n\n"
            "架构图中的发布者位于左侧 [1]。\n\n"
            "同一张架构图在复习时再次说明订阅关系 [1]。"
        )
        evidence = AiSummaryVisualEvidenceDTO(
            timestamp_seconds=28.642,
            text="架构图分别展示发布者与订阅者。",
        )
        note = GeneratedVideoAiNoteDTO(
            content=content,
            note_visual_mode="screenshots",
            note_max_images=5,
            note_image_min_gap_seconds=5.0,
            visual_evidence=(evidence,),
            citations=(_visual_reference(1, 28.642, evidence.text),),
        )

        result = _finalize_ai_summary_images(note=note, duration_seconds=120)
        markers = parse_note_image_markers(result.content)

        self.assertEqual([marker.seconds for marker in markers], [28.642])
        self.assertEqual(
            result.content.replace("\n\n[[IMG:28.642]] 架构图分别展示发布者与订阅者。", ""),
            content,
        )

    def test_code_math_and_tables_receive_no_backfilled_images(self):
        content = (
            "# 测试课程\n\n"
            "```python\n"
            "value = graph[1]\n"
            "```\n\n"
            "$$\n"
            "A[1] = B\n"
            "$$\n\n"
            "| 节点 | 图示 |\n"
            "| --- | --- |\n"
            "| 发布者 | 架构 [1] |"
        )
        evidence = AiSummaryVisualEvidenceDTO(
            timestamp_seconds=28.642,
            text="架构图分别展示发布者与订阅者。",
        )
        note = GeneratedVideoAiNoteDTO(
            content=content,
            note_visual_mode="screenshots",
            note_max_images=5,
            note_image_min_gap_seconds=5.0,
            visual_evidence=(evidence,),
            citations=(_visual_reference(1, 28.642, evidence.text),),
        )

        result = _finalize_ai_summary_images(note=note, duration_seconds=120)

        self.assertEqual(result.content, content)
        self.assertEqual(parse_note_image_markers(result.content), [])

    def test_duplicate_citation_declaration_is_still_rejected(self):
        payload = AiSummaryPayload(
            markdown="# 测试课程\n\n结论 [1]。",
            citations=[_transcript_citation(), _transcript_citation()],
        )

        with self.assertRaises(ValueError):
            _to_generated_note(payload=payload, **_conversion_options())

    def test_unknown_timestamp_or_source_is_still_rejected(self):
        sources = [
            _NoteSource(
                "transcript-1",
                "transcript",
                10.0,
                20.0,
                "第一段原始讲解。",
                1,
            )
        ]
        cases = {
            "unknown_timestamp": _transcript_citation(timestamp_seconds=999.0),
            "unknown_source": _transcript_citation(source_id="transcript-999"),
        }

        for name, citation in cases.items():
            with self.subTest(name=name):
                payload = AiSummaryPayload(
                    markdown="# 测试课程\n\n无法验证的结论 [1]。",
                    citations=[citation],
                )
                with self.assertRaises(UserVisibleError):
                    _note_part_result(payload, sources, _transcript())


class OperationalNoteContractRegressionTests(unittest.TestCase):
    @staticmethod
    def _prompt(template: str) -> str:
        return build_ai_note_prompt(
            title="DDS 通信示例",
            transcript_text=(
                "[772.780-775.319] 如何启动第一个终端\n"
                "[776.580-791.870] 先启动发布者\n"
                "[791.870-796.940] 发布者创建成功并循环发布\n"
                "[796.940-818.190] 再开第二个终端启动订阅者，确认订阅并打印输出"
            ),
            template=template,
        )

    def test_detailed_and_tutorial_require_reproducible_operational_contract(self):
        required_requirements = (
            "来源前提及不同终端、进程或文件角色",
            "按来源顺序",
            "命令、参数、对象、实际输出、警告、无数据或报错",
            "创建成功不等于验证成功",
            "失败条件或易错边界",
        )

        for template in ("detailed", "tutorial"):
            with self.subTest(template=template):
                prompt = self._prompt(template)
                self.assertIn("8. 操作先列来源前提", prompt)
                for requirement in required_requirements:
                    self.assertIn(requirement, prompt)

    def test_operational_contract_forbids_generic_run_summary_and_fabrication(self):
        required_requirements = (
            "“运行程序/运行示例”",
            "讲者建议与预测",
            "没有后续执行结果",
            "不写成已经验证",
            "不得拼接成看似完整、可复制执行的命令或代码",
        )

        for template in ("detailed", "tutorial"):
            with self.subTest(template=template):
                prompt = self._prompt(template)
                for requirement in required_requirements:
                    self.assertIn(requirement, prompt)

    def test_operational_contract_preserves_referenced_config_identity(self):
        required_requirements = (
            "回顾旧配置须保留",
            "具体标识、值与关系",
            "Domain ID",
            "Data Domain",
            "不能删成泛称",
        )

        for template in ("detailed", "tutorial"):
            with self.subTest(template=template):
                prompt = self._prompt(template)
                for requirement in required_requirements:
                    self.assertIn(requirement, prompt)

    def test_quick_recap_remains_concise_and_is_not_forced_into_full_contract(self):
        prompt = self._prompt("minimal")

        self.assertNotIn("课程讲义的学习标准", prompt)
        self.assertIn("速览深度", prompt)

    def test_detailed_mode_requires_complete_verified_code_and_visual_explanation(self):
        prompt = self._prompt("detailed")
        for requirement in (
            "完整还原当前步骤实际需要的代码、配置、命令、参数、表格与操作结果",
            "不能用‘见课件’‘复制课件配置’或一句概括替代正文",
            "不得把残片拼成可执行代码",
            "在紧邻步骤解释图中的对象、关系、公式、代码或操作",
        ):
            self.assertIn(requirement, prompt)

    def test_part_prompt_has_no_internal_batch_identity_in_visible_title(self):
        prompt = build_ai_note_part_prompt(
            title="完整课程",
            template="detailed",
            sources_text="<source source_id=transcript-1 source_type=transcript start=1.000 end=2.000>\n原文\n</source>",
            index=2,
            total=7,
            note_visual_mode="screenshots",
            note_max_images=30,
        )
        self.assertNotIn("第 2/7 部分", prompt)
        self.assertNotIn("这是完整材料的第", prompt)
        self.assertIn("不写‘材料第N部分’", prompt)
        self.assertIn("完整还原当前步骤实际需要的代码、配置、命令", prompt)

    def test_visual_prompt_rejects_generic_footer_uncertainty(self):
        prompt = build_ai_note_visual_prompt(
            title="完整课程",
            images=[("image-1", (12.5, 18.5))],
        )
        self.assertIn("只有剩余不确定项会影响对应知识、代码或操作时才写入 uncertainty", prompt)
        self.assertIn("不要输出‘部分小字无法确认’", prompt)
        self.assertIn("facts=[]", prompt)


if __name__ == "__main__":
    unittest.main()
