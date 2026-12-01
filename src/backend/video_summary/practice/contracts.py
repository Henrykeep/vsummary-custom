from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator


PracticeQuestionType = Literal["single_choice", "multiple_choice", "short_answer"]
PRACTICE_QUESTION_TYPE_ORDER = ("single_choice", "short_answer", "multiple_choice")
PracticeOptionId = Annotated[StrictStr, Field(pattern=r"^[A-F]$")]


def build_question_plan(question_count: int, question_types=None) -> dict[str, str]:
    if type(question_count) is not int or not 3 <= question_count <= 10:
        raise ValueError("题目数量必须在3至10之间。")
    selected = ["short_answer"] if question_types is None else list(question_types)
    if not selected or len(selected) > question_count or len(set(selected)) != len(selected):
        raise ValueError("题型不能为空、重复或多于题目数量。")
    if any(question_type not in PRACTICE_QUESTION_TYPE_ORDER for question_type in selected):
        raise ValueError("不支持的练习题型。")
    ordered = [question_type for question_type in PRACTICE_QUESTION_TYPE_ORDER if question_type in selected]
    return {f"q{index + 1}": ordered[index % len(ordered)] for index in range(question_count)}


class StrictPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


class PracticeGenerationRequest(StrictPayload):
    request_id: UUID
    question_count: StrictInt = Field(default=5, ge=3, le=10)
    difficulty: Literal["basic", "intermediate", "advanced"] = "intermediate"
    question_types: list[PracticeQuestionType] | None = Field(default=None, min_length=1, max_length=3)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def valid_range(self):
        if self.end_seconds is not None and self.end_seconds <= (self.start_seconds or 0):
            raise ValueError("结束时间必须大于开始时间。")
        build_question_plan(self.question_count, self.question_types)
        if self.question_types is not None:
            self.question_types = [question_type for question_type in PRACTICE_QUESTION_TYPE_ORDER if question_type in self.question_types]
        return self


class PracticeFocusPoint(StrictPayload):
    question_id: UUID
    point_id: StrictStr = Field(pattern=r"^(?:objective|point-[1-9][0-9]?)$")


class PracticeVariantRequest(PracticeGenerationRequest):
    question_count: StrictInt = Field(default=3, ge=3, le=10)
    origin_set_id: UUID
    origin_attempt_id: UUID
    focus_points: list[PracticeFocusPoint] = Field(min_length=1, max_length=3)

    @model_validator(mode="after")
    def valid_focus(self):
        if self.start_seconds is not None or self.end_seconds is not None:
            raise ValueError("变式练习沿用原题的完整来源范围，不能另行裁切。")
        keys = [(point.question_id, point.point_id) for point in self.focus_points]
        if len(set(keys)) != len(keys):
            raise ValueError("薄弱点不能重复选择。")
        return self


class PracticeAnswer(StrictPayload):
    question_id: UUID
    answer: StrictStr = Field(max_length=10000)

    @field_validator("answer")
    @classmethod
    def nonempty_answer(cls, value):
        return value.strip()


class PracticeAttemptRequest(StrictPayload):
    request_id: UUID
    answers: list[PracticeAnswer] = Field(min_length=3, max_length=10)

    @model_validator(mode="after")
    def unique_questions(self):
        if len({answer.question_id for answer in self.answers}) != len(self.answers):
            raise ValueError("答案中存在重复题号。")
        if not any(answer.answer for answer in self.answers):
            raise ValueError("请至少填写一道题的答案。")
        return self


class SourceEvidence(StrictPayload):
    segment_id: StrictStr = Field(min_length=1, max_length=128)
    quote: StrictStr = Field(min_length=3, max_length=4000)


class PracticeGroundingAssessment(StrictPayload):
    assessment: Literal["supported", "contradicted", "insufficient"]
    reason: StrictStr = Field(min_length=3, max_length=4000)
    sources: list[SourceEvidence] = Field(max_length=8)
    given_assumptions: list[Annotated[StrictStr, Field(min_length=3, max_length=2000)]] = Field(default_factory=list, max_length=10,
        description="Only verbatim contiguous spans of actual explicitly given local premises used in this judgment. "
        "Use [] when there are no such premises. Do not include topic names, task instructions, summaries, "
        "paraphrases, or the conclusion to be proved. Explicit input types, equations, and bounds may be premises.")


