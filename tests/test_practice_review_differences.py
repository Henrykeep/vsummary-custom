from copy import deepcopy
import unittest

from backend.video_summary.practice.service import validate_grades


SOURCE_TEXT = "普通整数列表 numbers 可以使用 sum(numbers) 求和，也可以逐个累加。"


class PracticeReviewDifferenceTests(unittest.TestCase):
    def setUp(self):
        self.question = {
            "id": "q1",
            "type": "short_answer",
            "prompt": "给定普通整数列表 numbers，说明两种求和方式。",
            "reference_answer": "可以用 sum(numbers)，也可以逐个累加。",
            "rubric": [
                {"id": "point-1", "description": "说明内置求和", "points": 5, "citation_ids": ["1"]},
                {"id": "point-2", "description": "说明累加循环", "points": 5, "citation_ids": ["1"]},
            ],
            "sources": [{"segment_id": "segment-1", "quote": SOURCE_TEXT}],
            "citations": [{
                "id": "1",
                "slots": [{
                    "target_type": "video",
                    "series_id": "series",
                    "video_id": "video",
                    "start_seconds": 0,
                    "end_seconds": 20,
                    "text": SOURCE_TEXT,
                }],
            }],
            "max_score": 10,
        }
        self.data = {
            "source_version": 1,
            "stale": False,
            "source": {
                "title": "课程",
                "series_id": "series",
                "video_id": "video",
                "segments": [{
                    "id": "segment-1",
                    "start_seconds": 0,
                    "end_seconds": 20,
                    "text": SOURCE_TEXT,
                }],
            },
            "questions": [self.question],
            "answers": [{
                "question_id": "q1",
                "answer": "可以调用 sum(numbers)，也可以用累加循环。",
            }],
        }

    def _point(self, rubric_id, score, *, assumptions, assessment="supported",
               reason="原字幕支持这一评分条件。", sources=None):
        source_list = [{"segment_id": "segment-1", "quote": SOURCE_TEXT}] if sources is None else sources
        return {
            "rubric_id": rubric_id,
            "earned_points": score,
            "evidence_quote": "sum(numbers)" if rubric_id == "point-1" else "累加循环",
            "feedback": "逐点说明。",
            "grounding": {
                "assessment": assessment,
                "reason": reason,
                "sources": source_list,
                "given_assumptions": assumptions,
            },
        }

    def _answer(self, points, *, needs_review=False):
        return {
            "question_id": "q1",
            "rubric_scores": points,
            "feedback": "保存的评阅意见。",
            "correct_points": [],
            "missing_points": [],
            "confidence": 0.9,
            "needs_review": needs_review,
        }

    def _validate(self, initial, independent, *, review_error=None, consistency="consistent"):
        independent = deepcopy(independent)
        independent["answer_consistency"] = consistency
        return validate_grades({
            "answers": [initial],
            "source_version": 1,
            "independent_review": {"answers": [independent]},
            "review_error": review_error,
        }, self.data, require_independent_review=True)["answers"][0]

    def test_missing_premise_names_the_exact_verbatim_question_span(self):
        initial = self._answer([
            self._point("point-1", 5, assumptions=["普通整数列表 numbers"]),
            self._point("point-2", 5, assumptions=["普通整数列表 numbers"]),
        ])
        independent = self._answer([
            self._point("point-1", 5, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        answer = self._validate(initial, independent)
        self.assertEqual(answer["grading_review"]["status"], "needs_review")
        differences = answer["review_differences"]
        self.assertTrue(differences)
        self.assertTrue(all(item["kind"] == "missing_premise" for item in differences))
        self.assertEqual({item["required_premise"] for item in differences}, {"普通整数列表 numbers"})
        self.assertEqual({item["observed_by"] for item in differences}, {"initial"})
        self.assertEqual({item["missing_from"] for item in differences}, {"independent"})
        self.assertEqual(answer["grading_review"]["review_differences"], differences)
        self.assertIsNone(answer["score"])

    def test_insufficient_evidence_keeps_the_specific_gap_and_verified_source(self):
        initial = self._answer([
            self._point("point-1", 5, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        independent = self._answer([
            self._point("point-1", 5, assumptions=[], assessment="insufficient",
                reason="原文没有说明对空列表应返回什么。"),
            self._point("point-2", 5, assumptions=[]),
        ], needs_review=True)
        answer = self._validate(initial, independent)
        differences = [item for item in answer["review_differences"]
            if item["rubric_id"] == "point-1" and item["kind"] == "insufficient_evidence"]
        self.assertEqual(len(differences), 1)
        self.assertEqual(differences[0]["evidence_gap"], "原文没有说明对空列表应返回什么。")
        self.assertEqual(differences[0]["observed_by"], "independent")
        self.assertEqual(differences[0]["sources"], [{"segment_id": "segment-1", "quote": SOURCE_TEXT}])
        self.assertEqual(differences[0]["citations"][0]["slots"][0]["text"], SOURCE_TEXT)
        self.assertIsNone(answer["score"])

    def test_rubric_conflict_names_the_point_and_does_not_publish_a_candidate_score(self):
        initial = self._answer([
            self._point("point-1", 5, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        independent = self._answer([
            self._point("point-1", 5, assumptions=[], assessment="contradicted",
                reason="完整原文明确否定这条评分要求。"),
            self._point("point-2", 5, assumptions=[]),
        ], needs_review=True)
        answer = self._validate(initial, independent)
        conflicts = [item for item in answer["review_differences"]
            if item["rubric_id"] == "point-1" and item["kind"] == "rubric_conflict"]
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(conflicts[0]["conflicting_rubric"], "说明内置求和")
        self.assertIn("明确否定", conflicts[0]["summary"])
        self.assertEqual(conflicts[0]["sources"][0]["quote"], SOURCE_TEXT)
        self.assertNotIn("5", conflicts[0]["summary"])
        self.assertIsNone(answer["score"])
        self.assertTrue(all(point["earned_points"] is None for point in answer["rubric_scores"]))

    def test_score_disagreement_is_a_rubric_conflict_without_publishing_either_number(self):
        initial = self._answer([
            self._point("point-1", 4, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        independent = self._answer([
            self._point("point-1", 2, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        answer = self._validate(initial, independent)
        self.assertEqual(answer["grading_review"]["status"], "disagreed")
        conflict = next(item for item in answer["review_differences"]
            if item["rubric_id"] == "point-1" and item["kind"] == "rubric_conflict")
        self.assertEqual(conflict["conflicting_rubric"], "说明内置求和")
        self.assertEqual(conflict["summary"], "两次评阅对这条评分点的给分意见不同；不把任一候选值当成成绩。")
        self.assertIsNone(answer["score"])

    def test_missing_review_and_invalid_output_produce_concrete_gaps_not_generic_scores(self):
        initial = self._answer([
            self._point("point-1", 5, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        missing = validate_grades({"answers": [initial]}, self.data, require_independent_review=True)["answers"][0]
        self.assertEqual(missing["grading_review"]["status"], "missing")
        self.assertTrue(missing["review_differences"])
        self.assertTrue(all(item["kind"] == "insufficient_evidence" for item in missing["review_differences"]))
        self.assertTrue(all(item["evidence_gap"] == "缺少绑定当前来源版本的独立复核，无法核对这条评分点。"
            for item in missing["review_differences"]))
        self.assertIsNone(missing["score"])

    def test_agreed_reviews_have_no_invented_difference_and_legacy_shape_is_unchanged(self):
        initial = self._answer([
            self._point("point-1", 5, assumptions=[]),
            self._point("point-2", 5, assumptions=[]),
        ])
        answer = self._validate(initial, deepcopy(initial))
        self.assertEqual(answer["grading_review"]["status"], "agreed")
        self.assertEqual(answer["review_differences"], [])
        self.assertEqual(answer["grading_review"]["review_differences"], [])
        legacy = validate_grades({"answers": [deepcopy(initial)]}, self.data)
        self.assertNotIn("review_differences", legacy["answers"][0])


if __name__ == "__main__":
    unittest.main()
