import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Sparkles } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { readerScopeKey } from "../../model/readerPreferencesApi";
import { normalizePracticeReviewFocus, normalizeReviewSchedule } from "../../model/reviewApi";

function empty(binding) {
  return { binding, points: [], selected: [], error: "", reason: "", loading: false, adding: [], generating: false,
    uncertain: [], scopeBlocked: false };
}

export function PracticeReviewActions({ seriesId, videoId, practiceSet, attempt, disabled, onGenerateVariant }) {
  const runtime = useWorkspaceRuntime();
  const { api } = runtime;
  const owner = runtime.readerPreferences?.scope;
  const ownerKey = readerScopeKey(owner);
  const binding = useMemo(() => ({ api, ownerKey, owner: ownerKey ? { workspace_id: owner.workspace_id, actor_id: owner.actor_id } : null }),
    [api, ownerKey, seriesId, videoId, practiceSet, attempt]);
  const [state, setState] = useState(() => empty(binding));
  const snapshot = useRef(state);
  const identity = useRef(binding);
  const sequence = useRef(0);
  const mutations = useRef(new Set());
  const generationPending = useRef(null);
  const mounted = useRef(false);
  identity.current = binding;
  const supported = typeof api?.loadPracticeReviewFocus === "function" && typeof api?.generatePracticeVariants === "function";
  const confirmed = ownerKey && readerScopeKey(practiceSet?.scope) === ownerKey && readerScopeKey(attempt?.scope) === ownerKey
    && typeof practiceSet?.id === "string" && Boolean(practiceSet.id.trim())
    && Number.isSafeInteger(practiceSet.source_version) && practiceSet.source_version > 0
    && typeof attempt?.id === "string" && Boolean(attempt.id.trim())
    && attempt?.id === attempt?.attempt_id && attempt?.set_id === practiceSet?.id;
  const live = useCallback(() => mounted.current && identity.current === binding, [binding]);
  const commit = useCallback((update) => {
    if (!live()) return;
    const current = snapshot.current.binding === binding ? snapshot.current : empty(binding);
    const next = typeof update === "function" ? update(current) : update;
    snapshot.current = next;
    setState(next);
  }, [binding, live]);
  const refresh = useCallback(async () => {
    if (!live() || !supported || !confirmed || !practiceSet?.id || !attempt?.id
      || mutations.current.size || generationPending.current) return false;
    const version = ++sequence.current;
    commit((previous) => ({ ...previous, loading: true, error: "" }));
    try {
      const result = normalizePracticeReviewFocus(await api.loadPracticeReviewFocus(seriesId, videoId, practiceSet.id, attempt.id), practiceSet, attempt, binding.owner);
      if (!live() || version !== sequence.current) return false;
      const identifiers = new Set(result.points.map((point) => point.focus_id));
      commit((previous) => ({ ...previous, points: result.points, reason: result.reason ?? "", loading: false,
        selected: previous.selected.filter((identifier) => identifiers.has(identifier)), uncertain: [], scopeBlocked: false }));
      return true;
    } catch (failure) {
      if (!live() || version !== sequence.current) return false;
      commit((previous) => ({ ...previous, loading: false, error: failure.message || "暂时无法读取可信薄弱点，请重新读取。",
        ...(failure.code === "review_scope_changed" ? { points: [], selected: [], scopeBlocked: true } : {}) }));
      return false;
    }
  }, [api, supported, confirmed, seriesId, videoId, practiceSet, attempt, binding, live, commit]);
  useEffect(() => {
    mounted.current = true;
    mutations.current = new Set();
    generationPending.current = null;
    if (supported) { commit(empty(binding)); void refresh(); }
    return () => { mounted.current = false; sequence.current += 1; };
  }, [binding, refresh, supported, commit]);
  if (!supported) return null;
  if (!confirmed) return <p role="status" className="pt-3 text-xs leading-relaxed text-faint">请先确认当前账号与这次保存作答，确认前不读取旧薄弱点或保存安排。</p>;
  const current = state.binding === binding ? state : empty(binding);
  const blocked = disabled || current.scopeBlocked;
  const groups = [...new Set(current.points.map((point) => point.question_id))].map((questionId) => current.points.filter((point) => point.question_id === questionId));
  const toggle = (focusId) => commit((previous) => ({ ...previous, selected: previous.selected.includes(focusId)
    ? previous.selected.filter((value) => value !== focusId) : previous.selected.length < 3 ? [...previous.selected, focusId] : previous.selected }));
  const generateVariant = async () => {
    const currentState = snapshot.current;
    if (!live() || blocked || currentState.binding !== binding || currentState.loading || mutations.current.size
      || generationPending.current || !currentState.selected.length || typeof onGenerateVariant !== "function") return;
    const operation = { binding };
    generationPending.current = operation;
    commit((previous) => ({ ...previous, generating: true }));
    try {
      await onGenerateVariant({ origin_set_id: practiceSet.id, origin_attempt_id: attempt.id,
        focus_points: currentState.points.filter((point) => currentState.selected.includes(point.focus_id)).map((point) => ({ question_id: point.question_id, point_id: point.point_id })),
        question_count: 3, question_types: ["short_answer"], difficulty: "intermediate" });
    } catch (failure) {
      commit((previous) => ({ ...previous, error: failure.message || "变式请求尚未确认，请检查原任务记录；不会自动新建请求。" }));
    } finally {
      if (live() && generationPending.current === operation) {
        generationPending.current = null;
        commit((previous) => ({ ...previous, generating: false }));
      }
    }
  };
  const addQuestion = async (point) => {
    const currentState = snapshot.current;
    const currentPoint = currentState.points.find((value) => value.focus_id === point.focus_id && value.question_id === point.question_id);
    if (!live() || blocked || currentState.binding !== binding || currentState.loading || generationPending.current
      || !currentPoint || currentPoint.queued || mutations.current.has(point.question_id)
      || currentState.uncertain.includes(point.question_id) || typeof api.addReviewItem !== "function") return;
    const active = mutations.current;
    active.add(point.question_id);
    sequence.current += 1;
    commit((previous) => ({ ...previous, adding: [...active], error: "" }));
    const item = { set_id: practiceSet.id, question_id: point.question_id, purpose: "remediation",
      attempt_id: attempt.id, source_version: practiceSet.source_version, assessment_status: "weak", retention_eligible: false };
    try {
      const receipt = normalizeReviewSchedule(await api.addReviewItem({ set_id: practiceSet.id, question_id: point.question_id,
        attempt_id: attempt.id, expected_workspace_id: binding.owner.workspace_id, expected_actor_id: binding.owner.actor_id }), item, binding.owner,
        { purpose: "remediation", origin_attempt_id: attempt.id, source_version: practiceSet.source_version });
      if (!live() || mutations.current !== active) return;
      commit((previous) => ({ ...previous, points: previous.points.map((value) => value.question_id === point.question_id
        ? { ...value, queued: true, queued_purpose: receipt.purpose, queued_origin_attempt_id: receipt.origin_attempt_id } : value) }));
    } catch (failure) {
      if (!live() || mutations.current !== active) return;
      if (failure.code === "review_version_conflict") {
        try {
          const receipt = normalizeReviewSchedule(failure.detail?.current, item, binding.owner);
          commit((previous) => ({ ...previous, error: "这题已有另一用途或作答基线的安排，未覆盖。请到复习队列核对当前安排后再决定。",
            points: previous.points.map((value) => value.question_id === point.question_id ? { ...value, queued: true,
              queued_purpose: receipt.purpose, queued_origin_attempt_id: receipt.origin_attempt_id } : value) }));
          return;
        } catch (invalid) { failure = invalid; }
      }
      const uncertain = !Number.isInteger(failure.status) || failure.status >= 500;
      commit((previous) => ({ ...previous, error: failure.message || "加入复习尚未确认，请重新读取后检查。",
        uncertain: uncertain ? [...new Set([...previous.uncertain, point.question_id])] : previous.uncertain,
        ...(failure.code === "review_scope_changed" ? { points: [], selected: [], scopeBlocked: true } : {}) }));
    } finally {
      active.delete(point.question_id);
      if (live() && mutations.current === active) commit((previous) => ({ ...previous, adding: [...active] }));
    }
  };
  return <section aria-label="薄弱点复习与变式练习" className="min-w-0 space-y-3 pt-4">
    <h3 className="text-sm font-semibold text-strong">换个情景，再把理由讲清楚</h3>
    <p className="text-xs leading-relaxed text-subtle">选择 1–3 个可核验的薄弱点。新题沿用完整课程依据并核对情景变化；点击生成才调用 AI，原题与每次作答仍保留。</p>
    {current.loading ? <p role="status" className="text-xs text-faint">正在读取可信薄弱点…</p> : null}
    {current.error ? <div role="alert" className="text-xs leading-relaxed text-warning">{current.error}<button type="button" className="ml-2 min-h-10 underline" disabled={current.loading || current.adding.length > 0 || current.generating} onClick={refresh}>重新读取薄弱点</button></div> : null}
    {!current.loading && !current.error && !current.points.length ? <p className="text-xs leading-relaxed text-faint">{current.reason || "这次作答暂无可信薄弱点；未作答、待复核和来源变化不作为变式目标。"}</p> : null}
    {groups.map((group) => <fieldset key={group[0].question_id} disabled={blocked} className="border-t border-line-soft pt-3">
      <legend className="text-xs font-medium text-faint">第 {group[0].question_number} 题</legend>
      {group.map((point) => <label key={point.focus_id} className="flex min-h-10 items-start gap-2 py-2 text-sm leading-relaxed text-body"><input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={current.selected.includes(point.focus_id)} disabled={blocked || current.loading || current.selected.length >= 3 && !current.selected.includes(point.focus_id)} onChange={() => toggle(point.focus_id)} /><span>{point.description}</span></label>)}
      {typeof api.addReviewItem === "function" ? <button type="button" aria-label={`加入第 ${group[0].question_number} 题复习`} disabled={blocked || current.loading || current.generating || group[0].queued || current.adding.includes(group[0].question_id) || current.uncertain.includes(group[0].question_id)} onClick={() => addQuestion(group[0])} className="inline-flex min-h-10 items-center gap-1.5 text-xs text-accent disabled:opacity-50"><CalendarClock size={13} />{group[0].queued ? group[0].queued_purpose === "retention" ? "已安排隔天检验（不是补弱）" : "已加入复习队列" : current.adding.includes(group[0].question_id) ? "正在加入…" : current.uncertain.includes(group[0].question_id) ? "保存未确认，请重新读取" : "加入复习队列"}</button> : null}
    </fieldset>)}
    {current.points.length ? <div className="flex flex-wrap items-center gap-3 border-t border-line-soft pt-3"><button type="button" disabled={blocked || current.loading || current.generating || current.adding.length > 0 || !current.selected.length || typeof onGenerateVariant !== "function"} onClick={generateVariant} className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-inverse px-4 py-2 text-sm text-on-inverse disabled:opacity-50"><Sparkles size={14} />生成所选薄弱点的变式练习（AI）</button><span className="text-xs tabular-nums text-faint">已选 {current.selected.length} / 3</span></div> : null}
  </section>;
}