class RubricPoint(StrictPayload):
    id: StrictStr = Field(pattern=r"^point-[1-9][0-9]?$", max_length=16)
    description: StrictStr = Field(min_length=3, max_length=1000)
    points: StrictInt = Field(ge=1, le=10)
    acceptable_equivalents: list[Annotated[StrictStr, Field(min_length=1, max_length=1000)]] = Field(default_factory=list, max_length=6)
    citation_ids: list[Annotated[StrictStr, Field(pattern=r"^[1-8]$")]] = Field(default_factory=list, max_length=8)


class PracticeChoiceOption(StrictPayload):
    id: PracticeOptionId
    text: StrictStr = Field(min_length=1, max_length=2000)
    explanation: StrictStr = Field(min_length=3, max_length=4000)


class PracticeVariantEvidence(StrictPayload):
    focus_ids: list[Annotated[StrictStr, Field(min_length=1, max_length=64)]] = Field(min_length=1, max_length=3)
    scenario: StrictStr = Field(min_length=5, max_length=1500)
    reasoning_task: StrictStr = Field(min_length=5, max_length=1000)
    scenario_changes: list[Annotated[StrictStr, Field(min_length=3, max_length=1000)]] = Field(min_length=1, max_length=6)


class GeneratedPracticeQuestion(StrictPayload):
    id: StrictStr = Field(pattern=r"^q(?:[1-9]|10)$")
    type: PracticeQuestionType = "short_answer"
    prompt: StrictStr = Field(min_length=5, max_length=2000)
    learning_objective: StrictStr = Field(min_length=3, max_length=1000)
    reference_answer: StrictStr = Field(min_length=5, max_length=6000)
    rubric: list[RubricPoint] = Field(min_length=1, max_length=10)
    sources: list[SourceEvidence] = Field(min_length=1, max_length=8)
    options: list[PracticeChoiceOption] = Field(default_factory=list, max_length=6)
    correct_option_ids: list[PracticeOptionId] = Field(default_factory=list, max_length=6)
    variant: PracticeVariantEvidence | None = None

    @model_validator(mode="after")
    def valid_choice_options(self):
        if self.type == "short_answer":
            if self.options or self.correct_option_ids:
                raise ValueError("简答题不能含有选择项或选项答案。")
            return self
        option_ids = [option.id for option in self.options]
        option_texts = [" ".join(option.text.split()) for option in self.options]
        if len(option_ids) < 3 or len(set(option_ids)) != len(option_ids) or len(set(option_texts)) != len(option_texts):
            raise ValueError("选择题需要3至6个编号和内容互不重复的选项。")
        if len(set(self.correct_option_ids)) != len(self.correct_option_ids) or not set(self.correct_option_ids) <= set(option_ids):
            raise ValueError("选择题答案编号必须唯一且对应本题选项。")
        if self.type == "single_choice" and len(self.correct_option_ids) != 1:
            raise ValueError("单选题必须恰好有一个正确选项。")
        if self.type == "multiple_choice" and not 2 <= len(self.correct_option_ids) < len(option_ids):
            raise ValueError("多选题至少有两个正确选项，并至少包含一个错误选项。")
        self.correct_option_ids = [option_id for option_id in option_ids if option_id in self.correct_option_ids]
        return self


class GeneratedPractice(StrictPayload):
    title: StrictStr = Field(min_length=1, max_length=200)
    questions: list[GeneratedPracticeQuestion] = Field(min_length=3, max_length=10)


class ReviewedPracticeOption(StrictPayload):
    option_id: PracticeOptionId
    is_correct: StrictBool
    unambiguous: StrictBool
    explanation_supported: StrictBool
    reason: StrictStr = Field(min_length=3, max_length=4000)
    sources: list[SourceEvidence] = Field(min_length=1, max_length=8)


class ReviewedPracticeChoiceQuestion(StrictPayload):
    question_id: StrictStr = Field(pattern=r"^q(?:[1-9]|10)$")
    independently_correct_option_ids: list[PracticeOptionId] = Field(min_length=1, max_length=6)
    prompt_unambiguous: StrictBool
    reference_answer_supported: StrictBool
    no_answer_leak: StrictBool
    option_reviews: list[ReviewedPracticeOption] = Field(min_length=3, max_length=6)


class ReviewedPracticeChoices(StrictPayload):
    questions: list[ReviewedPracticeChoiceQuestion] = Field(min_length=1, max_length=10)


class IndependentPracticeOption(StrictPayload):
    option_id: PracticeOptionId
    grounding: PracticeGroundingAssessment


