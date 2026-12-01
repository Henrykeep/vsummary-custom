export function isPracticeAnswerEmpty(answer) {
  return typeof answer === "string" && !answer.trim();
}

export function describePracticeResult(result, { stale = false, needsReview = false } = {}) {
  const assessmentStatus = ["unanswered", "graded", "needs_review", "not_ready"].includes(result?.assessment_status)
    ? result.assessment_status : null;
  const unanswered = result != null && isPracticeAnswerEmpty(result.answer);
  // An explicitly empty answer is not an evaluation failure. Staleness remains
  // independent so old answers cannot show their previous marks as current.
  const reviewRequired = !unanswered && (stale || needsReview || result?.needs_review === true);
  const hasScore = !unanswered && !stale && !reviewRequired
    && typeof result?.score === "number" && Number.isFinite(result.score);
  return {
    status: stale ? "stale" : unanswered ? "unanswered" : reviewRequired ? "needs_review" : hasScore ? "graded" : "not_ready",
    unanswered,
    stale: Boolean(stale),
    reviewRequired,
    hasScore,
    assessmentStatus,
  };
}