class IndependentPracticeChoiceQuestion(StrictPayload):
    question_id: StrictStr = Field(pattern=r"^q(?:[1-9]|10)$")
    independently_correct_option_ids: list[PracticeOptionId] = Field(max_length=6)
    prompt_unambiguous: StrictBool
    no_answer_leak: StrictBool
    option_reviews: list[IndependentPracticeOption] = Field(min_length=3, max_length=6)


class IndependentPracticeChoices(StrictPayload):
    questions: list[IndependentPracticeChoiceQuestion] = Field(min_length=1, max_length=10)


class ReviewedPracticeChoiceWorkflow(StrictPayload):
    source_version: StrictInt = Field(ge=1)
    independent_review: IndependentPracticeChoices
    reference_review: ReviewedPracticeChoices | None = None


class ReviewedPracticeRubric(StrictPayload):
    rubric_id: StrictStr = Field(pattern=r"^point-[1-9][0-9]?$")
    grounding: PracticeGroundingAssessment


class ReviewedPracticeShortAnswer(StrictPayload):
    question_id: StrictStr = Field(pattern=r"^q(?:[1-9]|10)$")
    prompt_conditions: PracticeGroundingAssessment
    reference_answer: PracticeGroundingAssessment
    given_assumptions: list[Annotated[StrictStr, Field(min_length=3, max_length=2000)]] = Field(max_length=10,
        description="All actual explicitly given local premises used by this review, as verbatim contiguous "
        "question spans; use [] when there are none. Topic names, tasks, summaries, paraphrases, and conclusions "
        "to be proved are not premises. Each grounding.given_assumptions must be a subset of this list.")
    rubric_reviews: list[ReviewedPracticeRubric] = Field(min_length=1, max_length=10)


class ReviewedPracticeShortAnswers(StrictPayload):
    questions: list[ReviewedPracticeShortAnswer] = Field(min_length=1, max_length=10)


class ReviewedPracticeVariantQuestion(StrictPayload):
    question_id: StrictStr = Field(pattern=r"^q(?:[1-9]|10)$")
    focus_ids: list[Annotated[StrictStr, Field(min_length=1, max_length=64)]] = Field(min_length=1, max_length=3)
    targets_selected_weakness: StrictBool
    substantive_scenario_change: StrictBool
    not_paraphrase: StrictBool
    grounding: PracticeGroundingAssessment


class ReviewedPracticeVariants(StrictPayload):
    questions: list[ReviewedPracticeVariantQuestion] = Field(min_length=1, max_length=10)


class GradedRubricPoint(StrictPayload):
    rubric_id: StrictStr = Field(min_length=1, max_length=16)
    earned_points: StrictInt = Field(ge=0, le=10)
    evidence_quote: StrictStr = Field(max_length=2000)
    feedback: StrictStr = Field(min_length=1, max_length=2000)
    grounding: PracticeGroundingAssessment | None = None


class GradedPracticeAnswer(StrictPayload):
    question_id: StrictStr = Field(min_length=1, max_length=36)
    rubric_scores: list[GradedRubricPoint] = Field(min_length=1, max_length=10)
    feedback: StrictStr = Field(min_length=1, max_length=4000)
    correct_points: list[StrictStr] = Field(max_length=10)
    missing_points: list[StrictStr] = Field(max_length=10)
    confidence: float = Field(ge=0, le=1)
    needs_review: StrictBool

    @field_validator("confidence", mode="before")
    @classmethod
    def numeric_confidence(cls, value):
        if isinstance(value, bool):
            raise ValueError("confidence必须是数值。")
        return value


class GradedPractice(StrictPayload):
    answers: list[GradedPracticeAnswer] = Field(min_length=1, max_length=10)


class IndependentPracticeGradeAnswer(GradedPracticeAnswer):
    answer_consistency: Literal["consistent", "contradictory", "uncertain"]


class IndependentPracticeGrades(StrictPayload):
    answers: list[IndependentPracticeGradeAnswer] = Field(min_length=1, max_length=10)


class IndependentlyGradedPractice(StrictPayload):
    answers: list[GradedPracticeAnswer] = Field(min_length=1, max_length=10)
    source_version: StrictInt = Field(ge=1)
    independent_review: dict[str, Any] | None = None
    independent_review_responses: list[dict[str, Any]] = Field(default_factory=list)
    review_error: Literal["unavailable", "invalid_response"] | None = None
